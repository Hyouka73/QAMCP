import type { DocumentEvidence, DocumentIssue, DocumentVerdict, QapVerdictMapping } from '@qap/document-validator';

import type { EvaluationOutput } from './document-isolation.js';

export interface CheckedEvidence {
  /** JSON canónico, byte a byte como lo emitió el validador. */
  readonly json: string;
  readonly evidence: DocumentEvidence;
  readonly verdict: QapVerdictMapping;
  /** Una por aserción, en el mismo orden. */
  readonly assertionVerdicts: readonly QapVerdictMapping[];
}

export interface ExpectedEvidence {
  readonly name: string;
  readonly sizeBytes: number;
  readonly assertions: number;
}

const STEP_STATUS: Readonly<Record<DocumentVerdict, string>> = {
  PASS: 'PASS', FAIL: 'FAIL', INDETERMINATE: 'not_run', ERROR: 'technical_error',
};
const EPISTEMIC: Readonly<Record<DocumentVerdict, string>> = {
  PASS: 'pass', FAIL: 'fail', INDETERMINATE: 'indeterminate', ERROR: 'indeterminate',
};

/**
 * Comprueba lo que devolvió el proceso hijo antes de confiar en ello: forma completa y coherencia interna
 * (recuentos, agregado, número de aserciones y documento). `null` si algo no cuadra.
 */
export function checkEvidence(output: EvaluationOutput, expected: ExpectedEvidence): CheckedEvidence | null {
  let json: string;
  let evidence: unknown;
  let verdicts: unknown;
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    json = decoder.decode(output.evidence);
    evidence = JSON.parse(json);
    verdicts = JSON.parse(decoder.decode(output.verdicts));
  } catch {
    return null;
  }
  if (!isEvidence(evidence) || !Array.isArray(verdicts) || !isCoherent(evidence, expected)) return null;
  const sources = [evidence, ...evidence.assertions];
  if (verdicts.length !== sources.length) return null;
  const mappings: QapVerdictMapping[] = [];
  for (const [index, source] of sources.entries()) {
    const mapping: unknown = verdicts[index];
    if (!isMappingOf(mapping, source.verdict)) return null;
    mappings.push(mapping);
  }
  const [verdict, ...assertionVerdicts] = mappings;
  return { json, evidence, verdict, assertionVerdicts };
}

function isCoherent({ verdict, counts, assertions, document }: DocumentEvidence, expected: ExpectedEvidence): boolean {
  const actual = { PASS: 0, FAIL: 0, INDETERMINATE: 0, ERROR: 0 };
  for (const assertion of assertions) actual[assertion.verdict] += 1;
  const aggregate = actual.FAIL > 0 ? 'FAIL'
    : actual.ERROR > 0 ? 'ERROR'
      : actual.INDETERMINATE > 0 || assertions.length === 0 ? 'INDETERMINATE' : 'PASS';
  const isSameDocument = document.sizeBytes === expected.sizeBytes
    && (document.name === expected.name || expected.name.length > 2_048); // el validador recorta los nombres más largos
  return isSameDocument
    && counts.PASS === actual.PASS && counts.FAIL === actual.FAIL
    && counts.INDETERMINATE === actual.INDETERMINATE && counts.ERROR === actual.ERROR
    // Un documento ilegible es ERROR sea cual sea el número de aserciones devueltas.
    && (verdict === 'ERROR' || (verdict === aggregate && assertions.length === expected.assertions));
}

function isEvidence(value: unknown): value is DocumentEvidence {
  return isRecord(value)
    && value.schemaVersion === 1
    && isRecord(value.engine) && typeof value.engine.name === 'string' && typeof value.engine.version === 'string'
    && isRecord(value.document) && isOneOf(value.document.kind, ['pdf', 'xlsx', 'csv', null])
    && typeof value.document.name === 'string'
    && typeof value.document.sha256 === 'string' && /^[0-9a-f]{64}$/.test(value.document.sha256)
    && isJudged(value)
    && isRecord(value.counts)
    && Array.isArray(value.issues) && value.issues.every(isIssue)
    && Array.isArray(value.assertions) && value.assertions.every(isAssertion);
}

function isAssertion(value: unknown): boolean {
  return isRecord(value) && typeof value.id === 'string' && typeof value.type === 'string' && isJudged(value)
    && ['expected', 'actual', 'location'].every((key) => Object.hasOwn(value, key));
}

/** Todo lo que no es PASS lleva causa; un PASS no la lleva. */
function isJudged(value: Record<string, unknown>): boolean {
  if (value.verdict === 'PASS') return value.code === null && value.reason === null;
  return isOneOf(value.verdict, ['FAIL', 'INDETERMINATE', 'ERROR']) && isCode(value.code) && typeof value.reason === 'string';
}

function isIssue(value: unknown): value is DocumentIssue {
  return isRecord(value) && isCode(value.code) && isOneOf(value.severity, ['error', 'indeterminate']) && typeof value.reason === 'string';
}

function isMappingOf(value: unknown, verdict: DocumentVerdict): value is QapVerdictMapping {
  if (!isRecord(value) || !isRecord(value.step) || !isRecord(value.epistemic)) return false;
  const { step, epistemic } = value;
  return step.status === STEP_STATUS[verdict] && epistemic.verdict === EPISTEMIC[verdict]
    && (verdict === 'PASS' ? step.message === undefined : typeof step.message === 'string')
    && (epistemic.verdict !== 'indeterminate' || typeof epistemic.indeterminacy_reason === 'string');
}

function isCode(value: unknown): boolean {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value);
}

function isOneOf(value: unknown, options: readonly (string | null)[]): boolean {
  return options.some((option) => option === value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null; // una lista no tiene los campos que se exigen después
}
