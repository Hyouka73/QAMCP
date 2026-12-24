import { open } from 'node:fs/promises';
import { basename } from 'node:path';

import { withBudget } from './core/budget.js';
import { DocumentError, safely, toDocumentError, type DocumentIssue, type SafeResult } from './core/errors.js';
import {
  buildEvidence,
  runAssertions,
  type AssertionResult,
  type DocumentEvidence,
  type DocumentKind,
  type Outcome,
} from './core/evidence.js';
import { DEFAULT_LIMITS, resolveLimits, type DocumentLimits } from './core/limits.js';
import { evaluatePdfAssertion, PreparedTexts, type PdfAssertion } from './pdf/assertions.js';
import { extractPages, PdfDocument, type PdfExtraction } from './pdf/document.js';
import { evaluateSpreadsheetAssertion, type SpreadsheetAssertion } from './sheet/assertions.js';
import type { SheetContext } from './sheet/context.js';
import { readCsvWorkbook, resolveCsvOptions, type CsvOptions } from './sheet/csv.js';
import type { Workbook } from './sheet/model.js';
import { readXlsxWorkbook, resolveXlsxOptions, type XlsxOptions } from './sheet/xlsx.js';

export interface ValidationOptions {
  /** Nombre lógico para la evidencia; no se interpreta como ruta. */
  readonly name?: string;
  readonly limits?: Partial<DocumentLimits>;
  /** Reloj inyectado: sin él la evidencia no lleva marca de tiempo y es byte-idéntica. */
  readonly now?: () => Date;
}

export type PdfValidationRequest = ValidationOptions & {
  readonly kind: 'pdf';
  readonly assertions: readonly PdfAssertion[];
};
export type XlsxValidationRequest = ValidationOptions & {
  readonly kind: 'xlsx';
  readonly assertions: readonly SpreadsheetAssertion[];
  readonly xlsx?: XlsxOptions;
};
export type CsvValidationRequest = ValidationOptions & {
  readonly kind: 'csv';
  readonly assertions: readonly SpreadsheetAssertion[];
  readonly csv?: CsvOptions;
};
export type DocumentValidationRequest = PdfValidationRequest | XlsxValidationRequest | CsvValidationRequest;

type Evaluator = (definition: unknown, type: string) => Outcome;

function checkInput(content: unknown, limits: DocumentLimits): Uint8Array {
  if (!(content instanceof Uint8Array)) throw new DocumentError('INPUT_INVALID', 'El contenido debe ser Buffer o Uint8Array');
  if (content.byteLength > limits.maxFileBytes) {
    throw new DocumentError('LIMIT_FILE_SIZE', `El archivo mide ${content.byteLength} bytes; el límite es ${limits.maxFileBytes}`);
  }
  return content;
}

function openDocument(content: Uint8Array, request: DocumentValidationRequest, limits: DocumentLimits): { evaluate: Evaluator; issues: readonly DocumentIssue[] } {
  if (request.kind === 'pdf') {
    const context = { document: new PdfDocument(content, limits), limits, texts: new PreparedTexts() };
    return { evaluate: (definition, type) => evaluatePdfAssertion(context, definition, type), issues: [] };
  }
  const csv = resolveCsvOptions(request.kind === 'csv' ? request.csv : undefined);
  const workbook =
    request.kind === 'csv' ? readCsvWorkbook(content, csv, limits) : readXlsxWorkbook(content, resolveXlsxOptions(request.xlsx), limits);
  const context: SheetContext = { workbook, csv, limits };
  return { evaluate: (definition, type) => evaluateSpreadsheetAssertion(context, definition, type), issues: workbook.issues };
}

/** Ejecuta una lectura pública bajo el presupuesto de la llamada; cualquier fallo queda en el resultado. */
function read<T>(content: Uint8Array, limits: Partial<DocumentLimits> | undefined, task: (bytes: Uint8Array, limits: DocumentLimits) => T): SafeResult<T> {
  return safely(() => {
    const resolved = resolveLimits(limits);
    return withBudget(resolved, () => task(checkInput(content, resolved), resolved));
  });
}

/** Sin documento evaluable, cada aserción queda en ERROR con la causa común. */
function failAll(assertions: unknown, limits: DocumentLimits, fatal: DocumentIssue): AssertionResult[] {
  if (!Array.isArray(assertions)) return [];
  return runAssertions(assertions.slice(0, limits.maxAssertions), limits, () => {
    throw new DocumentError(fatal.code, fatal.reason);
  });
}

function evaluate(content: unknown, request: DocumentValidationRequest, unreadable: DocumentError | null): DocumentEvidence {
  // La solicitud puede venir de JSON externo, sin las garantías del tipo.
  if (typeof request !== 'object' || request === null) {
    const fatal: DocumentIssue = { code: 'OPTIONS_INVALID', severity: 'error', reason: 'La solicitud debe ser un objeto' };
    return buildEvidence({ kind: null, name: null, bytes: null, results: [], fatal });
  }
  const kinds: readonly DocumentKind[] = ['pdf', 'xlsx', 'csv'];
  const kind = kinds.find((item) => item === request.kind);
  let bytes = content instanceof Uint8Array ? content : null;
  let limits = DEFAULT_LIMITS;
  let generatedAt: string | undefined;
  const name = typeof request.name === 'string' ? request.name : null;
  const base = { kind: kind ?? null, name };
  try {
    limits = resolveLimits(request.limits);
    generatedAt = request.now?.().toISOString();
    if (kind === undefined) throw new DocumentError('OPTIONS_INVALID', `kind debe ser uno de: ${kinds.join(', ')}`);
    if (unreadable !== null) throw unreadable;
    const readable = checkInput(content, limits);
    bytes = readable;
    // Un solo presupuesto para lectura, aserciones y evidencia: si el plazo vence, no queda ningún resultado parcial.
    return withBudget(limits, () => {
      const { evaluate: evaluator, issues } = openDocument(readable, request, limits);
      const results = runAssertions(request.assertions, limits, evaluator);
      return buildEvidence({ ...base, bytes: readable, results, issues, generatedAt });
    });
  } catch (error) {
    const failure = toDocumentError(error);
    // El documento en sí es ilegible: siempre ERROR, aunque la causa sea un filtro no soportado.
    const fatal: DocumentIssue = { code: failure.code, severity: 'error', reason: failure.message };
    return buildEvidence({ ...base, bytes, results: failAll(request.assertions, limits, fatal), fatal, generatedAt });
  }
}

/** Valida un documento en memoria. No lanza: todo fallo queda en la evidencia como ERROR tipado. */
export function validateDocument(content: Uint8Array, request: DocumentValidationRequest): DocumentEvidence {
  return evaluate(content, request, null);
}

export function validatePdf(content: Uint8Array, request: Omit<PdfValidationRequest, 'kind'>): DocumentEvidence {
  return validateDocument(content, { ...request, kind: 'pdf' });
}

export function validateXlsx(content: Uint8Array, request: Omit<XlsxValidationRequest, 'kind'>): DocumentEvidence {
  return validateDocument(content, { ...request, kind: 'xlsx' });
}

export function validateCsv(content: Uint8Array, request: Omit<CsvValidationRequest, 'kind'>): DocumentEvidence {
  return validateDocument(content, { ...request, kind: 'csv' });
}

async function readBounded(path: string, maxBytes: number): Promise<Uint8Array> {
  let handle;
  try {
    handle = await open(path, 'r');
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : 'desconocido';
    throw new DocumentError('FILE_UNREADABLE', `No se pudo abrir el archivo (${code})`);
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new DocumentError('FILE_UNREADABLE', 'La ruta no es un archivo regular');
    if (stats.size > maxBytes) {
      throw new DocumentError('LIMIT_FILE_SIZE', `El archivo mide ${stats.size} bytes; el límite es ${maxBytes}`);
    }
    return await handle.readFile();
  } catch (error) {
    if (error instanceof DocumentError) throw error;
    throw new DocumentError('FILE_UNREADABLE', 'No se pudo leer el archivo');
  } finally {
    await handle.close();
  }
}

/**
 * Lee la ruta (solo lectura) y valida. El tamaño se comprueba antes de cargarla en memoria.
 * El llamador es responsable de confinar la ruta: aquí no se aplica ninguna política de acceso.
 */
export async function validateDocumentFile(path: string, request: DocumentValidationRequest): Promise<DocumentEvidence> {
  const named = { ...request, name: request?.name ?? basename(String(path)) };
  const limits = safely(() => resolveLimits(named.limits));
  try {
    const content = await readBounded(path, limits.ok ? limits.value.maxFileBytes : DEFAULT_LIMITS.maxFileBytes);
    return evaluate(content, named, null);
  } catch (error) {
    return evaluate(null, named, toDocumentError(error));
  }
}

/** Texto por página, sin aserciones. */
export function extractPdfText(content: Uint8Array, limits?: Partial<DocumentLimits>): SafeResult<PdfExtraction> {
  return read(content, limits, (bytes, resolved) => extractPages(new PdfDocument(bytes, resolved)));
}

export function readXlsx(content: Uint8Array, options?: XlsxOptions, limits?: Partial<DocumentLimits>): SafeResult<Workbook> {
  return read(content, limits, (bytes, resolved) => readXlsxWorkbook(bytes, resolveXlsxOptions(options), resolved));
}

export function readCsv(content: Uint8Array, options?: CsvOptions, limits?: Partial<DocumentLimits>): SafeResult<Workbook> {
  return read(content, limits, (bytes, resolved) => readCsvWorkbook(bytes, resolveCsvOptions(options), resolved));
}
