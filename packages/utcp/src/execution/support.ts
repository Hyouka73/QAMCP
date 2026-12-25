import { isRecord, sha256Hex } from '../json.js';
import { exactInteger, findUnsafeIntegers, parseJson, type ParsedJson } from '../parsed-json.js';
import { redactText, type SecretValues } from '../redaction.js';
import { validateAgainstSchema, type SchemaViolation } from '../schema-validator.js';

import type { ContractViolationCode, CapturedText, ExecutionOutput } from './result.js';

/** Reloj inyectable. `schedule` devuelve la función de cancelación. */
export interface UtcpClock {
  /** Milisegundos desde la época Unix. */
  now(): number;
  /** Milisegundos monotónicos, para duraciones. */
  monotonic(): number;
  schedule(callback: () => void, ms: number): () => void;
}

export const systemClock: UtcpClock = {
  now: () => Date.now(),
  monotonic: () => performance.now(),
  schedule: (callback, ms) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

/** Precisión de la duración cuando se retiene la respuesta: con más, delataría el tamaño del cuerpo. */
const WITHHELD_DURATION_STEP_MS = 100;

export function withheldDuration(ms: number): number {
  return Math.ceil(Math.max(0, ms) / WITHHELD_DURATION_STEP_MS) * WITHHELD_DURATION_STEP_MS;
}

/** Rechazo previo al despacho; los ejecutores lo convierten en `contract_violation`. */
export class InvocationRejected extends Error {
  constructor(public readonly code: ContractViolationCode, message: string, public readonly argument: string | null = null) {
    super(message);
  }
}

export function scalarText(name: string, value: unknown): string {
  if (typeof value === 'string' || typeof value === 'boolean') return String(value);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  throw new InvocationRejected('argument_not_serializable', `El argumento ${name} debe ser escalar`, name);
}

export interface CaptureOptions {
  /** Null para no citar el texto. */
  readonly excerptChars: number | null;
  readonly secrets: SecretValues;
  /** False si los datos se cortaron: el último secreto puede haber quedado a medias. */
  readonly complete: boolean;
  readonly contentType: string | null;
}

export function capture(data: Buffer, { excerptChars, secrets, complete, contentType }: CaptureOptions): CapturedText {
  const about = { sha256: sha256Hex(data), bytes: data.length, contentType, complete };
  if (excerptChars === null) return { ...about, excerpt: null, excerptTruncated: false };
  // Un texto en UTF-16 o binario no se puede analizar: la redacción no encontraría nada y lo mostraría.
  if (data.includes(0)) return { ...about, excerpt: '[BINARY]', excerptTruncated: false };
  // Basta analizar el principio, con margen de sobra para lo que la redacción acorte.
  const head = data.subarray(0, excerptChars * 4 + 65_536);
  const cut = !complete || head.length < data.length;
  const text = head.toString('utf8');
  const redacted = redactText(cut ? text.replace(/\ufffd$/, '') : text, secrets, cut);
  return { ...about, excerpt: redacted.slice(0, excerptChars), excerptTruncated: redacted.length > excerptChars || head.length < data.length };
}

/** `parsed` conserva la escritura exacta de los números para validarlos sin la pérdida de `number`. */
export interface ParsedOutput {
  readonly output: ExecutionOutput;
  readonly parsed: ParsedJson | null;
}

export function parseOutput(data: Buffer): ParsedOutput {
  const text = data.toString('utf8');
  const parsed = parseJson(text);
  if (parsed === null) return { output: { text }, parsed };
  const unsafeIntegers = findUnsafeIntegers(parsed).filter((item) => exactInteger(item.text) !== null);
  return { output: { text, json: parsed.value, ...(unsafeIntegers.length > 0 ? { unsafeIntegers } : {}) }, parsed };
}

/** Palabras clave que solo tienen sentido sobre objetos, listas o números. */
const NON_TEXT_KEYWORDS = [
  'properties', 'required', 'additionalProperties', 'items', 'minItems', 'maxItems',
  'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
];
const NUMBER_FORMATS = ['int32', 'int64', 'float', 'double'];

/**
 * Elige un único valor y lo valida una sola vez. Contrastar también el texto tras un incumplimiento
 * daba por buena casi cualquier respuesta: a una cadena no se le aplican `required` ni `minimum`.
 *
 * `contentType` es null si el transporte no lo declara; entonces es JSON todo lo que se pueda
 * interpretar como tal, salvo que el esquema sea de tipo cadena (`123` es un texto válido).
 */
export function checkOutput(
  schema: unknown, { output, parsed }: ParsedOutput, contentType: string | null, secrets: SecretValues,
): SchemaViolation[] {
  if (!isRecord(schema)) return [];
  const mediaType = contentType?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  const declaredJson = /^(?:application|text)\/(?:[^\s/]+\+)?json$/.test(mediaType);
  const { type } = schema;
  const textOnly = type === 'string' || (Array.isArray(type) && type.every((item) => item === 'string'));

  if (parsed !== null && (declaredJson || !textOnly || (typeof parsed.value === 'string' && mediaType !== 'text/plain'))) {
    return redactViolations(validateAgainstSchema(schema, parsed.value, { source: parsed, hideUndeclaredNames: true }), secrets);
  }
  if (declaredJson) return [{ path: '#', keyword: 'type', message: 'La salida se declara JSON y no se puede interpretar como tal' }];
  if (!textOnly && !admitsText(schema)) return [{ path: '#', keyword: 'type', message: 'La salida no es JSON y el esquema no describe un texto' }];
  return validateAgainstSchema(schema, output.text);
}

function admitsText(schema: Record<string, unknown>): boolean {
  if (schema.type !== undefined) return Array.isArray(schema.type) && schema.type.includes('string');
  return !NON_TEXT_KEYWORDS.some((keyword) => Object.hasOwn(schema, keyword)) && !NUMBER_FORMATS.includes(String(schema.format));
}

/** Las rutas citan nombres de campo del contrato, que pueden coincidir con un valor sensible. */
function redactViolations(violations: readonly SchemaViolation[], secrets: SecretValues): SchemaViolation[] {
  return violations.map(({ path, keyword, message }) => ({ path: secrets.scrub(path), keyword, message: secrets.scrub(message) }));
}
