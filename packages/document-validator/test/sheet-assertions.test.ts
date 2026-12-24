import { describe, expect, it } from 'vitest';

import {
  validateCsv,
  validateXlsx,
  type AssertionResult,
  type ColumnSchema,
  type CsvOptions,
  type SpreadsheetAssertion,
} from '../src/index.js';

import { buildXlsx, inlineRows, type WorkbookSpec } from './helpers/xlsx-builder.js';
import { only } from './helpers/results.js';

const xlsx = (spec: WorkbookSpec, assertion: SpreadsheetAssertion): AssertionResult => only(validateXlsx(buildXlsx(spec), { assertions: [assertion] }));
const csv = (source: string, assertion: SpreadsheetAssertion, options: CsvOptions = {}): AssertionResult =>
  only(validateCsv(Buffer.from(source), { assertions: [assertion], csv: options }));
const verdict = (result: AssertionResult): [string, string | null] => [result.verdict, result.code];
const single = (rows: string, extra: Partial<WorkbookSpec> = {}): WorkbookSpec => ({ sheets: [{ name: 'S', rows }], ...extra });

const uncached = single('<row r="1"><c r="A1"><f>B1</f></c><c r="B1"><v>1</v></c></row>');
const stale = single('<row r="1"><c r="A1"><f>1+1</f><v>0</v></c></row>', { calcPr: '<calcPr fullCalcOnLoad="1"/>' });

describe('sheet.names', () => {
  const book: WorkbookSpec = { sheets: [{ name: 'Resumen', rows: '' }, { name: 'Detalle', rows: '' }, { name: 'Aux', state: 'hidden', rows: '' }] };
  const names = (mode: 'exact' | 'contains' | 'order', list: string[], rest = {}): SpreadsheetAssertion => ({ type: 'sheet.names', mode, names: list, ...rest });

  it.each([
    ['exact', ['Resumen', 'Detalle', 'Aux'], {}, 'PASS'],
    ['exact', ['Resumen', 'Detalle'], { includeHidden: false }, 'PASS'],
    ['exact', ['Resumen', 'Detalle'], {}, 'FAIL'],
    ['exact', ['Detalle', 'Resumen', 'Aux'], {}, 'FAIL'],
    ['contains', ['Aux', 'Resumen'], {}, 'PASS'],
    ['contains', ['aux'], {}, 'FAIL'],
    ['order', ['Resumen', 'Aux'], {}, 'PASS'],
    ['order', ['Aux', 'Resumen'], {}, 'FAIL'],
  ] as const)('%s %j %j → %s', (mode, list, rest, expected) => {
    expect(xlsx(book, names(mode, [...list], rest)).verdict).toBe(expected);
  });

  it('reporta estado de las hojas y no se aplica a CSV', () => {
    expect(xlsx(book, names('contains', ['Nope']))).toMatchObject({
      code: 'SHEET_NAMES_MISMATCH',
      reason: 'Faltan hojas: Nope',
      actual: [{ name: 'Resumen', state: 'visible' }, { name: 'Detalle', state: 'visible' }, { name: 'Aux', state: 'hidden' }],
    });
    expect(verdict(csv('a', names('exact', ['csv'])))).toEqual(['ERROR', 'ASSERTION_NOT_APPLICABLE']);
  });
});

describe('selección de hoja', () => {
  const book: WorkbookSpec = { sheets: [{ name: 'A', rows: '' }, { name: 'B', rows: '' }, { name: 'G', type: 'chartsheet', rows: '' }] };
  const dims = (rest = {}): SpreadsheetAssertion => ({ type: 'sheet.dimensions', rows: { equals: 0 }, ...rest });

  it('exige hoja en libros con varias y tipifica cada fallo', () => {
    expect(verdict(xlsx(book, dims()))).toEqual(['ERROR', 'SHEET_REQUIRED']);
    expect(verdict(xlsx(book, dims({ sheet: 'B' })))).toEqual(['PASS', null]);
    expect(verdict(xlsx(book, dims({ sheet: 'Z' })))).toEqual(['FAIL', 'SHEET_NOT_FOUND']);
    expect(verdict(xlsx(book, dims({ sheet: 'G' })))).toEqual(['ERROR', 'SHEET_NOT_A_WORKSHEET']);
    expect(verdict(csv('a', dims({ sheet: 'A' })))).toEqual(['ERROR', 'ASSERTION_NOT_APPLICABLE']);
  });
});

describe('sheet.dimensions y sheet.headers', () => {
  const book = single(inlineRows([['Folio', 'Monto', 'Fecha'], ['A', 1, null], [null, 2, null]]));

  it('compara filas y columnas con contenido', () => {
    expect(xlsx(book, { type: 'sheet.dimensions', rows: { equals: 3 }, columns: { min: 2, max: 3 } }).verdict).toBe('PASS');
    expect(xlsx(book, { type: 'sheet.dimensions', rows: { min: 4 } })).toMatchObject({
      verdict: 'FAIL',
      code: 'DIMENSIONS_MISMATCH',
      expected: { rows: { min: 4 } },
      actual: { rows: 3, columns: 3 },
    });
    expect(xlsx(book, { type: 'sheet.dimensions', columns: { equals: 1, max: 2 } }).reason).toBe('columns.equals no se combina con min/max');
    expect(xlsx(book, { type: 'sheet.dimensions' }).reason).toBe('rows o columns es obligatorio');
  });

  const headers = (list: string[], rest = {}): SpreadsheetAssertion => ({ type: 'sheet.headers', headers: list, ...rest });
  it.each([
    [['Folio', 'Monto', 'Fecha'], {}, 'PASS', null],
    [['Monto', 'Folio', 'Fecha'], {}, 'FAIL', 'El encabezado "Folio" no está en el orden esperado'],
    [['Monto', 'Folio', 'Fecha'], { ordered: false }, 'PASS', null],
    [['Folio', 'Fecha'], {}, 'FAIL', 'Encabezados no esperados: Monto'],
    [['Folio', 'Fecha'], { allowExtra: true }, 'PASS', null],
    [['Folio', 'Folio'], { allowExtra: true, ordered: false }, 'FAIL', 'Faltan encabezados: Folio'],
    [['A'], { row: 2, allowExtra: true }, 'PASS', null],
    [['A'], { row: 9 }, 'FAIL', 'Faltan encabezados: A'],
  ])('encabezados %j %j → %s', (list, rest, expected, reason) => {
    expect(xlsx(book, headers(list, rest))).toMatchObject({ verdict: expected, reason });
  });

  it('INDETERMINATE si un encabezado es una fórmula sin caché', () => {
    expect(verdict(xlsx(uncached, headers(['x'])))).toEqual(['INDETERMINATE', 'FORMULA_WITHOUT_CACHED_VALUE']);
  });
});

describe('sheet.cell', () => {
  const styles = '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs>';
  const book = single(
    '<row r="2"><c r="A2" t="inlineStr"><is><t>007</t></is></c><c r="B2"><v>7</v></c><c r="C2" t="b"><v>0</v></c><c r="D2" s="1"><v>46023</v></c></row>',
    { styles },
  );
  const cell = (ref: string, rest: object): SpreadsheetAssertion => ({ type: 'sheet.cell', cell: ref, ...rest });

  it.each([
    ['A2', { equals: '007' }, 'PASS'],
    ['A2', { equals: 7 }, 'FAIL'],
    ['B2', { equals: 7 }, 'PASS'],
    ['B2', { equals: '7' }, 'FAIL'],
    ['C2', { equals: false }, 'PASS'],
    ['Z9', { equals: null }, 'PASS'],
    ['B2', { equals: null }, 'FAIL'],
    ['$D$2', { dateEquals: '2026-01-01' }, 'PASS'],
    ['D2', { equals: 46023 }, 'PASS'],
    ['D2', { dateEquals: '2026-01-02' }, 'FAIL'],
  ])('%s %j → %s', (ref, rest, expected) => {
    expect(xlsx(book, cell(ref, rest)).verdict).toBe(expected);
  });

  it('reporta esperado, actual y ubicación', () => {
    expect(xlsx(book, cell('B2', { equals: 8 }))).toEqual({
      id: 'assertion-1',
      type: 'sheet.cell',
      verdict: 'FAIL',
      expected: 8,
      actual: { type: 'number', value: 7 },
      location: { sheet: 'S', cell: 'B2', row: 2, column: 2 },
      code: 'CELL_VALUE_MISMATCH',
      reason: 'El valor de la celda no es el esperado',
    });
    expect(verdict(xlsx(book, cell('B2', { dateEquals: '2026-01-01' })))).toEqual(['FAIL', 'CELL_NOT_DATE']);
  });

  it('INDETERMINATE con fórmula sin caché o con caché dudosa', () => {
    expect(verdict(xlsx(uncached, cell('A1', { equals: null })))).toEqual(['INDETERMINATE', 'FORMULA_WITHOUT_CACHED_VALUE']);
    expect(verdict(xlsx(stale, cell('A1', { equals: 0 })))).toEqual(['INDETERMINATE', 'FORMULA_CACHE_STALE']);
    const trusted = validateXlsx(buildXlsx(stale), { assertions: [cell('A1', { equals: 0 })], xlsx: { trustStaleFormulaCache: true } });
    expect(trusted.verdict).toBe('PASS');
  });

  it('ERROR con definiciones inválidas', () => {
    const reason = (ref: string, rest: object): string | null => xlsx(book, cell(ref, rest)).reason;
    expect(reason('2A', { equals: 1 })).toBe('cell debe ser una referencia A1 válida');
    expect(reason('XFE1', { equals: 1 })).toBe('cell debe ser una referencia A1 válida');
    expect(reason('A1', {})).toBe('equals o dateEquals es obligatorio, y solo uno de los dos');
    expect(reason('A1', { equals: NaN })).toBe('equals debe ser una cadena no vacía, un número finito, un booleano o null (celda vacía)');
    expect(reason('A1', { dateEquals: '2026-02-30' })).toBe('dateEquals debe ser una fecha ISO');
  });

  it('en CSV interpreta el texto según el tipo esperado', () => {
    const source = '007;TRUE;1.234,5;2026-01-01;';
    const options: CsvOptions = { delimiter: ';', decimalSeparator: ',', thousandsSeparator: '.' };
    const run = (ref: string, rest: object): string => csv(source, cell(ref, rest), options).verdict;
    expect(run('A1', { equals: '007' })).toBe('PASS');
    expect(run('A1', { equals: 7 })).toBe('PASS');
    expect(run('B1', { equals: true })).toBe('PASS');
    expect(run('C1', { equals: 1234.5 })).toBe('PASS');
    expect(run('D1', { dateEquals: '2026-01-01' })).toBe('PASS');
    expect(run('E1', { equals: null })).toBe('PASS');
  });
});

describe('sheet.number', () => {
  const book = single(
    '<row r="1"><c r="A1"><v>1.1</v></c><c r="B1" t="inlineStr"><is><t>12.5</t></is></c><c r="C1" t="e"><v>#N/A</v></c><c r="D1"><v>1010</v></c><c r="E1"><v>0.30000000000000004</v></c></row>',
  );
  const number = (ref: string, expected: number, rest = {}): SpreadsheetAssertion => ({ type: 'sheet.number', cell: ref, expected, ...rest });

  it.each([
    ['A1', 1.1, {}, 'PASS', null],
    ['A1', 1, { absoluteTolerance: 0.1 }, 'PASS', null],
    ['A1', 1, { absoluteTolerance: 0.09 }, 'FAIL', 'CELL_OUT_OF_TOLERANCE'],
    ['D1', 1000, { relativeTolerance: 0.01 }, 'PASS', null],
    ['D1', 1000, { relativeTolerance: 0.009 }, 'FAIL', 'CELL_OUT_OF_TOLERANCE'],
    ['D1', 1000, { relativeTolerance: 0.001, absoluteTolerance: 10 }, 'PASS', null],
    ['E1', 0.3, {}, 'FAIL', 'CELL_OUT_OF_TOLERANCE'],
    ['E1', 0.3, { absoluteTolerance: 1e-9 }, 'PASS', null],
    ['B1', 12.5, {}, 'FAIL', 'CELL_NOT_NUMERIC'],
    ['C1', 1, {}, 'FAIL', 'CELL_CONTAINS_ERROR'],
    ['Z1', 0, {}, 'FAIL', 'CELL_EMPTY'],
    ['A1', NaN, {}, 'ERROR', 'ASSERTION_INVALID'],
    ['A1', 1, { absoluteTolerance: -1 }, 'ERROR', 'ASSERTION_INVALID'],
    ['A1', 1, { relativeTolerance: Infinity }, 'ERROR', 'ASSERTION_INVALID'],
  ])('%s ≈ %d %j → %s %s', (ref, expected, rest, outcome, code) => {
    expect(verdict(xlsx(book, number(ref, expected, rest)))).toEqual([outcome, code]);
  });

  it.each([
    ['12.5', 'PASS', null],
    [' +12.50 ', 'PASS', null],
    ['1.25e1', 'PASS', null],
    ['NaN', 'FAIL', 'CELL_NOT_NUMERIC'],
    ['Infinity', 'FAIL', 'CELL_NOT_NUMERIC'],
    ['"12,5"', 'FAIL', 'CELL_NOT_NUMERIC'],
    ['$12.5', 'FAIL', 'CELL_NOT_NUMERIC'],
    ['0x0C', 'FAIL', 'CELL_NOT_NUMERIC'],
    ['""', 'FAIL', 'CELL_EMPTY'],
  ])('CSV %s → %s %s', (source, outcome, code) => {
    expect(verdict(csv(source, number('A1', 12.5)))).toEqual([outcome, code]);
  });

  it('valida la agrupación de miles', () => {
    const run = (source: string): string => csv(source, number('A1', 1234567.8), { thousandsSeparator: ',', delimiter: ';' }).verdict;
    expect(run('1,234,567.8')).toBe('PASS');
    expect(run('12,34567.8')).toBe('FAIL');
  });

  it('INDETERMINATE con fórmula sin caché', () => {
    expect(verdict(xlsx(uncached, number('A1', 1)))).toEqual(['INDETERMINATE', 'FORMULA_WITHOUT_CACHED_VALUE']);
  });
});

describe('sheet.noFormulaErrors', () => {
  const errors = ['#REF!', '#DIV/0!', '#VALUE!', '#NAME?', '#N/A', '#NUM!', '#NULL!'];
  const book: WorkbookSpec = {
    sheets: [
      { name: 'Ok', rows: inlineRows([['texto #REF! citado', 1]]) },
      { name: 'Mal', state: 'hidden', rows: `<row r="1">${errors.map((value, i) => `<c r="${'ABCDEFG'[i]}1" t="e"><f>X</f><v>${value}</v></c>`).join('')}</row>` },
    ],
  };
  const clean = (rest = {}): SpreadsheetAssertion => ({ type: 'sheet.noFormulaErrors', ...rest });

  it('detecta los siete errores por tipo de celda, en libro, hoja y rango', () => {
    expect(xlsx(book, clean())).toMatchObject({
      verdict: 'FAIL',
      code: 'FORMULA_ERRORS_FOUND',
      actual: { formulaErrors: 7, cellsChecked: 9, errors: errors.map((value, i) => ({ sheet: 'Mal', cell: `${'ABCDEFG'[i]}1`, value })) },
    });
    expect(xlsx(book, clean({ sheet: 'Ok' })).verdict).toBe('PASS');
    expect(xlsx(book, clean({ sheet: 'Mal', range: 'C2:B1' })).actual).toMatchObject({ formulaErrors: 2 });
  });

  it('en CSV los reconoce por su texto', () => {
    expect(csv('a,#REF!\n #N/A ,ver #REF!', clean())).toMatchObject({
      verdict: 'FAIL',
      actual: { errors: [{ sheet: null, cell: 'B1', value: '#REF!' }, { sheet: null, cell: 'A2', value: '#N/A' }] },
    });
    expect(csv('a,b', clean()).verdict).toBe('PASS');
  });

  it('no acredita ausencia de errores en ámbitos vacíos o con fórmulas sin resultado', () => {
    expect(verdict(csv('', clean()))).toEqual(['INDETERMINATE', 'SCOPE_EMPTY']);
    expect(verdict(csv('a', clean({ range: 'D4:E5' })))).toEqual(['INDETERMINATE', 'SCOPE_EMPTY']);
    expect(xlsx(uncached, clean())).toMatchObject({
      verdict: 'INDETERMINATE',
      code: 'FORMULA_WITHOUT_CACHED_VALUE',
      reason: '1 fórmulas sin resultado fiable; la primera está en S!A1',
    });
    expect(verdict(xlsx(stale, clean()))).toEqual(['INDETERMINATE', 'FORMULA_CACHE_STALE']);
  });

  it('acota el listado sin perder el total', () => {
    const evidence = validateXlsx(buildXlsx(book), { assertions: [clean()], limits: { maxReportedFindings: 2 } });
    expect(only(evidence).actual).toMatchObject({ formulaErrors: 7, errors: [{ cell: 'A1' }, { cell: 'B1' }] });
  });

  it('ERROR con rango inválido', () => {
    expect(xlsx(book, clean({ range: 'A1:B2:C3', sheet: 'Ok' })).reason).toBe('range debe ser un rango A1 válido');
  });
});

describe('sheet.schema', () => {
  const schema = (columns: ColumnSchema[], rest = {}): SpreadsheetAssertion => ({ type: 'sheet.schema', columns, ...rest });
  const violations = (result: AssertionResult): unknown[] => {
    const actual = result.actual as { violations: { cell: string | null; rule: string }[] };
    return actual.violations.map(({ cell, rule }) => [cell, rule]);
  };

  it('valida todos los tipos en CSV', () => {
    const columns: ColumnSchema[] = [
      { header: 'folio', type: 'regex', pattern: '^A-\\d{3}$', unique: true },
      { header: 'monto', type: 'number', min: 0 },
      { header: 'piezas', type: 'integer', max: 10 },
      { header: 'activo', type: 'boolean' },
      { header: 'fecha', type: 'date', min: '2026-01-01' },
      { header: 'estado', type: 'enum', values: ['alta', 'baja'] },
      { header: 'nota', type: 'string', nullable: true, maxLength: 4 },
      { header: 'opcional', type: 'string', required: false },
    ];
    const head = 'folio,monto,piezas,activo,fecha,estado,nota\n';
    expect(csv(`${head}A-001,1.5,3,true,2026-01-01,alta,\nA-002,0,10,FALSE,2026-05-05T10:00,baja,ñandú`.replace('ñandú', 'ñand'), schema(columns)).verdict).toBe('PASS');
    const bad = csv(`${head}A-001,-1,3.5,si,2025-12-31,otra,larga\nA-001,x,11,,31/12/2026,,\nB,1,1,true,2026-02-30,alta,`, schema(columns));
    expect(verdict(bad)).toEqual(['FAIL', 'SCHEMA_VIOLATIONS']);
    expect(violations(bad)).toEqual([
      ['A3', 'unique'], ['A4', 'pattern'],
      ['B2', 'min'], ['B3', 'type'],
      ['C2', 'type'], ['C3', 'max'],
      ['D2', 'type'], ['D3', 'nullable'],
      ['E2', 'min'], ['E3', 'type'], ['E4', 'type'],
      ['F2', 'enum'], ['F3', 'nullable'],
      ['G2', 'maxLength'],
    ]);
    expect((bad.actual as { violations: unknown[] }).violations[0]).toEqual({
      cell: 'A3',
      column: 'folio',
      rule: 'unique',
      expected: 'valor sin repetir',
      actual: { value: 'A-001', firstSeen: 'A2' },
    });
  });

  it('admite un formato de fecha explícito', () => {
    const run = (dateFormat: string): AssertionResult => csv('f\n31/12/2026', schema([{ header: 'f', type: 'date', dateFormat }]));
    expect(run('DD/MM/YYYY').verdict).toBe('PASS');
    expect(run('MM/DD/YYYY').verdict).toBe('FAIL');
    expect(run('DD/MM')).toMatchObject({
      verdict: 'ERROR',
      reason: 'columns[0].dateFormat debe combinar YYYY, MM, DD y opcionalmente HH, mm, ss con separadores',
    });
  });

  it('en XLSX exige el tipo real de la celda', () => {
    const book = single(
      `<row r="1"><c r="A1" t="inlineStr"><is><t>n</t></is></c><c r="B1" t="inlineStr"><is><t>f</t></is></c></row>
       <row r="2"><c r="A2"><v>1</v></c><c r="B2" s="1"><v>46023</v></c></row>
       <row r="3"><c r="A3" t="inlineStr"><is><t>1</t></is></c><c r="B3"><v>46023</v></c></row>
       <row r="4"><c r="A4" t="e"><v>#REF!</v></c><c r="B4" t="inlineStr"><is><t>2026-01-01</t></is></c></row>
       <row r="5"><c r="A5" s="1"><v>5</v></c></row>`,
      { styles: '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs>' },
    );
    const result = xlsx(book, schema([{ header: 'n', type: 'number' }, { column: 'B', type: 'date' }]));
    expect(violations(result)).toEqual([['A3', 'type'], ['A4', 'type'], ['A5', 'type'], ['B3', 'type'], ['B4', 'type'], ['B5', 'nullable']]);
  });

  it('reporta columnas ausentes y encabezados repetidos', () => {
    const result = csv('a,a\n1,2', schema([{ header: 'a', type: 'string' }, { header: 'z', type: 'string' }, { column: 'F', type: 'string' }]));
    expect(violations(result)).toEqual([[null, 'uniqueHeader'], [null, 'required'], [null, 'required']]);
  });

  it('INDETERMINATE sin filas, sin columnas evaluadas o con fórmulas sin caché', () => {
    const column: ColumnSchema = { header: 'a', type: 'string' };
    expect(verdict(csv('a\n', schema([column])))).toEqual(['INDETERMINATE', 'SCHEMA_NO_DATA_ROWS']);
    expect(verdict(csv('a\n', schema([column], { allowEmpty: true })))).toEqual(['PASS', null]);
    expect(verdict(csv('b\n1', schema([{ ...column, required: false }])))).toEqual(['INDETERMINATE', 'SCOPE_EMPTY']);
    const result = xlsx(uncached, schema([{ column: 'A', type: 'number' }, { column: 'B', type: 'number' }], { headerRow: 0 }));
    expect(result).toMatchObject({ verdict: 'INDETERMINATE', code: 'FORMULA_WITHOUT_CACHED_VALUE', actual: { unresolved: [{ cell: 'A1' }] } });
  });

  it('ERROR con definiciones inválidas', () => {
    const reason = (column: object, rest = {}): string | null => csv('a\n1', schema([column as ColumnSchema], rest)).reason;
    expect(reason({ type: 'string' })).toBe('columns[0].header o column es obligatorio, y solo uno de los dos');
    expect(reason({ header: 'a', type: 'texto' })).toBe('columns[0].type debe ser uno de: string, number, integer, boolean, date, enum, regex');
    expect(reason({ header: 'a', type: 'string', min: 1 })).toBe('Propiedad desconocida: columns[0].min');
    expect(reason({ header: 'a', type: 'number', min: 2, max: 1 })).toBe('columns[0].min no puede ser mayor que max');
    expect(reason({ header: 'a', type: 'enum', values: [] })).toBe('columns[0].values debe ser una lista no vacía');
    expect(reason({ header: 'a', type: 'string' }, { headerRow: 0 })).toBe('headerRow no puede ser 0 si hay columnas identificadas por header');
    expect(csv('a\n1', schema([{ header: 'a', type: 'regex', pattern: '[' }])).code).toBe('REGEX_INVALID');
  });
});
