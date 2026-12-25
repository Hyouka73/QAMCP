/**
 * Bloqueo de proyecto que `entrypoint.ts` mantiene durante un comando local.
 *
 * El bloqueo es exclusivo por host y el servidor de `@qap/mcp` toma el suyo en cada
 * herramienta: si el CLI lo retuviera durante la llamada, ambos chocarían con
 * `project_storage_busy`. `yieldProjectGate` lo cede solo mientras dura la llamada, de modo
 * que las fases locales previas y posteriores del comando siguen protegidas.
 */
import { setTimeout as sleep } from 'node:timers/promises';

import { CliError, ExitCode } from '../errors.js';

type Acquire = () => () => void;

/** Mismo plazo con el que `@qap/mcp` espera este bloqueo (el máximo que admite `acquireProjectOperation`). */
const RECOVERY_TIMEOUT_MS = 2000;
const RETRY_INTERVAL_MS = 50;

let acquire: Acquire | undefined;
let release: (() => void) | undefined;

/** `enter` toma el bloqueo, valida el estado del proyecto y devuelve cómo liberarlo. */
export function openProjectGate(enter: Acquire): void {
  release = enter();
  acquire = enter;
}

export function closeProjectGate(): void {
  const current = release;
  release = undefined;
  acquire = undefined;
  current?.();
}

const isBusy = (error: unknown): boolean =>
  error instanceof Error && (error as { code?: unknown }).code === 'project_storage_busy';

/** Algunos bloqueos llegan sin `isError`; el estado declarado manda. Es el criterio con el que `callProjectTool` lanza. */
export function isFailedResponse(result: unknown): boolean {
  const { isError, payload } = (result ?? {}) as { isError?: unknown; payload?: { status?: unknown } | null };
  return Boolean(isError) || payload?.status === 'blocked' || payload?.status === 'error';
}

/**
 * Qué pasó con la operación. `empty` es un resultado válido en el que la herramienta no guardó nada, y `read_only` marca las
 * consultas: `update` y `rollback` hacen una antes de escribir, y no se debe anunciar que terminaron.
 */
function describeOutcome(result: unknown): string {
  const payload = (result as {
    payload?: { status?: unknown; code?: unknown; read_only?: unknown; backup_path?: unknown } | null;
  } | null | undefined)?.payload;
  if (payload?.read_only === true) return 'solo se completó una consulta y no se modificó nada, pero';
  if (typeof payload?.backup_path === 'string') return `la operación se completó (respaldo en ${payload.backup_path}), pero`;
  if (payload?.status !== 'empty') return 'la operación se completó, pero';
  const code = typeof payload.code === 'string' ? ` (${payload.code})` : '';
  return `la herramienta no guardó ningún resultado${code} y, además,`;
}

/**
 * Cada intento repite `enter` completo: toma el bloqueo y valida el estado sin soltarlo, o no deja
 * nada tomado. Solo se reintenta la contención; un estado inválido del proyecto se propaga en el acto.
 */
async function recoverProjectGate(enter: Acquire, result: unknown): Promise<void> {
  const deadline = performance.now() + RECOVERY_TIMEOUT_MS;
  for (;;) {
    try {
      openProjectGate(enter);
      return;
    } catch (error) {
      if (!isBusy(error)) throw error;
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        throw new CliError(
          `project_gate_not_recovered: ${describeOutcome(result)} no se pudo recuperar el bloqueo del proyecto ` +
          `en ${RECOVERY_TIMEOUT_MS} ms porque otro proceso lo retiene. Repetir el comando es seguro.`,
          { exitCode: ExitCode.UNAVAILABLE, cause: error },
        );
      }
      await sleep(Math.min(RETRY_INTERVAL_MS, remaining));
    }
  }
}

/**
 * Sin compuerta abierta (uso programático) ejecuta `run` directamente.
 *
 * Si `run` falla, lanzando o con una respuesta fallida, el bloqueo no se recupera: el comando termina
 * con ese error y una espera agotada lo ocultaría tras un "se completó" falso.
 */
export async function yieldProjectGate<T>(run: () => Promise<T>): Promise<T> {
  const enter = acquire;
  if (!enter) return run();
  closeProjectGate();
  const result = await run();
  // Vuelve a validar el estado: otro proceso pudo restablecer el proyecto entretanto.
  if (!isFailedResponse(result)) await recoverProjectGate(enter, result);
  return result;
}
