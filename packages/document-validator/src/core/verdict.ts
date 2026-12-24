import type { StepExecutionVerdict } from '@qap/shared';

import type { DocumentCode } from './codes.js';

export type DocumentVerdict = 'PASS' | 'FAIL' | 'INDETERMINATE' | 'ERROR';

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export interface VerdictCounts {
  readonly PASS: number;
  readonly FAIL: number;
  readonly INDETERMINATE: number;
  readonly ERROR: number;
}

export function countVerdicts(verdicts: readonly DocumentVerdict[]): VerdictCounts {
  const counts = { PASS: 0, FAIL: 0, INDETERMINATE: 0, ERROR: 0 };
  for (const verdict of verdicts) counts[verdict] += 1;
  return counts;
}

/** FAIL > ERROR > INDETERMINATE > PASS. Cero aserciones nunca es PASS. */
export function aggregateVerdicts(verdicts: readonly DocumentVerdict[]): DocumentVerdict {
  if (verdicts.length === 0) return 'INDETERMINATE';
  if (verdicts.includes('FAIL')) return 'FAIL';
  if (verdicts.includes('ERROR')) return 'ERROR';
  if (verdicts.includes('INDETERMINATE')) return 'INDETERMINATE';
  return 'PASS';
}

export interface VerdictSource {
  readonly verdict: DocumentVerdict;
  readonly code: DocumentCode | null;
  readonly reason: string | null;
}

export interface QapVerdictMapping {
  /**
   * Eje de paso (`ExecutionStepResultRecord.status`). Ese eje no tiene "indeterminado":
   * INDETERMINATE se proyecta a `not_run` (sin veredicto), nunca a PASS ni a FAIL.
   */
  readonly step: { readonly status: StepExecutionVerdict; readonly message?: string };
  /**
   * Eje epistémico (`verdict` + `indeterminacy_reason`). Un fallo técnico no dice nada del
   * requisito, así que ERROR también es `indeterminate`, con el prefijo `technical_error`.
   */
  readonly epistemic:
    | { readonly verdict: 'pass' | 'fail' }
    | { readonly verdict: 'indeterminate'; readonly indeterminacy_reason: string };
}

/** Proyecta un veredicto de documento a los contratos existentes de `@qap/shared`. */
export function toQapVerdicts(source: VerdictSource): QapVerdictMapping {
  const detail = `${source.code ?? 'SIN_CODIGO'}: ${source.reason ?? 'sin motivo registrado'}`;
  switch (source.verdict) {
    case 'PASS':
      return { step: { status: 'PASS' }, epistemic: { verdict: 'pass' } };
    case 'FAIL':
      return { step: { status: 'FAIL', message: detail }, epistemic: { verdict: 'fail' } };
    case 'ERROR':
      return {
        step: { status: 'technical_error', message: detail },
        epistemic: { verdict: 'indeterminate', indeterminacy_reason: `technical_error: ${detail}` },
      };
    case 'INDETERMINATE':
      return {
        step: { status: 'not_run', message: detail },
        epistemic: { verdict: 'indeterminate', indeterminacy_reason: detail },
      };
  }
}
