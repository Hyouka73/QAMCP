import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';

import type { CliContract } from '../contracts.js';
import type { JsonObject } from '../json.js';
import { REDACTED, redactText, SecretValues, type NameMatcher } from '../redaction.js';

import { createResult, type CliEvidence, type ContractRef, type UtcpExecutionResult, type WithheldCliEvidence } from './result.js';
import { capture, checkOutput, InvocationRejected, parseOutput, scalarText, withheldDuration, type UtcpClock } from './support.js';
import type { SensitiveArguments } from './sensitive-args.js';

export interface CliCommand {
  /** Ruta absoluta: no se busca en PATH ni en el directorio actual. */
  readonly executable: string;
  /** Si se indica, argv debe empezar exactamente por estos elementos (p. ej. un script concreto). */
  readonly argsPrefix?: readonly string[];
}

export interface CliExecutorConfig {
  readonly commands: Readonly<Record<string, CliCommand>>;
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly maxOutputBytes: number;
  readonly isSensitiveName: NameMatcher;
  readonly clock: UtcpClock;
}

export interface CliExecutionInput {
  readonly contract: CliContract;
  readonly ref: ContractRef;
  readonly args: Readonly<Record<string, unknown>>;
  readonly sensitive: SensitiveArguments;
  /** Esquema con el que se comprueba la salida, o null si no se comprueba. */
  readonly outputs: JsonObject | null;
  readonly timeoutMs: number;
  readonly signal: AbortSignal | undefined;
  readonly sensitiveInputs: boolean;
  /** Retiene lo que escriba el programa: véase `withheldEvidence`. */
  readonly withhold: boolean;
  /** Null si no se piden extractos. */
  readonly excerptChars: number | null;
}

/** Margen para que los flujos se cierren tras matar el proceso. */
const KILL_GRACE_MS = 3_000;

interface Argv {
  readonly exact: string[];
  /** Mismos elementos, con los argumentos sensibles ocultos. */
  readonly shown: string[];
}

function buildArgv(contract: CliContract, args: Readonly<Record<string, unknown>>, sensitive: ReadonlySet<string>): Argv {
  const exact: string[] = [];
  const shown: string[] = [];
  const push = (value: string, display = value): void => {
    exact.push(value);
    shown.push(display);
  };
  for (const token of contract.invocation.args) {
    if (token.type === 'literal') {
      push(token.value);
      continue;
    }
    const value = args[token.name];
    if (value === undefined) continue;
    if (token.type === 'flag') {
      if (typeof value !== 'boolean') throw new InvocationRejected('argument_not_serializable', `${token.name} debe ser booleano`, token.name);
      if (value) push(token.flag);
      continue;
    }
    const text = scalarText(token.name, value);
    const display = sensitive.has(token.name) ? REDACTED : text;
    if (text.includes('\0')) throw new InvocationRejected('argument_not_serializable', `${token.name} contiene un carácter nulo`, token.name);
    if (token.type === 'option' && token.style === 'equals') {
      push(`${token.option}=${text}`, `${token.option}=${display}`);
      continue;
    }
    if (text.startsWith('-') && !(token.type === 'param' && token.allowLeadingDash)) {
      throw new InvocationRejected('cli_leading_dash', `${token.name} empieza por "-" y podría interpretarse como opción`, token.name);
    }
    if (token.type === 'option') push(token.option);
    push(text, display);
  }
  return { exact, shown };
}

export async function executeCli(input: CliExecutionInput, config: CliExecutorConfig): Promise<UtcpExecutionResult> {
  const { clock } = config;
  const startedAt = new Date(clock.now()).toISOString();
  const started = clock.monotonic();
  const { command: name } = input.contract.invocation;
  const { exact: argv, shown } = buildArgv(input.contract, input.args, input.sensitive.names);
  // El ejecutor también conoce las credenciales que entrega al proceso por el entorno.
  const secrets = new SecretValues([
    ...input.sensitive.values,
    ...Object.entries(config.env).filter(([variable]) => config.isSensitiveName(variable)).map(([, value]) => value),
  ], config.isSensitiveName);
  const command = Object.hasOwn(config.commands, name) ? config.commands[name] : undefined;
  const allowed = command !== undefined && (command.argsPrefix ?? []).every((expected, i) => argv[i] === expected);

  const run = allowed ? await runProcess(command.executable, argv, input, config) : null;
  const durationMs = Math.max(0, clock.monotonic() - started);
  // Nada de aquí sale del texto del programa: es también todo lo que se publica si se retiene.
  const known: WithheldCliEvidence = {
    kind: 'cli',
    contract: input.ref,
    dispatched: run?.spawned ?? false,
    command: name,
    argv: shown.map((element) => redactText(element, secrets)),
    envNames: Object.keys(config.env).sort(),
    timedOut: run?.stop === 'timeout',
    killConfirmed: run?.stop && run.spawned ? run.exited : null,
    timing: { startedAt, durationMs: input.withhold ? withheldDuration(durationMs) : durationMs, timeoutMs: input.timeoutMs },
  };
  const stdout = Buffer.concat(run?.stdout ?? []);
  const captureOptions = { excerptChars: input.excerptChars, secrets, complete: !run?.stop, contentType: null };
  const fullEvidence = (): CliEvidence => ({
    ...known,
    executable: allowed ? command.executable : null,
    cwd: allowed ? config.cwd : null,
    exitCode: run?.exitCode ?? null,
    signal: run?.signal ?? null,
    stdout: capture(stdout, captureOptions),
    stderr: capture(Buffer.concat(run?.stderr ?? []), captureOptions),
    redaction: { valuesNotSearched: secrets.notSearched },
  });
  const context = {
    contract: input.ref, sensitiveInputs: input.sensitiveInputs, unredactedArgv: argv,
    ...(input.withhold ? { evidence: null, withheldEvidence: known } : { evidence: fullEvidence() }),
  };

  if (!run) {
    return createResult({
      ...context, status: 'blocked', code: 'cli_command_not_allowed',
      message: command ? `Argumentos fuera de lo autorizado para ${name}` : `Comando fuera de la allowlist: ${name}`,
    });
  }
  if (run.spawnError !== null) {
    return createResult({ ...context, status: 'error', code: 'cli_spawn_failed', message: 'No se pudo iniciar el proceso', output: null, cause: input.withhold ? null : run.spawnError });
  }
  if (run.stop === 'cancelled') {
    return createResult({ ...context, status: 'error', code: 'cancelled', message: 'Invocación cancelada', output: null, cause: null });
  }
  if (run.stop === 'timeout') {
    return createResult({ ...context, status: 'timeout', code: 'cli_timeout', message: `Plazo de ${input.timeoutMs} ms agotado` });
  }
  if (run.stop === 'output_limit') {
    return createResult({
      ...context, status: 'error', code: 'cli_output_limit_exceeded', message: `La salida supera ${config.maxOutputBytes} bytes`, output: null, cause: null,
    });
  }
  if (input.withhold) {
    // Ni el código de salida ni la señal: los elige el programa.
    if (run.signal !== null) {
      return createResult({ ...context, status: 'error', code: 'cli_terminated_by_signal', message: 'El comando terminó por una señal.', output: null, cause: null });
    }
    if (run.exitCode !== 0) {
      return createResult({ ...context, status: 'error', code: 'cli_nonzero_exit', message: 'El comando terminó con un código distinto de cero.', output: null, cause: null });
    }
    return createResult({ ...context, status: 'ok', code: 'ok', message: 'Invocación completada', output: null });
  }
  const read = parseOutput(stdout);
  const { output } = read;
  if (run.signal !== null) {
    return createResult({ ...context, status: 'error', code: 'cli_terminated_by_signal', message: `Terminado por ${run.signal}`, output, cause: run.signal });
  }
  if (run.exitCode !== 0) {
    return createResult({ ...context, status: 'error', code: 'cli_nonzero_exit', message: `Código de salida ${run.exitCode}`, output, cause: String(run.exitCode) });
  }
  const violations = checkOutput(input.outputs, read, null, secrets);
  if (violations.length > 0) {
    return createResult({ ...context, status: 'contract_violation', code: 'output_schema_mismatch', message: 'La salida no cumple el esquema', violations });
  }
  return createResult({ ...context, status: 'ok', code: 'ok', message: 'Invocación completada', output });
}

interface ProcessRun {
  spawned: boolean;
  spawnError: string | null;
  exited: boolean;
  exitCode: number | null;
  signal: string | null;
  stop: 'timeout' | 'output_limit' | 'cancelled' | null;
  stdout: Buffer[];
  stderr: Buffer[];
}

function runProcess(
  executable: string, argv: string[], { timeoutMs, signal, withhold }: Pick<CliExecutionInput, 'timeoutMs' | 'signal' | 'withhold'>, config: CliExecutorConfig,
): Promise<ProcessRun> {
  const run: ProcessRun = {
    spawned: false, spawnError: null, exited: false, exitCode: null, signal: null, stop: null, stdout: [], stderr: [],
  };
  if (signal?.aborted) return Promise.resolve({ ...run, stop: 'cancelled' });
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(executable, argv, {
        shell: false,
        windowsHide: true,
        cwd: config.cwd,
        env: { ...config.env },
        stdio: ['ignore', 'pipe', 'pipe'],
        // En POSIX, grupo propio para poder matar también a los descendientes.
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      run.spawnError = errorCode(error);
      resolve(run);
      return;
    }

    const timers: (() => void)[] = [];
    const done = (): void => {
      for (const cancel of timers) cancel();
      signal?.removeEventListener('abort', onAbort);
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve(run);
    };
    const stop = (reason: NonNullable<ProcessRun['stop']>): void => {
      if (run.stop) return;
      run.stop = reason;
      killTree(child);
      // Un descendiente huérfano puede retener los flujos: no se espera a 'close' indefinidamente.
      timers.push(config.clock.schedule(done, KILL_GRACE_MS));
    };
    const onAbort = (): void => stop('cancelled');
    signal?.addEventListener('abort', onAbort, { once: true });
    const collect = (chunks: Buffer[]) => {
      let size = 0;
      return (chunk: Buffer): void => {
        const room = config.maxOutputBytes - size;
        if (room > 0 && !withhold) chunks.push(chunk.subarray(0, room));
        size += chunk.length;
        if (size > config.maxOutputBytes) stop('output_limit');
      };
    };

    timers.push(config.clock.schedule(() => stop('timeout'), timeoutMs));
    child.stdout?.on('data', collect(run.stdout));
    child.stderr?.on('data', collect(run.stderr));
    child.on('spawn', () => {
      run.spawned = true;
    });
    child.on('error', (error) => {
      if (run.spawned) return; // Un fallo de kill no cambia el resultado; lo refleja killConfirmed.
      run.spawnError = errorCode(error);
      done();
    });
    child.on('exit', (code, signal) => {
      run.exited = true;
      run.exitCode = code;
      run.signal = signal;
    });
    child.on('close', done);
  });
}

function killTree(child: ChildProcess): void {
  const { pid } = child;
  if (pid === undefined) return;
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
    return;
  }
  // Con el proceso ya terminado, Windows podría haber reasignado el PID.
  if (child.exitCode !== null || child.signalCode !== null) return;
  const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
  const killer = spawn(taskkill, ['/PID', String(pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
  const fallback = (): void => {
    child.kill('SIGKILL');
  };
  killer.on('error', fallback);
  killer.on('exit', fallback);
}

function errorCode(error: unknown): string {
  return error instanceof Error ? ((error as NodeJS.ErrnoException).code ?? error.name) : 'UNKNOWN';
}
