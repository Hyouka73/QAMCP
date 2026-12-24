import { DocumentError } from './errors.js';
import type { DocumentLimits } from './limits.js';
import { assertRegex, type RegexSpec } from './regex.js';

function invalid(reason: string): DocumentError {
  return new DocumentError('ASSERTION_INVALID', reason);
}

/**
 * Lector validado de definiciones de aserción. Las definiciones pueden llegar como JSON no
 * confiable: una propiedad desconocida es error (una errata no debe relajar la aserción).
 */
export class Fields {
  private readonly source: Record<string, unknown>;

  constructor(value: unknown, allowed: readonly string[], private readonly path = '') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw invalid(`${path === '' ? 'La aserción' : path} debe ser un objeto`);
    }
    this.source = value as Record<string, unknown>;
    for (const key of Object.keys(this.source)) {
      if (!allowed.includes(key)) throw invalid(`Propiedad desconocida: ${path}${key}`);
    }
  }

  has(key: string): boolean {
    return this.source[key] !== undefined;
  }

  raw(key: string): unknown {
    return this.source[key];
  }

  fail(key: string, expectation: string): DocumentError {
    return invalid(`${this.path}${key} ${expectation}`);
  }

  string(key: string): string {
    const value = this.source[key];
    if (typeof value !== 'string' || value === '') throw this.fail(key, 'debe ser una cadena no vacía');
    return value;
  }

  optionalString(key: string): string | undefined {
    return this.has(key) ? this.string(key) : undefined;
  }

  boolean(key: string, fallback: boolean): boolean {
    const value = this.source[key];
    if (value === undefined) return fallback;
    if (typeof value !== 'boolean') throw this.fail(key, 'debe ser booleano');
    return value;
  }

  number(key: string): number {
    const value = this.source[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) throw this.fail(key, 'debe ser un número finito');
    return value;
  }

  optionalNumber(key: string): number | undefined {
    return this.has(key) ? this.number(key) : undefined;
  }

  optionalInteger(key: string, minimum: number): number | undefined {
    if (!this.has(key)) return undefined;
    const value = this.source[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
      throw this.fail(key, `debe ser un entero >= ${minimum}`);
    }
    return value;
  }

  oneOf<T extends string>(key: string, values: readonly T[], fallback?: T): T {
    const value = this.source[key];
    if (value === undefined && fallback !== undefined) return fallback;
    const found = values.find((candidate) => candidate === value);
    if (found === undefined) throw this.fail(key, `debe ser uno de: ${values.join(', ')}`);
    return found;
  }

  strings(key: string, minimum: number): string[] {
    const value = this.source[key];
    if (!Array.isArray(value) || value.length < minimum) {
      throw this.fail(key, `debe ser una lista de al menos ${minimum} cadenas`);
    }
    return value.map((item: unknown, index) => {
      if (typeof item !== 'string' || item === '') throw this.fail(`${key}[${index}]`, 'debe ser una cadena no vacía');
      return item;
    });
  }

  regex(limits: DocumentLimits): RegexSpec {
    const flags = this.source['flags'];
    if (flags !== undefined && typeof flags !== 'string') throw this.fail('flags', 'debe ser una cadena');
    const spec = { pattern: this.string('pattern'), flags: flags ?? '' };
    assertRegex(spec, limits);
    return spec;
  }

  /** Rango `equals` | `min`/`max`; exige al menos una cota y coherencia entre ellas. */
  bounds(equalsKey: string, minKey: string, maxKey: string): Bounds | undefined {
    const equals = this.optionalInteger(equalsKey, 0);
    const min = this.optionalInteger(minKey, 0);
    const max = this.optionalInteger(maxKey, 0);
    if (equals === undefined && min === undefined && max === undefined) return undefined;
    if (equals !== undefined && (min !== undefined || max !== undefined)) {
      throw this.fail(equalsKey, `no se combina con ${minKey}/${maxKey}`);
    }
    if (min !== undefined && max !== undefined && min > max) throw this.fail(minKey, `no puede ser mayor que ${maxKey}`);
    return equals === undefined
      ? { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) }
      : { equals };
  }
}

export interface Bounds {
  readonly equals?: number;
  readonly min?: number;
  readonly max?: number;
}

export function withinBounds(value: number, bounds: Bounds): boolean {
  if (bounds.equals !== undefined) return value === bounds.equals;
  return value >= (bounds.min ?? -Infinity) && value <= (bounds.max ?? Infinity);
}
