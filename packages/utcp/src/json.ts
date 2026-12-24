import { createHash } from 'node:crypto';

import { UtcpError, type UtcpErrorCode } from './errors.js';

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
export type JsonObject = { readonly [key: string]: JsonValue };

const MAX_DEPTH = 64;

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/**
 * Serialización canónica: claves ordenadas por unidad de código, sin espacios.
 * Rechaza todo lo que JSON perdería en silencio (undefined, NaN, Date, funciones, ciclos).
 */
export function canonicalJson(value: unknown): string {
  return serialize(value, '#', 0);
}

function serialize(value: unknown, location: string, depth: number): string {
  if (depth > MAX_DEPTH) {
    throw new UtcpError('canonical_unsupported_value', `Profundidad máxima (${MAX_DEPTH}) superada`, location);
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) {
    // Array.from materializa los huecos como undefined, que se rechaza.
    return `[${Array.from(value as unknown[], (item, i) => serialize(item, `${location}/${i}`, depth + 1)).join(',')}]`;
  }
  if (isRecord(value)) {
    const parts = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${serialize(value[key], `${location}/${key}`, depth + 1)}`);
    return `{${parts.join(',')}}`;
  }
  throw new UtcpError('canonical_unsupported_value', `Valor no representable en JSON (${typeof value})`, location);
}

/** Copia profunda desacoplada de la entrada (y validada como JSON puro). */
export function cloneJson(value: unknown): JsonValue {
  return JSON.parse(canonicalJson(value)) as JsonValue;
}

export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Rechaza claves no contempladas: ningún campo de la entrada se ignora en silencio. */
export function assertKnownKeys(
  value: Record<string, unknown>,
  known: readonly string[],
  code: UtcpErrorCode,
  location: string,
): void {
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) throw new UtcpError(code, `Campo no soportado: ${key}`, `${location}/${key}`);
  }
}
