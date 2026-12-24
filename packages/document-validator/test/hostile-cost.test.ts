import { deflateSync } from 'node:zlib';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { DocumentLimits, PdfAssertion, SpreadsheetAssertion } from '../src/index.js';

import { IsolatedValidator } from './helpers/isolated.js';
import { classicPdf, documentObjects, modernPdf, skiaFont, utf16Hex, type Objects } from './helpers/pdf-builder.js';
import { buildXlsx, buildZip, inlineRows, xlsxParts } from './helpers/xlsx-builder.js';

/**
 * Documentos de pocos KB cuyo coste crecía de forma desmedida. Cada caso corre en un proceso hijo con 400 MB
 * de heap: si el arreglo se rompe muere el hijo (o vence su plazo), no el ejecutor.
 */

const list = (count: number, item: (index: number) => string, separator = ' '): string => Array.from({ length: count }, (_, i) => item(i)).join(separator);
const page = (content: string, options: { fonts?: string; resources?: string; extra?: Objects } = {}): Buffer =>
  classicPdf(documentObjects([{ content, compress: true }], options));

const hex = (text: string): string => utf16Hex(text).slice(5, -1);
const code = (index: number): string => (index + 1).toString(16).padStart(4, '0');

/** Página que repite `unit` hasta `characters` y acaba en `tail`, con pocos bytes por carácter mostrado. */
function filled(unit: string, characters: number, tail = ''): Buffer {
  const target = unit.repeat(Math.floor(240 / unit.length));
  const targets = ['a', target, ...(tail === '' ? [] : [tail])];
  const shown = [0, ...new Array<number>(Math.floor(characters / target.length)).fill(1), ...(tail === '' ? [] : [2])];
  const strings: string[] = [];
  for (let at = 0; at < shown.length; at += 5_000) strings.push(`<${shown.slice(at, at + 5_000).map(code).join('')}> Tj`);
  const chars = targets.map((text, i) => `<${code(i)}> <${hex(text)}>`).join('\n');
  return page(`BT /F4 1 Tf ${strings.join('\n')} ET`, { fonts: '/F4 70 0 R', extra: skiaFont(70, `${targets.length} beginbfchar\n${chars}\nendbfchar`) });
}

/** Fuente Type0 (/F9) cuya codificación y ToUnicode son el mismo CMap incrustado. */
const embeddedFont = (cmap: string): { fonts: string; extra: Objects } => ({
  fonts: '/F9 90 0 R',
  extra: {
    90: '<< /Type /Font /Subtype /Type0 /BaseFont /A /Encoding 92 0 R /DescendantFonts [91 0 R] /ToUnicode 92 0 R >>',
    91: '<< /Type /Font /Subtype /CIDFontType2 /DW 500 >>',
    92: { data: cmap, compress: true },
  },
});

const repeatedPages = (count: number, pageBody: string, objects: Objects): Buffer =>
  modernPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: `<< /Type /Pages /Count ${count} /Kids [${'10 0 R '.repeat(count)}] >>`,
    10: `<< /Type /Page /Parent 2 0 R ${pageBody} >>`,
    ...objects,
  });

const sharedText = (text: string): Buffer => buildXlsx({ sheets: [{ name: 'S', rows: inlineRows([['id']]) }], shared: `<si><t>${text}</t></si>` });

/** B4: 63 rangos de 4 bytes que obligaban a comparar cada carácter con todos. */
function manyCodespaces(characters: number): Buffer {
  const spaces = ['<FF> <FF>', ...new Array<string>(63).fill('<00000000> <00FFFFFF>')].join('\n');
  const cmap = `64 begincodespacerange\n${spaces}\nendcodespacerange\n1 beginbfchar\n<61> <0061>\nendbfchar`;
  return page(`BT /F9 1 Tf ${`(${'a'.repeat(1_000_000)}) Tj\n`.repeat(characters / 1_000_000)} ET`, embeddedFont(cmap));
}

/** B10: 65 536 códigos distintos y después uno solo, caro de convertir, repetido. */
function fullGlyphCache(repeats: number): Buffer {
  const cmap = `1 begincodespacerange\n<610000> <62FFFF>\nendcodespacerange\n1 beginbfrange\n<620000> <620000> <${'0061'.repeat(255)}0000>\nendbfrange`;
  const distinct = `<${list(65_536, (i) => `61${i.toString(16).padStart(4, '0')}`, '')}> Tj`;
  return page(`BT /F9 1 Tf ${distinct}\n${`(${'b\\000\\000'.repeat(100_000)}) Tj\n`.repeat(repeats / 100_000)} ET`, embeddedFont(cmap));
}

/** B7: un patrón con 1 000 incidencias que se usa cientos de miles de veces. */
function patternIssues(uses: number): Buffer {
  const forms: Objects = {};
  for (let i = 0; i < 1_000; i += 1) forms[1_000 + i] = { dict: '/Subtype /Form', data: `z${i}` };
  forms[90] = {
    dict: `/PatternType 1 /Resources << /XObject << ${list(1_000, (i) => `/X${i} ${1_000 + i} 0 R`)} >> >>`,
    data: list(1_000, (i) => `/X${i} Do`, '\n'),
    compress: true,
  };
  return page(`/Pattern cs\n${'/P scn\n'.repeat(uses)}`, { resources: '/Pattern << /P 90 0 R >>', extra: forms });
}

/** B8: secciones /Prev que apuntan todas al mismo xref stream de 15 millones de filas. */
function sharedXrefStream(sections: number): Buffer {
  const pieces: Buffer[] = [];
  let length = 0;
  const add = (piece: string | Buffer): number => {
    const bytes = typeof piece === 'string' ? Buffer.from(piece, 'latin1') : piece;
    pieces.push(bytes);
    length += bytes.length;
    return length - bytes.length;
  };
  add('%PDF-1.7\n');
  const offsets = [add('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'), add('2 0 obj\n<< /Type /Pages /Count 0 /Kids [] >>\nendobj\n')];
  const rows = deflateSync(Buffer.alloc(15_000_000));
  const stream = add(`9 0 obj\n<< /Type /XRef /Size 3 /W [1 0 0] /Index [${'0 500000 '.repeat(30)}] /Filter /FlateDecode /Length ${rows.length} >>\nstream\n`);
  add(rows);
  add('\nendstream\nendobj\n');
  let previous = '';
  for (let i = 0; i < sections; i += 1) {
    const own = i === sections - 1 ? `1 2\n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}` : '';
    previous = String(add(`xref\n${own}trailer\n<< /Root 1 0 R /XRefStm ${stream} ${previous === '' ? '' : `/Prev ${previous}`} >>\n`));
  }
  add(`startxref\n${previous}\n%%EOF\n`);
  return Buffer.concat(pieces);
}

/** B9: miles de secuencias de capa que comparten la misma lista de 300 000 grupos. */
const sharedGroups = (sequences: number): Buffer =>
  modernPdf({
    1: '<< /Type /Catalog /Pages 2 0 R /OCProperties << /D << /OFF [80 0 R] >> >> >>',
    2: '<< /Type /Pages /Count 1 /Kids [10 0 R] >>',
    10: '<< /Type /Page /Parent 2 0 R /Contents 11 0 R /Resources 12 0 R >>',
    11: { data: list(sequences, (i) => `/OC /G${i} BDC EMC`, '\n'), compress: true },
    12: `<< /Properties << ${list(sequences, (i) => `/G${i} << /OCGs 81 0 R >>`)} >> >>`,
    80: '<< /Type /OCG >>',
    81: `[${'null '.repeat(300_000)}]`,
  });

/** Cada letra separada de la siguiente por doce huecos inciertos, distintos en cada palabra. */
function uncertainGaps(words: number): Buffer {
  const targets = ['n', 'u', '\u00AD', '-', ' '];
  const shown = Array.from({ length: words }, (_, word) => [0, 2, ...Array.from({ length: 12 }, (__, digit) => 2 + (Math.floor(word / 3 ** digit) % 3)), 1]).flat();
  const chars = targets.map((text, i) => `<${code(i)}> <${hex(text)}>`).join('\n');
  const strings: string[] = [];
  for (let at = 0; at < shown.length; at += 5_000) strings.push(`<${shown.slice(at, at + 5_000).map(code).join('')}> Tj`);
  return page(`BT /F4 1 Tf ${strings.join('\n')} ET`, { fonts: '/F4 70 0 R', extra: skiaFont(70, `5 beginbfchar\n${chars}\nendbfchar`) });
}

const annotated = (count: number, annotation: string, extra: Objects): Buffer =>
  modernPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Count 1 /Kids [10 0 R] >>',
    10: `<< /Type /Page /Parent 2 0 R /Contents 11 0 R /Annots [${'94 0 R '.repeat(count)}] >>`,
    11: { data: '' },
    94: annotation,
    ...extra,
  });

/** Streams ASCII85 que se solapan: todos acaban en el mismo `endstream`. */
function overlappingAscii85(count: number, size: number): Buffer {
  const objects = documentObjects([{ content: list(count, (i) => `/X${i} Do`, '\n') }], { resources: `/XObject << ${list(count, (i) => `/X${i} ${100 + i} 0 R`)} >>` });
  const base = classicPdf(objects).toString('latin1');
  const head = base.slice(0, base.lastIndexOf('xref\n0'));
  const width = 70;
  const offsets = new Map<number, number>();
  for (const num of Object.keys(objects)) offsets.set(Number(num), head.indexOf(`\n${num} 0 obj`) + 1);
  let body = head;
  const end = head.length + count * width + size;
  for (let i = 0; i < count; i += 1) {
    offsets.set(100 + i, body.length);
    const start = body.length + width;
    body += `${`${100 + i} 0 obj <</Subtype/Form/Filter/ASCII85Decode/Length ${end - start}>>`.padEnd(width - 7)}stream\n`;
  }
  body += `${'z'.repeat(size)}\nendstream\nendobj\n`;
  let xref = `xref\n0 ${100 + count}\n`;
  for (let num = 0; num < 100 + count; num += 1) {
    const offset = offsets.get(num);
    xref += offset === undefined ? '0000000000 65535 f \n' : `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  return Buffer.from(`${body}${xref}trailer\n<< /Size ${100 + count} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`, 'latin1');
}

/** Textos distintos de 16 400 caracteres e igual prefijo: V8 da a todos el mismo hash, que es su longitud. */
const similar = (index: number): string => `${'a'.repeat(16_392)}${String(index).padStart(8, '0')}`;
const similarBook = (count: number, rows: string): Buffer =>
  buildXlsx({ sheets: [{ name: 'S', rows }], shared: list(count, (i) => `<si><t>${similar(i)}</t></si>`, '') });

const float = new Float64Array(1);
const words = new Uint32Array(float.buffer);
/** Hash de V8 para un número que no cabe en 32 bits con signo: sin sal, así que un documento puede elegir colisiones. */
function v8Hash(value: number): number {
  float[0] = value;
  let [low, high] = words;
  const add = (otherLow: number, otherHigh: number, toLow: number, toHigh: number): void => {
    const sum = (toLow >>> 0) + (otherLow >>> 0);
    low = sum >>> 0;
    high = (toHigh + otherHigh + (sum > 0xffffffff ? 1 : 0)) >>> 0;
  };
  add(low << 18, (high << 18) | (low >>> 14), ~low, ~high);
  [low, high] = [low ^ ((high << 1) | (low >>> 31)), high ^ (high >>> 31)];
  const product = (low >>> 0) * 21;
  [low, high] = [product >>> 0, Math.imul(high, 21) + Math.floor(product / 2 ** 32)];
  [low, high] = [low ^ ((low >>> 11) | (high << 21)), high ^ (high >>> 11)];
  add(low << 6, (high << 6) | (low >>> 26), low, high);
  return (low ^ ((low >>> 22) | (high << 10))) & 0x3fffffff;
}

/** Texto con `count` códigos de 4 bytes cuyas claves numéricas naturales (`código * 8 + 4`) comparten cubo, repetido. */
function collidingCodes(count: number, uses: number): Buffer {
  const codes: string[] = [];
  for (let value = 0x10000000; codes.length < count; value += 1) if ((v8Hash(value * 8 + 4) & 0x7ff) === 0) codes.push(value.toString(16));
  const cmap = '1 begincodespacerange\n<00000000> <FFFFFFFF>\nendcodespacerange';
  const { fonts, extra } = embeddedFont(cmap);
  return page('/X Do\n'.repeat(uses), {
    fonts,
    resources: '/XObject << /X 95 0 R >>',
    extra: { ...extra, 95: { dict: '/Subtype /Form /Resources << /Font << /F9 90 0 R >> >>', data: `BT /F9 1 Tf <${codes.join('')}> Tj ET`, compress: true } },
  });
}

/** Los máximos a la vez: 40 MB de cadenas, celdas de fecha y una segunda hoja de `megabytes` llena de CR. */
function memoryBlast(cells: number, megabytes: number): Buffer {
  const parts = xlsxParts({
    sheets: [
      { name: 'A', rows: '<row><c s="1"><v>1.5</v></c></row>'.repeat(cells) },
      { name: 'B', rows: '' },
    ],
    shared: `<si><t>${'a'.repeat(1_000_000)}中</t></si>`.repeat(40),
    styles: '<cellXfs><xf numFmtId="0"/><xf numFmtId="22"/></cellXfs>',
  });
  const filler = Buffer.from(`<worksheet>中${`${'x'.repeat(99)}\r`.repeat(megabytes * 10_000)}</worksheet>`);
  return buildZip(parts.map((part) => (part.name === 'xl/worksheets/sheet2.xml' ? { ...part, data: filler } : part)));
}

const absent: PdfAssertion = { type: 'pdf.textAbsent', text: 'undefined' };
/** Sin plazo: el veredicto no depende de la carga de la máquina y se prueba que la causa está corregida, no solo cortada. */
const NO_DEADLINE: Partial<DocumentLimits> = { maxEvaluationMs: 0 };
const pdf = (assertion: PdfAssertion = absent, limits = NO_DEADLINE): object => ({ kind: 'pdf', assertions: [assertion], limits });
const xlsx = (assertion: SpreadsheetAssertion): object => ({ kind: 'xlsx', assertions: [assertion], limits: NO_DEADLINE });
const cell: SpreadsheetAssertion = { type: 'sheet.cell', cell: 'A1', equals: 'id' };
const noErrors: SpreadsheetAssertion = { type: 'sheet.noFormulaErrors' };
const ONE_SECOND = { maxEvaluationMs: 1_000 };

type Case = readonly [name: string, build: () => Buffer, request: object, verdict: string, code: string | null];

const CASES: readonly Case[] = [
  ['B1: palabra de 256 Ki dígitos que no es un número, en el contenido', () => page(`${'1'.repeat(262_144)}x`), pdf(), 'ERROR', 'PDF_CONTENT_INVALID'],
  [
    'B1: la misma palabra en la estructura',
    () => page('', { extra: { 2: `<< /Type /Pages /Count 1 /Kids [10 0 R] /Z ${'1'.repeat(262_144)}x >>` } }),
    pdf({ type: 'pdf.pageCount', equals: 1 }),
    'ERROR',
    'PDF_OBJECT_INVALID',
  ],
  [
    'B2: la misma palabra en una celda',
    () => buildXlsx({ sheets: [{ name: 'S', rows: `<row r="1"><c r="A1"><v>${'1'.repeat(262_144)}x</v></c></row>` }] }),
    xlsx(cell),
    'ERROR',
    'XLSX_INVALID',
  ],
  ['B3: 3,6 millones de entidades', () => sharedText('&lt;'.repeat(3_600_000)), xlsx(cell), 'ERROR', 'LIMIT_STRING_LENGTH'],
  ['B3: 14 millones de & sueltos', () => sharedText('&'.repeat(14_000_000)), xlsx(cell), 'ERROR', 'XML_MALFORMED'],
  [
    'B3: atributo de 28 millones de caracteres sin ninguna entidad',
    () => buildXlsx({ sheets: [{ name: '_x0041_'.repeat(4_000_000), rows: inlineRows([['id']]) }] }),
    xlsx(cell),
    'ERROR',
    'LIMIT_STRING_LENGTH',
  ],
  ['B4: 64 espacios de código y 6 millones de caracteres', () => manyCodespaces(6_000_000), pdf(), 'PASS', null],
  [
    'B5: fragmento original en pdf.textOrder',
    () => filled('中', 9_600_000, 'ﬁ uno dos tres cuatro cinco'),
    pdf({ type: 'pdf.textOrder', texts: ['uno', 'dos', 'tres', 'cuatro', 'cinco'] }),
    'PASS',
    null,
  ],
  ['B5: fragmento original en pdf.textAbsent', () => filled('中', 9_600_000, 'ﬁ undefined'), pdf(), 'FAIL', 'TEXT_FORBIDDEN_FOUND'],
  [
    'B6: 390 anotaciones en la misma página repetida 4 900 veces',
    () => repeatedPages(4_900, '/Annots 12 0 R', { 12: `[${list(390, (i) => `<< /Subtype /S${String(i).padStart(62, '0')} >>`)}]`, 13: { data: ' ' } }),
    pdf(),
    'INDETERMINATE',
    'PDF_ANNOTATION_WITHOUT_APPEARANCE',
  ],
  ['B7: incidencias de un patrón usado 640 000 veces', () => patternIssues(640_000), pdf(), 'ERROR', 'PDF_CONTENT_INVALID'],
  ['B8: ocho secciones con el mismo /XRefStm', () => sharedXrefStream(8), pdf({ type: 'pdf.pageCount', equals: 0 }), 'PASS', null],
  ['B9: 6 000 capas con la misma lista de grupos', () => sharedGroups(6_000), pdf(), 'INDETERMINATE', 'PDF_PAGE_WITHOUT_TEXT'],
  ['B10: código repetido con la caché de glifos llena', () => fullGlyphCache(1_500_000), pdf(), 'INDETERMINATE', 'PDF_FONT_UNDECODABLE'],
  [
    'cerca del umbral: 990 000 formularios (plazo de 1 s)',
    () => page('/X Do\n'.repeat(990_000), { resources: '/XObject << /X 90 0 R >>', extra: { 90: { dict: '/Subtype /Form /Matrix [1 0 0 1 0 0]', data: '1 '.repeat(31) } } }),
    pdf(absent, ONE_SECOND),
    'ERROR',
    'LIMIT_EVALUATION_TIME',
  ],
  [
    'cerca del umbral: Type3 con 40 000 glifos en 3 000 páginas',
    () =>
      repeatedPages(3_000, '/Contents 11 0 R /Resources << /Font << /F 90 0 R >> >>', {
        11: { data: 'BT /F 1 Tf ET' },
        90: `<< /Type /Font /Subtype /Type3 /FontMatrix [1 0 0 1 0 0] /CharProcs << ${list(40_000, (i) => `/a${i} 91 0 R`)} >> >>`,
        91: { data: '0 0 d0' },
      }),
    pdf(),
    'INDETERMINATE',
    'PDF_PAGE_WITHOUT_TEXT',
  ],
  [
    'cerca del umbral: bfrange con 3,9 millones de destinos',
    () => page('BT /F9 1 Tf <61> Tj ET', embeddedFont(`1 beginbfrange\n<00000000> <7FFFFFFF> [${'<41>'.repeat(3_900_000)}]\nendbfrange`)),
    pdf(),
    'ERROR',
    'LIMIT_MEMORY',
  ],
  [
    'cerca del umbral: 850 000 filas en 185 KB',
    () => buildXlsx({ sheets: [{ name: 'S', rows: '<row><c t="str"><f>1234567890123</f><v>123456789012</v></c></row>'.repeat(850_000) }] }),
    xlsx(noErrors),
    'PASS',
    null,
  ],
  ['200 000 huecos inciertos distintos', () => uncertainGaps(200_000), pdf({ type: 'pdf.textAbsent', text: 'nu' }), 'FAIL', 'TEXT_FORBIDDEN_FOUND'],
  ['regex sobre todas las lecturas alternativas', () => filled('´o ', 4_800_000), pdf({ type: 'pdf.textMatches', pattern: 'número' }), 'FAIL', 'REGEX_NOT_MATCHED'],
  [
    'una apariencia repetida en 200 000 anotaciones',
    () => annotated(200_000, '<< /Subtype /FreeText /Rect [0 0 9 9] /AP << /N 95 0 R >> >>', { 95: { dict: '/Subtype /Form /BBox [0 0 9 9]', data: 'BT (a) Tj ET '.repeat(3_000) } }),
    pdf(),
    'ERROR',
    'LIMIT_CONTENT_OPERATORS',
  ],
  [
    'una nota de 1 MB repetida en 200 000 anotaciones',
    () => annotated(200_000, '<< /Subtype /Text /Contents 93 0 R >>', { 93: `(\\376\\377${'\\000 '.repeat(500_000)})` }),
    pdf(),
    'ERROR',
    'LIMIT_TEXT_LENGTH',
  ],
  [
    '8 000 celdas con 3 800 textos largos de igual longitud',
    () => similarBook(3_800, list(8_000, (i) => `<row><c t="s"><f/><v>${i < 3_800 ? i : 0}</v></c></row>`, '')),
    xlsx(noErrors),
    'PASS',
    null,
  ],
  [
    '3 800 encabezados largos de igual longitud',
    () => similarBook(3_800, `<row>${list(3_800, (i) => `<c t="s"><v>${i}</v></c>`, '')}</row>`),
    xlsx({ type: 'sheet.schema', columns: [{ header: 'id', type: 'string' }] }),
    'FAIL',
    'SCHEMA_VIOLATIONS',
  ],
  [
    'columna única con 3 800 textos largos de igual longitud',
    () => similarBook(3_800, list(3_800, (i) => `<row><c t="s"><v>${i}</v></c></row>`, '')),
    xlsx({ type: 'sheet.schema', headerRow: 0, columns: [{ column: 'A', type: 'string', unique: true }] }),
    'PASS',
    null,
  ],
  ['20 000 códigos de 4 bytes con claves que colisionan, 100 veces', () => collidingCodes(20_000, 100), pdf(), 'INDETERMINATE', 'PDF_FONT_UNDECODABLE'],
  ['memoria: 62 MB de CR con cadenas y celdas ya retenidas', () => memoryBlast(600_000, 62), xlsx(cell), 'ERROR', 'LIMIT_MEMORY'],
  [
    'memoria: 900 000 fórmulas con fecha, el libro que más heap necesita de los hallados por debajo de 1 MB',
    () =>
      buildXlsx({
        sheets: [{ name: 'S', rows: '<row><c s="1"><f>AAAAAAAAAAAAA</f><v>43210.123</v></c></row>'.repeat(900_000) }],
        styles: '<cellXfs><xf numFmtId="0"/><xf numFmtId="22"/></cellXfs>',
      }),
    xlsx(cell),
    'ERROR',
    'LIMIT_MEMORY',
  ],
  ['1 000 streams ASCII85 solapados', () => overlappingAscii85(1_000, 700_000), pdf(), 'ERROR', 'LIMIT_DECOMPRESSED_SIZE'],
];

describe('documentos de menos de 1 MB: coste acotado aun sin plazo (proceso hijo con heap de 400 MB)', () => {
  let validator: IsolatedValidator;
  beforeAll(() => {
    validator = new IsolatedValidator();
  });
  afterAll(() => validator.dispose());

  /** Medido: 0,01–3,9 s. La cota deja margen para máquinas cargadas; el plazo por defecto corta a los 5 s. */
  it.each(CASES)('%s', (_, build, request, verdict, expected) => {
    const document = build();
    expect(document.length).toBeLessThan(1_000_000);
    const run = validator.run(document, request);
    expect(run).toMatchObject({ verdict, code: expected });
    expect(run.ms).toBeLessThan(15_000);
  }, 90_000);
});
