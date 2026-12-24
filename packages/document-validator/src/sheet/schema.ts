import { COST, hold, textCost, tick } from '../core/budget.js';
import { DocumentError } from '../core/errors.js';
import { notPass, pass, type Outcome } from '../core/evidence.js';
import { Fields } from '../core/fields.js';
import { textKey, valueKey } from '../core/keys.js';
import { matchRegex, type RegexSpec } from '../core/regex.js';
import { checkMarks, searchForm } from '../core/search-text.js';
import type { JsonValue } from '../core/verdict.js';

import { booleanValue, findSheet, isErrorHeader, numericValue, unresolvedFormula, type SheetContext } from './context.js';
import { canonicalIso, compileDateFormat, type DateParser } from './dates.js';
import { cellRef, columnIndex, columnName, MAX_COLUMNS, type Cell, type Sheet } from './model.js';

const COLUMN_TYPES = ['string', 'number', 'integer', 'boolean', 'date', 'enum', 'regex'] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

export interface ColumnSchema {
  /** Texto exacto del encabezado, o bien `column` (letra). Exactamente uno de los dos. */
  readonly header?: string;
  readonly column?: string;
  readonly type: ColumnType;
  /** La columna debe existir. Por defecto `true`. */
  readonly required?: boolean;
  /** Admite celdas vacías. Por defecto `false`. */
  readonly nullable?: boolean;
  /** Sin valores repetidos (los vacíos no cuentan). */
  readonly unique?: boolean;
  /** number/integer: número. date: fecha ISO. */
  readonly min?: number | string;
  readonly max?: number | string;
  /** string/regex. */
  readonly minLength?: number;
  readonly maxLength?: number;
  /** enum. Comparación estricta por tipo; en CSV se compara el texto. */
  readonly values?: readonly (string | number | boolean)[];
  /** regex. */
  readonly pattern?: string;
  readonly flags?: string;
  /** date en texto: tokens YYYY, MM, DD, HH, mm, ss. En CSV, por defecto ISO 8601. */
  readonly dateFormat?: string;
}

const COMMON_KEYS = ['header', 'column', 'type', 'required', 'nullable', 'unique'];
const KEYS_BY_TYPE: Readonly<Record<ColumnType, readonly string[]>> = {
  string: ['minLength', 'maxLength'],
  number: ['min', 'max'],
  integer: ['min', 'max'],
  boolean: [],
  date: ['min', 'max', 'dateFormat'],
  enum: ['values'],
  regex: ['pattern', 'flags', 'minLength', 'maxLength'],
};

interface Column {
  readonly label: string;
  readonly header: string | null;
  readonly index: number | null;
  readonly type: ColumnType;
  readonly required: boolean;
  readonly nullable: boolean;
  readonly unique: boolean;
  readonly min: number | string | null;
  readonly max: number | string | null;
  readonly minLength: number;
  readonly maxLength: number;
  readonly values: readonly (string | number | boolean)[];
  readonly regex: RegexSpec | null;
  readonly parseDate: DateParser | null;
}

function readColumn(definition: unknown, position: number, context: SheetContext): Column {
  const path = `columns[${position}].`;
  const everyKey = [...COMMON_KEYS, ...Object.values(KEYS_BY_TYPE).flat()];
  const type = new Fields(definition, everyKey, path).oneOf('type', COLUMN_TYPES);
  const fields = new Fields(definition, [...COMMON_KEYS, ...KEYS_BY_TYPE[type]], path);
  if (fields.has('header') === fields.has('column')) throw fields.fail('header', 'o column es obligatorio, y solo uno de los dos');
  const header = fields.optionalString('header') ?? null;
  checkMarks(header ?? '', context.limits, `${path}header`);
  const letter = fields.optionalString('column');
  const index = letter === undefined ? null : columnIndex(letter);
  if (letter !== undefined && (index === null || index > MAX_COLUMNS)) throw fields.fail('column', 'debe ser una letra de columna (A…XFD)');

  let min: number | string | null;
  let max: number | string | null;
  if (type === 'date') {
    const bound = (key: string): string | null => {
      const text = fields.optionalString(key);
      if (text === undefined) return null;
      const iso = canonicalIso(text);
      if (iso === null) throw fields.fail(key, 'debe ser una fecha ISO');
      return iso;
    };
    [min, max] = [bound('min'), bound('max')];
  } else {
    [min, max] = [fields.optionalNumber('min') ?? null, fields.optionalNumber('max') ?? null];
  }
  if (min !== null && max !== null && min > max) throw fields.fail('min', 'no puede ser mayor que max');
  const minLength = fields.optionalInteger('minLength', 0) ?? 0;
  const maxLength = fields.optionalInteger('maxLength', 0) ?? Infinity;
  if (minLength > maxLength) throw fields.fail('minLength', 'no puede ser mayor que maxLength');

  const values: (string | number | boolean)[] = [];
  if (type === 'enum') {
    const raw = fields.raw('values');
    if (!Array.isArray(raw) || raw.length === 0) throw fields.fail('values', 'debe ser una lista no vacía');
    for (const value of raw as unknown[]) {
      if (typeof value !== 'string' && typeof value !== 'boolean' && !(typeof value === 'number' && Number.isFinite(value))) {
        throw fields.fail('values', 'solo admite cadenas, números finitos y booleanos');
      }
      values.push(value);
    }
  }
  const format = fields.optionalString('dateFormat');
  const compiled = format === undefined ? null : compileDateFormat(format);
  if (format !== undefined && compiled === null) {
    throw fields.fail('dateFormat', 'debe combinar YYYY, MM, DD y opcionalmente HH, mm, ss con separadores');
  }
  return {
    label: header ?? columnName(index ?? 0),
    header,
    index,
    type,
    required: fields.boolean('required', true),
    nullable: fields.boolean('nullable', false),
    unique: fields.boolean('unique', false),
    min,
    max,
    minLength,
    maxLength,
    values,
    regex: type === 'regex' ? fields.regex(context.limits) : null,
    parseDate: compiled ?? (context.workbook.format === 'csv' ? canonicalIso : null),
  };
}

const HEADER_FORM = { collapse: true, lower: false };

interface Violation {
  readonly rule: string;
  readonly expected: JsonValue;
  readonly actual: JsonValue;
}

/** Acumula hallazgos sin retener más de los que se van a reportar. */
class Findings {
  readonly listed: JsonValue[] = [];
  total = 0;

  constructor(private readonly limit: number) {}

  add(column: string, cell: { row: number; column: number } | null, violation: Violation): void {
    this.total += 1;
    if (this.listed.length >= this.limit) return;
    this.listed.push({
      cell: cell === null ? null : cellRef(cell.row, cell.column),
      column,
      rule: violation.rule,
      expected: violation.expected,
      actual: violation.actual,
    });
  }
}

type Typed = { readonly value: string | number | boolean } | null;

function typedValue(context: SheetContext, cell: Cell, column: Column): Typed {
  const wrap = (value: string | number | boolean | null): Typed => (value === null ? null : { value });
  switch (column.type) {
    case 'string':
    case 'regex':
      return cell.type === 'string' && !cell.isDate ? wrap(cell.value) : null;
    case 'number':
    case 'integer': {
      const value = cell.isDate ? null : numericValue(context, cell);
      return column.type === 'integer' && !Number.isInteger(value) ? null : wrap(value);
    }
    case 'boolean':
      return wrap(booleanValue(context, cell));
    case 'date':
      if (cell.isDate) return wrap(cell.isoDate);
      return typeof cell.value === 'string' && column.parseDate !== null ? wrap(column.parseDate(cell.value)) : null;
    case 'enum':
      return cell.type === 'error' ? null : wrap(cell.value);
  }
}

/** Caracteres (no unidades UTF-16) de un texto. */
function characterCount(text: string): number {
  let count = text.length;
  tick(text.length >> 4);
  for (let at = 1; at < text.length; at += 1) {
    if ((text.charCodeAt(at) & 0xfc00) !== 0xdc00 || (text.charCodeAt(at - 1) & 0xfc00) !== 0xd800) continue;
    count -= 1;
    at += 1;
  }
  return count;
}

/** Longitud a partir de la cual se recuerda el recuento: un millón de celdas pueden compartir una cadena de 1 MiB. */
const LONG_TEXT = 256;

function constraintViolations(
  context: SheetContext,
  column: Column,
  value: string | number | boolean,
  lengths: Map<string, number>,
): Violation[] {
  const found: Violation[] = [];
  if (column.min !== null && value < column.min) found.push({ rule: 'min', expected: column.min, actual: value });
  if (column.max !== null && value > column.max) found.push({ rule: 'max', expected: column.max, actual: value });
  const hasLength = column.minLength > 0 || column.maxLength < Infinity;
  if (hasLength && typeof value === 'string' && (column.type === 'string' || column.type === 'regex')) {
    let length: number;
    if (value.length <= LONG_TEXT) length = characterCount(value);
    else {
      const key = textKey(value);
      length = lengths.get(key) ?? characterCount(value);
      lengths.set(key, length);
    }
    if (length < column.minLength) found.push({ rule: 'minLength', expected: column.minLength, actual: length });
    if (length > column.maxLength) found.push({ rule: 'maxLength', expected: column.maxLength, actual: length });
  }
  if (column.type === 'enum') {
    const isText = context.workbook.format === 'csv';
    tick(column.values.length);
    if (!column.values.some((item) => (isText ? String(item) : item) === value)) {
      found.push({ rule: 'enum', expected: [...column.values], actual: value });
    }
  }
  return found;
}

function checkColumn(
  context: SheetContext,
  sheet: Sheet,
  column: Column,
  index: number,
  firstRow: number,
  violations: Findings,
  unresolved: Findings,
): void {
  const seen = new Map<string, string>();
  const lengths = new Map<string, number>();
  const texts: { cell: Cell; text: string }[] = [];
  for (let row = firstRow; row <= sheet.rowCount; row += 1) {
    tick(8);
    const cell = sheet.cell(row, index);
    const pending = unresolvedFormula(cell);
    if (pending !== null) {
      unresolved.add(column.label, cell, { rule: pending.code, expected: null, actual: cell.formula });
      continue;
    }
    if (cell.value === null || cell.value === '') {
      if (!column.nullable) violations.add(column.label, cell, { rule: 'nullable', expected: 'valor no vacío', actual: null });
      continue;
    }
    tick(cell.raw.length >> 5);
    const typed = typedValue(context, cell, column);
    if (typed === null) {
      violations.add(column.label, cell, { rule: 'type', expected: column.type, actual: { type: cell.isDate ? 'date' : cell.type, value: cell.value } });
      continue;
    }
    for (const violation of constraintViolations(context, column, typed.value, lengths)) violations.add(column.label, cell, violation);
    if (column.regex !== null || column.unique) hold(COST.entry * 2);
    if (column.regex !== null) texts.push({ cell, text: String(typed.value) });
    if (column.unique) {
      const key = valueKey(typed.value);
      const first = seen.get(key);
      if (first === undefined) seen.set(key, cellRef(row, index));
      else violations.add(column.label, cell, { rule: 'unique', expected: 'valor sin repetir', actual: { value: typed.value, firstSeen: first } });
    }
  }
  if (column.regex === null) return;
  const { pattern, flags } = column.regex;
  matchRegex(column.regex, texts.map((item) => item.text), context.limits).forEach((match, position) => {
    tick();
    const { cell, text } = texts[position];
    if (match === null) violations.add(column.label, cell, { rule: 'pattern', expected: { pattern, flags }, actual: text });
  });
}

export function evaluateSchema(context: SheetContext, definition: unknown): Outcome {
  const fields = new Fields(definition, ['id', 'type', 'sheet', 'headerRow', 'columns', 'allowEmpty']);
  const headerRow = fields.optionalInteger('headerRow', 0) ?? 1;
  const allowEmpty = fields.boolean('allowEmpty', false);
  const rawColumns = fields.raw('columns');
  if (!Array.isArray(rawColumns) || rawColumns.length === 0 || rawColumns.length > MAX_COLUMNS) {
    throw fields.fail('columns', 'debe ser una lista no vacía de columnas');
  }
  const columns = rawColumns.map((column: unknown, index) => readColumn(column, index, context));
  if (headerRow === 0 && columns.some((column) => column.header !== null)) {
    throw fields.fail('headerRow', 'no puede ser 0 si hay columnas identificadas por header');
  }
  const expected = { headerRow, columns: columns.map(({ label, type }) => ({ column: label, type })) };
  const lookup = findSheet(context, fields);
  if ('missing' in lookup) {
    return notPass('FAIL', 'SHEET_NOT_FOUND', `No existe la hoja "${lookup.missing}"`, expected, null, { sheet: lookup.missing });
  }
  const { sheet } = lookup;
  const location = { sheet: context.workbook.format === 'csv' ? null : sheet.name };
  const violations = new Findings(context.limits.maxReportedFindings);
  const unresolved = new Findings(context.limits.maxReportedFindings);
  const dataRows = Math.max(0, sheet.rowCount - headerRow);
  if (dataRows * columns.length > context.limits.maxCells) {
    throw new DocumentError('LIMIT_CELLS', `El esquema abarca ${dataRows * columns.length} celdas; el límite es ${context.limits.maxCells}`);
  }

  const headers = new Map<string, number[]>();
  /** Encabezados cuyo texto real se desconoce: cualquiera podría ser una columna declarada. */
  const unknownHeaders: Cell[] = [];
  if (headerRow > 0) {
    for (let index = 1; index <= sheet.columnCount; index += 1) {
      tick(8);
      hold(COST.entry * 2);
      const cell = sheet.cell(headerRow, index);
      if (unresolvedFormula(cell) !== null || isErrorHeader(cell)) {
        unknownHeaders.push(cell);
        continue;
      }
      if (cell.value === null) continue;
      const text = textKey(String(cell.value));
      const positions = headers.get(text);
      if (positions === undefined) headers.set(text, [index]);
      else positions.push(index);
    }
  }
  let checkedColumns = 0;
  let presentColumns = 0;
  const absentOptional: string[] = [];
  const undecided: string[] = [];
  /** Encabezados que se ven igual que uno declarado, pero difieren en espacios, invisibles o ligaduras. */
  let similar: Map<string, number> | null = null;
  const findSimilar = (header: string): number | undefined => {
    if (similar === null) {
      similar = new Map();
      for (const [index] of headers.values()) {
        tick(8);
        const seenAs = searchForm(String(sheet.cell(headerRow, index).value), HEADER_FORM);
        const key = textKey(seenAs);
        hold(COST.entry + textCost(key.length));
        similar.set(key, index);
      }
    }
    return similar.get(textKey(searchForm(header, HEADER_FORM)));
  };
  let lookalike: { readonly column: string; readonly index: number } | null = null;
  for (const column of columns) {
    const byHeader = column.header !== null;
    const positions = column.header === null ? [column.index ?? 0] : (headers.get(textKey(column.header)) ?? []);
    const exists = positions.length > 0 && positions[0] <= sheet.columnCount;
    if (!exists) {
      // La ausencia solo es concluyente si se conoce el texto de todos los encabezados.
      const { header } = column;
      const near = header === null || column.required ? undefined : findSimilar(header);
      if (near !== undefined) lookalike ??= { column: column.label, index: near };
      if (byHeader && (unknownHeaders.length > 0 || near !== undefined)) undecided.push(column.label);
      else if (column.required) violations.add(column.label, null, { rule: 'required', expected: 'columna presente', actual: null });
      else absentOptional.push(column.label);
      continue;
    }
    if (positions.length > 1) {
      violations.add(column.label, null, { rule: 'uniqueHeader', expected: 'un solo encabezado', actual: positions.map(columnName) });
      continue;
    }
    presentColumns += 1;
    // Un encabezado desconocido podría repetir este: que sea único queda sin comprobar.
    if (byHeader && unknownHeaders.length > 0) undecided.push(column.label);
    else checkedColumns += 1;
    checkColumn(context, sheet, column, positions[0], headerRow + 1, violations, unresolved);
  }

  const actual = {
    rowsChecked: dataRows,
    // Una columna opcional cuya ausencia es concluyente también está evaluada.
    columnsChecked: checkedColumns + absentOptional.length,
    ...(absentOptional.length === 0 ? {} : { optionalColumnsAbsent: absentOptional }),
    ...(undecided.length === 0 ? {} : { columnsUndecided: undecided }),
    violationCount: violations.total,
    violations: violations.listed,
  };
  if (violations.total > 0) {
    return notPass('FAIL', 'SCHEMA_VIOLATIONS', `${violations.total} incumplimientos del esquema`, expected, actual, location);
  }
  if (actual.columnsChecked < columns.length) {
    const [cause] = unknownHeaders;
    const where = cause === undefined ? '' : ` (${cellRef(cause.row, cause.column)})`;
    const reason = cause === undefined && lookalike !== null
      ? `El encabezado ${cellRef(headerRow, lookalike.index)} se ve igual que "${lookalike.column}", pero no es idéntico (espacios, caracteres invisibles o ligaduras)`
      : `No se pudieron evaluar ${columns.length - actual.columnsChecked} de ${columns.length} columnas: hay encabezados sin valor fiable${where}`;
    return notPass('INDETERMINATE', 'SCHEMA_HEADER_UNRESOLVED', reason, expected, actual, location);
  }
  if (unresolved.total > 0) {
    return notPass(
      'INDETERMINATE',
      'FORMULA_WITHOUT_CACHED_VALUE',
      `${unresolved.total} celdas con fórmula no tienen un valor en caché fiable`,
      expected,
      { ...actual, unresolved: unresolved.listed },
      location,
    );
  }
  if (presentColumns === 0) {
    return notPass('INDETERMINATE', 'SCOPE_EMPTY', 'Ninguna columna del esquema existe: no se evaluó nada', expected, actual, location);
  }
  if (dataRows === 0 && !allowEmpty) {
    return notPass('INDETERMINATE', 'SCHEMA_NO_DATA_ROWS', 'No hay filas de datos que validar (usa allowEmpty si es lo esperado)', expected, actual, location);
  }
  return pass(expected, actual, location);
}
