import { describe, expect, it } from 'vitest';

import { validatePdf, type AssertionResult, type PdfAssertion } from '../src/index.js';

import { classicPdf, documentObjects, simplePdf, skiaFont, textPage } from './helpers/pdf-builder.js';
import { only, outcome } from './helpers/results.js';

const check = (pdf: Uint8Array, assertion: PdfAssertion): [string, string | null] => outcome(validatePdf(pdf, { assertions: [assertion] }));
const detail = (pdf: Uint8Array, assertion: PdfAssertion): AssertionResult => only(validatePdf(pdf, { assertions: [assertion] }));

const report = simplePdf(['Reporte de Ventas', 'Cliente: Juan', 'Total   general'], ['Detalle', 'Folio A-001'], ['Fin del reporte']);
const scanned = classicPdf(
  documentObjects([textPage('Portada'), { content: 'q 600 0 0 700 0 0 cm /Im1 Do Q' }], {
    resources: '/XObject << /Im1 60 0 R >>',
    extra: { 60: { dict: '/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /DCTDecode', data: 'x' } },
  }),
);
const withBlank = classicPdf(documentObjects([textPage('Portada'), { content: '' }]));
const opaque = classicPdf(
  documentObjects([textPage('Portada'), { content: 'BT /F4 12 Tf 40 40 Td <0001> Tj ET' }], {
    fonts: '/F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> /F4 70 0 R',
    extra: skiaFont(70, null),
  }),
);
const corrupt = classicPdf({ ...documentObjects([textPage('Portada'), textPage('x')]), 13: { dict: '/Filter /FlateDecode', data: 'roto' } });

describe('pdf.textContains', () => {
  const contains = (text: string, rest = {}): PdfAssertion => ({ type: 'pdf.textContains', text, ...rest });

  it('PASS con página, en documento o en una página concreta', () => {
    expect(detail(report, contains('Folio A-001'))).toEqual({
      id: 'assertion-1',
      type: 'pdf.textContains',
      verdict: 'PASS',
      expected: 'Folio A-001',
      actual: { found: true },
      location: { page: 2 },
      code: null,
      reason: null,
    });
    expect(check(report, contains('Folio', { page: 2 }))).toEqual(['PASS', null]);
  });

  it('FAIL con lo buscado y el ámbito', () => {
    expect(detail(report, contains('Folio', { page: 1 }))).toMatchObject({
      verdict: 'FAIL',
      code: 'TEXT_NOT_FOUND',
      reason: 'El texto esperado no aparece en la capa de texto',
      actual: { found: false, pagesSearched: 1 },
      location: { page: 1 },
    });
    expect(check(report, contains('Folio', { page: 9 }))).toEqual(['FAIL', 'PDF_PAGE_OUT_OF_RANGE']);
  });

  it('respeta normalizeWhitespace y caseInsensitive', () => {
    expect(check(report, contains('Total general'))).toEqual(['PASS', null]);
    expect(check(report, contains('Total general', { normalizeWhitespace: false }))).toEqual(['FAIL', 'TEXT_NOT_FOUND']);
    expect(check(report, contains('Juan Total'))).toEqual(['PASS', null]);
    expect(check(report, contains('reporte de ventas'))).toEqual(['FAIL', 'TEXT_NOT_FOUND']);
    expect(check(report, contains('REPORTE DE VENTAS', { caseInsensitive: true }))).toEqual(['PASS', null]);
  });

  it('INDETERMINATE si lo que falta podría estar en contenido no decodificable', () => {
    expect(check(scanned, contains('Factura'))).toEqual(['INDETERMINATE', 'PDF_PAGE_WITHOUT_TEXT']);
    expect(check(opaque, contains('Factura'))).toEqual(['INDETERMINATE', 'PDF_FONT_UNDECODABLE']);
    // Lo encontrado sí es concluyente aunque otra página no lo sea.
    expect(check(scanned, contains('Portada'))).toEqual(['PASS', null]);
  });

  it('una página realmente en blanco sí demuestra que el texto no se imprimió', () => {
    expect(check(withBlank, contains('Factura', { page: 2 }))).toEqual(['FAIL', 'TEXT_NOT_FOUND']);
  });

  it('INDETERMINATE si solo coincide ignorando espacios inferidos', () => {
    const spaced = classicPdf(documentObjects([{ content: 'BT /F1 10 Tf 72 700 Td [(T) -900 (O) -900 (T) -900 (A) -900 (L)] TJ ET' }]));
    expect(check(spaced, contains('TOTAL'))).toEqual(['INDETERMINATE', 'PDF_TEXT_SEGMENTATION_AMBIGUOUS']);
  });

  it('ERROR ante contenido corrupto o aserción mal definida', () => {
    expect(check(corrupt, contains('Factura'))).toEqual(['ERROR', 'PDF_STREAM_INVALID']);
    const invalid = (extra: object): string | null => detail(report, { ...contains('x'), ...extra }).reason;
    expect(invalid({ text: '' })).toBe('text debe ser una cadena no vacía');
    expect(invalid({ text: '  ' })).toBe('text queda vacío tras normalizar espacios');
    expect(invalid({ page: 0 })).toBe('page debe ser un entero >= 1');
    expect(invalid({ caseInsensitve: true })).toBe('Propiedad desconocida: caseInsensitve');
  });
});

describe('pdf.textAbsent', () => {
  const absent = (text: string, rest = {}): PdfAssertion => ({ type: 'pdf.textAbsent', text, ...rest });

  it('PASS solo con todo el texto evaluado; FAIL con la página', () => {
    expect(check(report, absent('undefined'))).toEqual(['PASS', null]);
    expect(detail(report, absent('Folio'))).toMatchObject({ verdict: 'FAIL', code: 'TEXT_FORBIDDEN_FOUND', location: { page: 2 } });
  });

  it.each([
    ['página escaneada', scanned, 'PDF_PAGE_WITHOUT_TEXT'],
    ['fuente sin ToUnicode', opaque, 'PDF_FONT_UNDECODABLE'],
  ])('INDETERMINATE con %s, pero FAIL si el texto prohibido sí aparece', (_, pdf, code) => {
    expect(check(pdf, absent('undefined'))).toEqual(['INDETERMINATE', code]);
    expect(check(pdf, absent('Portada'))).toEqual(['FAIL', 'TEXT_FORBIDDEN_FOUND']);
    expect(check(pdf, absent('undefined', { page: 1 }))).toEqual(['PASS', null]);
  });

  it('INDETERMINATE si el texto prohibido aparece al ignorar espacios inferidos', () => {
    const split = classicPdf(documentObjects([{ content: 'BT /F1 10 Tf 72 700 Td [(unde) -250 (fined)] TJ ET' }]));
    expect(check(split, absent('undefined'))).toEqual(['INDETERMINATE', 'PDF_TEXT_SEGMENTATION_AMBIGUOUS']);
  });

  it('no acredita ausencia en páginas inexistentes ni en documentos sin páginas', () => {
    expect(check(report, absent('x', { page: 9 }))).toEqual(['INDETERMINATE', 'PDF_PAGE_OUT_OF_RANGE']);
    expect(check(classicPdf(documentObjects([])), absent('x'))).toEqual(['INDETERMINATE', 'SCOPE_EMPTY']);
  });

  it('declara las imágenes y, con strictImages, no concluye', () => {
    const mixed = classicPdf(documentObjects([{ content: `${String(textPage('Texto').content)} BI /W 1 /H 1 /BPC 8 /CS /G ID x EI` }]));
    expect(detail(mixed, absent('undefined'))).toMatchObject({ verdict: 'PASS', actual: { pagesWithImages: 1 } });
    expect(check(mixed, absent('undefined', { strictImages: true }))).toEqual(['INDETERMINATE', 'PDF_PAGE_HAS_IMAGES']);
  });

  it('no ignora texto de capas opcionales ocultas ni campos sin apariencia', () => {
    const layer = documentObjects([{ content: 'BT /F1 9 Tf 9 9 Td (Visible) Tj /OC /L1 BDC (secreto) Tj EMC ET' }], {
      resources: '/Properties << /L1 60 0 R >>',
      extra: { 60: '<< /Type /OCG /Name (Capa) >>' },
    });
    layer[1] = '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [60 0 R] /D << /OFF [60 0 R] >> >> >>';
    expect(check(classicPdf(layer), absent('secreto'))).toEqual(['INDETERMINATE', 'PDF_OPTIONAL_CONTENT_HIDDEN']);
    const field = documentObjects([{ ...textPage('Nombre'), extra: '/Annots [60 0 R]' }], { extra: { 60: '<< /Subtype /Widget /V (secreto) >>' } });
    expect(check(classicPdf(field), absent('secreto'))).toEqual(['INDETERMINATE', 'PDF_ANNOTATION_WITHOUT_APPEARANCE']);
  });

  it('ERROR si una página del ámbito está corrupta', () => {
    expect(check(corrupt, absent('undefined'))).toEqual(['ERROR', 'PDF_STREAM_INVALID']);
  });
});

describe('pdf.textOrder', () => {
  const order = (texts: string[], rest = {}): PdfAssertion => ({ type: 'pdf.textOrder', texts, ...rest });

  it('PASS en el documento y en una página', () => {
    expect(detail(report, order(['Reporte', 'Total', 'Folio', 'Fin']))).toMatchObject({ verdict: 'PASS', location: { pages: [1, 1, 2, 3] } });
    expect(check(report, order(['Reporte', 'Cliente'], { page: 1 }))).toEqual(['PASS', null]);
  });

  it('FAIL distinguiendo desorden de ausencia', () => {
    expect(detail(report, order(['Folio', 'Cliente']))).toMatchObject({
      verdict: 'FAIL',
      code: 'TEXT_ORDER_MISMATCH',
      reason: '"Cliente" aparece, pero no después de "Folio"',
      actual: { matchedInOrder: 1, firstOutOfOrder: 'Cliente', existsElsewhere: true },
    });
    expect(check(report, order(['Folio', 'Inexistente']))).toEqual(['FAIL', 'TEXT_NOT_FOUND']);
    expect(check(report, order(['Fin', 'Fin']))).toEqual(['FAIL', 'TEXT_ORDER_MISMATCH']);
  });

  it('INDETERMINATE y ERROR', () => {
    expect(check(scanned, order(['Portada', 'Anexo']))).toEqual(['INDETERMINATE', 'PDF_PAGE_WITHOUT_TEXT']);
    expect(check(corrupt, order(['Portada', 'Anexo']))).toEqual(['ERROR', 'PDF_STREAM_INVALID']);
    expect(detail(report, order(['solo uno']))).toMatchObject({ code: 'ASSERTION_INVALID', reason: 'texts debe ser una lista de al menos 2 cadenas' });
  });
});

describe('pdf.textMatches', () => {
  const matches = (pattern: string, rest = {}): PdfAssertion => ({ type: 'pdf.textMatches', pattern, ...rest });

  it('PASS con el fragmento encontrado y FAIL', () => {
    expect(detail(report, matches('folio [a-z]-\\d{3}', { flags: 'i' }))).toMatchObject({
      verdict: 'PASS',
      actual: { found: true, match: 'Folio A-001' },
      location: { page: 2 },
    });
    expect(check(report, matches('B-\\d+'))).toEqual(['FAIL', 'REGEX_NOT_MATCHED']);
  });

  it('INDETERMINATE con texto incompleto aunque el patrón coincida', () => {
    expect(check(opaque, matches('^(?!.*secreto)', { flags: 's' }))).toEqual(['INDETERMINATE', 'PDF_FONT_UNDECODABLE']);
  });

  it('ERROR con regex inválida, flags no admitidos, entrada excesiva o backtracking catastrófico', () => {
    expect(detail(report, matches('('))).toMatchObject({ code: 'REGEX_INVALID', reason: 'Invalid regular expression: /(/: Unterminated group' });
    expect(detail(report, matches('a', { flags: 'g' })).reason).toBe('Flags de regex no admitidos: "g" (permitidos: i, m, s, u)');
    const run = (pdf: Uint8Array, pattern: string, limits: object): unknown => only(validatePdf(pdf, { assertions: [matches(pattern)], limits })).code;
    expect(run(report, 'a', { maxRegexInputLength: 10 })).toBe('LIMIT_REGEX_INPUT');
    expect(run(report, 'aaaa', { maxRegexPatternLength: 3 })).toBe('REGEX_INVALID');
    expect(run(simplePdf([`${'a'.repeat(60)}!`]), '^(a+)+$', { regexTimeoutMs: 50 })).toBe('REGEX_TIMEOUT');
  });
});

describe('pdf.pageCount', () => {
  const count = (bounds: object): PdfAssertion => ({ type: 'pdf.pageCount', ...bounds });

  it('PASS y FAIL con igualdad, mínimo y máximo', () => {
    expect(check(report, count({ equals: 3 }))).toEqual(['PASS', null]);
    expect(check(report, count({ min: 2, max: 3 }))).toEqual(['PASS', null]);
    expect(detail(report, count({ equals: 4 }))).toMatchObject({ verdict: 'FAIL', code: 'PAGE_COUNT_MISMATCH', expected: { equals: 4 }, actual: 3 });
    expect(check(report, count({ min: 4 }))).toEqual(['FAIL', 'PAGE_COUNT_MISMATCH']);
    expect(check(report, count({ max: 2 }))).toEqual(['FAIL', 'PAGE_COUNT_MISMATCH']);
  });

  it('INDETERMINATE si /Count contradice al árbol; ERROR si la definición es incoherente', () => {
    const objects = documentObjects([textPage('x')]);
    objects[2] = '<< /Type /Pages /Count 5 /Kids [10 0 R] >>';
    expect(check(classicPdf(objects), count({ equals: 1 }))).toEqual(['INDETERMINATE', 'PDF_PAGE_COUNT_INCONSISTENT']);
    expect(detail(report, count({})).reason).toBe('equals o min/max es obligatorio');
    expect(detail(report, count({ equals: 1, min: 1 })).reason).toBe('equals no se combina con min/max');
    expect(detail(report, count({ min: 3, max: 1 })).reason).toBe('min no puede ser mayor que max');
  });
});

describe('pdf.metadata', () => {
  const pdf = classicPdf(documentObjects([textPage('x')]), '/Info << /Title (Reporte 2026) /Author <FEFF00> >>');
  const meta = (rest: object): PdfAssertion => ({ type: 'pdf.metadata', key: 'Title', ...rest });

  it('igualdad, regex y presencia', () => {
    expect(check(pdf, meta({ equals: 'Reporte 2026' }))).toEqual(['PASS', null]);
    expect(detail(pdf, meta({ equals: 'Otro' }))).toMatchObject({ verdict: 'FAIL', code: 'METADATA_MISMATCH', expected: 'Otro', actual: 'Reporte 2026' });
    expect(check(pdf, meta({ pattern: '^Reporte \\d{4}$' }))).toEqual(['PASS', null]);
    expect(check(pdf, meta({ pattern: '^\\d' }))).toEqual(['FAIL', 'METADATA_MISMATCH']);
    expect(check(pdf, meta({ present: true }))).toEqual(['PASS', null]);
    expect(check(pdf, meta({ present: false }))).toEqual(['FAIL', 'METADATA_UNEXPECTED']);
    expect(check(pdf, meta({ key: 'Subject', present: true }))).toEqual(['FAIL', 'METADATA_MISSING']);
    expect(check(pdf, meta({ key: 'Subject', present: false }))).toEqual(['PASS', null]);
    expect(check(pdf, meta({ key: 'Subject', equals: 'x' }))).toEqual(['FAIL', 'METADATA_MISSING']);
  });

  it('INDETERMINATE si no se decodifica o solo hay XMP; ERROR si está mal definida', () => {
    expect(check(pdf, meta({ key: 'Author', present: true }))).toEqual(['INDETERMINATE', 'PDF_METADATA_UNDECODABLE']);
    const xmp = classicPdf({ ...documentObjects([textPage('x')]), 1: '<< /Pages 2 0 R /Metadata 90 0 R >>', 90: { data: '<x/>' } });
    expect(check(xmp, meta({ equals: 'x' }))).toEqual(['INDETERMINATE', 'PDF_METADATA_ONLY_IN_XMP']);
    expect(detail(pdf, meta({ equals: 'x', present: true })).reason).toBe('pdf.metadata exige exactamente una de: equals, pattern, present');
    expect(detail(pdf, meta({ key: 'Titulo', equals: 'x' })).code).toBe('ASSERTION_INVALID');
  });
});
