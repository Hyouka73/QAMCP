import type { AssertionResult, DocumentEvidence } from '../../src/index.js';

/** Única aserción de la evidencia; falla si no hay exactamente una. */
export function only(evidence: DocumentEvidence): AssertionResult {
  if (evidence.assertions.length !== 1) throw new Error(`Se esperaba 1 aserción y hay ${evidence.assertions.length}`);
  return evidence.assertions[0];
}

export function outcome(evidence: DocumentEvidence): [string, string | null] {
  const { verdict, code } = only(evidence);
  return [verdict, code];
}
