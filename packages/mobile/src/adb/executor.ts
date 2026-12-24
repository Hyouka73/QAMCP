import { execFile } from 'node:child_process';
import path from 'node:path';

import { fail, ok, type MobileResult } from '../result.js';

export interface AdbRunOptions {
  readonly timeoutMs: number;
}

export type AdbExecResult =
  | { readonly kind: 'exited'; readonly exitCode: number; readonly stdout: Buffer; readonly stderr: Buffer }
  | {
      readonly kind: 'failed';
      readonly reason: 'not_found' | 'spawn_failed' | 'timeout' | 'killed' | 'output_limit';
    };

/** Puerto inferior: recibe el argv como array y nunca una línea de comando. */
export interface AdbExecutor {
  run(args: readonly string[], options: AdbRunOptions): Promise<AdbExecResult>;
}

export interface AdbExecutorConfig {
  /** Ruta absoluta del binario. Configuración del integrador, nunca de trazas o pasos. */
  readonly adbPath: string;
  /** Argumentos antepuestos a cada invocación (p. ej. un adb falso en pruebas). */
  readonly baseArgs?: readonly string[];
  readonly maxOutputBytes?: number;
}

const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export function createAdbExecutor(config: AdbExecutorConfig): MobileResult<AdbExecutor> {
  const { adbPath, baseArgs = [], maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES } = config;
  // Se exige ruta absoluta: un nombre suelto se buscaría también en el cwd en Windows.
  if (typeof adbPath !== 'string' || adbPath.includes('\0') || !path.isAbsolute(adbPath)) {
    return fail('invalid_config', 'adbPath debe ser una ruta absoluta.');
  }
  // Los scripts por lotes solo se ejecutan a través de cmd.exe, es decir, con shell.
  if (/\.(?:bat|cmd|ps1)[. ]*$/i.test(adbPath)) {
    return fail('invalid_config', 'adbPath no puede ser un script de shell.');
  }
  if (baseArgs.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) {
    return fail('invalid_config', 'baseArgs debe ser un array de cadenas sin NUL.');
  }
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes <= 0) {
    return fail('invalid_config', 'maxOutputBytes debe ser un entero positivo.');
  }
  const prefix: readonly string[] = [...baseArgs];
  return ok({
    run: (args, options) => runExecFile(adbPath, [...prefix, ...args], options.timeoutMs, maxOutputBytes),
  });
}

function runExecFile(file: string, args: string[], timeout: number, maxBuffer: number): Promise<AdbExecResult> {
  return new Promise((resolve) => {
    try {
      execFile(
        file,
        args,
        { shell: false, encoding: 'buffer', timeout, maxBuffer, killSignal: 'SIGKILL', windowsHide: true },
        (error, stdout, stderr) => {
          if (!error) return resolve({ kind: 'exited', exitCode: 0, stdout, stderr });
          // error.message contiene el argv completo (texto tecleado incluido): no se propaga.
          if (typeof error.code === 'number') {
            return resolve({ kind: 'exited', exitCode: error.code, stdout, stderr });
          }
          const code: unknown = error.code;
          if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve({ kind: 'failed', reason: 'output_limit' });
          if (code === 'ENOENT') return resolve({ kind: 'failed', reason: 'not_found' });
          if (error.killed) return resolve({ kind: 'failed', reason: 'timeout' });
          return resolve({ kind: 'failed', reason: error.signal ? 'killed' : 'spawn_failed' });
        },
      );
    } catch {
      resolve({ kind: 'failed', reason: 'spawn_failed' });
    }
  });
}
