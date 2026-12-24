import { describe, expect, it } from 'vitest';

import { validatePdf, type PdfAssertion } from '../src/index.js';

import { classicPdf, documentObjects, simplePdf, textPage, utf16Hex, type Objects } from './helpers/pdf-builder.js';
import { outcome } from './helpers/results.js';

type Options = NonNullable<Parameters<typeof documentObjects>[1]>;
const check = (objects: Objects, assertion: PdfAssertion, trailer = ''): [string, string | null] =>
  outcome(validatePdf(classicPdf(objects, trailer), { assertions: [assertion] }));
const absent: PdfAssertion = { type: 'pdf.textAbsent', text: 'undefined' };
const contains = (text: string): PdfAssertion => ({ type: 'pdf.textContains', text });
const NOT_EXTRACTED = ['INDETERMINATE', 'PDF_TEXT_NOT_EXTRACTED'];
const FONT = '/Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >>';
const RESOURCES = `/Resources << ${FONT} >>`;
const DRAWS_TEXT = 'BT /F1 9 Tf (undefined) Tj ET';
const legible = String(textPage('Hola').content);

describe('ámbito sin texto evaluado', () => {
  const dangling = { ...documentObjects([textPage('x')]), 10: '<< /Type /Page /Parent 2 0 R /Contents 99 0 R >>' };
  const partly = { ...documentObjects([textPage('x')]), 10: '<< /Type /Page /Parent 2 0 R /Contents [11 0 R 99 0 R] >>' };
  const patterns = ['^(?![\\s\\S]*undefined)', 'x*', '^$'];

  it.each(patterns)('una regex que admite la cadena vacía (%s) nunca es PASS', (pattern) => {
    const matches: PdfAssertion = { type: 'pdf.textMatches', pattern };
    expect(check(documentObjects([]), matches)).toEqual(['INDETERMINATE', 'SCOPE_EMPTY']);
    expect(check(documentObjects([{ content: '' }]), matches)).toEqual(['INDETERMINATE', 'PDF_PAGE_WITHOUT_TEXT']);
    expect(check(documentObjects([textPage('Portada'), { content: '' }]), { ...matches, page: 2 })).toEqual(['INDETERMINATE', 'PDF_PAGE_WITHOUT_TEXT']);
    expect(check(dangling, matches)).toEqual(['ERROR', 'PDF_CONTENT_MISSING']);
  });

  it('una coincidencia vacía exige evaluar todas las páginas; una con contenido, no', () => {
    const mixed = documentObjects([textPage('Portada'), { content: '', extra: '/Annots [60 0 R]' }], { extra: { 60: '<< /Subtype /Square >>' } });
    expect(check(mixed, { type: 'pdf.textMatches', pattern: '^(?![\\s\\S]*undefined)' })).toEqual(['INDETERMINATE', 'PDF_PAGE_WITHOUT_TEXT']);
    expect(check(mixed, { type: 'pdf.textMatches', pattern: 'Portada' })).toEqual(['PASS', null]);
    expect(check(documentObjects([textPage('Portada')]), { type: 'pdf.textMatches', pattern: '^(?![\\s\\S]*undefined)' })).toEqual(['PASS', null]);
  });

  it('sin páginas, ninguna aserción de texto concluye', () => {
    const empty = documentObjects([]);
    expect(check(empty, contains('x'))).toEqual(['INDETERMINATE', 'SCOPE_EMPTY']);
    expect(check(empty, absent)).toEqual(['INDETERMINATE', 'SCOPE_EMPTY']);
    expect(check(empty, { type: 'pdf.textOrder', texts: ['a', 'b'] })).toEqual(['INDETERMINATE', 'SCOPE_EMPTY']);
  });

  it('una referencia de contenido colgante es un defecto, no una página en blanco', () => {
    for (const objects of [dangling, partly]) {
      expect(check(objects, contains('Factura'))).toEqual(['ERROR', 'PDF_CONTENT_MISSING']);
      expect(check(objects, absent)).toEqual(['ERROR', 'PDF_CONTENT_MISSING']);
      expect(check(objects, { type: 'pdf.textOrder', texts: ['a', 'b'] })).toEqual(['ERROR', 'PDF_CONTENT_MISSING']);
    }
    const blank = { ...documentObjects([textPage('x')]), 10: '<< /Type /Page /Parent 2 0 R >>' };
    expect(check(blank, contains('Factura'))).toEqual(['FAIL', 'TEXT_NOT_FOUND']);
  });
});

describe('páginas en blanco', () => {
  const IMAGE = 'BI /W 1 /H 1 /BPC 8 /CS /G ID x EI';
  const withPage = (content: string, extra = '', options: Options = {}): Objects => documentObjects([textPage('Portada'), { content, extra }], options);
  const negative: PdfAssertion = { type: 'pdf.textMatches', pattern: '^(?![\\s\\S]*undefined)' };
  const NO_TEXT = ['INDETERMINATE', 'PDF_PAGE_WITHOUT_TEXT'];

  it('una página que no pinta nada está evaluada por completo si otra tiene texto', () => {
    for (const blank of [withPage(''), withPage('q 1 0 0 1 0 0 cm 0 0 9 9 re W n Q BT /F1 9 Tf ET'), withPage('', '/Annots []')]) {
      expect(check(blank, absent)).toEqual(['PASS', null]);
      expect(check(blank, negative)).toEqual(['PASS', null]);
    }
    const { actual } = validatePdf(classicPdf(withPage('')), { assertions: [absent] }).assertions[0];
    expect(actual).toEqual({ found: false, pagesSearched: 2, pagesWithImages: 0, blankPages: 1 });
  });

  it('un ámbito sin ningún texto no acredita ausencias', () => {
    expect(check(documentObjects([{ content: '' }, { content: '' }]), absent)).toEqual(NO_TEXT);
    expect(check(withPage(''), { ...absent, page: 2 })).toEqual(NO_TEXT);
  });

  it.each([
    ['trazo', withPage('0 0 m 9 9 l S')],
    ['sombreado', withPage('/Sh1 sh')],
    ['imagen en línea', withPage(IMAGE)],
    ['espacios', withPage('BT /F1 9 Tf (  ) Tj ET')],
    ['solo caracteres invisibles', withPage(`${IMAGE} BT /F9 9 Tf (a) Tj ET`, '', { fonts: '/F1 << /Subtype /Type1 /BaseFont /Helvetica >> /F9 << /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Differences [97 /uni200B] >> >>' })],
    ['anotación sin apariencia', withPage('', '/Annots [60 0 R]', { extra: { 60: '<< /Subtype /Square >>' } })],
    ['trazo en un formulario', withPage('/X Do', '', { resources: '/XObject << /X 60 0 R >>', extra: { 60: { dict: '/Subtype /Form', data: '0 0 9 9 re f' } } })],
  ])('no está en blanco: %s', (_, objects) => {
    expect(check(objects, absent)).toEqual(NO_TEXT);
    expect(check(objects, negative)).toEqual(NO_TEXT);
  });
});

describe('texto pintado fuera de la secuencia extraída', () => {
  const page = (content: string, resources: string, extra: Objects): Objects => documentObjects([{ content: `${legible} ${content}` }], { resources, extra });

  const tile = (data: string): Objects => ({
    60: { dict: `/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 99 99] /XStep 99 /YStep 99 ${RESOURCES}`, data },
  });
  const pattern = (operator: string, data: string): Objects => page(`/Pattern cs /P1 ${operator} 0 0 100 100 re f`, '/Pattern << /P1 60 0 R >>', tile(data));

  it.each(['scn', 'SCN'])('patrón de mosaico con %s', (operator) => {
    expect(check(pattern(operator, DRAWS_TEXT), absent)).toEqual(NOT_EXTRACTED);
    expect(check(pattern(operator, DRAWS_TEXT), contains('undefined'))).toEqual(NOT_EXTRACTED);
    // Lo encontrado en la capa de texto sigue siendo concluyente, y un mosaico sin texto no estorba.
    expect(check(pattern(operator, DRAWS_TEXT), contains('Hola'))).toEqual(['PASS', null]);
    expect(check(pattern(operator, '0 0 9 9 re f'), absent)).toEqual(['PASS', null]);
  });

  it('patrones anidados, cíclicos, ausentes o que no se decodifican', () => {
    const inner = tile(DRAWS_TEXT)[60];
    const outer = { dict: '/PatternType 1 /Resources << /Pattern << /P2 61 0 R >> >>', data: '/P2 scn 0 0 9 9 re f' };
    expect(check(page('/P1 scn', '/Pattern << /P1 60 0 R >>', { 60: outer, 61: inner }), absent)).toEqual(NOT_EXTRACTED);
    const cycle = { dict: '/PatternType 1 /Resources << /Pattern << /P1 60 0 R >> >>', data: '/P1 scn 0 0 9 9 re f' };
    expect(check(page('/P1 scn', '/Pattern << /P1 60 0 R >>', { 60: cycle }), absent)).toEqual(['ERROR', 'PDF_FORM_CYCLE']);
    expect(check(page('/Nope scn', '', {}), absent)).toEqual(['ERROR', 'PDF_RESOURCE_MISSING']);
    expect(check(page('/P1 scn', '/Pattern << /P1 60 0 R >>', { 60: { dict: '/PatternType 1 /Filter /LZWDecode', data: 'x' } }), absent)).toEqual([
      'INDETERMINATE',
      'PDF_FILTER_UNSUPPORTED',
    ]);
  });

  it('scn con un color normal no exige ningún patrón', () => {
    expect(check(page('/Cs1 cs 0.5 scn 0 0 9 9 re f', '', {}), absent)).toEqual(['PASS', null]);
  });

  it('se detecta en todas las páginas que usan el mismo patrón', () => {
    const use = { content: `${legible} /P1 scn 0 0 9 9 re f` };
    const objects = documentObjects([use, use], { resources: '/Pattern << /P1 60 0 R >>', extra: tile(DRAWS_TEXT) });
    for (const number of [1, 2]) expect(check(objects, { ...absent, page: number })).toEqual(NOT_EXTRACTED);
  });

  it('máscara de transparencia', () => {
    const mask = (data: string): Objects =>
      page('/G1 gs 0 0 9 9 re f', '/ExtGState << /G1 << /SMask << /S /Luminosity /G 60 0 R >> >> >>', { 60: { dict: `/Subtype /Form ${RESOURCES}`, data } });
    expect(check(mask(DRAWS_TEXT), absent)).toEqual(NOT_EXTRACTED);
    expect(check(mask('0 0 9 9 re f'), absent)).toEqual(['PASS', null]);
  });

  it('texto dentro de los glifos de una fuente Type3', () => {
    const type3 = (glyph: string): Objects =>
      documentObjects([{ content: 'BT /T3 9 Tf (a) Tj ET' }], {
        fonts: '/T3 60 0 R',
        extra: {
          60: `<< /Type /Font /Subtype /Type3 /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /a 61 0 R >> /Encoding << /Differences [97 /a] >> /FirstChar 97 /Widths [600] ${RESOURCES} >>`,
          61: { data: glyph },
        },
      });
    expect(check(type3(`600 0 d0 ${DRAWS_TEXT}`), absent)).toEqual(NOT_EXTRACTED);
    expect(check(type3('600 0 d0 0 0 500 500 re f'), absent)).toEqual(['PASS', null]);
  });

  it('XObjects que no son imagen ni formulario, y formularios de otro archivo', () => {
    const xobject = (dict: string): Objects => page('/X Do', '/XObject << /X 60 0 R >>', { 60: { dict, data: '' } });
    expect(check(xobject('/Subtype /PS'), absent)).toEqual(NOT_EXTRACTED);
    expect(check(xobject('/Type /XObject'), absent)).toEqual(NOT_EXTRACTED);
    expect(check(xobject('/Subtype /Form /Ref << /F (otro.pdf) /Page 0 >>'), absent)).toEqual(NOT_EXTRACTED);
    expect(check(xobject('/Subtype /Form'), absent)).toEqual(['PASS', null]);
  });

  it('contenido opcional cuya visibilidad depende de una política o expresión', () => {
    const layer = (rule: string): Objects => page(`/OC /M1 BDC ${DRAWS_TEXT} EMC`, '/Properties << /M1 60 0 R >>', { 60: `<< /Type /OCMD ${rule} >>`, 61: '<< /Type /OCG /Name (C) >>' });
    expect(check(layer('/OCGs 61 0 R /P /AllOff'), contains('undefined'))).toEqual(['INDETERMINATE', 'PDF_OPTIONAL_CONTENT_HIDDEN']);
    expect(check(layer('/VE [/Not 61 0 R]'), contains('undefined'))).toEqual(['INDETERMINATE', 'PDF_OPTIONAL_CONTENT_HIDDEN']);
    expect(check(layer('/OCGs 61 0 R'), contains('undefined'))).toEqual(['PASS', null]);
  });
});

describe('anotaciones y formularios', () => {
  const NO_APPEARANCE = ['INDETERMINATE', 'PDF_ANNOTATION_WITHOUT_APPEARANCE'];
  const annotated = (annotation: string, extra: Objects = {}, options: Options = {}): Objects =>
    documentObjects([{ ...textPage('Hola'), extra: '/Annots [60 0 R]' }], { ...options, extra: { 60: `<< /Type /Annot /Rect [0 0 90 20] ${annotation} >>`, ...extra } });
  const appearance: Objects = { 61: { dict: `/Subtype /Form ${RESOURCES}`, data: 'BT /F1 9 Tf (Aprobado) Tj ET' } };

  it.each([
    ['FreeText con texto', '/Subtype /FreeText /Contents (undefined)', NO_APPEARANCE],
    ['FreeText con texto enriquecido', '/Subtype /FreeText /RC (<p>undefined</p>)', NO_APPEARANCE],
    ['FreeText con texto indecodificable', '/Subtype /FreeText /Contents <FEFF00>', NO_APPEARANCE],
    ['nota adhesiva', `/Subtype /Text /Contents ${utf16Hex('undefined')}`, NO_APPEARANCE],
    ['resaltado con nota', '/Subtype /Highlight /Contents (undefined)', NO_APPEARANCE],
    ['sello', '/Subtype /Stamp /Name /Draft', NO_APPEARANCE],
    ['redacción', '/Subtype /Redact /OverlayText (undefined)', NO_APPEARANCE],
    ['tipo desconocido', '/Subtype /Propio', NO_APPEARANCE],
    ['botón con rótulo', '/Subtype /Widget /FT /Btn /MK << /CA (undefined) >>', NO_APPEARANCE],
    ['apariencia colgante', '/Subtype /Link /AP << /N 99 0 R >>', NO_APPEARANCE],
    ['diccionario de apariencias colgante', '/Subtype /Link /AP 99 0 R', NO_APPEARANCE],
    ['varios estados sin /AS', '/Subtype /Widget /AP << /N << /Si 61 0 R /No 61 0 R >> >>', NO_APPEARANCE],
    ['nota con apariencia propia', '/Subtype /Text /Contents (undefined) /AP << /N 61 0 R >>', NOT_EXTRACTED],
    ['visible solo al imprimir', '/Subtype /Stamp /F 36 /AP << /N 61 0 R >>', ['INDETERMINATE', 'PDF_OPTIONAL_CONTENT_HIDDEN']],
    ['FreeText vacío', '/Subtype /FreeText /Contents ()', ['PASS', null]],
    ['FreeText con apariencia', '/Subtype /FreeText /Contents (Aprobado) /AP << /N 61 0 R >>', ['PASS', null]],
    ['enlace', '/Subtype /Link /Contents (descripcion alternativa)', ['PASS', null]],
    ['cuadrado sin nota', '/Subtype /Square', ['PASS', null]],
    ['campo vacío', '/Subtype /Widget /FT /Tx', ['PASS', null]],
    ['casilla desmarcada', '/Subtype /Widget /AS /Off /AP << /N << /Si 61 0 R >> >>', ['PASS', null]],
    ['oculta', '/Subtype /FreeText /F 2 /Contents (undefined)', ['PASS', null]],
  ])('%s', (_, annotation, expected) => {
    expect(check(annotated(annotation, appearance), absent)).toEqual(expected);
  });

  it('una lista o una anotación inexistentes no se ignoran', () => {
    expect(check(documentObjects([{ ...textPage('Hola'), extra: '/Annots 99 0 R' }]), absent)).toEqual(NOT_EXTRACTED);
    expect(check(documentObjects([{ ...textPage('Hola'), extra: '/Annots [99 0 R]' }]), absent)).toEqual(NOT_EXTRACTED);
  });

  it('formularios XFA y apariencias que debe regenerar el visor', () => {
    const withForm = (form: string, annotation: string): Objects => ({ ...annotated(annotation, appearance), 1: `<< /Type /Catalog /Pages 2 0 R /AcroForm << ${form} >> >>` });
    const field = '/Subtype /Widget /FT /Tx /V (undefined) /AP << /N 61 0 R >>';
    expect(check(withForm('/NeedAppearances true', field), absent)).toEqual(NOT_EXTRACTED);
    expect(check(withForm('', field), absent)).toEqual(['PASS', null]);
    expect(check(withForm('/XFA (<xdp/>)', '/Subtype /Link'), absent)).toEqual(NOT_EXTRACTED);
  });
});

describe('metadatos incompletos', () => {
  const xmp: Objects = { ...documentObjects([textPage('x')]), 1: '<< /Type /Catalog /Pages 2 0 R /Metadata 90 0 R >>', 90: { data: '<x/>' } };
  const title = (rest: object): PdfAssertion => ({ type: 'pdf.metadata', key: 'Title', ...rest });

  it('sin la clave en /Info, un XMP no leído impide concluir', () => {
    const info = '/Info << /Producer (p) >>';
    for (const rest of [{ present: false }, { present: true }, { equals: 'T' }]) {
      expect(check(xmp, title(rest), info)).toEqual(['INDETERMINATE', 'PDF_METADATA_ONLY_IN_XMP']);
    }
    expect(check(xmp, { type: 'pdf.metadata', key: 'Producer', equals: 'p' }, info)).toEqual(['PASS', null]);
    expect(outcome(validatePdf(simplePdf(['x']), { assertions: [title({ present: false })] }))).toEqual(['PASS', null]);
  });

  it('una referencia colgante en /Info no demuestra ausencia', () => {
    const plain = documentObjects([textPage('x')]);
    expect(check(plain, title({ present: false }), '/Info 99 0 R')).toEqual(['INDETERMINATE', 'PDF_METADATA_UNDECODABLE']);
    expect(check(plain, title({ present: false }), '/Info << /Title 99 0 R >>')).toEqual(['INDETERMINATE', 'PDF_METADATA_UNDECODABLE']);
  });
});
