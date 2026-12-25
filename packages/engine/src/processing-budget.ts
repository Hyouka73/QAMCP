/**
 * Presupuesto del procesamiento posterior al análisis: lo que QAP hace con los datos de un proyecto después de leerlos.
 *
 * El código que acota es síncrono, así que el corte es cooperativo: cada bucle declara el trabajo ANTES de hacerlo y el
 * presupuesto lanza `ProcessingLimitError` si no cabe o si venció el plazo. Entre dos comprobaciones solo puede haber
 * trabajo lineal sobre un texto ya leído. Limita el tiempo y el volumen, no la memoria del proceso.
 */

export interface ProcessingLimits {
  /** Plazo en milisegundos, contado desde que se crea el presupuesto. */
  timeout_ms?: number;
  /** Elementos recorridos o generados: reglas, casos, nodos, aristas, entradas de carpeta, líneas de un informe. */
  items?: number;
  /** Caracteres de los textos generados. */
  characters?: number;
  /** Niveles de anidamiento de un dato que se recorre recursivamente. */
  depth?: number;
}

export const DEFAULT_PROCESSING_LIMITS: Readonly<Required<ProcessingLimits>> = Object.freeze({
  timeout_ms: 10_000, items: 250_000, characters: 128 * 1024 * 1024, depth: 200,
});

/** Ninguna configuración puede superarlos. */
export const MAX_PROCESSING_LIMITS: Readonly<Required<ProcessingLimits>> = Object.freeze({
  timeout_ms: 60_000, items: 1_000_000, characters: 256 * 1024 * 1024, depth: 1_000,
});

export type ProcessingLimitErrorCode = 'INVALID_LIMITS' | 'TIME_EXCEEDED' | 'VOLUME_EXCEEDED' | 'DEPTH_EXCEEDED';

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

/** Se consume: una operación con varias etapas pasa el mismo a todas. */
export class ProcessingBudget {
  readonly limits: Readonly<Required<ProcessingLimits>>;
  private readonly deadline: number;
  private items = 0;
  private characters = 0;

  /** `clock` da milisegundos y no debe retroceder. Las pruebas pasan uno propio para no depender de la máquina. */
  constructor(limits: ProcessingLimits = {}, private readonly clock: () => number = () => performance.now()) {
    this.limits = Object.freeze(resolveLimits(limits));
    this.deadline = this.clock() + this.limits.timeout_ms;
  }

  checkTime(stage: string): void {
    // Negado para que un reloj roto (NaN) corte en vez de quitar el plazo.
    if (!(this.clock() <= this.deadline)) {
      const max = this.limits.timeout_ms;
      throw new ProcessingLimitError('TIME_EXCEEDED', `Se agotaron los ${max} ms de procesamiento (${stage}).`, { limit: 'timeout_ms', max });
    }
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
