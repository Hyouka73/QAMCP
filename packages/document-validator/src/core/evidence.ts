import { createHash } from 'node:crypto';

import { checkTime, hasExpired, tick } from './budget.js';
import { textKey } from './keys.js';
import type { DocumentCode } from './codes.js';
import { DocumentError, toDocumentError, type DocumentIssue } from './errors.js';
import type { DocumentLimits } from './limits.js';
import { aggregateVerdicts, countVerdicts, type DocumentVerdict, type JsonValue, type VerdictCounts } from './verdict.js';

export const ENGINE = Object.freeze({ name: '@qap/document-validator', version: '2.3.0' });

export type DocumentKind = 'pdf' | 'xlsx' | 'csv';

export interface AssertionResult {
  readonly id: string;
  readonly type: string;
  readonly verdict: DocumentVerdict;
  readonly expected: JsonValue;
  readonly actual: JsonValue;
  readonly location: JsonValue;
  readonly code: DocumentCode | null;
  readonly reason: string | null;
}

export interface DocumentEvidence {
  readonly schemaVersion: 1;
  readonly engine: { readonly name: string; readonly version: string };
  readonly document: {
    /** `null` solo si la solicitud no indicaba un tipo válido. */
    readonly kind: DocumentKind | null;
    readonly name: string | null;
    readonly sha256: string | null;
    readonly sizeBytes: number | null;
  };
  readonly verdict: DocumentVerdict;
  /** Causa del veredicto agregado cuando no es PASS (la primera aserción que lo determina). */
  readonly code: DocumentCode | null;
  readonly reason: string | null;
  readonly counts: VerdictCounts;
  /** Observaciones estructurales no fatales del documento (p. ej. filas CSV irregulares). */
  readonly issues: readonly DocumentIssue[];
  readonly assertions: readonly AssertionResult[];
  /** Solo presente si el llamador inyecta `now`. */
  readonly generatedAt?: string;
}

/** Resultado parcial que produce un evaluador; el arnés añade id y tipo. */
export interface Outcome {
  readonly verdict: DocumentVerdict;
  readonly expected: JsonValue;
  readonly actual: JsonValue;
  readonly location?: JsonValue;
  readonly code?: DocumentCode;
  readonly reason?: string;
}

export function pass(expected: JsonValue, actual: JsonValue, location: JsonValue = null): Outcome {
  return { verdict: 'PASS', expected, actual, location };
}

export function notPass(
  verdict: 'FAIL' | 'INDETERMINATE' | 'ERROR',
  code: DocumentCode,
  reason: string,
  expected: JsonValue,
  actual: JsonValue,
  location: JsonValue = null,
): Outcome {
  return { verdict, code, reason, expected, actual, location };
}

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function describe(definition: unknown, index: number): { id: string; type: string } {
  const source: { id?: unknown; type?: unknown } = typeof definition === 'object' && definition !== null ? definition : {};
  return {
    id: typeof source.id === 'string' && source.id !== '' ? source.id : `assertion-${index + 1}`,
    type: typeof source.type === 'string' && source.type !== '' ? source.type : 'unknown',
  };
}

function toResult(id: string, type: string, outcome: Outcome): AssertionResult {
  return {
    id,
    type,
    verdict: outcome.verdict,
    expected: outcome.expected,
    actual: outcome.actual,
    location: outcome.location ?? null,
    code: outcome.code ?? null,
    reason: outcome.reason ?? null,
  };
}

function errorOutcome(error: DocumentError): Outcome {
  return notPass(error.severity === 'error' ? 'ERROR' : 'INDETERMINATE', error.code, error.message, null, null);
}

/**
 * Evalúa cada definición aislando sus fallos: un error en una no afecta a las demás. La excepción es el plazo
 * de la llamada: si vence, se propaga y no queda en pie ningún resultado.
 */
export function runAssertions(
  definitions: unknown,
  limits: DocumentLimits,
  evaluate: (definition: unknown, type: string) => Outcome,
): AssertionResult[] {
  if (!Array.isArray(definitions)) throw new DocumentError('ASSERTION_INVALID', 'assertions debe ser una lista');
  if (definitions.length > limits.maxAssertions) {
    throw new DocumentError('LIMIT_ASSERTIONS', `Se recibieron ${definitions.length} aserciones; el límite es ${limits.maxAssertions}`);
  }
  const seen = new Set<string>();
  return Array.from(definitions as unknown[], (definition, index) => {
    checkTime();
    let label = { id: `assertion-${index + 1}`, type: 'unknown' };
    try {
      label = describe(definition, index);
      if (seen.has(label.id)) {
        throw new DocumentError('ASSERTION_DUPLICATE_ID', `El id de aserción "${label.id}" está repetido`);
      }
      seen.add(label.id);
      return toResult(label.id, label.type, evaluate(definition, label.type));
    } catch (error) {
      if (hasExpired()) throw error;
      return toResult(label.id, label.type, errorOutcome(toDocumentError(error)));
    }
  });
}

/** Longitud máxima de cada texto que se copia en la evidencia. */
const MAX_VALUE_LENGTH = 2_048;
const MAX_LIST_ITEMS = 1_000;
/** Caracteres de valores (esperado, actual y ubicación) en toda la evidencia. */
const MAX_VALUES_LENGTH = 8 * 1024 * 1024;
const MAX_VALUE_DEPTH = 32;

/**
 * Acota lo que un documento puede introducir en la evidencia. Un valor recortado lo dice y lleva el
 * SHA-256 (UTF-8) del original: sigue siendo comparable sin copiarlo.
 */
class EvidenceBounds {
  private remaining = MAX_VALUES_LENGTH;
  private readonly shortened = new Map<string, string>();

  text(value: string): string;
  text(value: string | null): string | null;
  text(value: string | null): string | null {
    if (value === null || value.length <= MAX_VALUE_LENGTH) return value;
    const key = textKey(value);
    let short = this.shortened.get(key);
    if (short === undefined) {
      tick(value.length >> 4); // el SHA-256 no se puede interrumpir, pero cada texto se resume una sola vez
      const head = value.slice(0, MAX_VALUE_LENGTH).replace(/[\ud800-\udbff]$/, '');
      short = `${head}… [truncado: ${value.length} caracteres, sha256 ${sha256Hex(value)}]`;
      this.shortened.set(key, short);
    }
    return short;
  }

  private value(value: JsonValue, depth: number): JsonValue {
    if (depth > MAX_VALUE_DEPTH || this.remaining <= 0) return '[omitido: la evidencia alcanzó su tamaño máximo]';
    tick();
    this.remaining -= 8;
    if (typeof value === 'string') {
      const text = this.text(value);
      this.remaining -= text.length;
      return text;
    }
    if (typeof value !== 'object' || value === null) return value;
    if (isList(value)) {
      const items = value.slice(0, MAX_LIST_ITEMS).map((item) => this.value(item, depth + 1));
      return value.length > MAX_LIST_ITEMS ? [...items, `[truncado: ${value.length} elementos]`] : items;
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        this.remaining -= key.length;
        return [this.text(key), this.value(item, depth + 1)];
      }),
    );
  }

  /** El veredicto, el código y el motivo se conservan siempre; solo se recorta el detalle. */
  result(result: AssertionResult): AssertionResult {
    return {
      ...result,
      id: this.text(result.id),
      type: this.text(result.type),
      reason: this.text(result.reason),
      expected: this.value(result.expected, 0),
      actual: this.value(result.actual, 0),
      location: this.value(result.location, 0),
    };
  }
}

function isList(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

export interface EvidenceInput {
  readonly kind: DocumentKind | null;
  readonly name: string | null;
  readonly bytes: Uint8Array | null;
  readonly results: readonly AssertionResult[];
  readonly issues?: readonly DocumentIssue[];
  /** Fallo que impidió evaluar el documento completo. */
  readonly fatal?: DocumentIssue;
  readonly generatedAt?: string;
}

export function buildEvidence(input: EvidenceInput): DocumentEvidence {
  const verdicts = input.results.map((result) => result.verdict);
  // Un documento ilegible es ERROR aunque no hubiera aserciones que marcar.
  const verdict = input.fatal !== undefined ? 'ERROR' : aggregateVerdicts(verdicts);
  const decisive = input.results.find((result) => result.verdict === verdict);
  let code = decisive?.code ?? null;
  let reason = decisive?.reason ?? null;
  if (input.fatal !== undefined) {
    ({ code, reason } = input.fatal);
  } else if (verdicts.length === 0) {
    code = 'NO_ASSERTIONS';
    reason = 'No se definió ninguna aserción: no hay nada que acreditar';
  }
  const bounded = new EvidenceBounds();
  return {
    schemaVersion: 1,
    engine: { name: ENGINE.name, version: ENGINE.version },
    document: {
      kind: input.kind,
      name: bounded.text(input.name),
      sha256: input.bytes === null ? null : sha256Hex(input.bytes),
      sizeBytes: input.bytes?.byteLength ?? null,
    },
    verdict,
    code,
    reason: bounded.text(reason),
    counts: countVerdicts(verdicts),
    issues: (input.issues ?? []).map((issue) => ({ ...issue, reason: bounded.text(issue.reason) })),
    assertions: input.results.map((result) => bounded.result(result)),
    ...(input.generatedAt === undefined ? {} : { generatedAt: input.generatedAt }),
  };
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => [key, sortKeys(item)]),
  );
}

/**
 * JSON canónico (claves ordenadas): misma entrada, mismos bytes. No lanza: la evidencia de esta
 * librería ya está acotada, y una ajena que no quepa se sustituye por un ERROR que lo declara.
 */
export function serializeEvidence(evidence: DocumentEvidence): string {
  try {
    return `${JSON.stringify(sortKeys(evidence), null, 2)}\n`;
  } catch {
    const reason = 'La evidencia no se puede serializar: es demasiado grande o no es JSON';
    return `${JSON.stringify(sortKeys(buildEvidence({
      kind: null, name: null, bytes: null, results: [], fatal: { code: 'LIMIT_EVIDENCE_SIZE', severity: 'error', reason },
    })), null, 2)}\n`;
  }
}
