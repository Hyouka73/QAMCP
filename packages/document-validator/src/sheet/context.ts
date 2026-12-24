import { tick } from '../core/budget.js';
import type { DocumentCode } from '../core/codes.js';
import { DocumentError } from '../core/errors.js';
import type { Fields } from '../core/fields.js';
import type { DocumentLimits } from '../core/limits.js';
import type { JsonValue } from '../core/verdict.js';

import { parseNumberText, type CsvWorkbook, type ResolvedCsvOptions } from './csv.js';
import { isErrorText } from './formula-errors.js';
import { cellRef, type Cell, type Sheet, type Workbook } from './model.js';

/** Libro abierto más lo necesario para interpretar sus celdas. */
export interface SheetContext {
  readonly workbook: Workbook | CsvWorkbook;
  readonly csv: ResolvedCsvOptions;
  readonly limits: DocumentLimits;
}

export type SheetLookup = { readonly sheet: Sheet } | { readonly missing: string };

/** Resuelve `sheet`; es obligatorio si el libro tiene varias hojas, para no adivinar cuál validar. */
export function findSheet(context: SheetContext, fields: Fields): SheetLookup {
  const { workbook } = context;
  const name = fields.optionalString('sheet');
  if (workbook.format === 'csv') {
    if (name !== undefined) throw new DocumentError('ASSERTION_NOT_APPLICABLE', 'Un CSV no tiene hojas: elimina "sheet"');
    return { sheet: workbook.sheets[0] };
  }
  if (name === undefined && workbook.sheets.length > 1) {
    throw new DocumentError('SHEET_REQUIRED', `El libro tiene ${workbook.sheets.length} hojas: indica "sheet"`);
  }
  const sheet = name === undefined ? workbook.sheets[0] : workbook.sheets.find((item) => item.name === name);
  if (sheet === undefined) return { missing: name ?? '' };
  if (!sheet.isWorksheet) throw new DocumentError('SHEET_NOT_A_WORKSHEET', `La hoja "${sheet.name}" no contiene celdas (gráfico o macro)`);
  return { sheet };
}

/** Motivo por el que el valor de una celda no se puede dar por bueno, o `null` si es fiable. */
export function unresolvedFormula(cell: Cell): { code: DocumentCode; reason: string } | null {
  const ref = cellRef(cell.row, cell.column);
  if (cell.cache === 'missing') {
    return { code: 'FORMULA_WITHOUT_CACHED_VALUE', reason: `La fórmula de ${ref} no tiene valor en caché y no se recalcula` };
  }
  if (cell.cache === 'stale') {
    return { code: 'FORMULA_CACHE_STALE', reason: `El libro exige recalcular al abrir: el valor en caché de ${ref} no es fiable` };
  }
  return null;
}

/** La celda contiene un error de fórmula, con su tipo o escrito como texto: no sirve como encabezado. */
export function isErrorHeader(cell: Cell): boolean {
  return cell.type === 'error' || isErrorText(cell.raw);
}

export function describeCell(cell: Cell): JsonValue {
  return {
    type: cell.type,
    value: cell.value,
    ...(cell.isDate ? { isDate: true, isoDate: cell.isoDate } : {}),
    ...(cell.formula === null ? {} : { formula: cell.formula }),
  };
}

export function locate(context: SheetContext, sheet: Sheet, row: number, column: number): JsonValue {
  return { sheet: context.workbook.format === 'csv' ? null : sheet.name, cell: cellRef(row, column), row, column };
}

/** Valor numérico de la celda; en CSV se interpreta el texto con los separadores declarados. */
export function numericValue(context: SheetContext, cell: Cell): number | null {
  tick(1 + (cell.raw.length >> 4));
  if (typeof cell.value === 'number') return cell.value;
  if (context.workbook.format === 'csv' && typeof cell.value === 'string') return parseNumberText(cell.value, context.csv);
  return null;
}

/** Booleano de la celda; en CSV, `true`/`false` sin distinguir mayúsculas. */
export function booleanValue(context: SheetContext, cell: Cell): boolean | null {
  if (typeof cell.value === 'boolean') return cell.value;
  if (context.workbook.format !== 'csv' || typeof cell.value !== 'string') return null;
  tick(1 + (cell.value.length >> 4));
  const text = cell.value.trim().toLowerCase();
  return text === 'true' ? true : text === 'false' ? false : null;
}
