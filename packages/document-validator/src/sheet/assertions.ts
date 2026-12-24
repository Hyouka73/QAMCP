import { hold, textCost, tick } from '../core/budget.js';
import { DocumentError } from '../core/errors.js';
import { notPass, pass, type Outcome } from '../core/evidence.js';
import { Fields, withinBounds, type Bounds } from '../core/fields.js';
import { textKey } from '../core/keys.js';
import { checkMarks } from '../core/search-text.js';
import { joinTexts } from '../core/text.js';
import type { JsonValue } from '../core/verdict.js';

import { booleanValue, describeCell, findSheet, isErrorHeader, locate, numericValue, unresolvedFormula, type SheetContext } from './context.js';
import { canonicalIso } from './dates.js';
import { isErrorText, MAX_ERROR_LENGTH, normalizeErrorText } from './formula-errors.js';
import { cellRef, MAX_COLUMNS, MAX_ROWS, parseCellRef, parseRange, type Cell, type CellPosition, type Sheet } from './model.js';
import { evaluateSchema, type ColumnSchema } from './schema.js';

interface AssertionBase {
  readonly id?: string;
}
interface SheetTarget {
  /** Obligatorio en libros con varias hojas; no se admite en CSV. */
  readonly sheet?: string;
}

export type SpreadsheetAssertion = AssertionBase &
  (
    | {
        readonly type: 'sheet.names';
        /** `exact`: misma lista y orden. `contains`: todas presentes. `order`: presentes en ese orden relativo. */
        readonly mode: 'exact' | 'contains' | 'order';
        readonly names: readonly string[];
        /** Por defecto `true`: las hojas ocultas cuentan. */
        readonly includeHidden?: boolean;
      }
    | ({ readonly type: 'sheet.dimensions'; readonly rows?: Bounds; readonly columns?: Bounds } & SheetTarget)
    | ({
        readonly type: 'sheet.headers';
        readonly headers: readonly string[];
        /** Fila de encabezados, desde 1. Por defecto 1. */
        readonly row?: number;
        readonly ordered?: boolean;
        readonly allowExtra?: boolean;
      } & SheetTarget)
    | ({
        readonly type: 'sheet.cell';
        readonly cell: string;
        /** Comparación estricta por tipo; `null` = celda vacía. Excluyente con `dateEquals`. */
        readonly equals?: string | number | boolean | null;
        readonly dateEquals?: string;
      } & SheetTarget)
    | ({
        readonly type: 'sheet.number';
        readonly cell: string;
        readonly expected: number;
        /** Cumple si |actual − esperado| ≤ max(absoluta, relativa·|esperado|). Sin ninguna, igualdad exacta. */
        readonly absoluteTolerance?: number;
        readonly relativeTolerance?: number;
      } & SheetTarget)
    | ({
        readonly type: 'sheet.noFormulaErrors';
        readonly range?: string;
        /** Textos de error adicionales, p. ej. de Excel en otro idioma. Se suman a los conocidos. */
        readonly errorValues?: readonly string[];
      } & SheetTarget)
    | ({
        readonly type: 'sheet.schema';
        /** Fila de encabezados; 0 si no hay. Por defecto 1. */
        readonly headerRow?: number;
        readonly columns: readonly ColumnSchema[];
        /** Acepta una tabla sin filas de datos. Por defecto `false` (INDETERMINATE). */
        readonly allowEmpty?: boolean;
      } & SheetTarget)
    | { readonly type: 'csv.wellFormed' }
  );

function sheetMissing(name: string, expected: JsonValue): Outcome {
  return notPass('FAIL', 'SHEET_NOT_FOUND', `No existe la hoja "${name}"`, expected, null, { sheet: name });
}

function names(context: SheetContext, definition: unknown): Outcome {
  const fields = new Fields(definition, ['id', 'type', 'mode', 'names', 'includeHidden']);
  const mode = fields.oneOf('mode', ['exact', 'contains', 'order'] as const);
  const wanted = fields.strings('names', 1);
  if (new Set(wanted).size !== wanted.length) throw fields.fail('names', 'no admite nombres repetidos');
  const includeHidden = fields.boolean('includeHidden', true);
  if (context.workbook.format === 'csv') throw new DocumentError('ASSERTION_NOT_APPLICABLE', 'Un CSV no tiene hojas');
  const sheets = context.workbook.sheets.filter((sheet) => includeHidden || sheet.state === 'visible');
  const present = sheets.map((sheet) => sheet.name);
  const expected = { mode, names: wanted };
  const actual = sheets.map(({ name, state }) => ({ name, state }));
  tick(present.length + wanted.length);
  const [presentNames, wantedNames] = [new Set(present.map(textKey)), new Set(wanted.map(textKey))];
  const missing = wanted.filter((name) => !presentNames.has(textKey(name)));
  if (missing.length > 0) return notPass('FAIL', 'SHEET_NAMES_MISMATCH', `Faltan hojas: ${missing.join(', ')}`, expected, actual);
  const relative = present.filter((name) => wantedNames.has(textKey(name)));
  if (mode !== 'contains' && !relative.every((name, index) => name === wanted[index])) {
    return notPass('FAIL', 'SHEET_NAMES_MISMATCH', 'Las hojas no están en el orden esperado', expected, actual);
  }
  if (mode === 'exact' && present.length !== wanted.length) {
    const extra = present.filter((name) => !wantedNames.has(textKey(name)));
    return notPass('FAIL', 'SHEET_NAMES_MISMATCH', `Hojas no esperadas: ${joinTexts(extra, context.limits.maxStringLength)}`, expected, actual);
  }
  return pass(expected, actual);
}

function dimensions(context: SheetContext, definition: unknown): Outcome {
  const fields = new Fields(definition, ['id', 'type', 'sheet', 'rows', 'columns']);
  const read = (key: 'rows' | 'columns'): Bounds | null => {
    if (!fields.has(key)) return null;
    const nested = new Fields(fields.raw(key), ['equals', 'min', 'max'], `${key}.`);
    const bounds = nested.bounds('equals', 'min', 'max');
    if (bounds === undefined) throw nested.fail('equals', 'o min/max es obligatorio');
    return bounds;
  };
  const [rows, columns] = [read('rows'), read('columns')];
  if (rows === null && columns === null) throw fields.fail('rows', 'o columns es obligatorio');
  const expected = { ...(rows === null ? {} : { rows: { ...rows } }), ...(columns === null ? {} : { columns: { ...columns } }) };
  const lookup = findSheet(context, fields);
  if ('missing' in lookup) return sheetMissing(lookup.missing, expected);
  const { sheet } = lookup;
  const actual = { rows: sheet.rowCount, columns: sheet.columnCount };
  const location = { sheet: context.workbook.format === 'csv' ? null : sheet.name };
  const matches = (rows === null || withinBounds(sheet.rowCount, rows)) && (columns === null || withinBounds(sheet.columnCount, columns));
  if (matches) return pass(expected, actual, location);
  return notPass('FAIL', 'DIMENSIONS_MISMATCH', `La hoja ocupa ${sheet.rowCount} filas × ${sheet.columnCount} columnas`, expected, actual, location);
}

function headers(context: SheetContext, definition: unknown): Outcome {
  const fields = new Fields(definition, ['id', 'type', 'sheet', 'row', 'headers', 'ordered', 'allowExtra']);
  const wanted = fields.strings('headers', 1);
  const row = fields.optionalInteger('row', 1) ?? 1;
  const ordered = fields.boolean('ordered', true);
  const allowExtra = fields.boolean('allowExtra', false);
  const expected = { headers: wanted, ordered, allowExtra };
  const lookup = findSheet(context, fields);
  if ('missing' in lookup) return sheetMissing(lookup.missing, expected);
  const { sheet } = lookup;
  const location = { sheet: context.workbook.format === 'csv' ? null : sheet.name, row };
  const present: (string | null)[] = [];
  for (let column = 1; column <= sheet.columnCount; column += 1) {
    tick(8);
    const cell = sheet.cell(row, column);
    const pending = unresolvedFormula(cell);
    if (pending !== null) return notPass('INDETERMINATE', pending.code, pending.reason, expected, null, location);
    if (isErrorHeader(cell)) {
      const reason = `El encabezado ${cellRef(row, column)} contiene un error de fórmula: se desconoce su texto real`;
      return notPass('INDETERMINATE', 'SCHEMA_HEADER_UNRESOLVED', reason, expected, { cell: cellRef(row, column), value: cell.raw }, location);
    }
    present.push(cell.value === null ? null : String(cell.value));
  }
  while (present.at(-1) === null) present.pop();
  const fail = (reason: string): Outcome => notPass('FAIL', 'HEADERS_MISMATCH', reason, expected, present, location);

  const remaining = [...present];
  const missing: string[] = [];
  for (const header of wanted) {
    tick(remaining.length >> 3);
    const at = remaining.indexOf(header);
    if (at < 0) missing.push(header);
    else remaining.splice(at, 1);
  }
  if (missing.length > 0) return fail(`Faltan encabezados: ${missing.join(', ')}`);
  if (!allowExtra && remaining.length > 0) {
    return fail(`Encabezados no esperados: ${joinTexts(remaining.map((header) => header ?? '(vacío)'), context.limits.maxStringLength)}`);
  }
  if (ordered) {
    let matched = 0;
    for (const header of present) if (header === wanted[matched]) matched += 1;
    if (matched < wanted.length) return fail(`El encabezado "${wanted[matched]}" no está en el orden esperado`);
  }
  return pass(expected, present, location);
}

function readPosition(fields: Fields): CellPosition {
  const position = parseCellRef(fields.string('cell'));
  if (position === null || position.row > MAX_ROWS || position.column > MAX_COLUMNS) {
    throw fields.fail('cell', 'debe ser una referencia A1 válida');
  }
  return position;
}

function sameValue(context: SheetContext, cell: Cell, expected: string | number | boolean | null): boolean {
  if (expected === null) return cell.value === null || cell.value === '';
  if (typeof expected === 'number') return numericValue(context, cell) === expected;
  if (typeof expected === 'boolean') return booleanValue(context, cell) === expected;
  return cell.value === expected;
}

function cellValue(context: SheetContext, definition: unknown): Outcome {
  const fields = new Fields(definition, ['id', 'type', 'sheet', 'cell', 'equals', 'dateEquals']);
  const { row, column } = readPosition(fields);
  if (fields.has('equals') === fields.has('dateEquals')) throw fields.fail('equals', 'o dateEquals es obligatorio, y solo uno de los dos');
  const equals = fields.raw('equals');
  let expected: string | number | boolean | null = null;
  let date: string | null = null;
  if (fields.has('dateEquals')) {
    date = canonicalIso(fields.string('dateEquals'));
    if (date === null) throw fields.fail('dateEquals', 'debe ser una fecha ISO');
  } else if (equals === null || typeof equals === 'boolean' || (typeof equals === 'string' && equals !== '') || (typeof equals === 'number' && Number.isFinite(equals))) {
    expected = equals;
  } else {
    throw fields.fail('equals', 'debe ser una cadena no vacía, un número finito, un booleano o null (celda vacía)');
  }
  const wanted: JsonValue = date === null ? expected : { date };
  const lookup = findSheet(context, fields);
  if ('missing' in lookup) return sheetMissing(lookup.missing, wanted);
  const cell = lookup.sheet.cell(row, column);
  const location = locate(context, lookup.sheet, row, column);
  const actual = describeCell(cell);
  const pending = unresolvedFormula(cell);
  if (pending !== null) return notPass('INDETERMINATE', pending.code, pending.reason, wanted, actual, location);
  if (date === null) {
    if (sameValue(context, cell, expected)) return pass(wanted, actual, location);
    return notPass('FAIL', 'CELL_VALUE_MISMATCH', 'El valor de la celda no es el esperado', wanted, actual, location);
  }
  const iso = cell.isDate ? cell.isoDate : context.workbook.format === 'csv' ? canonicalIso(cell.raw) : null;
  if (iso === date) return pass(wanted, actual, location);
  return iso === null
    ? notPass('FAIL', 'CELL_NOT_DATE', 'La celda no contiene una fecha válida', wanted, actual, location)
    : notPass('FAIL', 'CELL_VALUE_MISMATCH', `La celda contiene la fecha ${iso}`, wanted, actual, location);
}

function numberValue(context: SheetContext, definition: unknown): Outcome {
  const fields = new Fields(definition, ['id', 'type', 'sheet', 'cell', 'expected', 'absoluteTolerance', 'relativeTolerance']);
  const { row, column } = readPosition(fields);
  const value = fields.number('expected');
  const absolute = fields.optionalNumber('absoluteTolerance') ?? 0;
  const relative = fields.optionalNumber('relativeTolerance') ?? 0;
  if (absolute < 0) throw fields.fail('absoluteTolerance', 'no puede ser negativa');
  if (relative < 0) throw fields.fail('relativeTolerance', 'no puede ser negativa');
  const expected = { value, absoluteTolerance: absolute, relativeTolerance: relative };
  const lookup = findSheet(context, fields);
  if ('missing' in lookup) return sheetMissing(lookup.missing, expected);
  const cell = lookup.sheet.cell(row, column);
  const location = locate(context, lookup.sheet, row, column);
  const actual = describeCell(cell);
  const pending = unresolvedFormula(cell);
  if (pending !== null) return notPass('INDETERMINATE', pending.code, pending.reason, expected, actual, location);
  if (cell.value === null || cell.value === '') return notPass('FAIL', 'CELL_EMPTY', 'La celda está vacía', expected, actual, location);
  if (cell.type === 'error') return notPass('FAIL', 'CELL_CONTAINS_ERROR', `La celda contiene ${cell.raw}`, expected, actual, location);
  const number = numericValue(context, cell);
  if (number === null) return notPass('FAIL', 'CELL_NOT_NUMERIC', 'La celda no contiene un número', expected, actual, location);
  const allowed = Math.max(absolute, relative * Math.abs(value));
  // El margen compensa el redondeo binario: 1.1 frente a 1.0 ± 0.1 debe cumplir.
  const rounding = allowed === 0 ? 0 : 4 * Number.EPSILON * Math.max(Math.abs(number), Math.abs(value));
  const difference = Math.abs(number - value);
  if (difference <= allowed + rounding) return pass(expected, { value: number, difference }, location);
  return notPass(
    'FAIL',
    'CELL_OUT_OF_TOLERANCE',
    `La diferencia ${difference} supera la tolerancia ${allowed}`,
    expected,
    { value: number, difference },
    location,
  );
}

function noFormulaErrors(context: SheetContext, definition: unknown): Outcome {
  const fields = new Fields(definition, ['id', 'type', 'sheet', 'range', 'errorValues']);
  const errorValues = fields.has('errorValues') ? fields.strings('errorValues', 1) : [];
  errorValues.forEach((text, index) => checkMarks(text, context.limits, `errorValues[${index}]`));
  const extraErrors = new Set(errorValues.map(normalizeErrorText));
  /** Un millón de celdas pueden compartir una cadena de 1 MiB: cada texto largo se pliega una sola vez. */
  const longTexts = new Map<string, boolean>();
  const isKnownError = (text: string): boolean => {
    if (text.length <= MAX_ERROR_LENGTH) return isErrorText(text, extraErrors);
    const key = textKey(text);
    let known = longTexts.get(key);
    if (known === undefined) {
      known = isErrorText(text, extraErrors);
      hold(textCost(0));
      longTexts.set(key, known);
    }
    return known;
  };
  const rangeText = fields.optionalString('range');
  const range = rangeText === undefined ? null : parseRange(rangeText);
  if (rangeText !== undefined && range === null) throw fields.fail('range', 'debe ser un rango A1 válido');
  const isCsv = context.workbook.format === 'csv';
  const expected = { formulaErrors: 0 };
  let sheets: readonly Sheet[] = context.workbook.sheets.filter((sheet) => sheet.isWorksheet);
  let unread = context.workbook.sheets.filter((sheet) => sheet.hasUnreadCells === true);
  if (fields.has('sheet') || range !== null) {
    const lookup = findSheet(context, fields);
    if ('missing' in lookup) return sheetMissing(lookup.missing, expected);
    sheets = [lookup.sheet];
    unread = [];
  }
  const location = { sheets: isCsv ? null : sheets.map((sheet) => sheet.name), range: rangeText ?? null };
  const errors: JsonValue[] = [];
  let total = 0;
  let checked = 0;
  let pending: { sheet: string; cell: Cell } | null = null;
  let pendingCount = 0;
  for (const sheet of sheets) {
    for (const cell of sheet.cells()) {
      tick(4);
      if (range !== null) {
        const { from, to } = range;
        if (cell.row < from.row || cell.row > to.row || cell.column < from.column || cell.column > to.column) continue;
      }
      checked += 1;
      if (unresolvedFormula(cell) !== null) {
        pending ??= { sheet: sheet.name, cell };
        pendingCount += 1;
        continue;
      }
      // En XLSX un texto sin fórmula no es un error de fórmula; en CSV el texto es la única pista.
      const isError = cell.type === 'error' || ((isCsv || cell.formula !== null) && isKnownError(cell.raw));
      if (!isError) continue;
      total += 1;
      if (errors.length < context.limits.maxReportedFindings) {
        errors.push({ sheet: isCsv ? null : sheet.name, cell: cellRef(cell.row, cell.column), value: cell.raw.trim() });
      }
    }
  }
  const actual = { formulaErrors: total, cellsChecked: checked, unresolvedFormulas: pendingCount, errors };
  if (total > 0) return notPass('FAIL', 'FORMULA_ERRORS_FOUND', `${total} celdas con error de fórmula`, expected, actual, location);
  if (pending !== null) {
    const cause = unresolvedFormula(pending.cell);
    return notPass(
      'INDETERMINATE',
      cause?.code ?? 'FORMULA_WITHOUT_CACHED_VALUE',
      `${pendingCount} fórmulas sin resultado fiable; la primera está en ${isCsv ? '' : `${pending.sheet}!`}${cellRef(pending.cell.row, pending.cell.column)}`,
      expected,
      actual,
      location,
    );
  }
  if (unread.length > 0) {
    const reason = `No se leen las celdas de las hojas de macro: ${joinTexts(unread.map((sheet) => sheet.name), context.limits.maxStringLength)}`;
    return notPass('INDETERMINATE', 'SHEET_NOT_A_WORKSHEET', reason, expected, actual, location);
  }
  if (checked === 0) return notPass('INDETERMINATE', 'SCOPE_EMPTY', 'El ámbito no contiene ninguna celda con datos', expected, actual, location);
  return pass(expected, actual, location);
}

function wellFormed(context: SheetContext, definition: unknown): Outcome {
  new Fields(definition, ['id', 'type']);
  const { workbook } = context;
  if (!('structure' in workbook)) throw new DocumentError('ASSERTION_NOT_APPLICABLE', 'csv.wellFormed solo se aplica a CSV');
  const expected = { problems: 0 };
  const { structure, structureTotal } = workbook;
  const problems = structure.map(({ code, row, detail }) => ({ code, row, detail }));
  if (structureTotal > 0) {
    return notPass('FAIL', 'CSV_NOT_WELL_FORMED', structure[0].detail, expected, { problems: structureTotal, listed: problems }, { row: structure[0].row });
  }
  if (workbook.sheets[0].rowCount === 0) return notPass('INDETERMINATE', 'SCOPE_EMPTY', 'El CSV está vacío', expected, { problems: 0 });
  return pass(expected, { problems: 0, rows: workbook.sheets[0].rowCount });
}

export function evaluateSpreadsheetAssertion(context: SheetContext, definition: unknown, type: string): Outcome {
  switch (type) {
    case 'sheet.names':
      return names(context, definition);
    case 'sheet.dimensions':
      return dimensions(context, definition);
    case 'sheet.headers':
      return headers(context, definition);
    case 'sheet.cell':
      return cellValue(context, definition);
    case 'sheet.number':
      return numberValue(context, definition);
    case 'sheet.noFormulaErrors':
      return noFormulaErrors(context, definition);
    case 'sheet.schema':
      return evaluateSchema(context, definition);
    case 'csv.wellFormed':
      return wellFormed(context, definition);
    default:
      throw new DocumentError('ASSERTION_INVALID', `Tipo de aserción no admitido para hojas de cálculo: ${type}`);
  }
}
