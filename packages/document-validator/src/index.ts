/**
 * @qap/document-validator — validación determinista de PDF, XLSX y CSV.
 *
 * Librería interna sin red, sin LLM y sin servidor MCP: la consume `@qap/mcp`.
 */
export {
  extractPdfText,
  readCsv,
  readXlsx,
  validateCsv,
  validateDocument,
  validateDocumentFile,
  validatePdf,
  validateXlsx,
  type CsvValidationRequest,
  type DocumentValidationRequest,
  type PdfValidationRequest,
  type ValidationOptions,
  type XlsxValidationRequest,
} from './validate.js';
export {
  aggregateVerdicts,
  countVerdicts,
  toQapVerdicts,
  type DocumentVerdict,
  type JsonValue,
  type QapVerdictMapping,
  type VerdictCounts,
  type VerdictSource,
} from './core/verdict.js';
export { ENGINE, serializeEvidence, type AssertionResult, type DocumentEvidence, type DocumentKind } from './core/evidence.js';
export { DOCUMENT_CODES, type DocumentCode } from './core/codes.js';
export { DEFAULT_LIMITS, type DocumentLimits } from './core/limits.js';
export type { Bounds } from './core/fields.js';
export type { DocumentIssue, IssueSeverity, SafeResult } from './core/errors.js';
export type { PdfAssertion } from './pdf/assertions.js';
export { METADATA_KEYS, type PdfExtraction, type PdfMetadataKey, type PdfPageText } from './pdf/document.js';
export type { SpreadsheetAssertion } from './sheet/assertions.js';
export { FORMULA_ERROR_VALUES, FORMULA_ERRORS_BY_LANGUAGE } from './sheet/formula-errors.js';
export type { ColumnSchema, ColumnType } from './sheet/schema.js';
export type { CsvOptions } from './sheet/csv.js';
export type { XlsxOptions } from './sheet/xlsx.js';
export type { Cell, CellType, Sheet, Workbook } from './sheet/model.js';
