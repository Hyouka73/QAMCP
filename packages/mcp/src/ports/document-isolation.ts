import { spawn, type ChildProcess } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { errorCode, reject, succeed, type PortResult } from './result.js';

export type IsolationFailureCode =
  /** Venció `timeoutMs` y se mató al hijo. */
  | 'document_evaluation_timeout'
  /** El hijo agotó su heap (`details.cause: 'memory'`), salió con código distinto de 0 o murió por una señal. */
  | 'document_evaluation_crashed'
  /** Respuesta mal formada, truncada, ilegible, incoherente con la solicitud o mayor que `maxOutputBytes`. */
  | 'document_evaluation_output_invalid'
  /** No existe la entrada del hijo, falta el validador o no se pudo lanzar el proceso. No se evalúa. */
  | 'document_isolation_unavailable'
  /** Ya hay `maxConcurrent` evaluaciones en curso y `maxQueued` en espera. */
  | 'document_evaluation_queue_full'
  /** El puerto se cerró antes de terminar la evaluación, o ya estaba cerrado. */
  | 'document_evaluation_closed';

/** Topes del proceso hijo. Los fija el compositor del host; ni la solicitud ni el documento pueden cambiarlos. */
export interface DocumentIsolationLimits {
  /** Tiempo de pared de cada evaluación, desde que se lanza el hijo. */
  readonly timeoutMs: number;
  /**
   * `--max-old-space-size` del hijo. No acota la memoria fuera del heap de V8 (búferes, descompresión): esa solo
   * la limita `timeoutMs`. Un hijo de prueba que reserva búferes llegó a 3 GB sin que nada lo cortara antes del
   * plazo; el documento más exigente medido, a 680 MB de RSS. Puede haber `maxConcurrent` hijos a la vez.
   */
  readonly maxHeapMb: number;
  /** Bytes de la respuesta del hijo. Una evidencia legítima que no quepa también es un fallo. */
  readonly maxOutputBytes: number;
  readonly maxConcurrent: number;
  /** Evaluaciones en espera de turno. La que no cabe se rechaza. */
  readonly maxQueued: number;
}

export const DEFAULT_ISOLATION_LIMITS: DocumentIsolationLimits = Object.freeze({
  timeoutMs: 10_000,
  maxHeapMb: 512,
  maxOutputBytes: 8 * 1024 * 1024,
  maxConcurrent: 2,
  maxQueued: 8,
});

const RANGES: Readonly<Record<keyof DocumentIsolationLimits, readonly [number, number]>> = {
  timeoutMs: [1, 600_000],
  maxHeapMb: [32, 8_192],
  maxOutputBytes: [1, 64 * 1024 * 1024],
  maxConcurrent: [1, 16],
  maxQueued: [0, 1_000],
};

/** `null` si algún valor no es un entero dentro de su rango, o la clave no existe. */
export function resolveIsolationLimits(overrides: Partial<DocumentIsolationLimits> | undefined): DocumentIsolationLimits | null {
  const merged = { ...DEFAULT_ISOLATION_LIMITS, ...overrides };
  const valid = Object.entries(merged).every(([key, value]) => {
    if (!Object.hasOwn(RANGES, key)) return false;
    const [minimum, maximum] = RANGES[key as keyof DocumentIsolationLimits];
    return Number.isInteger(value) && value >= minimum && value <= maximum;
  });
  return valid ? merged : null;
}

export interface EvaluationInput {
  /** JSON de la solicitud, sin el documento. */
  readonly request: Buffer;
  readonly document: Buffer;
}

export interface EvaluationOutput {
  /** Evidencia canónica en JSON. Sin validar: solo se garantiza que el hijo terminó bien y la envió entera. */
  readonly evidence: Buffer;
  readonly verdicts: Buffer;
}

/** Los define `document-evaluation-child.ts`, que no puede importar este módulo. */
const EXIT_EVALUATOR_UNAVAILABLE = 70;
const EXIT_OUT_OF_MEMORY = 71;

const OUTPUT_HEADER_BYTES = 8;
/** El hijo se mata solo si el padre no lo ha hecho a tiempo. */
const SELF_KILL_MARGIN_MS = 1_000;
/** Espera máxima a que el sistema confirme la muerte del hijo. */
const KILL_GRACE_MS = 5_000;

type StopReason = 'timeout' | 'output_limit' | 'output_error' | 'closed';
type Outcome = PortResult<EvaluationOutput, IsolationFailureCode>;

interface ProcessEnd {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stop: StopReason | null;
  readonly terminated: boolean;
  readonly stdout: Buffer;
}

/**
 * Ejecuta cada evaluación en un proceso de Node propio que se puede matar. Falla cerrado: si el hijo no se
 * puede lanzar o no termina limpiamente, el resultado es un fallo; nunca se evalúa en este proceso.
 */
export class DocumentIsolation {
  private readonly limits: DocumentIsolationLimits;
  private readonly childEntry: string | undefined;
  private active = 0;
  private closed = false;
  private readonly waiting: ((granted: boolean) => void)[] = [];
  private readonly stops = new Set<(reason: StopReason) => void>();
  private readonly idle: (() => void)[] = [];

  constructor(limits: DocumentIsolationLimits, childEntry: string | undefined) {
    this.limits = limits;
    this.childEntry = childEntry;
  }

  /** `load` se ejecuta con el turno ya concedido: lo que espera en la cola no retiene documentos en memoria. */
  async evaluate<Code extends string>(
    load: () => Promise<PortResult<EvaluationInput, Code>>,
  ): Promise<PortResult<EvaluationOutput, Code | IsolationFailureCode>> {
    const turn = await this.enter();
    if (!turn.ok) return turn;
    let gone: Promise<void> = Promise.resolve();
    try {
      const entry = this.childEntry ?? defaultChildEntry();
      try {
        await access(entry);
      } catch {
        return isolationUnavailable('entry_missing');
      }
      const input = await load();
      if (!input.ok) return input;
      if (this.closed) return evaluationClosed();
      const run = this.run(entry, input.value);
      gone = run.gone;
      return await run.outcome;
    } finally {
      // El turno se libera cuando el proceso ya no existe, no cuando la llamada se resuelve.
      void gone.then(() => this.leave());
    }
  }

  /** Mata las evaluaciones en curso, descarta las que esperan y aguarda a que no quede ningún hijo. Idempotente. */
  async close(): Promise<void> {
    this.closed = true;
    for (const grant of this.waiting.splice(0)) grant(false);
    for (const stop of this.stops) stop('closed');
    if (this.active === 0) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, KILL_GRACE_MS);
      this.idle.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private async enter(): Promise<PortResult<null, IsolationFailureCode>> {
    if (this.closed) return evaluationClosed();
    if (this.active < this.limits.maxConcurrent) {
      this.active += 1;
      return succeed(null);
    }
    if (this.waiting.length >= this.limits.maxQueued) {
      return reject('document_evaluation_queue_full', 'Hay demasiadas evaluaciones de documentos en curso.', {
        maxConcurrent: this.limits.maxConcurrent, maxQueued: this.limits.maxQueued,
      });
    }
    const granted = await new Promise<boolean>((resolve) => this.waiting.push(resolve));
    return granted ? succeed(null) : evaluationClosed();
  }

  private leave(): void {
    const next = this.waiting.shift();
    if (next) {
      next(true); // El turno pasa directamente: `active` no cambia.
      return;
    }
    this.active -= 1;
    if (this.active === 0) for (const notify of this.idle.splice(0)) notify();
  }

  private run(entry: string, input: EvaluationInput): { readonly outcome: Promise<Outcome>; readonly gone: Promise<void> } {
    const { timeoutMs, maxHeapMb, maxOutputBytes } = this.limits;
    let child: ChildProcess;
    try {
      child = spawn(process.execPath, [
        `--max-old-space-size=${maxHeapMb}`,
        // Solo al ejecutar desde las fuentes, sin compilar.
        ...(entry.endsWith('.ts') ? ['--experimental-strip-types', '--no-warnings'] : []),
        entry,
      ], {
        shell: false,
        windowsHide: true,
        // Ni el directorio de trabajo del host queda retenido por el hijo ni lo que este escriba en stderr llega al suyo.
        cwd: path.dirname(entry),
        env: minimalEnvironment(),
        stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch (error) {
      return { outcome: Promise.resolve(isolationUnavailable(errorCode(error))), gone: Promise.resolve() };
    }

    let markGone = (): void => undefined;
    const gone = new Promise<void>((resolve) => {
      markGone = resolve;
    });
    const outcome = new Promise<Outcome>((resolve) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let stopped: StopReason | null = null;
      let grace: NodeJS.Timeout | undefined;
      let settled = false;

      const settle = (result: Outcome): void => {
        settled = true;
        clearTimeout(deadline);
        clearTimeout(grace);
        this.stops.delete(stop);
        resolve(result);
      };
      const finish = (exitCode: number | null, signal: string | null, terminated: boolean): void =>
        settle(this.interpret({ exitCode, signal, stop: stopped, terminated, stdout: Buffer.concat(chunks) }));
      const stop = (reason: StopReason): void => {
        if (stopped !== null || settled) return;
        stopped = reason;
        child.kill('SIGKILL');
        // Si la muerte no llega, perder el canal hace que el hijo se mate solo, y lo que siga enviando no se acumula.
        child.stdin?.destroy();
        child.stdout?.destroy();
        grace = setTimeout(() => finish(null, null, false), KILL_GRACE_MS);
      };
      const deadline = setTimeout(() => stop('timeout'), timeoutMs);
      this.stops.add(stop);

      child.on('error', (error) => {
        if (child.pid !== undefined) return; // Un fallo de `kill`: lo refleja la espera de gracia.
        markGone(); // Node no garantiza un 'close' tras un lanzamiento fallido.
        settle(isolationUnavailable(errorCode(error)));
      });
      child.on('close', (exitCode, signal) => {
        markGone();
        finish(exitCode, signal, true);
      });
      child.stdout?.on('data', (chunk: Buffer) => {
        size += chunk.length;
        chunks.push(chunk);
        if (size > maxOutputBytes) stop('output_limit');
      });
      child.stdout?.on('error', () => stop('output_error'));
      // Si el hijo muere sin leerlo todo, la escritura falla; la causa la da su código de salida.
      child.stdin?.on('error', () => undefined);
      const header = Buffer.alloc(12);
      header.writeUInt32BE(timeoutMs + SELF_KILL_MARGIN_MS, 0);
      header.writeUInt32BE(input.request.length, 4);
      header.writeUInt32BE(input.document.length, 8);
      child.stdin?.write(header);
      child.stdin?.write(input.request);
      // Sin `end()`: que stdin se cierre es la señal de que este proceso ha desaparecido.
      child.stdin?.write(input.document);
    });
    return { outcome, gone };
  }

  private interpret({ exitCode, signal, stop, terminated, stdout }: ProcessEnd): Outcome {
    const { timeoutMs, maxOutputBytes, maxHeapMb } = this.limits;
    if (stop === 'timeout') {
      return reject('document_evaluation_timeout', `La evaluación superó ${timeoutMs} ms y se terminó.`, { timeoutMs, terminated });
    }
    if (stop === 'output_limit') {
      return reject('document_evaluation_output_invalid', `La respuesta de la evaluación supera ${maxOutputBytes} bytes.`, {
        cause: 'too_large', maxOutputBytes, terminated,
      });
    }
    if (stop === 'output_error') return invalidOutput('unreadable');
    if (stop === 'closed') return evaluationClosed();
    if (exitCode === EXIT_EVALUATOR_UNAVAILABLE) return isolationUnavailable('evaluator_missing');
    if (exitCode !== 0) { // también `null`: lo terminó una señal
      const details = { cause: exitCode === EXIT_OUT_OF_MEMORY ? 'memory' : 'exit', maxHeapMb, exitCode: exitCode ?? -1, signal: signal ?? '' };
      return reject('document_evaluation_crashed', 'El proceso de evaluación agotó su memoria o terminó de forma anómala.', details);
    }
    if (stdout.length < OUTPUT_HEADER_BYTES) return invalidOutput('truncated');
    const verdictsStart = OUTPUT_HEADER_BYTES + stdout.readUInt32BE(0);
    if (stdout.length !== verdictsStart + stdout.readUInt32BE(4)) {
      return invalidOutput(stdout.length < verdictsStart + stdout.readUInt32BE(4) ? 'truncated' : 'malformed');
    }
    return succeed({ evidence: stdout.subarray(OUTPUT_HEADER_BYTES, verdictsStart), verdicts: stdout.subarray(verdictsStart) });
  }
}

export function invalidOutput(cause: 'truncated' | 'malformed' | 'unreadable'): PortResult<never, IsolationFailureCode> {
  return reject('document_evaluation_output_invalid', 'La respuesta del proceso de evaluación no es válida.', { cause });
}

function evaluationClosed(): PortResult<never, IsolationFailureCode> {
  return reject('document_evaluation_closed', 'La validación de documentos está cerrada.');
}

function isolationUnavailable(cause: string): PortResult<never, IsolationFailureCode> {
  return reject('document_isolation_unavailable', 'No se puede aislar la evaluación del documento; no se evalúa.', { cause });
}

/**
 * La entrada compilada queda junto al módulo empaquetado (`dist/`). Un empaquetado de terceros que no la
 * incluya no la encuentra, y la evaluación falla cerrada.
 */
function defaultChildEntry(): string {
  // La misma extensión que este módulo: `.js` compilado, `.ts` desde las fuentes.
  return fileURLToPath(new URL(`./document-evaluation-child${path.extname(import.meta.url)}`, import.meta.url));
}

/**
 * Nada del entorno del host llega al hijo (tampoco `NODE_OPTIONS`). En Windows, libuv añade por su cuenta las
 * variables básicas que falten: las del sistema hacen falta; declarar vacías las del perfil impide que las añada.
 */
function minimalEnvironment(): NodeJS.ProcessEnv {
  const blank = ['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'PATH', 'TEMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE'];
  return Object.fromEntries(blank.map((name) => [name, '']));
}
