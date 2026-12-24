import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DEFAULT_LIMITS, extractPdfText, readCsv, readXlsx, validateCsv, validatePdf, type CsvOptions, type DocumentLimits } from '../src/index.js';

import { IsolatedValidator } from './helpers/isolated.js';
import { classicPdf, documentObjects, skiaFont, textPage, type Objects } from './helpers/pdf-builder.js';
import { buildXlsx } from './helpers/xlsx-builder.js';

const MB = 1_000_000;
const repeated = (before: string, unit: string, after: string, size: number): Buffer =>
  Buffer.concat([Buffer.from(before), Buffer.alloc(size - (size % unit.length), unit), Buffer.from(after)]);
const compressedPage = (content: Uint8Array): Objects => documentObjects([{ content, compress: true }]);
const arrayOf = (size: number): Buffer => repeated('BT /F1 12 Tf [', '(a)', '] TJ ET', size);
const stringOf = (size: number): Buffer => repeated('BT /F1 12 Tf (', 'a', ') Tj ET', size);

function withContents(objects: Objects, times: number): Objects {
  return { ...objects, 10: `<< /Type /Page /Parent 2 0 R /Contents [${'11 0 R '.repeat(times)}] >>` };
}

describe('entradas pequeñas que se expanden (proceso hijo con heap de 400 MB)', () => {
  let validator: IsolatedValidator;
  beforeAll(() => {
    validator = new IsolatedValidator();
  });
  afterAll(() => validator.dispose());

  /**
   * Medido con el arreglo: 24–73 ms y 18–32 MB de pico. Las cotas (5 s, 300 MB) dejan un margen de
   * ~70× en tiempo y ~9× en memoria para máquinas cargadas y variaciones del recolector; sin el
   * arreglo, casi todas agotan el heap del hijo o concatenan cientos de MB.
   */
  it.each([
    ['un TJ con 20 millones de elementos', () => compressedPage(arrayOf(60 * MB)), 'LIMIT_DECOMPRESSED_SIZE'],
    ['una sola cadena de 60 MB', () => compressedPage(stringOf(60 * MB)), 'LIMIT_DECOMPRESSED_SIZE'],
    // 12 repeticiones y no 30: si el arreglo falla, la concatenación ocupa 720 MB y no 1,8 GB.
    ['/Contents que repite un stream de 60 MB', () => withContents(compressedPage(Buffer.alloc(60 * MB, 32)), 12), 'LIMIT_DECOMPRESSED_SIZE'],
    ['un TJ gigante que sí cabe en el límite de stream', () => compressedPage(arrayOf(15 * MB)), 'LIMIT_ITEMS'],
    ['una cadena que sí cabe en el límite de stream', () => compressedPage(stringOf(15 * MB)), 'LIMIT_STRING_LENGTH'],
    ['/Contents que repite un stream admisible', () => withContents(compressedPage(Buffer.alloc(15 * MB, 32)), 30), 'LIMIT_DECOMPRESSED_SIZE'],
  ])('%s → ERROR rápido y con memoria acotada', (_, build, code) => {
    const pdf = classicPdf(build());
    expect(pdf.length).toBeLessThan(100_000);
    const run = validator.run(pdf, { kind: 'pdf', assertions: [{ type: 'pdf.textAbsent', text: 'undefined' }] });
    expect(run).toMatchObject({ verdict: 'ERROR', code });
    expect(run.ms).toBeLessThan(5_000);
    expect(run.peakMb).toBeLessThan(300);
  }, 90_000);
});

describe('presupuestos de PDF', () => {
  const code = (objects: Objects, limits: Partial<DocumentLimits> = {}): string | null =>
    validatePdf(classicPdf(objects), { limits, assertions: [{ type: 'pdf.textAbsent', text: 'undefined' }] }).code;
  const content = (body: string, limits: Partial<DocumentLimits>): string | null => code(documentObjects([{ content: body }]), limits);

  it('los valores por defecto son proporcionados a un reporte', () => {
    expect(DEFAULT_LIMITS).toMatchObject({ maxPdfStreamBytes: 16 * 1024 * 1024, maxTotalBytes: 128 * 1024 * 1024, maxStringLength: 1024 * 1024 });
  });

  it('cuenta los elementos de arrays y diccionarios por operador, también anidados', () => {
    const limits = { maxOperandItems: 50 };
    expect(content(`BT /F1 9 Tf [${'(a)'.repeat(60)}] TJ ET`, limits)).toBe('LIMIT_ITEMS');
    expect(content(`[${'[]'.repeat(30)}] 0 d`, limits)).toBe('LIMIT_ITEMS');
    expect(content(`/A << ${'/K 1 '.repeat(30)} >> BDC EMC`, limits)).toBe('LIMIT_ITEMS');
    expect(content(`BT /F1 9 Tf ${`[${'(a)'.repeat(40)}] TJ `.repeat(5)} ET`, limits)).toBeNull();
  });

  it('los elementos de un TJ consumen el presupuesto de operadores', () => {
    expect(content(`BT /F1 9 Tf ${`[${'(a)'.repeat(90)}] TJ `.repeat(5)} ET`, { maxContentOperators: 200 })).toBe('LIMIT_CONTENT_OPERATORS');
  });

  it.each([
    ['literal', `(${'a'.repeat(200)}) Tj`],
    ['literal con escapes', `(${'\\101'.repeat(200)}) Tj`],
    ['hexadecimal', `<${'41'.repeat(200)}> Tj`],
    ['repartida en un array', `[${`(${'a'.repeat(20)})`.repeat(10)}] TJ`],
    ['nombre', `/${'a'.repeat(200)} gs`],
  ])('limita la cadena %s', (_, body) => {
    expect(content(`BT /F1 9 Tf ${body} ET`, { maxStringLength: 100 })).toBe('LIMIT_STRING_LENGTH');
    expect(content(`BT /F1 9 Tf ${body} ET`, { maxStringLength: 1_000 })).not.toBe('LIMIT_STRING_LENGTH');
  });

  it('cobra cada reutilización de un stream contra el total del documento', () => {
    const limits = { maxTotalBytes: 500_000 };
    const page = { content: Buffer.alloc(100_000, 32), compress: true };
    expect(code(withContents(documentObjects([page]), 4), limits)).toBe('PDF_PAGE_WITHOUT_TEXT');
    expect(code(withContents(documentObjects([page]), 6), limits)).toBe('LIMIT_DECOMPRESSED_SIZE');
    const form = { resources: '/XObject << /X 60 0 R >>', extra: { 60: { dict: '/Subtype /Form', data: Buffer.alloc(100_000, 32), compress: true } } };
    expect(code(documentObjects([{ content: '/X Do '.repeat(6) }], form), limits)).toBe('LIMIT_DECOMPRESSED_SIZE');
  });

  it('limita la suma de los /Contents de una página', () => {
    expect(code(withContents(documentObjects([{ content: Buffer.alloc(60_000, 32) }]), 2), { maxPdfStreamBytes: 100_000 })).toBe('LIMIT_DECOMPRESSED_SIZE');
  });

  it('acota lo que materializan estructura, object streams y CMaps', () => {
    const limits = { maxParsedItems: 2_000 };
    expect(code(documentObjects([textPage('x')]), limits)).toBeNull();
    expect(code({ ...documentObjects([textPage('x')]), 1: `<< /Pages 2 0 R /Z [${'[]'.repeat(1_000)}] >>` }, limits)).toBe('LIMIT_OBJECTS');
    const cmap = `900 beginbfchar ${'<0001><0041>'.repeat(1_000)} endbfchar`;
    const composite = documentObjects([{ content: 'BT /F4 9 Tf <0001> Tj ET' }], { fonts: '/F4 70 0 R', extra: skiaFont(70, cmap) });
    expect(code(composite)).toBeNull();
    expect(code(composite, limits)).toBe('LIMIT_OBJECTS');
  });

  it('no expande destinos desmesurados de ToUnicode', () => {
    const cmap = `1 beginbfrange <0000> <FFFF> <${'0041'.repeat(1_000)}> endbfrange`;
    const pdf = classicPdf(documentObjects([{ content: 'BT /F4 9 Tf <0001> Tj ET' }], { fonts: '/F4 70 0 R', extra: skiaFont(70, cmap) }));
    expect(extractPdfText(pdf)).toMatchObject({ ok: true, value: { pages: [{ text: '\uFFFD', complete: false }] } });
  });
});

describe('presupuestos de hojas', () => {
  const xlsx = (rows: string, extra: { shared?: string; styles?: string } = {}, limits: Partial<DocumentLimits> = {}): string => {
    const result = readXlsx(buildXlsx({ sheets: [{ name: 'S', rows }], ...extra }), {}, limits);
    return result.ok ? 'OK' : result.error.code;
  };
  const long = 'a'.repeat(200);
  const limits = { maxStringLength: 100 };

  it('limita cadenas compartidas, en línea, valores y fórmulas', () => {
    const cell = (body: string): string => `<row r="1"><c r="A1" ${body}</c></row>`;
    expect(xlsx('', { shared: `<si><t>${long}</t></si>` }, limits)).toBe('LIMIT_STRING_LENGTH');
    expect(xlsx('', { shared: `<si>${`<r><t>${'a'.repeat(40)}</t></r>`.repeat(3)}</si>` }, limits)).toBe('LIMIT_STRING_LENGTH');
    expect(xlsx(cell(`t="inlineStr"><is><t>${long}</t></is>`), {}, limits)).toBe('LIMIT_STRING_LENGTH');
    expect(xlsx(cell(`t="str"><v>${long}</v>`), {}, limits)).toBe('LIMIT_STRING_LENGTH');
    expect(xlsx(cell(`><f>${long}</f><v>1</v>`), {}, limits)).toBe('LIMIT_STRING_LENGTH');
    expect(xlsx(cell('t="inlineStr"><is><t>corta</t></is>'), {}, limits)).toBe('OK');
  });

  it('limita atributos por elemento, formatos y relaciones', () => {
    expect(xlsx(`<row ${Array.from({ length: 1_001 }, (_, i) => `a${i}=""`).join(' ')}/>`)).toBe('LIMIT_ITEMS');
    expect(xlsx('', { styles: `<cellXfs>${'<xf/>'.repeat(100_002)}</cellXfs>` })).toBe('LIMIT_ITEMS');
  });

  it('normaliza millones de CR sin agotar la memoria', () => {
    expect(xlsx(`<row r="1"><c r="A1" t="inlineStr"><is><t>a\r\nb\rc</t></is></c></row>${'\r'.repeat(2_000_000)}`)).toBe('OK');
  });

  it('limita los campos CSV, con y sin comillas', () => {
    const csv = (source: string, options: CsvOptions = {}): string => {
      const result = readCsv(Buffer.from(source), options, limits);
      return result.ok ? 'OK' : result.error.code;
    };
    expect(csv(`a,${long}`)).toBe('LIMIT_STRING_LENGTH');
    expect(csv(`a,"${long}"`)).toBe('LIMIT_STRING_LENGTH');
    expect(csv(`"${'""'.repeat(200)}"`)).toBe('LIMIT_STRING_LENGTH');
    expect(csv(long, { encoding: 'windows-1252' })).toBe('LIMIT_STRING_LENGTH');
    expect(csv('a,b')).toBe('OK');
  });

  it('decodifica windows-1252 a través de los límites de tramo', () => {
    const result = readCsv(Buffer.concat([Buffer.alloc(65_535, 'a'), Buffer.from([0x80, 0xf1])]), { encoding: 'windows-1252' });
    expect(result.ok && String(result.value.sheets[0].cell(1, 1).value).slice(65_533)).toBe('aa€ñ');
  });

  it('cientos de miles de encabezados repetidos no son cuadráticos', () => {
    const source = Buffer.concat([Buffer.alloc(600_000, 'a,'), Buffer.from('\n1')]);
    const evidence = validateCsv(source, { assertions: [{ type: 'sheet.schema', columns: [{ header: 'a', type: 'string' }] }] });
    expect(evidence.code).toBe('SCHEMA_VIOLATIONS');
  }, 20_000);

  it('conserva el total de irregularidades aunque solo detalle las primeras', () => {
    const evidence = validateCsv(Buffer.from(`a,b\n${'x\n'.repeat(500)}`), { assertions: [{ type: 'csv.wellFormed' }], limits: { maxReportedFindings: 3 } });
    expect(evidence.assertions[0].actual).toMatchObject({ problems: 500, listed: [{ row: 2 }, { row: 3 }, { row: 4 }] });
    expect(evidence.issues).toHaveLength(3);
  });
});
