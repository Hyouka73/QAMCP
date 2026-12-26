/**
 * Presupuesto del procesamiento posterior al análisis: lo que QAP hace con los datos de un proyecto después de leerlos.
 *
 * El código que acota es síncrono, así que el corte es cooperativo: cada bucle declara el trabajo ANTES de hacerlo y el
 * presupuesto lanza `ProcessingLimitError` si no cabe o si venció el plazo. Entre dos comprobaciones solo puede haber
 * trabajo lineal sobre un texto ya leído. Limita el tiempo, el volumen y la memoria del proceso; la memoria se mide en
 * esas mismas comprobaciones, así que una sola asignación grande entre dos de ellas no se corta.
 */

import { getHeapStatistics } from 'node:v8';

export interface ProcessingLimits {
  /** Plazo en milisegundos, contado desde que se crea el presupuesto. */
  timeout_ms?: number;
  /** Elementos recorridos o generados: reglas, casos, nodos, aristas, entradas de carpeta, líneas de un informe. */
  items?: number;
  /** Caracteres de los textos generados. */
  characters?: number;
  /** Niveles de anidamiento de un dato que se recorre recursivamente. */
  depth?: number;
  /** Memoria en uso del proceso, en MB de 2^20 bytes. El tope efectivo no pasa de la mitad del heap que admite el motor. */
  memory_mb?: number;
}

export const DEFAULT_PROCESSING_LIMITS: Readonly<Required<ProcessingLimits>> = Object.freeze({
  timeout_ms: 10_000, items: 250_000, characters: 128 * 1024 * 1024, depth: 200, memory_mb: 1_024,
});

/** Ninguna configuración puede superarlos. */
export const MAX_PROCESSING_LIMITS: Readonly<Required<ProcessingLimits>> = Object.freeze({
  timeout_ms: 60_000, items: 1_000_000, characters: 256 * 1024 * 1024, depth: 1_000, memory_mb: 16_384,
});

export type ProcessingLimitErrorCode = 'INVALID_LIMITS' | 'TIME_EXCEEDED' | 'VOLUME_EXCEEDED' | 'DEPTH_EXCEEDED' | 'MEMORY_EXCEEDED';

export interface ProcessingLimitDetail {
  /** Límite que se superó o que no es válido. */
  limit?: keyof ProcessingLimits;
  /** Valor de ese límite. */
  max?: number;
  /** Archivos que quedaron escritos, completos, si el corte llegó durante una escritura. */
  completed?: number;
}

/** El mensaje es corto y nunca cita datos del proyecto: solo la etapa, que es un texto fijo del código, y el límite. */
export class ProcessingLimitError extends Error {
  readonly limit?: keyof ProcessingLimits;
  readonly max?: number;
  readonly completed?: number;

  constructor(public readonly code: ProcessingLimitErrorCode, message: string, detail: ProcessingLimitDetail = {}) {
    super(message);
    this.name = 'ProcessingLimitError';
    this.limit = detail.limit;
    this.max = detail.max;
    this.completed = detail.completed;
  }
}

const LIMIT_NAMES = Object.keys(DEFAULT_PROCESSING_LIMITS) as Array<keyof ProcessingLimits>;

/** Una configuración no válida se rechaza: ajustarla en silencio dejaría creer que rige otro tope. */
function resolveLimits(limits: ProcessingLimits): Required<ProcessingLimits> {
  if (typeof limits !== 'object' || limits === null || Object.keys(limits).some((name) => !LIMIT_NAMES.includes(name as keyof ProcessingLimits))) {
    throw new ProcessingLimitError('INVALID_LIMITS', `Los límites de procesamiento admitidos son: ${LIMIT_NAMES.join(', ')}.`);
  }
  const resolved = { ...DEFAULT_PROCESSING_LIMITS };
  for (const limit of LIMIT_NAMES) {
    const value: unknown = limits[limit];
    if (value === undefined) continue;
    const max = MAX_PROCESSING_LIMITS[limit];
    if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > max) {
      throw new ProcessingLimitError('INVALID_LIMITS', `El límite '${limit}' debe ser un entero entre 1 y ${max}.`, { limit, max });
    }
    resolved[limit] = value as number;
  }
  return resolved;
}

/** Memoria del proceso, en bytes. `limit` es el máximo que el motor dice admitir. */
export interface MemoryReading {
  used: number;
  limit: number;
}

export type MemoryProbe = () => MemoryReading;

const MB = 2 ** 20;
/** El motor aborta al llenarse el espacio viejo, que es menor que el límite que declara: de ese límite solo cuenta esta parte. */
const HEAP_SHARE = 0.5;
/** Leer la memoria cuesta varias veces lo que leer el reloj: entre dos lecturas pasa al menos este tiempo del reloj. */
const MEMORY_SAMPLE_MS = 1;

function heapMemory(): MemoryReading {
  const { used_heap_size: used, heap_size_limit: limit } = getHeapStatistics();
  return { used, limit };
}

/** Se consume: una operación con varias etapas pasa el mismo a todas. */
export class ProcessingBudget {
  readonly limits: Readonly<Required<ProcessingLimits>>;
  private readonly deadline: number;
  private items = 0;
  private characters = 0;
  private sampledAt = -Infinity;

  /**
   * `clock` da milisegundos y no debe retroceder; `memory` da la memoria del proceso. Las pruebas pasan los suyos para
   * no depender de la máquina.
   */
  constructor(
    limits: ProcessingLimits = {},
    private readonly clock: () => number = () => performance.now(),
    private readonly memory: MemoryProbe = heapMemory,
  ) {
    this.limits = Object.freeze(resolveLimits(limits));
    this.deadline = this.clock() + this.limits.timeout_ms;
  }

  checkTime(stage: string): void {
    const now = this.clock();
    // Negado para que un reloj roto (NaN) corte en vez de quitar el plazo.
    if (!(now <= this.deadline)) {
      const max = this.limits.timeout_ms;
      throw new ProcessingLimitError('TIME_EXCEEDED', `Se agotaron los ${max} ms de procesamiento (${stage}).`, { limit: 'timeout_ms', max });
    }
    if (now - this.sampledAt < MEMORY_SAMPLE_MS) return;
    this.sampledAt = now;
    this.measureMemory(stage);
  }

  /** Mide siempre, sin mirar el reloj: para los bucles que no comprueban el plazo. */
  checkMemory(stage: string): void {
    this.measureMemory(stage);
  }

  addItems(count: number, stage: string): void {
    this.items += count;
    this.checkVolume('items', this.items, stage);
  }

  addCharacters(count: number, stage: string): void {
    this.characters += count;
    this.checkVolume('characters', this.characters, stage);
  }

  checkDepth(depth: number, stage: string): void {
    const max = this.limits.depth;
    if (depth > max) {
      throw new ProcessingLimitError('DEPTH_EXCEEDED', `Hay más de ${max} niveles de anidamiento (${stage}).`, { limit: 'depth', max });
    }
  }

  private measureMemory(stage: string): void {
    const { used, limit } = this.memory();
    const max = limit > 0 ? Math.min(this.limits.memory_mb, Math.floor(limit * HEAP_SHARE / MB)) : this.limits.memory_mb;
    // Negado para que una sonda rota (NaN o una lectura negativa) corte en vez de quitar el tope.
    if (!(used >= 0 && used <= max * MB)) {
      throw new ProcessingLimitError('MEMORY_EXCEEDED', `Se superan los ${max} MB de memoria del proceso (${stage}).`, { limit: 'memory_mb', max });
    }
  }

  private checkVolume(limit: 'items' | 'characters', used: number, stage: string): void {
    const max = this.limits[limit];
    if (!(used <= max)) {
      throw new ProcessingLimitError('VOLUME_EXCEEDED', `Se superan los ${max} ${limit === 'items' ? 'elementos' : 'caracteres'} de procesamiento (${stage}).`, { limit, max });
    }
    this.checkTime(stage);
  }
}

/** Opciones de las funciones acotadas. Sin `budget`, cada llamada estrena uno con los límites por defecto. */
export interface ProcessingOptions {
  budget?: ProcessingBudget;
}
