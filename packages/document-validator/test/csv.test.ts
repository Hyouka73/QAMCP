import { describe, expect, it } from 'vitest';

import { readCsv, validateCsv, type CsvOptions } from '../src/index.js';

import { only, outcome } from './helpers/results.js';

function table(source: string | Uint8Array, options: CsvOptions = {}): (string | null)[][] {
  const result = readCsv(Buffer.from(source), options);
  if (!result.ok) throw new Error(result.error.code);
  const [sheet] = result.value.sheets;
  return Array.from({ length: sheet.rowCount }, (_, r) =>
    Array.from({ length: sheet.columnCount }, (__, c) => sheet.cell(r + 1, c + 1).value as string | null),
  );
}
const failure = (source: string | Uint8Array, options: CsvOptions = {}, limits = {}): string => {
  const result = readCsv(Buffer.from(source), options, limits);
  return result.ok ? 'OK' : result.error.code;
};
const wellFormed = (source: string): ReturnType<typeof only> => only(validateCsv(Buffer.from(source), { assertions: [{ type: 'csv.wellFormed' }] }));

describe('lectura de CSV (RFC 4180)', () => {
  it.each([
    ['LF y CRLF mezclados', 'a,b\r\n1,2\n3,4', [['a', 'b'], ['1', '2'], ['3', '4']]],
    ['fin de línea final', 'a,b\n1,2\n', [['a', 'b'], ['1', '2']]],
    ['comillas escapadas', '"di ""hola""",x', [['di "hola"', 'x']]],
    ['delimitador y saltos embebidos', '"a,b","1\r\n2\n3"\nc,d', [['a,b', '1\r\n2\n3'], ['c', 'd']]],
    ['campos vacíos y delimitador final', 'a,,"",\n,1,2,3', [['a', null, null, null], [null, '1', '2', '3']]],
    ['BOM UTF-8 antes de comillas', '\uFEFF"ñ",b', [['ñ', 'b']]],
    ['espacios significativos', ' a , b ', [[' a ', ' b ']]],
    ['archivo vacío', '', []],
  ])('%s', (_, source, expected) => {
    expect(table(source)).toEqual(expected);
  });

  it('usa solo el delimitador configurado, sin autodetectar', () => {
    expect(table('a;b')).toEqual([['a;b']]);
    expect(table('a;b', { delimiter: ';' })).toEqual([['a', 'b']]);
    expect(table('a\tb', { delimiter: '\t' })).toEqual([['a', 'b']]);
  });

  it('decodifica windows-1252 y UTF-16LE solo si se piden', () => {
    const latin = Uint8Array.of(0x80, 0x2c, 0xf1);
    expect(failure(latin)).toBe('CSV_ENCODING_INVALID');
    expect(table(latin, { encoding: 'windows-1252' })).toEqual([['€', 'ñ']]);
    expect(table(Buffer.from('\uFEFFñ,b', 'utf16le'), { encoding: 'utf-16le' })).toEqual([['ñ', 'b']]);
  });

  it('tipifica comillas sin cerrar, texto tras comillas, binarios y límites', () => {
    expect(readCsv(Buffer.from('a,b\n"abierta,2\n3'))).toEqual({
      ok: false,
      error: { code: 'CSV_UNTERMINATED_QUOTE', severity: 'error', reason: 'Comillas sin cerrar en el campo que empieza en A2' },
    });
    expect(failure('"a"x,b')).toBe('CSV_INVALID_QUOTE');
    expect(failure('PK\u0003\u0004...')).toBe('CSV_BINARY_CONTENT');
    expect(failure('a\0b')).toBe('CSV_BINARY_CONTENT');
    expect(failure('a,b,c', {}, { maxCells: 2 })).toBe('LIMIT_CELLS');
    expect(failure('a', { delimiter: ',,' })).toBe('OPTIONS_INVALID');
    expect(failure('a', { decimalSeparator: ',', thousandsSeparator: ',' })).toBe('OPTIONS_INVALID');
  });
});

describe('csv.wellFormed', () => {
  it('PASS, FAIL con ubicación e INDETERMINATE si está vacío', () => {
    expect(wellFormed('a,b\n1,2')).toMatchObject({ verdict: 'PASS', actual: { problems: 0, rows: 2 } });
    expect(wellFormed('a,b\n1\n1,2,3\nx"y,2')).toMatchObject({
      verdict: 'FAIL',
      code: 'CSV_NOT_WELL_FORMED',
      location: { row: 2 },
      actual: {
        problems: 3,
        listed: [
          { code: 'CSV_RAGGED_ROW', row: 2, detail: 'La fila 2 tiene 1 campos; se esperaban 2' },
          { code: 'CSV_RAGGED_ROW', row: 3, detail: 'La fila 3 tiene 3 campos; se esperaban 2' },
          { code: 'CSV_STRAY_QUOTE', row: 4, detail: 'Comilla dentro de un campo sin entrecomillar en A4' },
        ],
      },
    });
    expect(wellFormed('a\rb')).toMatchObject({ verdict: 'FAIL', actual: { listed: [{ code: 'CSV_BARE_CR' }] } });
    expect(wellFormed('')).toMatchObject({ verdict: 'INDETERMINATE', code: 'SCOPE_EMPTY' });
  });

  it('ERROR en cada aserción si el CSV no se puede leer', () => {
    const evidence = validateCsv(Buffer.from('"x'), { assertions: [{ type: 'csv.wellFormed' }] });
    expect(outcome(evidence)).toEqual(['ERROR', 'CSV_UNTERMINATED_QUOTE']);
    expect(evidence.verdict).toBe('ERROR');
  });

  it('publica las irregularidades como observaciones del documento', () => {
    const evidence = validateCsv(Buffer.from('a,b\n1'), { assertions: [{ type: 'sheet.dimensions', rows: { equals: 2 } }] });
    expect(evidence.verdict).toBe('PASS');
    expect(evidence.issues).toEqual([{ code: 'CSV_RAGGED_ROW', severity: 'indeterminate', reason: 'La fila 2 tiene 1 campos; se esperaban 2' }]);
  });
});
