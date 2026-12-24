import type { DocumentCode } from './codes.js';

/** `error`: fallo técnico. `indeterminate`: el contenido es legible pero no decidible. */
export type IssueSeverity = 'error' | 'indeterminate';

export interface DocumentIssue {
  readonly code: DocumentCode;
  readonly severity: IssueSeverity;
  readonly reason: string;
}

/** Error interno tipado. Nunca cruza la API pública: se convierte en veredicto o en `{ ok: false }`. */
export class DocumentError extends Error {
  readonly code: DocumentCode;
  readonly severity: IssueSeverity;

  constructor(code: DocumentCode, reason: string, severity: IssueSeverity = 'error') {
    super(reason);
    this.name = 'DocumentError';
    this.code = code;
    this.severity = severity;
  }

  toIssue(): DocumentIssue {
    return { code: this.code, severity: this.severity, reason: this.message };
  }
}

/** Normaliza cualquier excepción; lo imprevisto queda como INTERNAL_ERROR, nunca como PASS. */
export function toDocumentError(error: unknown): DocumentError {
  if (error instanceof DocumentError) return error;
  if (error instanceof RangeError) {
    return new DocumentError('LIMIT_RUNTIME', `Límite del runtime excedido: ${error.message}`);
  }
  return new DocumentError('INTERNAL_ERROR', error instanceof Error ? error.message : 'Fallo interno no identificado');
}

export type SafeResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DocumentIssue };

export function safely<T>(fn: () => T): SafeResult<T> {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    return { ok: false, error: toDocumentError(error).toIssue() };
  }
}
