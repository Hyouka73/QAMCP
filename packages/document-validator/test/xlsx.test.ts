import { describe, expect, it } from 'vitest';

import { readXlsx, validateXlsx, type Cell, type Workbook } from '../src/index.js';

import { buildXlsx, buildZip, inlineRows, xlsxParts, type WorkbookSpec, type ZipPart } from './helpers/xlsx-builder.js';

function read(bytes: Uint8Array, options = {}): Workbook {
  const result = readXlsx(bytes, options);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.reason}`);
  return result.value;
}
function failure(bytes: Uint8Array, limits = {}): string {
  const result = readXlsx(bytes, {}, limits);
  return result.ok ? 'OK' : result.error.code;
}
const cellsOf = (workbook: Workbook, index = 0): Cell[] => [...workbook.sheets[index].cells()];

/** Estructura de Excel: cadenas compartidas, estilos y atributos de fila. */
const excel: WorkbookSpec = {
  workbookPr: '<workbookPr defaultThemeVersion="166925"/>',
  sheets: [
    {
      name: 'Datos &amp; más',
      rows:
        '<row r="1" spans="1:3" ht="15"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" s="3"/></row>' +
        '<row r="3"><c r="A3"><v>1234.5</v></c><c r="B3" s="1"><v>46023</v></c><c r="C3" s="2"><v>46023.75</v></c>' +
        '<c r="D3" t="b"><v>1</v></c><c r="E3"><f>SUM(A3:A3)</f><v>1234.5</v></c><c r="F3" t="str"><f>"a"&amp;"b"</f><v>ab</v></c>' +
        '<c r="G3" t="e"><f>1/0</f><v>#DIV/0!</v></c><c r="H3"><f t="shared" si="0"/><v>7</v></c><c r="I3"><f>A9</f></c><c r="AA3"><v>1E-3</v></c></row>',
    },
    { name: 'Oculta', state: 'hidden', rows: '' },
    { name: 'Interna', state: 'veryHidden', rows: '<row><c><v>1</v></c><c><v>2</v></c></row><row><c><v>3</v></c></row>' },
    { name: 'Grafico', type: 'chartsheet', rows: '' },
  ],
  shared:
    '<si><t xml:space="preserve"> Folio </t></si>' +
    '<si><r><t>Mon</t></r><r><rPr><b/></rPr><t xml:space="preserve">to &#x24;</t></r><rPh sb="0" eb="1"><t>fonetico</t></rPh></si>',
  styles:
    '<numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy\\ hh:mm"/><numFmt numFmtId="165" formatCode="[Red]&quot;dias&quot;\\ 0.00"/></numFmts>' +
    '<cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs>',
};

describe('lectura de XLSX', () => {
  const workbook = read(buildXlsx(excel));

  it('conserva nombres, orden y estado de las hojas', () => {
    expect(workbook.sheets.map(({ name, state, isWorksheet }) => [name, state, isWorksheet])).toEqual([
      ['Datos & más', 'visible', true],
      ['Oculta', 'hidden', true],
      ['Interna', 'veryHidden', true],
      ['Grafico', 'visible', false],
    ]);
  });

  it('resuelve cadenas compartidas con texto enriquecido, espacios y sin fonética', () => {
    expect(workbook.sheets[0].cell(1, 1).value).toBe(' Folio ');
    expect(workbook.sheets[0].cell(1, 2).value).toBe('Monto $');
  });

  it('calcula la extensión real e ignora <dimension> y celdas solo con estilo', () => {
    expect([workbook.sheets[0].rowCount, workbook.sheets[0].columnCount]).toEqual([3, 27]);
    expect(workbook.sheets[0].cell(1, 3).type).toBe('empty');
    expect(workbook.sheets[1].rowCount).toBe(0);
  });

  it('interpreta cada tipo de celda, fechas con valor crudo y fórmulas con su caché', () => {
    const row = (column: number): Cell => workbook.sheets[0].cell(3, column);
    expect(row(1)).toMatchObject({ type: 'number', value: 1234.5, isDate: false, formula: null, cache: 'none' });
    expect(row(2)).toMatchObject({ type: 'number', value: 46023, isDate: true, isoDate: '2026-01-01' });
    expect(row(3)).toMatchObject({ value: 46023.75, isDate: true, isoDate: '2026-01-01T18:00:00' });
    expect(row(4)).toMatchObject({ type: 'boolean', value: true });
    expect(row(5)).toMatchObject({ value: 1234.5, formula: 'SUM(A3:A3)', cache: 'valid' });
    expect(row(6)).toMatchObject({ type: 'string', value: 'ab', formula: '"a"&"b"' });
    expect(row(7)).toMatchObject({ type: 'error', value: '#DIV/0!' });
    expect(row(8)).toMatchObject({ value: 7, formula: '', cache: 'valid' });
    expect(row(9)).toMatchObject({ type: 'empty', formula: 'A9', cache: 'missing' });
    expect(row(27)).toMatchObject({ value: 0.001, raw: '1E-3' });
  });

  it('acepta filas y celdas sin atributo r', () => {
    expect(cellsOf(workbook, 2).map(({ row, column, value }) => [row, column, value])).toEqual([[1, 1, 1], [1, 2, 2], [2, 1, 3]]);
  });

  it('lee cadenas en línea, recorta sin xml:space y decodifica _xHHHH_', () => {
    const rows =
      '<row r="1"><c r="A1" t="inlineStr"><is><t> recorta </t></is></c><c r="B1" t="inlineStr"><is><r><t>a_x000A_b</t></r><r><t>_x005F_x000A_</t></r></is></c>' +
      '<c r="C1" t="d"><v>2026-02-03T00:00:00</v></c><c r="D1" t="str"><f>""</f><v></v></c></row>';
    const sheet = read(buildXlsx({ sheets: [{ name: 'S', rows }] })).sheets[0];
    expect(sheet.cell(1, 1).value).toBe('recorta');
    expect(sheet.cell(1, 2).value).toBe('a\nb_x000A_');
    expect(sheet.cell(1, 3)).toMatchObject({ isDate: true, isoDate: '2026-02-03' });
    expect(sheet.cell(1, 4)).toMatchObject({ type: 'string', value: '', cache: 'valid' });
  });

  it('respeta el sistema de fechas 1904 y el 29/02/1900 ficticio', () => {
    const styles = '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs>';
    const rows = '<row r="1"><c r="A1" s="1"><v>59</v></c><c r="B1" s="1"><v>60</v></c><c r="C1" s="1"><v>61</v></c></row>';
    const iso = (workbookPr: string): (string | null)[] =>
      cellsOf(read(buildXlsx({ sheets: [{ name: 'S', rows }], styles, workbookPr }))).map((cell) => cell.isoDate);
    expect(iso('')).toEqual(['1900-02-28', null, '1900-03-01']);
    expect(iso('<workbookPr date1904="1"/>')).toEqual(['1904-02-29', '1904-03-01', '1904-03-02']);
  });

  it('marca la caché como dudosa con fullCalcOnLoad, salvo que se acepte', () => {
    const bytes = buildXlsx({ sheets: [{ name: 'S', rows: '<row r="1"><c r="A1"><f>1+1</f><v>0</v></c></row>' }], calcPr: '<calcPr fullCalcOnLoad="1"/>' });
    expect(cellsOf(read(bytes))[0].cache).toBe('stale');
    expect(cellsOf(read(bytes, { trustStaleFormulaCache: true }))[0].cache).toBe('valid');
  });

  it('acepta prefijos de espacio de nombres y tamaños ZIP64 en el directorio', () => {
    const parts = xlsxParts({ sheets: [{ name: 'S', rows: '' }] }).map((part): ZipPart => {
      if (part.name !== 'xl/worksheets/sheet1.xml') return { ...part, zip64: true };
      return { ...part, data: '<x:worksheet xmlns:x="m"><x:sheetData><x:row r="1"><x:c r="A1"><x:v>5</x:v></x:c></x:row></x:sheetData></x:worksheet>' };
    });
    expect(cellsOf(read(buildZip(parts)))[0].value).toBe(5);
  });
});

describe('XLSX inválidos u hostiles', () => {
  const base: WorkbookSpec = { sheets: [{ name: 'S', rows: inlineRows([['a', 1]]) }] };
  const patched = (name: string, patch: Partial<ZipPart>): Buffer =>
    buildZip(xlsxParts(base).map((part) => (part.name === name ? { ...part, ...patch } : part)));
  const sheet = 'xl/worksheets/sheet1.xml';
  const withRows = (rows: string): Buffer => buildXlsx({ sheets: [{ name: 'S', rows }] });

  it('rechaza formatos no soportados con su propio código', () => {
    const ole = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(600)]);
    expect(readXlsx(ole)).toEqual({
      ok: false,
      error: { code: 'XLS_LEGACY_UNSUPPORTED', severity: 'error', reason: 'Formato no soportado: libro binario antiguo .xls' },
    });
    expect(failure(Buffer.concat([ole, Buffer.from('EncryptedPackage', 'utf16le')]))).toBe('XLSX_ENCRYPTED');
    const xlsb = xlsxParts(base).map((part) => ({ ...part, data: String(part.data).replace('xl/workbook.xml"', 'xl/workbook.bin"') }));
    expect(failure(buildZip(xlsb))).toBe('XLSB_UNSUPPORTED');
    expect(failure(buildZip([{ name: 'mimetype', data: 'application/vnd.oasis.opendocument.spreadsheet' }]))).toBe('SPREADSHEET_FORMAT_UNSUPPORTED');
    expect(failure(patched('xl/workbook.xml', { data: '<document/>' }))).toBe('SPREADSHEET_FORMAT_UNSUPPORTED');
  });

  it('detecta ZIP corrupto, truncado, cifrado, con CRC o tamaño falsos', () => {
    const good = buildXlsx(base);
    expect(failure(Buffer.from('no es un zip'))).toBe('ZIP_INVALID');
    expect(failure(good.subarray(0, good.length - 30))).toBe('ZIP_INVALID');
    expect(failure(patched(sheet, { crc: 1 }))).toBe('ZIP_CRC_MISMATCH');
    expect(failure(patched(sheet, { declaredSize: 5 }))).toBe('ZIP_INVALID');
    expect(failure(patched(sheet, { flags: 1 }))).toBe('ZIP_ENTRY_ENCRYPTED');
    expect(failure(patched(sheet, { method: 12 }))).toBe('ZIP_METHOD_UNSUPPORTED');
    expect(failure(buildZip([...xlsxParts(base), { name: 'XL/workbook.xml', data: 'x' }]))).toBe('ZIP_INVALID');
    expect(failure(buildZip(xlsxParts(base).filter((part) => part.name !== sheet)))).toBe('XLSX_PART_MISSING');
  });

  it('detiene bombas zip aunque el tamaño declarado mienta', () => {
    const data = Buffer.alloc(5_000_000, 32);
    expect(failure(patched(sheet, { data }), { maxEntryBytes: 1_000_000 })).toBe('LIMIT_DECOMPRESSED_SIZE');
    expect(failure(patched(sheet, { data, declaredSize: 10 }), { maxEntryBytes: 1_000_000 })).toBe('LIMIT_DECOMPRESSED_SIZE');
    expect(failure(patched(sheet, { data }), { maxTotalBytes: 1_000_000 })).toBe('LIMIT_DECOMPRESSED_SIZE');
  });

  it('limita entradas, celdas y profundidad', () => {
    expect(failure(buildXlsx(base), { maxZipEntries: 3 })).toBe('LIMIT_ZIP_ENTRIES');
    expect(failure(buildXlsx(base), { maxCells: 1 })).toBe('LIMIT_CELLS');
    expect(failure(patched(sheet, { data: '<a>'.repeat(100) }))).toBe('LIMIT_DEPTH');
  });

  it.each([
    ['etiqueta sin cerrar', '<worksheet><sheetData>', 'XML_MALFORMED'],
    ['cierre cruzado', '<worksheet><a></worksheet></a>', 'XML_MALFORMED'],
    ['entidad desconocida', '<worksheet><a>&nope;</a></worksheet>', 'XML_MALFORMED'],
    ['atributo duplicado', '<worksheet a="1" a="2"/>', 'XML_MALFORMED'],
    ['dos raíces', '<worksheet/><worksheet/>', 'XML_MALFORMED'],
    ['DOCTYPE con entidades', '<!DOCTYPE x [<!ENTITY a "b">]><worksheet/>', 'XML_DOCTYPE_FORBIDDEN'],
    ['UTF-8 inválido', Buffer.from([0x3c, 0x61, 0x3e, 0xff]), 'XML_MALFORMED'],
    ['vacío', '', 'XML_MALFORMED'],
    ['otra raíz', '<chartsheet/>', 'XLSX_INVALID'],
  ])('XML: %s', (_, data, code) => {
    expect(failure(patched(sheet, { data }))).toBe(code);
  });

  it.each([
    ['índice compartido inexistente', '<row r="1"><c r="A1" t="s"><v>9</v></c></row>'],
    ['número inválido', '<row r="1"><c r="A1"><v>abc</v></c></row>'],
    ['tipo desconocido', '<row r="1"><c r="A1" t="zz"><v>1</v></c></row>'],
    ['celda duplicada', '<row r="1"><c r="A1"><v>1</v></c><c r="A1"><v>2</v></c></row>'],
    ['celda en otra fila', '<row r="1"><c r="A2"><v>1</v></c></row>'],
    ['fila fuera de rango', '<row r="0"/>'],
  ])('celdas: %s', (_, rows) => {
    expect(failure(withRows(rows))).toBe('XLSX_INVALID');
  });

  it('nunca lanza ante mutaciones deterministas', () => {
    const source = buildXlsx(excel);
    let seed = 11;
    const next = (limit: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % limit;
    };
    for (let round = 0; round < 400; round += 1) {
      const mutated = Buffer.from(source);
      for (let i = 0; i < 3; i += 1) mutated[next(mutated.length)] = next(256);
      const evidence = validateXlsx(mutated, { assertions: [{ type: 'sheet.names', mode: 'contains', names: ['Oculta'] }] });
      expect(['PASS', 'FAIL', 'ERROR']).toContain(evidence.verdict);
      expect(evidence.code).not.toBe('INTERNAL_ERROR');
    }
  });
});
