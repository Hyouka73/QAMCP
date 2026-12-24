import { COST, hold, tick } from './budget.js';
import { DocumentError } from './errors.js';

export interface DocumentLimits {
  /**
   * Plazo, en milisegundos, de una llamada pública completa: lectura, todas las aserciones y evidencia. Al
   * vencer, toda la llamada es ERROR. `0` lo desactiva.
   */
  readonly maxEvaluationMs: number;
  /** Memoria estimada que puede retener una llamada. La estimación depende solo del documento, no de la máquina. */
  readonly maxMemoryBytes: number;
  /** Tamaño máximo del archivo de entrada. */
  readonly maxFileBytes: number;
  /** Tamaño descomprimido máximo por stream PDF o entrada ZIP. */
  readonly maxEntryBytes: number;
  /** Tamaño descomprimido acumulado máximo por documento. En PDF, cada reutilización de un stream vuelve a contar. */
  readonly maxTotalBytes: number;
  /** Tamaño decodificado máximo de un stream PDF, y del contenido de una página (suma de sus /Contents). */
  readonly maxPdfStreamBytes: number;
  /** Bytes o caracteres de una sola cadena: operando PDF, celda, cadena compartida o campo CSV. */
  readonly maxStringLength: number;
  /** Marcas combinantes seguidas. Normalizar una secuencia cuesta el cuadrado de su longitud: subirlo quita esa protección. */
  readonly maxCombiningMarks: number;
  /** Elementos (de arrays y diccionarios) que puede materializar un operador de contenido PDF. */
  readonly maxOperandItems: number;
  /** Elementos que materializan, en total, la estructura, las fuentes y los CMaps de un PDF. */
  readonly maxParsedItems: number;
  /** Objetos PDF (entradas xref) o nodos del árbol de páginas visitados. */
  readonly maxObjects: number;
  readonly maxPages: number;
  /** Profundidad de anidamiento: árbol de páginas, objetos, formularios y XML. */
  readonly maxDepth: number;
  /** Operadores de contenido PDF por documento; cuentan también los elementos de TJ y lo reutilizado. */
  readonly maxContentOperators: number;
  /** Caracteres de texto extraídos por documento PDF. Los decodificados, aunque se descarten, no pueden pasar de cuatro veces este valor. */
  readonly maxTextLength: number;
  readonly maxZipEntries: number;
  /** Celdas (XLSX) o campos (CSV) por documento; acota también las cadenas compartidas. */
  readonly maxCells: number;
  readonly maxAssertions: number;
  readonly maxRegexPatternLength: number;
  /** Caracteres totales evaluados por una expresión regular. */
  readonly maxRegexInputLength: number;
  /** Tope de tiempo de cada evaluación de regex (defensa ReDoS). */
  readonly regexTimeoutMs: number;
  /** Hallazgos listados por aserción; el total siempre se reporta. */
  readonly maxReportedFindings: number;
}

export const DEFAULT_LIMITS: DocumentLimits = Object.freeze({
  maxEvaluationMs: 5_000,
  maxMemoryBytes: 256 * 1024 * 1024,
  maxFileBytes: 50 * 1024 * 1024,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
  maxPdfStreamBytes: 16 * 1024 * 1024,
  maxStringLength: 1024 * 1024,
  maxCombiningMarks: 30, // el de Stream-Safe Text Format (UAX #15)
  maxOperandItems: 100_000,
  maxParsedItems: 4_000_000,
  maxObjects: 500_000,
  maxPages: 5_000,
  maxDepth: 64,
  maxContentOperators: 2_000_000,
  maxTextLength: 10_000_000,
  maxZipEntries: 10_000,
  maxCells: 1_000_000,
  maxAssertions: 1_000,
  maxRegexPatternLength: 1_000,
  maxRegexInputLength: 5_000_000,
  regexTimeoutMs: 1_000,
  maxReportedFindings: 100,
});

/** Límites que admiten `0` para desactivarlos. */
const OPTIONAL_LIMITS: readonly string[] = ['maxEvaluationMs'];

export function resolveLimits(overrides: Partial<DocumentLimits> | undefined): DocumentLimits {
  const merged: Record<keyof DocumentLimits, number> = { ...DEFAULT_LIMITS };
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (!Object.hasOwn(DEFAULT_LIMITS, key)) throw new DocumentError('OPTIONS_INVALID', `Límite desconocido: ${key}`);
    if (value === undefined) continue;
    const minimum = OPTIONAL_LIMITS.includes(key) ? 0 : 1;
    if (!Number.isSafeInteger(value) || value < minimum) {
      throw new DocumentError('OPTIONS_INVALID', `El límite ${key} debe ser un entero ${minimum === 0 ? 'positivo, o 0 para desactivarlo' : 'positivo'}`);
    }
    merged[key as keyof DocumentLimits] = value;
  }
  return merged;
}

/** Expansión máxima teórica de Deflate. */
const MAX_DEFLATE_RATIO = 1032;

/** Presupuesto de descompresión compartido por todo el documento. */
export class DecompressionBudget {
  private used = 0;

  constructor(
    private readonly limits: DocumentLimits,
    private readonly maxEntryBytes = limits.maxEntryBytes,
  ) {}

  /** Máximo que puede producir la siguiente entrada. Lanza si ya no queda presupuesto. */
  allowance(): number {
    const remaining = this.limits.maxTotalBytes - this.used;
    if (remaining <= 0) throw this.exceeded();
    return Math.min(this.maxEntryBytes, remaining);
  }

  consume(bytes: number): void {
    tick(bytes >> 6);
    if (bytes > this.allowance()) throw this.exceeded();
    this.used += bytes;
  }

  get consumed(): number {
    return this.used;
  }

  /** Cobra de nuevo un trabajo ya hecho que se reutiliza, sin el tope por entrada. */
  repeat(bytes: number): void {
    if (this.used + bytes > this.limits.maxTotalBytes) throw this.exceeded();
    this.used += bytes;
  }

  /** Cobra un intento fallido: sin esto, repetir entradas dañadas daría trabajo ilimitado gratis. */
  chargeFailure(inputBytes: number, ratio = MAX_DEFLATE_RATIO): void {
    hold(COST.failure);
    const worstCase = Math.min(inputBytes * ratio, this.maxEntryBytes);
    tick(worstCase >> 6);
    this.used = Math.min(this.used + worstCase, this.limits.maxTotalBytes);
  }

  /** Una vez excedido, el presupuesto queda agotado para el resto del documento. */
  exceeded(): DocumentError {
    this.used = this.limits.maxTotalBytes;
    return new DocumentError(
      'LIMIT_DECOMPRESSED_SIZE',
      `El contenido descomprimido excede el límite (${this.maxEntryBytes} bytes por entrada, ${this.limits.maxTotalBytes} en total)`,
    );
  }
}

/**
 * Presupuesto de lo que un analizador materializa en memoria. Se cobra MIENTRAS se lee: comprobar
 * después de construir el array o la cadena no evita agotar la memoria.
 */
export class ParseBudget {
  private items = 0;
  private bytes = 0;

  private constructor(
    private readonly maxItems: number,
    private readonly maxBytes: number,
    readonly maxStringLength: number,
    private readonly itemsCode: 'LIMIT_ITEMS' | 'LIMIT_OBJECTS',
    private readonly isRetained: boolean,
  ) {}

  /** Por operador de contenido: el intérprete lo reinicia al consumir los operandos. */
  static forOperands(limits: DocumentLimits): ParseBudget {
    return new ParseBudget(limits.maxOperandItems, limits.maxStringLength, limits.maxStringLength, 'LIMIT_ITEMS', false);
  }

  /** Acumulado de todo el documento: lo leído puede quedar retenido hasta el final. */
  static forStructure(limits: DocumentLimits): ParseBudget {
    return new ParseBudget(limits.maxParsedItems, limits.maxTotalBytes, limits.maxStringLength, 'LIMIT_OBJECTS', true);
  }

  /** Memoria de un objeto recién leído. Los operandos se descartan al ejecutar su operador: no se cobran. */
  retain(bytes: number): void {
    if (this.isRetained) hold(bytes);
  }

  takeItems(count: number): void {
    this.items += count;
    if (this.items > this.maxItems) {
      throw new DocumentError(this.itemsCode, `El contenido PDF materializa más de ${this.maxItems} elementos`);
    }
  }

  /** Comprueba una cadena en curso sin cobrarla todavía. */
  checkString(length: number): void {
    if (length > this.maxStringLength || this.bytes + length > this.maxBytes) {
      throw new DocumentError('LIMIT_STRING_LENGTH', `Las cadenas de un operando u objeto PDF exceden el límite de ${this.maxStringLength} bytes`);
    }
  }

  takeString(length: number): void {
    this.checkString(length);
    this.bytes += length;
  }

  /** Libera el presupuesto por operador y devuelve los elementos que se habían materializado. */
  reset(): number {
    const { items } = this;
    this.items = 0;
    this.bytes = 0;
    return items;
  }
}
