/**
 * Presupuesto global de una llamada pública: plazo y memoria. Es ambiental (no un parámetro) porque la API
 * es síncrona: así cualquier bucle de cualquier módulo puede cobrar, y ninguna ruta queda fuera por no
 * haber recibido el presupuesto.
 *
 * - `tick`: todo bucle cuyo número de vueltas dependa del documento.
 * - `hold`/`release`: todo lo que se retiene en proporción al documento.
 *
 * El plazo es cooperativo: no interrumpe una llamada nativa. Las que reciben texto del documento lo hacen
 * por tramos (`text.ts`) o con la entrada acotada antes por un límite.
 */

import { DocumentError } from './errors.js';
import type { DocumentLimits } from './limits.js';

/** Unidades de trabajo entre dos lecturas del reloj. Una unidad cuesta entre 1 ns y 1 µs. */
const UNITS_PER_CHECK = 1 << 14;
/**
 * Lo que cuesta cada llamada a `tick`, además de sus unidades: el reloj se lee al menos cada 32 llamadas. Así
 * el plazo no depende de que las unidades cobradas reflejen el coste real de una vuelta.
 */
const UNITS_PER_CALL = 1 << 9;

interface Meter {
  readonly deadline: number;
  readonly maxEvaluationMs: number;
  readonly maxMemoryBytes: number;
  memory: number;
  expired: boolean;
}

let active: Meter | null = null;
let credit = UNITS_PER_CHECK;

const cleanups: (() => void)[] = [];

/** Registra la limpieza de una memoria auxiliar que no debe sobrevivir a la llamada. */
export function onCallEnd(cleanup: () => void): void {
  cleanups.push(cleanup);
}

/** Cobra `units` de trabajo y, cada pocas llamadas, comprueba el plazo. */
export function tick(units = 1): void {
  credit -= units + UNITS_PER_CALL;
  // En negativo para que un NaN también lleve a comprobar el reloj.
  if (!(credit > 0)) checkTime();
}

/** Comprueba el plazo ahora. Una vez vencido, toda comprobación posterior vuelve a fallar. */
export function checkTime(): void {
  credit = UNITS_PER_CHECK;
  if (active === null || active.maxEvaluationMs === 0) return;
  active.expired ||= performance.now() > active.deadline;
  if (active.expired) {
    throw new DocumentError('LIMIT_EVALUATION_TIME', `La evaluación superó el plazo de ${active.maxEvaluationMs} ms para toda la llamada: no se concluye nada`);
  }
}

/** Da el plazo por vencido: una operación con tope propio agotó el tiempo que quedaba. */
export function expire(): void {
  if (active !== null) active.expired = true;
  checkTime();
}

/** El plazo venció: ningún resultado de esta llamada se puede dar por bueno. */
export function hasExpired(): boolean {
  return active?.expired === true;
}

/** Milisegundos que quedan (`Infinity` sin plazo), para las esperas que sí aceptan un tope propio. */
export function remainingMs(): number {
  return active === null || active.maxEvaluationMs === 0 ? Infinity : active.deadline - performance.now();
}

/** Cobra memoria estimada ANTES de retenerla. La estimación solo depende del documento. */
export function hold(bytes: number): void {
  if (active === null) return;
  if (active.memory + bytes > active.maxMemoryBytes) {
    throw new DocumentError('LIMIT_MEMORY', `El documento necesita retener más de ${active.maxMemoryBytes} bytes de memoria estimada`);
  }
  active.memory += bytes;
}

/** Memoria estimada retenida ahora mismo. */
export function heldBytes(): number {
  return active?.memory ?? 0;
}

export function release(bytes: number): void {
  if (active !== null) active.memory = Math.max(0, active.memory - bytes);
}

/** Memoria que solo se necesita mientras dura `task`. */
export function borrow<T>(bytes: number, task: () => T): T {
  hold(bytes);
  try {
    return task();
  } finally {
    release(bytes);
  }
}

/** Ejecuta una llamada pública completa bajo un presupuesto nuevo. */
export function withBudget<T>(limits: DocumentLimits, task: () => T): T {
  const outer = { active, credit };
  const { maxEvaluationMs, maxMemoryBytes } = limits;
  active = { deadline: performance.now() + maxEvaluationMs, maxEvaluationMs, maxMemoryBytes, memory: 0, expired: false };
  credit = UNITS_PER_CHECK;
  try {
    const result = task();
    checkTime();
    return result;
  } finally {
    for (const cleanup of cleanups) cleanup();
    ({ active, credit } = outer);
  }
}

/** Coste estimado de lo que se retiene (medido en V8 de 64 bits, redondeado hacia arriba). */
export const COST = Object.freeze({
  failure: 1_024, // un Error con su traza
  issue: 256,
  entry: 48, // entrada de Map o Set
});

/** Huella de un texto retenido, suponiendo dos bytes por carácter. */
export function textCost(length: number): number {
  return 32 + 2 * length;
}
