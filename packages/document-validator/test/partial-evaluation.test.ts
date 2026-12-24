import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  FORMULA_ERRORS_BY_LANGUAGE,
  serializeEvidence,
  validateCsv,
  validateXlsx,
  type AssertionResult,
  type ColumnSchema,
  type DocumentEvidence,
  type JsonValue,
  type SpreadsheetAssertion,
} from '../src/index.js';

import { only, outcome } from './helpers/results.js';
import { buildXlsx, inlineCell, type WorkbookSpec } from './helpers/xlsx-builder.js';

const xlsx = (spec: WorkbookSpec, assertion: SpreadsheetAssertion): AssertionResult => only(validateXlsx(buildXlsx(spec), { assertions: [assertion] }));
const single = (rows: string, extra: Partial<WorkbookSpec> = {}): WorkbookSpec => ({ sheets: [{ name: 'S', rows }], ...extra });
const csv = (source: string, assertion: SpreadsheetAssertion): AssertionResult => only(validateCsv(Buffer.from(source), { assertions: [assertion] }));

describe('sheet.schema con encabezados sin valor fiable', () => {
  const table = (header: string, extra: Partial<WorkbookSpec> = {}): WorkbookSpec =>
    single(`<row r="1">${inlineCell('A1', 'id')}${header}</row><row r="2">${inlineCell('A2', 1)}${inlineCell('B2', 'texto')}</row>`, extra);
  const uncached = table('<c r="B1"><f>C1</f></c>');
  const id: ColumnSchema = { header: 'id', type: 'number' };
  const schema = (...columns: ColumnSchema[]): SpreadsheetAssertion => ({ type: 'sheet.schema', columns });
  const UNRESOLVED = { verdict: 'INDETERMINATE', code: 'SCHEMA_HEADER_UNRESOLVED' };

  it('INDETERMINATE si una columna declarada podría estar bajo un encabezado sin caché', () => {
    expect(xlsx(uncached, schema(id, { header: 'monto', type: 'number', required: false }))).toMatchObject({
      ...UNRESOLVED,
      reason: 'No se pudieron evaluar 2 de 2 columnas: hay encabezados sin valor fiable (B1)',
      actual: { columnsChecked: 0, columnsUndecided: ['id', 'monto'] },
    });
    // Tampoco se puede afirmar que falte una obligatoria, ni que "id" no esté repetida.
    expect(xlsx(uncached, schema({ header: 'monto', type: 'number' }))).toMatchObject(UNRESOLVED);
    expect(xlsx(uncached, schema(id))).toMatchObject(UNRESOLVED);
  });

  it('INDETERMINATE si el libro pide recalcular el encabezado', () => {
    const stale = table('<c r="B1" t="str"><f>C1</f><v>otro</v></c>', { calcPr: '<calcPr fullCalcOnLoad="1"/>' });
    expect(xlsx(stale, schema({ header: 'monto', type: 'number', required: false }))).toMatchObject(UNRESOLVED);
  });

  it.each([
    ['celda de error', '<c r="B1" t="e"><f>C1</f><v>#REF!</v></c>'],
    ['texto con fórmula', '<c r="B1" t="str"><f>C1</f><v>#REF!</v></c>'],
    ['texto sin fórmula', '<c r="B1" t="str"><v>#¡REF!</v></c>'],
    ['texto en línea', inlineCell('B1', '#N/D')],
  ])('un encabezado con error (%s) queda sin resolver, como una fórmula sin caché', (_, header) => {
    const broken = table(header);
    expect(xlsx(broken, schema(id, { header: 'monto', type: 'number', required: false }))).toMatchObject({
      ...UNRESOLVED,
      reason: 'No se pudieron evaluar 2 de 2 columnas: hay encabezados sin valor fiable (B1)',
      actual: { columnsChecked: 0, columnsUndecided: ['id', 'monto'] },
    });
    expect(xlsx(broken, schema(id, { header: 'monto', type: 'number' }))).toMatchObject(UNRESOLVED);
    expect(xlsx(broken, schema(id))).toMatchObject(UNRESOLVED);
    expect(xlsx(broken, schema({ column: 'A', type: 'number' }))).toMatchObject({ verdict: 'PASS' });
    expect(xlsx(broken, { type: 'sheet.headers', headers: ['id'], allowExtra: true })).toMatchObject(UNRESOLVED);
  });

  it.each(['#¡REF!', '#REF!', '#N/D', 'Err:502', '#REF!\u200B'])('CSV: el encabezado %s no demuestra que falte una columna', (header) => {
    const source = `id,${header}\n1,texto`;
    expect(csv(source, schema(id, { header: 'monto', type: 'number', required: false }))).toMatchObject(UNRESOLVED);
    expect(csv(source, { type: 'sheet.headers', headers: ['id'], allowExtra: true })).toMatchObject(UNRESOLVED);
    expect(csv(source, { type: 'sheet.headers', headers: ['id', 'monto'] })).toMatchObject(UNRESOLVED);
    expect(csv(source, { type: 'sheet.noFormulaErrors' })).toMatchObject({ code: 'FORMULA_ERRORS_FOUND' });
  });

  it('una columna opcional no se da por ausente si un encabezado se ve igual', () => {
    const optional = (header: string): SpreadsheetAssertion => schema(id, { header, type: 'number', required: false });
    for (const [declared, present] of [['monto', 'mon\u200Bto'], ['monto total', 'monto\u00A0total'], ['número', 'número'.normalize('NFD')], ['oficina', 'o\uFB01cina']]) {
      const result = csv(`id,${present}\n1,texto`, optional(declared));
      expect(result).toMatchObject({ ...UNRESOLVED, actual: { columnsUndecided: [declared] } });
      expect(result.reason).toContain('El encabezado B1 se ve igual');
    }
    expect(csv('id,Monto\n1,texto', optional('monto')).verdict).toBe('PASS');
  });

  it('un incumplimiento concluyente sigue siendo FAIL', () => {
    expect(xlsx(uncached, schema({ header: 'id', type: 'string' }))).toMatchObject({ verdict: 'FAIL', code: 'SCHEMA_VIOLATIONS' });
  });

  it('las columnas por letra no dependen de los encabezados', () => {
    expect(xlsx(uncached, schema({ column: 'A', type: 'number' }))).toMatchObject({ verdict: 'PASS', actual: { columnsChecked: 1 } });
  });

  it('PASS cubre todas las columnas declaradas y nombra las opcionales ausentes', () => {
    expect(csv('id\n1', schema(id, { header: 'nota', type: 'string', required: false }))).toMatchObject({
      verdict: 'PASS',
      actual: { columnsChecked: 2, optionalColumnsAbsent: ['nota'] },
    });
  });
});

describe('sheet.noFormulaErrors más allá de t="e"', () => {
  const clean = (rest = {}): SpreadsheetAssertion => ({ type: 'sheet.noFormulaErrors', ...rest });
  const FOUND = { verdict: 'FAIL', code: 'FORMULA_ERRORS_FOUND' };

  it('reconoce el error guardado como texto en una celda con fórmula', () => {
    const inline = single('<row r="1"><c r="A1" t="str"><f>#REF!+1</f><v>#REF!</v></c></row>');
    expect(xlsx(inline, clean())).toMatchObject({ ...FOUND, actual: { errors: [{ sheet: 'S', cell: 'A1', value: '#REF!' }] } });
    const shared = single('<row r="1"><c r="A1" t="s"><f>B1</f><v>0</v></c></row>', { shared: '<si><t>#¡VALOR!</t></si>' });
    expect(xlsx(shared, clean())).toMatchObject(FOUND);
    // El mismo error tampoco es una cadena válida para el esquema.
    expect(xlsx(inline, { type: 'sheet.schema', headerRow: 0, columns: [{ column: 'A', type: 'string' }] })).toMatchObject({ code: 'SCHEMA_VIOLATIONS' });
  });

  it('un texto sin fórmula en XLSX no es un error de fórmula', () => {
    expect(xlsx(single(`<row r="1">${inlineCell('A1', '#REF!')}</row>`), clean()).verdict).toBe('PASS');
  });

  it.each(['#¡REF!', '#¿NOMBRE?', '#¡DIV/0!', '#¡VALOR!', '#N/D', '#¡NUM!', '#¡NULO!', '#¡DESBORDAMIENTO!', '#SPILL!', 'Err:502', ' #n/d\u00a0', '#¡REF!'.normalize('NFD')])(
    'CSV: %s',
    (value) => {
      expect(csv(`total,${value}`, clean())).toMatchObject({ ...FOUND, actual: { formulaErrors: 1 } });
    },
  );

  it('no confunde textos parecidos', () => {
    expect(csv('#1,N/D,#hashtag,ver #¡REF!,Err:5,#¡OLE!', clean()).verdict).toBe('PASS');
  });

  it('la lista es ampliable por aserción', () => {
    const german = { errorValues: ['#BEZUG!'] };
    expect(csv('a,#bezug!', clean()).verdict).toBe('PASS');
    expect(csv('a,#bezug!', clean(german))).toMatchObject(FOUND);
    expect(csv('a,#¡REF!', clean(german))).toMatchObject(FOUND);
    expect(xlsx(single('<row r="1"><c r="A1" t="str"><f>B1</f><v>#BEZUG!</v></c></row>'), clean(german))).toMatchObject(FOUND);
    expect(csv('a', clean({ errorValues: [] })).code).toBe('ASSERTION_INVALID');
    expect(FORMULA_ERRORS_BY_LANGUAGE.es).toContain('#¿NOMBRE?');
  });

  it('INDETERMINATE si el libro tiene hojas de macro sin leer', () => {
    const book: WorkbookSpec = { sheets: [{ name: 'S', rows: `<row r="1">${inlineCell('A1', 1)}</row>` }, { name: 'M', type: 'xlMacrosheet', rows: '' }] };
    expect(xlsx(book, clean())).toMatchObject({ verdict: 'INDETERMINATE', code: 'SHEET_NOT_A_WORKSHEET' });
    expect(xlsx(book, clean({ sheet: 'S' })).verdict).toBe('PASS');
  });
});

describe('evidencia acotada', () => {
  const long = 'a'.repeat(900_000);
  const column = (values: number, shared: string): Buffer =>
    buildXlsx(single(Array.from({ length: values }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>0</v></c></row>`).join(''), { shared: `<si><t>${shared}</t></si>` }));
  const numeric: SpreadsheetAssertion = { type: 'sheet.schema', headerRow: 0, columns: [{ column: 'A', type: 'number' }] };

  it('una cadena enorme repetida no impide serializar (el caso que lanzaba RangeError)', () => {
    // Con el límite de cadena por defecto ni siquiera se lee; ampliado, la evidencia la recorta.
    const bytes = column(101, 'a'.repeat(6_000_000));
    expect(outcome(validateXlsx(bytes, { assertions: [numeric] }))).toEqual(['ERROR', 'LIMIT_STRING_LENGTH']);
    const evidence = validateXlsx(bytes, { assertions: [numeric], limits: { maxStringLength: 10_000_000 } });
    expect(evidence).toMatchObject({ verdict: 'FAIL', code: 'SCHEMA_VIOLATIONS' });
    expect(serializeEvidence(evidence).length).toBeLessThan(500_000);
  });

  it('marca lo truncado con su longitud y el SHA-256 del valor completo', () => {
    const evidence = validateXlsx(column(1, long), { assertions: [{ type: 'sheet.cell', cell: 'A1', equals: 'b' }] });
    const { value } = only(evidence).actual as { value: string };
    const sha256 = createHash('sha256').update(long).digest('hex');
    expect(value).toBe(`${'a'.repeat(2_048)}… [truncado: 900000 caracteres, sha256 ${sha256}]`);
  });

  it('acota también listas, motivos y el total entre muchas aserciones, sin perder veredictos', () => {
    const wide = validateCsv(Buffer.from('x,'.repeat(5_000)), { assertions: [{ type: 'sheet.headers', headers: ['y'] }] });
    expect(only(wide).actual).toHaveLength(1_001);
    const { reason } = only(validateCsv(Buffer.from('x'), { assertions: [{ type: 'sheet.headers', headers: [long] }] }));
    expect(reason?.length).toBeLessThan(3_000);

    const source = Buffer.from(Array.from({ length: 100 }, (_, i) => `${i}${'z'.repeat(5_000)}`).join('\n'));
    const many = validateCsv(source, { assertions: Array.from({ length: 200 }, (_, i) => ({ ...numeric, id: `n${i}` })) });
    expect(many.counts.FAIL).toBe(200);
    expect(many.assertions.every((item) => item.code === 'SCHEMA_VIOLATIONS')).toBe(true);
    expect(serializeEvidence(many).length).toBeLessThan(40 * 1024 * 1024);
  }, 20_000);

  it('serializar no lanza ni con una evidencia ajena imposible, y nunca la presenta como PASS', () => {
    const evidence = validateCsv(Buffer.from('a'), { assertions: [{ type: 'csv.wellFormed' }] });
    expect(evidence.verdict).toBe('PASS');
    const cyclic: JsonValue[] = [];
    cyclic.push(cyclic);
    const impossible: DocumentEvidence = { ...evidence, assertions: [{ ...only(evidence), actual: cyclic }] };
    expect(JSON.parse(serializeEvidence(impossible))).toMatchObject({ verdict: 'ERROR', code: 'LIMIT_EVIDENCE_SIZE' });
  });
});
