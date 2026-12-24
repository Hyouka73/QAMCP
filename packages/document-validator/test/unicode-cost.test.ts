import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  extractPdfText,
  readCsv,
  readXlsx,
  validateCsv,
  validatePdf,
  validateXlsx,
  type DocumentEvidence,
  type PdfAssertion,
  type SpreadsheetAssertion,
} from '../src/index.js';

import { IsolatedValidator } from './helpers/isolated.js';
import { classicPdf, documentObjects, skiaFont, utf16Hex, type Objects } from './helpers/pdf-builder.js';
import { outcome } from './helpers/results.js';
import { buildXlsx, inlineRows } from './helpers/xlsx-builder.js';

const MARKS_LIMIT = ['ERROR', 'LIMIT_COMBINING_MARKS'];
const PASS = ['PASS', null];
const MIB = 1024 * 1024;

/** Clases de combinación 230 y 220 alternas: obligan a reordenar la secuencia entera. */
const alternating = (count: number): string => '\u0301\u0316'.repeat(count / 2);
const hex = (text: string): string => utf16Hex(text).slice(5, -1);
const code = (index: number): string => (index + 1).toString(16).padStart(4, '0');

/** `shown` son índices de `targets`: lo que ToUnicode declara para cada código. */
function mappedPdf(targets: readonly string[], shown: readonly number[], extra: { content?: string; resources?: string; objects?: Objects } = {}): Buffer {
  const chars = targets.map((target, i) => `<${code(i)}> <${hex(target)}>`).join('\n');
  const strings: string[] = [];
  for (let at = 0; at < shown.length; at += 5_000) strings.push(`<${shown.slice(at, at + 5_000).map(code).join('')}> Tj`);
  const content = `BT /F4 1 Tf ${strings.join('\n')} ET ${extra.content ?? ''}`;
  return classicPdf(
    documentObjects([{ content, compress: true }], {
      fonts: '/F4 70 0 R /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
      resources: extra.resources,
      extra: { ...skiaFont(70, `${targets.length} beginbfchar\n${chars}\nendbfchar`), ...extra.objects },
    }),
  );
}
const expanded = (unit: string, characters: number): Buffer => {
  const target = unit.repeat(Math.floor(240 / unit.length));
  return mappedPdf(['a', target], [0, ...new Array<number>(Math.ceil(characters / target.length)).fill(1)]);
};

const pdf = (assertion: PdfAssertion): object => ({ kind: 'pdf', assertions: [assertion] });
const sheet = (kind: 'csv' | 'xlsx', assertion: SpreadsheetAssertion): object => ({ kind, assertions: [assertion] });
const absent: PdfAssertion = { type: 'pdf.textAbsent', text: 'undefined' };
const schema: SpreadsheetAssertion = { type: 'sheet.schema', columns: [{ header: 'id', type: 'string' }] };
const noErrors: SpreadsheetAssertion = { type: 'sheet.noFormulaErrors', errorValues: ['#MAL'] };
const table = (header: string, cell: string): Buffer => buildXlsx({ sheets: [{ name: 'S', rows: inlineRows([['id', header], ['1', cell]]) }] });

/** Muchas celdas que apuntan a la misma cadena compartida de casi 1 MiB. */
function sharedCells(count: number, body = ''): Buffer {
  const rows = Array.from({ length: count }, (_, i) => `<row r="${i + 2}"><c r="A${i + 2}" t="s">${body}<v>0</v></c></row>`).join('');
  return buildXlsx({ sheets: [{ name: 'S', rows: inlineRows([['id']]) + rows }], shared: `<si><t>${'中'.repeat(MIB)}</t></si>` });
}

describe('documentos pequeños con coste desmedido (proceso hijo con heap de 400 MB)', () => {
  let validator: IsolatedValidator;
  beforeAll(() => {
    validator = new IsolatedValidator();
  });
  afterAll(() => validator.dispose());

  /**
   * Con el arreglo tardan 7–35 ms; sin él, más de 50 s (el hijo se corta a los 60).
   * La cota de 2 s deja un margen de ~60× para máquinas cargadas y sigue lejos de lo que tardaba.
   */
  it.each([
    ['PDF con ToUnicode', () => expanded('\u0301\u0316', 320_000), pdf(absent)],
    ['PDF con marcas separadas por ignorables', () => expanded('\u0301\u0316\u034F', 320_000), pdf(absent)],
    ['CSV, encabezado', () => Buffer.from(`id,a${alternating(300_000)}\n1,2\n`), sheet('csv', schema)],
    ['CSV, celda', () => Buffer.from(`id,v\n1,a${alternating(300_000)}\n`), sheet('csv', noErrors)],
    ['CSV, dakuten de medio ancho entre marcas', () => Buffer.from(`id,a${'\uFF9E\u0301\u0316'.repeat(100_000)}\n1,2\n`), sheet('csv', schema)],
    ['XLSX, encabezado', () => table(`a${alternating(300_000)}`, '2'), sheet('xlsx', schema)],
  ])('marcas alternas: %s → ERROR inmediato', (_, build, request) => {
    const run = validator.run(build(), request);
    expect([run.verdict, run.code]).toEqual(MARKS_LIMIT);
    expect(run.ms).toBeLessThan(2_000);
  }, 90_000);

  /**
   * Cada repetición volvía a leer 1 MiB: 40–70 ms por anotación o tramo y 20–80 ms por celda, es decir,
   * más de 60 s con estos tamaños. Con el arreglo tardan 0,1–2,5 s; la cota de 10 s deja ~4×.
   */
  it.each([
    [
      '/ActualText reutilizado',
      () => mappedPdf(['a'], [0], { content: '/Span /P BDC EMC\n'.repeat(5_000), resources: '/Properties << /P 80 0 R >>', objects: { 80: `<< /ActualText (${'a'.repeat(1_000_000)}) >>` } }),
      pdf(absent),
      ['ERROR', 'LIMIT_TEXT_LENGTH'],
    ],
    [
      'nota de anotación reutilizada',
      () => {
        const note = { 80: '<< /Type /Annot /Subtype /Text /Contents 81 0 R >>', 81: `(${' '.repeat(1_000_000)})` };
        return classicPdf(documentObjects([{ content: 'BT /F1 9 Tf (a) Tj ET', extra: `/Annots [${'80 0 R '.repeat(5_000)}]` }], { extra: note }));
      },
      pdf(absent),
      ['ERROR', 'LIMIT_TEXT_LENGTH'],
    ],
    ['longitud de una cadena compartida', () => sharedCells(5_000), sheet('xlsx', { type: 'sheet.schema', columns: [{ header: 'id', type: 'string', minLength: 1 }] }), PASS],
    ['error de fórmula en una cadena compartida', () => sharedCells(5_000, '<f>1</f>'), sheet('xlsx', noErrors), PASS],
  ])('texto reutilizado: %s', (_, build, request, expected) => {
    const run = validator.run(build(), request);
    expect([run.verdict, run.code]).toEqual(expected);
    expect(run.ms).toBeLessThan(10_000);
  }, 90_000);

  it('miles de encabezados que comparten una cadena no agotan la memoria', () => {
    const columns = Array.from({ length: 600 }, (_, i) => `<c r="${i < 26 ? '' : String.fromCharCode(64 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}1" t="s"><v>0</v></c>`);
    const book = buildXlsx({ sheets: [{ name: 'S', rows: `<row r="1">${columns.join('')}</row>` }], shared: `<si><t>${'中'.repeat(MIB)}</t></si>` });
    const run = validator.run(book, sheet('xlsx', { type: 'sheet.headers', headers: ['中'.repeat(10)], allowExtra: true }));
    expect([run.verdict, run.code]).toEqual(['FAIL', 'HEADERS_MISMATCH']);
    const extra = buildXlsx({ sheets: [{ name: 'S', rows: `<row r="1"><c r="A1" t="inlineStr"><is><t>id</t></is></c>${columns.slice(1).join('')}</row>` }], shared: `<si><t>${'中'.repeat(MIB)}</t></si>` });
    const failed = validator.run(extra, sheet('xlsx', { type: 'sheet.headers', headers: ['id'] }));
    expect([failed.verdict, failed.code]).toEqual(['FAIL', 'HEADERS_MISMATCH']);
    expect(failed.peakMb).toBeLessThan(400);
  }, 90_000);

  it('millones de acentos sueltos no agotan la memoria', () => {
    const run = validator.run(expanded('´o', 9_000_000), pdf({ type: 'pdf.textAbsent', text: 'número' }));
    expect([run.verdict, run.code]).toEqual(PASS);
  }, 90_000);
});

describe('dónde se aplica maxCombiningMarks', () => {
  const run = (bytes: Uint8Array, assertion: PdfAssertion): [string, string | null] => outcome(validatePdf(bytes, { assertions: [assertion] }));
  const csv = (source: string, assertion: SpreadsheetAssertion): [string, string | null] => outcome(validateCsv(Buffer.from(source), { assertions: [assertion] }));
  const xlsx = (bytes: Uint8Array, assertion: SpreadsheetAssertion): [string, string | null] => outcome(validateXlsx(bytes, { assertions: [assertion] }));
  const hostile = `a${alternating(32)}`;

  it('en PDF alcanza a los cuatro tipos de aserción de texto y a la extracción', () => {
    const bytes = expanded('\u0301\u0316', 240);
    const assertions: PdfAssertion[] = [absent, { type: 'pdf.textContains', text: 'a' }, { type: 'pdf.textOrder', texts: ['a', 'b'] }, { type: 'pdf.textMatches', pattern: 'a' }];
    for (const assertion of assertions) expect(run(bytes, assertion)).toEqual(MARKS_LIMIT);
    expect(run(bytes, { type: 'pdf.pageCount', equals: 1 })).toEqual(PASS);
    expect(extractPdfText(bytes)).toMatchObject({ ok: false, error: { code: 'LIMIT_COMBINING_MARKS' } });
  });

  it('cuenta las marcas repartidas entre operadores y a ambos lados de un guion de corte', () => {
    const half = alternating(20);
    expect(run(mappedPdf(['a', half], [0, 1, 1]), absent)).toEqual(MARKS_LIMIT);
    expect(run(mappedPdf(['a', half, 'b'], [0, 1, 2, 1]), absent)).toEqual(PASS);
    const broken = `<${code(0)}${code(1)}${code(2)}> Tj 0 -20 Td <${code(1)}> Tj`;
    const targets = ['a', half, '\u00AD'].map((target, i) => `<${code(i)}> <${hex(target)}>`).join('\n');
    const bytes = classicPdf(documentObjects([{ content: `BT /F4 10 Tf 40 700 Td ${broken} ET` }], { fonts: '/F4 70 0 R', extra: skiaFont(70, `3 beginbfchar\n${targets}\nendbfchar`) }));
    expect(run(bytes, absent)).toEqual(MARKS_LIMIT);
  });

  it('en /ActualText y en metadatos', () => {
    const actual = mappedPdf(['a'], [0], { content: `/Span << /ActualText ${utf16Hex(hostile)} >> BDC BT /F1 9 Tf (b) Tj ET EMC` });
    expect(run(actual, absent)).toEqual(MARKS_LIMIT);
    const titled = classicPdf(documentObjects([{ content: '' }], { extra: { 90: `<< /Title ${utf16Hex(hostile)} >>` } }), '/Info 90 0 R');
    expect(run(titled, { type: 'pdf.metadata', key: 'Title', equals: 'x' })).toEqual(MARKS_LIMIT);
  });

  it('en cualquier texto de una hoja, con el mismo código', () => {
    const cell: SpreadsheetAssertion = { type: 'sheet.cell', cell: 'A1', equals: 'id' };
    expect(csv(`id,v\n1,${hostile}\n`, cell)).toEqual(MARKS_LIMIT);
    expect(csv(`id,"${hostile}"\n`, cell)).toEqual(MARKS_LIMIT);
    expect(xlsx(table('v', hostile), cell)).toEqual(MARKS_LIMIT);
    expect(xlsx(buildXlsx({ sheets: [{ name: 'S', rows: inlineRows([['id']]) }], shared: `<si><t>${hostile}</t></si>` }), cell)).toEqual(MARKS_LIMIT);
    expect(xlsx(buildXlsx({ sheets: [{ name: hostile, rows: inlineRows([['id']]) }] }), cell)).toEqual(MARKS_LIMIT);
    expect(readCsv(Buffer.from(hostile))).toMatchObject({ ok: false, error: { code: 'LIMIT_COMBINING_MARKS' } });
    expect(readXlsx(table('v', hostile))).toMatchObject({ ok: false, error: { code: 'LIMIT_COMBINING_MARKS' } });
  });

  it('en los textos que aporta el llamador', () => {
    const plain = mappedPdf(['a'], [0]);
    expect(run(plain, { type: 'pdf.textAbsent', text: hostile })).toEqual(MARKS_LIMIT);
    expect(run(plain, { type: 'pdf.textOrder', texts: ['a', hostile] })).toEqual(MARKS_LIMIT);
    expect(csv('id\n1\n', { type: 'sheet.schema', columns: [{ header: hostile, type: 'string', required: false }] })).toEqual(MARKS_LIMIT);
    expect(csv('id\n1\n', { type: 'sheet.noFormulaErrors', errorValues: [hostile] })).toEqual(MARKS_LIMIT);
  });

  it('es configurable y el tope exacto se admite', () => {
    const source = Buffer.from(`id,a${alternating(30)}\n1,2\n`);
    const check = (maxCombiningMarks?: number): [string, string | null] => outcome(validateCsv(source, { assertions: [schema], limits: { maxCombiningMarks } }));
    expect(check()).toEqual(PASS);
    expect(check(29)).toEqual(MARKS_LIMIT);
    expect(csv(`id,a${alternating(30)}\u0301\n1,2\n`, schema)).toEqual(MARKS_LIMIT);
    expect(outcome(validateCsv(Buffer.from(`id,${hostile}\n1,2\n`), { assertions: [schema], limits: { maxCombiningMarks: 40 } }))).toEqual(PASS);
  });
});

describe('texto legítimo con marcas apiladas: mismo veredicto que antes', () => {
  const texts: [string, string][] = [
    ['vietnamita en NFD', 'Việt Nam: tiếng Việt, Nguyễn'.normalize('NFD')],
    ['árabe vocalizado', 'مُحَمَّدٌ رَسُولُ ٱللَّٰهِ'],
    ['hebreo con puntos y cantilación', 'בְּרֵאשִׁ֖ית בָּרָ֣א'],
    ['devanagari', 'क्षत्रिय हिन्दी'],
    ['zalgo de 29 marcas', `Z${alternating(28)}\u0301 algo`],
    ['emoji con selectores y ZWJ', '👩‍❤️‍👩 ❤️❤️'],
    ['100 letras con dos marcas', 'e\u0323\u0302'.repeat(100)],
  ];

  it.each(texts)('%s', (_, text) => {
    // Un glifo por carácter, como lo escribe un productor real.
    const chars = [...new Set(text)];
    const bytes = mappedPdf(chars, Array.from(text, (char) => chars.indexOf(char)));
    const verdicts = (evidence: DocumentEvidence): [string, string | null][] => evidence.assertions.map(({ verdict, code: reason }) => [verdict, reason]);
    expect(verdicts(validatePdf(bytes, { assertions: [{ type: 'pdf.textContains', text }, { type: 'pdf.textContains', text: text.normalize('NFC') }, { type: 'pdf.textAbsent', text }] }))).toEqual([
      PASS,
      PASS,
      ['FAIL', 'TEXT_FORBIDDEN_FOUND'],
    ]);
    const assertions: SpreadsheetAssertion[] = [{ type: 'sheet.cell', cell: 'B2', equals: text }, { type: 'sheet.headers', headers: ['id', text] }, noErrors, schema];
    expect(verdicts(validateCsv(Buffer.from(`id,"${text}"\n1,"${text}"\n`), { assertions }))).toEqual([PASS, PASS, PASS, PASS]);
    expect(verdicts(validateXlsx(table(text, text), { assertions }))).toEqual([PASS, PASS, PASS, PASS]);
  });

  it('una negrita simulada con cuatro pasadas no agota el texto decodificado', () => {
    const draw = (passes: number): [string, string | null] => {
      const content = `BT ${`/F4 10 Tf 1 0 0 1 40 700 Tm <${code(0).repeat(10)}> Tj `.repeat(passes)} ET`;
      const bytes = classicPdf(documentObjects([{ content }], { fonts: '/F4 70 0 R', extra: skiaFont(70, `1 beginbfchar\n<${code(0)}> <0061>\nendbfchar`) }));
      return outcome(validatePdf(bytes, { assertions: [{ type: 'pdf.textContains', text: 'a'.repeat(10) }], limits: { maxTextLength: 20 } }));
    };
    expect(draw(4)).toEqual(PASS);
    expect(draw(9)).toEqual(['ERROR', 'LIMIT_TEXT_LENGTH']);
  });

  it('las longitudes de sheet.schema cuentan caracteres, también en textos largos y con pares sustitutos', () => {
    const long = '😀é'.repeat(200);
    const lengths = (bounds: { minLength?: number; maxLength?: number }): [string, string | null] =>
      outcome(validateCsv(Buffer.from(`id\n${long}\n${long}\n`), { assertions: [{ type: 'sheet.schema', columns: [{ header: 'id', type: 'string', ...bounds }] }] }));
    expect(lengths({ minLength: 400, maxLength: 400 })).toEqual(PASS);
    expect(lengths({ minLength: 401 })).toEqual(['FAIL', 'SCHEMA_VIOLATIONS']);
    expect(lengths({ maxLength: 399 })).toEqual(['FAIL', 'SCHEMA_VIOLATIONS']);
  });
});
