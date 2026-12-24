import { describe, expect, it } from 'vitest';

import { extractPdfText, validatePdf, type AssertionResult, type PdfAssertion } from '../src/index.js';

import { classicPdf, documentObjects, skiaFont, textPage, utf16Hex } from './helpers/pdf-builder.js';
import { only, outcome } from './helpers/results.js';

const hex = (text: string): string => utf16Hex(text).slice(5, -1);
const code = (index: number): string => (index + 1).toString(16).padStart(4, '0');

/** Cada elemento es un glifo cuyo texto declara `ToUnicode`. */
function mappedPdf(...glyphs: string[]): Buffer {
  const chars = glyphs.map((glyph, i) => `<${code(i)}> <${hex(glyph)}>`).join('\n');
  const content = `BT /F4 12 Tf 40 700 Td <${glyphs.map((_, i) => code(i)).join('')}> Tj ET`;
  return classicPdf(documentObjects([{ content }], { fonts: '/F4 70 0 R', extra: skiaFont(70, `${glyphs.length} beginbfchar\n${chars}\nendbfchar`) }));
}

/** Cada elemento es un glifo que la fuente codifica directamente con /Differences. */
function encodedPdf(...glyphs: string[]): Buffer {
  const names = glyphs.map((glyph) => `/uni${hex(glyph).toUpperCase()}`).join(' ');
  const content = `BT /F1 12 Tf 40 700 Td <${glyphs.map((_, i) => code(i).slice(2)).join('')}> Tj ET`;
  return classicPdf(documentObjects([{ content }], { fonts: `/F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Differences [1 ${names}] >> >>` }));
}
const drawn = (body: string): Buffer => classicPdf(documentObjects([{ content: `BT /F1 10 Tf 72 700 Td ${body} ET` }]));

const detail = (pdf: Uint8Array, assertion: PdfAssertion): AssertionResult => only(validatePdf(pdf, { assertions: [assertion] }));
const check = (pdf: Uint8Array, assertion: PdfAssertion): [string, string | null] => outcome(validatePdf(pdf, { assertions: [assertion] }));
const absent = (text: string): PdfAssertion => ({ type: 'pdf.textAbsent', text });
const contains = (text: string): PdfAssertion => ({ type: 'pdf.textContains', text });
const matches = (pattern: string, flags = ''): PdfAssertion => ({ type: 'pdf.textMatches', pattern, flags });
const without = (word: string): PdfAssertion => matches(`^(?![\\s\\S]*${word})`);
const PASS = ['PASS', null];
const AMBIGUOUS = ['INDETERMINATE', 'PDF_TEXT_SEGMENTATION_AMBIGUOUS'];
const READING = ['INDETERMINATE', 'PDF_TEXT_READING_AMBIGUOUS'];
const NOT_FOUND = ['FAIL', 'TEXT_NOT_FOUND'];

/** Los cuatro tipos de aserción ven `word`. */
function expectVisible(pdf: Uint8Array, word: string): void {
  expect(check(pdf, contains(word))).toEqual(PASS);
  expect(check(pdf, absent(word))).toEqual(['FAIL', 'TEXT_FORBIDDEN_FOUND']);
  expect(check(pdf, { type: 'pdf.textOrder', texts: ['Dato', word] })).toEqual(PASS);
  expect(check(pdf, matches(word))).toEqual(PASS);
  expect(check(pdf, without(word))).toEqual(['FAIL', 'REGEX_NOT_MATCHED']);
}
/** Ninguno concluye sobre `word`, ni a favor ni en contra. */
function expectUndecided(pdf: Uint8Array, word: string, expected: string[]): void {
  expect(check(pdf, contains(word))).toEqual(expected);
  expect(check(pdf, absent(word))).toEqual(expected);
  expect(check(pdf, { type: 'pdf.textOrder', texts: ['Dato', word] })).toEqual(expected);
  expect(check(pdf, matches(word))).toEqual(expected);
  expect(check(pdf, without(word))).toEqual(expected);
}

describe.each([
  ['ToUnicode', mappedPdf],
  ['codificación directa', encodedPdf],
])('forma canónica con %s', (_, build) => {
  it.each([
    ['U+FB01', 'undefined', ['unde', '\uFB01', 'ned']],
    ['U+FB02', 'flujo', ['\uFB02', 'ujo']],
    ['U+FB03', 'office', ['o', '\uFB03', 'ce']],
    ['U+FB00', 'efecto off', ['efecto o', '\uFB00']],
    ['U+FB04', 'baffle', ['ba', '\uFB04', 'e']],
    ['U+FB05', 'stop', ['\uFB05', 'op']],
    ['U+FB06', 'stop', ['\uFB06', 'op']],
    ['espacio de ancho cero', 'undefined', ['unde', '\u200B', 'fined']],
    ['unión de ancho cero', 'undefined', ['unde', '\u200D', 'fined']],
    ['U+2060 y BOM', 'undefined', ['un\u2060de', '\uFEFF', 'fined']],
    ['guion opcional', 'undefined', ['unde', '\u00AD', 'fined']],
    ['ancho completo', 'NaN 12', ['\uFF2E\uFF41\uFF2E', '\u3000', '\uFF11\uFF12']],
    ['espacios tipográficos', 'a b c d', ['a', '\u00A0', 'b', '\u202F', 'c', '\u2009', 'd']],
    ['guion U+2011', 'A-1', ['A', '\u2011', '1']],
    ['micro y mu', '5 \u03BCm', ['5 ', '\u00B5', 'm']],
    ['acento combinante', 'número', ['nu', '\u0301', 'mero']],
  ])('%s', (_name, word, glyphs) => {
    expectVisible(build('Dato', ' ', ...glyphs), word);
  });
});

describe('lo que no se pliega', () => {
  it.each([
    ['10²', '102'], ['1½', '11/2'], ['①', '1'], ['Nº', 'No'], ['H₂O', 'H2O'], ['5㎡', '5m2'], ['™', 'TM'],
    ['Informacion', 'Información'], ['Total', 'total'], ['5−3', '5-3'], ['’', "'"],
  ])('%s no contiene %s', (shown, word) => {
    const pdf = mappedPdf('Dato ', shown);
    expect(check(pdf, contains(word))).toEqual(NOT_FOUND);
    expect(check(pdf, absent(word))).toEqual(PASS);
    expect(check(pdf, without(word))).toEqual(PASS);
    expectVisible(pdf, shown);
  });
});

describe('evidencia y texto buscado', () => {
  const pdf = mappedPdf('Dato', ' ', 'unde', '\uFB01', 'ned');

  it('conserva el texto original cuando difiere del comparado', () => {
    expect(detail(pdf, contains('undefined')).actual).toEqual({ found: true, match: 'undefined', original: 'unde\uFB01ned' });
    expect(detail(pdf, absent('undefined')).actual).toEqual({ found: true, match: 'undefined', original: 'unde\uFB01ned' });
    expect(detail(pdf, matches('d[a-z]+d')).actual).toEqual({ found: true, match: 'defined', original: 'de\uFB01ned' });
    expect(detail(pdf, { type: 'pdf.textOrder', texts: ['Dato', 'undefined'] }).actual).toEqual({
      matchedInOrder: 2,
      differences: [{ match: 'undefined', original: 'unde\uFB01ned' }],
    });
    expect(detail(pdf, contains('Dato')).actual).toEqual({ found: true });
    const extracted = extractPdfText(pdf);
    expect(extracted.ok && extracted.value.pages[0].text).toBe('Dato unde\uFB01ned');
  });

  it('sitúa el original tras otras sustituciones, en la página correcta y con mayúsculas plegadas', () => {
    const long = mappedPdf('\uFB03', '\u00A0', '\u00A0', '\u200B', 'Ú', ' ', 'De', '\uFB01', 'ne');
    expect(detail(long, { type: 'pdf.textContains', text: 'DEFINE', caseInsensitive: true }).actual).toMatchObject({ match: 'define', original: 'De\uFB01ne' });
  });

  it('pliega también el texto buscado y los literales del patrón', () => {
    const plain = classicPdf(documentObjects([textPage('Dato undefined 3.50')]));
    expect(detail(plain, contains('unde\uFB01ned')).actual).toEqual({ found: true, comparedAs: 'undefined' });
    expect(check(plain, absent('unde\u00ADfined'))).toEqual(['FAIL', 'TEXT_FORBIDDEN_FOUND']);
    for (const pattern of ['unde\uFB01ned', 'unde\\uFB01ned', 'Dato\u00A0unde', 'unde(?:\uFB01)+ned']) expect(check(plain, matches(pattern))).toEqual(PASS);
    expect(check(plain, matches('unde\\u{FB01}ned', 'u'))).toEqual(PASS);
    expect(check(plain, without('unde\uFB01ned'))).toEqual(['FAIL', 'REGEX_NOT_MATCHED']);
    expect(check(plain, matches('3\u2024' + '50'))).toEqual(PASS);
    expect(detail(plain, contains('\u200B')).code).toBe('ASSERTION_INVALID');
  });

  it('una clase con caracteres que se sustituyen no concluye si eso cambia el resultado', () => {
    expect(check(pdf, matches('[\uFB01\uFB02]'))).toEqual(READING);
    expect(check(pdf, matches('^[^\uFB01]*$'))).toEqual(PASS);
    expect(check(pdf, matches('Dato [A-Za-zÀ-ſ]+'))).toEqual(PASS);
  });
});

describe('glifos sin correspondencia fiable', () => {
  it.each(['\uE001', '\uF0B7', '\u{F0001}'])('con uso privado (%j) no se acredita ninguna ausencia', (glyph) => {
    for (const pdf of [mappedPdf('Dato', ' ', glyph), ...(glyph.length === 1 ? [encodedPdf('Dato', ' ', glyph)] : [])]) {
      expect(check(pdf, absent('undefined'))).toEqual(['INDETERMINATE', 'PDF_FONT_UNDECODABLE']);
      expect(check(pdf, contains('undefined'))).toEqual(['INDETERMINATE', 'PDF_FONT_UNDECODABLE']);
      expect(check(pdf, { type: 'pdf.textOrder', texts: ['Dato', 'undefined'] })).toEqual(['INDETERMINATE', 'PDF_FONT_UNDECODABLE']);
      expect(check(pdf, without('undefined'))).toEqual(['INDETERMINATE', 'PDF_FONT_UNDECODABLE']);
      expect(check(pdf, contains('Dato'))).toEqual(PASS);
      expect(check(pdf, absent('Dato'))).toEqual(['FAIL', 'TEXT_FORBIDDEN_FOUND']);
    }
  });

  it('/ActualText suple un glifo de uso privado; un no carácter no es texto', () => {
    const fonts = { fonts: '/F4 70 0 R', extra: skiaFont(70, '2 beginbfchar\n<0001> <E001>\n<0002> <FDD0>\nendbfchar') };
    const span = (glyph: string, actual: string): Buffer =>
      classicPdf(documentObjects([{ content: `BT /F4 9 Tf 9 9 Td /Span << /ActualText ${utf16Hex(actual)} >> BDC <${glyph}> Tj EMC ET` }], fonts));
    expect(check(span('0001', 'fi'), contains('fi'))).toEqual(PASS);
    expect(check(span('0001', '\uE002'), absent('x'))).toEqual(['INDETERMINATE', 'PDF_FONT_UNDECODABLE']);
    expect(check(span('0001', 'a\uFDD0b'), absent('x'))).toEqual(['INDETERMINATE', 'PDF_FONT_UNDECODABLE']);
    expect(check(mappedPdf('a', '\uFDD0', 'b'), absent('x'))).toEqual(['INDETERMINATE', 'PDF_FONT_UNDECODABLE']);
  });
});

describe('palabras partidas o separadas por posición', () => {
  it.each([
    ['cortada entre dos líneas', '(Dato unde) Tj 0 -12 Td (fined) Tj'],
    ['con guion de corte', '(Dato unde-) Tj 0 -12 Td (fined) Tj'],
    ['con guion de corte y espacio final', '(Dato unde- ) Tj 0 -12 Td (fined) Tj'],
    ['espacio inferido y corte a la vez', '[(Dato un) -250 (de)] TJ 0 -12 Td (fined) Tj'],
    ['con un espacio tapado por el texto siguiente', '[(Dato unde ) 278 (fined)] TJ'],
    ['con un espacio tapado aparte', '[(Dato unde) ( ) 278 (fined)] TJ'],
  ])('%s: INDETERMINATE', (_, body) => {
    expectUndecided(drawn(body), 'undefined', AMBIGUOUS);
  });

  it('un guion opcional a final de línea une la palabra', () => {
    const extra = skiaFont(70, '4 beginbfchar\n<0001> <004400610074006F0020>\n<0002> <0075006E00640065>\n<0003> <00AD>\n<0004> <00660069006E00650064>\nendbfchar');
    const pdf = classicPdf(documentObjects([{ content: 'BT /F4 9 Tf 40 700 Td <000100020003> Tj 0 -12 Td <0004> Tj ET' }], { fonts: '/F4 70 0 R', extra }));
    expectVisible(pdf, 'undefined');
  });

  it('un guion opcional que podría verse como guion no permite negar "A-1"', () => {
    expectUndecided(mappedPdf('Dato', ' ', 'A', '\u00AD', '1'), 'A-1', AMBIGUOUS);
  });

  it('una regex que niega algo y además exige otro texto no falla por un corte de línea', () => {
    const pdf = drawn('(To) Tj 0 -12 Td (tal) Tj');
    expect(check(pdf, matches('^(?!nada)Total'))).toEqual(AMBIGUOUS);
    expect(check(pdf, matches('To\\s+tal(?!es)'))).toEqual(AMBIGUOUS);
    expect(check(pdf, matches('^(?!To)[\\s\\S]*$'))).toEqual(['FAIL', 'REGEX_NOT_MATCHED']);
  });

  it('una frase con saltos reales y una palabra cortada a la vez', () => {
    const pdf = drawn('(Dato numero) Tj 0 -12 Td (de unde) Tj 0 -12 Td (fined) Tj');
    expect(detail(pdf, absent('numero de undefined'))).toMatchObject({ verdict: 'INDETERMINATE', actual: { possibleMatch: 'numero\nde unde\nfined' } });
    expect(check(pdf, contains('numero de unde'))).toEqual(PASS);
  });

  it('los espacios y guiones escritos y visibles sí son concluyentes', () => {
    const pdf = classicPdf(documentObjects([textPage('Dato un de fined', 'A-B')]));
    expect(check(pdf, contains('undefined'))).toEqual(NOT_FOUND);
    expect(check(pdf, absent('undefined'))).toEqual(PASS);
    expect(check(pdf, contains('AB'))).toEqual(NOT_FOUND);
    expect(check(pdf, contains('fined A-B'))).toEqual(PASS);
    expect(check(pdf, matches('fined\\nA'))).toEqual(PASS);
  });

  it('textOrder: una aparición posterior ambigua impide afirmar el desorden', () => {
    expect(check(drawn('(Total) Tj 0 -12 Td (Folio) Tj 0 -12 Td (To) Tj 0 -12 Td (tal) Tj'), { type: 'pdf.textOrder', texts: ['Folio', 'Total'] })).toEqual(AMBIGUOUS);
    expect(check(drawn('(Total) Tj 0 -12 Td (Folio) Tj'), { type: 'pdf.textOrder', texts: ['Folio', 'Total'] })).toEqual(['FAIL', 'TEXT_ORDER_MISMATCH']);
  });

  it('Chrome escribe U+200B y U+00AD como un espacio con /ActualText que el texto tapa', () => {
    for (const actual of ['\u200B', '\u00AD']) {
      const word = (gap: number): Buffer => drawn(`(Dato unde) Tj /Span << /ActualText ${utf16Hex(actual)} >> BDC ( ) Tj EMC ${gap} 0 Td (fined) Tj`);
      // "Dato unde" mide 46.14 pt a 10 pt en Helvetica.
      expectVisible(word(46.14), 'undefined');
      expect(check(word(50), contains('unde fined'))).toEqual(PASS);
    }
  });
});

describe('otras formas de dibujar el texto', () => {
  it('acentos dibujados aparte de la letra (LaTeX)', () => {
    const pdf = classicPdf(documentObjects([{ content: 'BT /F1 10 Tf 72 700 Td (Dato informaci\\264on) Tj ET' }]));
    expectUndecided(pdf, 'información', READING);
    expect(check(pdf, contains('informacion'))).toEqual(NOT_FOUND);
  });

  it('negrita simulada pintando dos veces cada letra', () => {
    const body = [...'Dato undefined'].map((char, i) => `1 0 0 1 ${72 + i * 6} 700 Tm (${char}) Tj 1 0 0 1 ${72.3 + i * 6} 700 Tm (${char}) Tj`).join(' ');
    const pdf = classicPdf(documentObjects([{ content: `BT /F1 10 Tf ${body} ET` }], { fonts: '/F1 << /Type /Font /Subtype /Type1 /BaseFont /Courier >>' }));
    expectVisible(pdf, 'undefined');
  });

  it('texto de derecha a izquierda guardado en orden visual', () => {
    const word = 'שלום';
    const reversed = mappedPdf('Dato', ' ', ...[...word].reverse());
    for (const assertion of [absent(word), contains(word), matches(word), without(word)]) expect(check(reversed, assertion)).toEqual(READING);
    expect(check(reversed, absent('undefined'))).toEqual(PASS);
    expectVisible(mappedPdf('Dato', ' ', ...word), word);
  });
});

describe('coste acotado', () => {
  it('ligaduras masivas y agujas adversarias terminan sin concluir de más', () => {
    const wide = mappedPdf('Dato', ' ', ...Array.from({ length: 90 }, () => '\uFB03'.repeat(120)));
    expect(check(wide, absent('undefined'))).toEqual(PASS);
    const lines = drawn('(aaaaaaaaaaaaaaaaaaaa) Tj 0 -12 Td '.repeat(2_000));
    expect(check(lines, contains(`${'a'.repeat(3_000)}b`))).toEqual(NOT_FOUND);
    expect(check(lines, contains('a'.repeat(3_000)))).toEqual(AMBIGUOUS);
    expect(check(lines, contains('a a a a a'))).toEqual(NOT_FOUND);
  }, 20_000);
});
