import { describe, expect, it } from 'vitest';

import { extractPdfText, validatePdf, type PdfExtraction } from '../src/index.js';

import {
  classicPdf,
  documentObjects,
  incrementalUpdate,
  modernPdf,
  simplePdf,
  skiaFont,
  textPage,
  utf16Hex,
  type PageSpec,
} from './helpers/pdf-builder.js';

function extract(pdf: Uint8Array): PdfExtraction {
  const result = extractPdfText(pdf);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.reason}`);
  return result.value;
}

function pageText(content: string, options: Parameters<typeof documentObjects>[1] = {}, page: Partial<PageSpec> = {}): string {
  return extract(classicPdf(documentObjects([{ content, ...page }], options))).pages[0].text;
}

const text = (body: string): string => `BT /F1 10 Tf 72 700 Td ${body} ET`;
const metadata = (pdf: Uint8Array, key: 'Title' | 'Author' | 'Producer'): unknown =>
  validatePdf(pdf, { assertions: [{ type: 'pdf.metadata', key, present: true }] }).assertions[0].actual;

describe('estructura PDF', () => {
  const pages = [textPage('Uno'), { ...textPage('Dos'), compress: true }, textPage('Tres')];

  it.each([
    ['xref clásica', classicPdf],
    ['xref stream con predictor y object streams', modernPdf],
  ])('lee todas las páginas con %s', (_, build) => {
    const result = extract(build(documentObjects(pages)));
    expect(result.pageCount).toBe(3);
    expect(result.pages.map((page) => page.text)).toEqual(['Uno', 'Dos', 'Tres']);
    expect(result.pages.every((page) => page.complete)).toBe(true);
  });

  it('aplica una actualización incremental sobre la revisión anterior', () => {
    const updated = incrementalUpdate(classicPdf(documentObjects(pages)), { 11: { data: text('(Uno corregido) Tj') } });
    expect(extract(updated).pages.map((page) => page.text)).toEqual(['Uno corregido', 'Dos', 'Tres']);
  });

  it('recorre árboles anidados y hereda /Resources, con sobrescritura en un nodo', () => {
    const pdf = classicPdf({
      ...documentObjects([textPage('A'), textPage('B')]),
      2: '<< /Type /Pages /Count 2 /Kids [10 0 R 50 0 R] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>',
      50: '<< /Type /Pages /Count 1 /Kids [12 0 R] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Differences [66 /Ntilde] >> >> >> >> >>',
    });
    expect(extract(pdf).pages.map((page) => page.text)).toEqual(['A', 'Ñ']);
  });

  it('acepta bytes previos a la cabecera, con offsets relativos a ella o al archivo', () => {
    const junk = Buffer.from('basura previa\n');
    const objects = documentObjects([textPage('Hola')]);
    expect(extract(Buffer.concat([junk, classicPdf(objects)])).pages[0].text).toBe('Hola');
    expect(extract(classicPdf(objects, '', Buffer.concat([junk, Buffer.from('%PDF-1.4\n')]))).pages[0].text).toBe('Hola');
  });

  it('une los streams de /Contents sin fusionar tokens', () => {
    const objects = documentObjects([{ content: 'BT /F1 10 Tf 72 700 Td (Primera' + ') Tj' }]);
    objects[10] = '<< /Type /Page /Parent 2 0 R /Contents [11 0 R 60 0 R] >>';
    objects[60] = { data: '0 -20 Td (Segunda) Tj ET' };
    expect(extract(classicPdf(objects)).pages[0].text).toBe('Primera\nSegunda');
  });

  it.each([
    ['ASCIIHexDecode', (data: string) => `${Buffer.from(data).toString('hex')}>`],
    ['ASCII85Decode', ascii85],
  ])('decodifica %s', (filter, encode) => {
    const objects = documentObjects([{ content: '' }]);
    objects[11] = { dict: `/Filter /${filter}`, data: encode(text('(Codificado) Tj')) };
    expect(extract(classicPdf(objects)).pages[0].text).toBe('Codificado');
  });
});

function ascii85(data: string): string {
  const bytes = Buffer.from(data);
  let out = '';
  for (let i = 0; i < bytes.length; i += 4) {
    const chunk = bytes.subarray(i, i + 4);
    let value = Buffer.concat([chunk, Buffer.alloc(4 - chunk.length)]).readUInt32BE(0);
    const digits = Array.from({ length: 5 }, () => {
      const digit = String.fromCharCode(33 + (value % 85));
      value = Math.floor(value / 85);
      return digit;
    }).reverse();
    out += value === 0 && chunk.length === 4 && digits.join('') === '!!!!!' ? 'z' : digits.slice(0, chunk.length + 1).join('');
  }
  return `${out}~>`;
}

describe('operadores y cadenas', () => {
  it('interpreta escapes, octales, paréntesis anidados y continuación de línea', () => {
    expect(pageText(text('(a\\(b\\) \\\\ (n\\351e) \\101\\\nZ) Tj'))).toBe('a(b) \\ (née) AZ');
  });

  it('interpreta cadenas hexadecimales con espacios y dígito final implícito', () => {
    expect(pageText(text('<48 6F6C 61 4> Tj'))).toBe('Hola@');
  });

  it('convierte en espacio solo los huecos de TJ que superan el umbral', () => {
    expect(pageText(text('[(To) 80 (tal) -300 (ge) 15 (neral) -20 (es)] TJ'))).toBe('Total generales');
  });

  it("detecta líneas nuevas con Td, TD, T*, Tm, ' y \"", () => {
    const body = "12 TL (a) Tj 0 -12 Td (b) Tj 0 -13 TD (c) Tj T* (d) Tj (e) ' 0 0 (f) \" 1 0 0 1 72 100 Tm (g) Tj";
    expect(pageText(text(body))).toBe('a\nb\nc\nd\ne\nf\ng');
  });

  it('separa palabras colocadas en la misma línea y une fragmentos contiguos', () => {
    // "Hola" mide 21.68 pt a 10 pt en Helvetica.
    expect(pageText(text('(Hola) Tj 21.12 0 Td (s) Tj 60 0 Td (mundo) Tj'))).toBe('Holas mundo');
  });

  it('tiene en cuenta la matriz de transformación al decidir líneas', () => {
    const flipped = 'q 1 0 0 -1 0 792 cm BT /F1 10 Tf 1 0 0 -1 72 100 Tm (arriba) Tj 1 0 0 -1 72 120 Tm (abajo) Tj ET Q';
    expect(pageText(flipped)).toBe('arriba\nabajo');
  });

  it('extrae texto de form XObjects y apariencias de anotaciones', () => {
    const font = '/Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >>';
    const result = pageText(
      '/X1 Do',
      {
        resources: '/XObject << /X1 60 0 R >>',
        extra: {
          60: { dict: `/Type /XObject /Subtype /Form /BBox [0 0 9 9] ${font}`, data: text('(En formulario) Tj') },
          61: '<< /Type /Annot /Subtype /Widget /Rect [10 10 90 30] /AP << /N 62 0 R >> >>',
          62: { dict: `/Type /XObject /Subtype /Form /BBox [0 0 9 9] ${font}`, data: '/Tx BMC BT /F1 9 Tf (Valor campo) Tj ET EMC' },
          63: '<< /Type /Annot /Subtype /FreeText /F 2 /Rect [10 10 90 30] /AP << /N 62 0 R >> >>',
        },
      },
      { extra: '/Annots [61 0 R 63 0 R]' },
    );
    expect(result).toBe('En formulario\nValor campo');
  });

  it('salta imágenes en línea cuyos datos contienen "EI"', () => {
    const page = extract(classicPdf(documentObjects([{ content: `BI /W 2 /H 2 /BPC 8 /CS /G ID \x01 EI\x02\x03 (x) Tj\nEI ${text('(Despues) Tj')}` }]))).pages[0];
    expect(page).toMatchObject({ text: 'Despues', hasImages: true, complete: true });
  });
});

describe('codificaciones de fuente', () => {
  const simple = (rest: string): Parameters<typeof documentObjects>[1] => ({ fonts: `/F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica ${rest} >>` });

  it.each([
    ['WinAnsiEncoding', '<80 93 F1 94 85>', '€“ñ”…'],
    ['MacRomanEncoding', '<8E 96 D2 C9 D0 CA DB FF>', 'éñ“…– ¤ˇ'],
    ['StandardEncoding', '<27 60 AE A4 D0 E1 FB AA>', '’‘fi⁄—Æß“'],
  ])('decodifica %s', (encoding, codes, expected) => {
    expect(pageText(text(`${codes} Tj`), simple(`/Encoding /${encoding}`))).toBe(expected);
  });

  it('aplica /Differences con nombres AGL, uniXXXX y ligaduras', () => {
    const encoding = '/Encoding << /BaseEncoding /WinAnsiEncoding /Differences [1 /Euro /uni00F1 /f_i 65 /aacute /u1F600] >>';
    expect(pageText(text('<01 02 03 41 42 43> Tj'), simple(encoding))).toBe('€ñfiá😀C');
  });

  it('lee la fuente compuesta de Chrome: ToUnicode con bfchar, bfrange y bfrange con array', () => {
    const mapping = `2 beginbfchar
<0003> <0020>
<0011> <D83DDE00>
endbfchar
3 beginbfrange
<0024> <0026> <0041>
<0027> <0028> [<00F1> <00660069>]
<0030> <0030> <65E5>
endbfrange`;
    const options = { fonts: '/F4 70 0 R', extra: skiaFont(70, mapping) };
    const content = '1 0 0 -1 0 792 cm BT /F4 12 Tf 1 0 0 -1 40 40 Tm <0024002500260003> Tj 26 0 Td <00270028> Tj 15 0 Td <00300011> Tj ET';
    expect(pageText(content, options)).toBe('ABC ñfi日😀');
  });

  it('no inventa texto en Identity-H sin ToUnicode', () => {
    const extra = skiaFont(70, null);
    const page = extract(classicPdf(documentObjects([{ content: 'BT /F4 12 Tf 40 40 Td <00240025> Tj ET' }], { fonts: '/F4 70 0 R', extra }))).pages[0];
    expect(page).toMatchObject({
      text: '\uFFFD\uFFFD',
      complete: false,
      issues: [
        {
          code: 'PDF_FONT_UNDECODABLE',
          severity: 'indeterminate',
          reason: 'La fuente compuesta AAAAAA+ArialMT (Identity-H) no tiene ToUnicode: sus códigos no son texto',
        },
      ],
    });
  });

  it('no asume codificación en fuentes simbólicas incrustadas', () => {
    const font = '/FontDescriptor << /Type /FontDescriptor /Flags 4 >>';
    expect(pageText(text('(abc) Tj'), simple(font))).toBe('\uFFFD\uFFFD\uFFFD');
    expect(pageText(text('(abc) Tj'), simple('/FontDescriptor << /Type /FontDescriptor /Flags 32 >>'))).toBe('abc');
  });

  it('usa /ActualText solo cuando los glifos no se pueden decodificar', () => {
    const options = {
      fonts: '/F4 70 0 R /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      extra: skiaFont(70, null),
    };
    const span = (body: string): string => `/Span << /ActualText ${utf16Hex('fé')} >> BDC ${body} EMC`;
    expect(pageText(`BT /F4 12 Tf 40 40 Td ${span('<0001> Tj <0002> Tj')} ET`, options)).toBe('fé');
    expect(pageText(`BT /F1 12 Tf 40 40 Td ${span('(visible) Tj')} ET`, options)).toBe('visible');
  });
});

describe('metadatos', () => {
  it('lee PDFDocEncoding y UTF-16BE con BOM, en objeto directo o empaquetado', () => {
    const info = { 90: `<< /Title ${utf16Hex('Título 日本')} /Author (A\\361o \\240 \\(QA\\)) /Producer <EFBBBFC3B1> >>` };
    for (const build of [classicPdf, modernPdf]) {
      const pdf = build(documentObjects([textPage('x')], { extra: info }), '/Info 90 0 R');
      expect(metadata(pdf, 'Title')).toBe('Título 日本');
      expect(metadata(pdf, 'Author')).toBe('Año € (QA)');
      expect(metadata(pdf, 'Producer')).toBe('ñ');
    }
  });
});

describe('PDF inválidos u hostiles', () => {
  const fatal = (pdf: Uint8Array, limits = {}): string => {
    const result = extractPdfText(pdf, limits);
    return result.ok ? 'OK' : result.error.code;
  };
  const issue = (pdf: Uint8Array, limits = {}): string[] => {
    const result = extractPdfText(pdf, limits);
    return result.ok ? result.value.pages.flatMap((page) => page.issues.map((item) => item.code)) : [result.error.code];
  };
  const good = simplePdf(['Hola']);

  it('clasifica archivos que no son PDF, truncados o con xref rota', () => {
    expect(fatal(Buffer.from('hola'))).toBe('PDF_HEADER_MISSING');
    expect(fatal(new Uint8Array(0))).toBe('PDF_HEADER_MISSING');
    expect(fatal(good.subarray(0, 300))).toBe('PDF_STARTXREF_MISSING');
    const broken = Buffer.from(good.toString('latin1').replace(/startxref\n\d+/, 'startxref\n25'), 'latin1');
    expect(fatal(broken)).toBe('PDF_XREF_INVALID');
    const shifted = Buffer.from(good.toString('latin1').replace(/(\d{10}) 00000 n/, '0000000003 00000 n'), 'latin1');
    expect(fatal(shifted)).toBe('PDF_OBJECT_OFFSET_INVALID');
  });

  it('no valida la revisión anterior si la incremental está truncada', () => {
    const updated = incrementalUpdate(good, { 11: { data: text('(Nuevo) Tj') } });
    expect(fatal(updated.subarray(0, updated.lastIndexOf('xref\n11')))).toBe('PDF_TRAILING_REVISION');
  });

  it('rechaza PDF cifrados con código propio', () => {
    expect(fatal(classicPdf(documentObjects([textPage('x')]), '/Encrypt << /Filter /Standard /V 4 >>'))).toBe('PDF_ENCRYPTED');
  });

  it('detecta ciclos en el árbol de páginas, en referencias, en /Prev y en formularios', () => {
    const tree = { ...documentObjects([textPage('x')]), 2: '<< /Type /Pages /Count 1 /Kids [50 0 R] >>', 50: '<< /Type /Pages /Kids [2 0 R] >>' };
    expect(fatal(classicPdf(tree))).toBe('PDF_PAGE_TREE_CYCLE');
    expect(fatal(classicPdf({ 1: '<< /Pages 5 0 R >>', 5: '6 0 R', 6: '5 0 R' }))).toBe('PDF_REFERENCE_CYCLE');
    const source = simplePdf(['x']);
    const offset = /startxref\n(\d+)/.exec(source.toString('latin1'))?.[1] ?? '';
    const looped = Buffer.from(source.toString('latin1').replace('/Root 1 0 R', `/Root 1 0 R /Prev ${offset}`), 'latin1');
    expect(fatal(looped)).toBe('PDF_XREF_INVALID');
    const form = documentObjects([{ content: '/X Do' }], {
      resources: '/XObject << /X 60 0 R >>',
      extra: { 60: { dict: '/Subtype /Form', data: '/X Do' } },
    });
    expect(issue(classicPdf(form))).toEqual(['PDF_FORM_CYCLE']);
  });

  it('detiene bombas flate, de formularios y anidamiento extremo con LIMIT_*', () => {
    const bomb = documentObjects([{ content: Buffer.alloc(3_000_000, 32), compress: true }]);
    expect(issue(classicPdf(bomb), { maxEntryBytes: 1_000_000 })).toEqual(['LIMIT_DECOMPRESSED_SIZE']);
    const two = documentObjects([1, 2].map(() => ({ content: Buffer.alloc(600_000, 32), compress: true })));
    expect(issue(classicPdf(two), { maxTotalBytes: 1_000_000 })).toEqual(['LIMIT_DECOMPRESSED_SIZE']);

    const levels = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [
        60 + i,
        { dict: `/Subtype /Form /Resources << /XObject << /X ${61 + i} 0 R >> >>`, data: i === 11 ? '' : '/X Do '.repeat(10) },
      ]),
    );
    const forms = documentObjects([{ content: '/X Do' }], { resources: '/XObject << /X 60 0 R >>', extra: levels });
    expect(issue(classicPdf(forms), { maxContentOperators: 100_000 })).toEqual(['LIMIT_CONTENT_OPERATORS']);
    expect(fatal(classicPdf({ ...documentObjects([textPage('x')]), 1: `<< /Pages 2 0 R /Z ${'['.repeat(50_000)} >>` }))).toBe('LIMIT_DEPTH');
  });

  it('cobra la relectura de formularios grandes y acota el contenido marcado anidado', () => {
    const reread = documentObjects([{ content: '/X Do '.repeat(200) }], {
      resources: '/XObject << /X 60 0 R >>',
      extra: { 60: { dict: '/Subtype /Form', data: Buffer.alloc(640_000, 32), compress: true } },
    });
    expect(issue(classicPdf(reread), { maxContentOperators: 100_000 })).toEqual(['LIMIT_CONTENT_OPERATORS']);
    expect(issue(classicPdf(documentObjects([{ content: '/A BMC '.repeat(10_001) }])))).toEqual(['LIMIT_DEPTH']);
  });

  it('con bfrange solapados no inventa texto para los códigos en conflicto', () => {
    const overlapping = '2 beginbfrange\n<0001> <0009> <0041>\n<0003> <0004> <0061>\nendbfrange';
    const pdf = classicPdf(documentObjects([{ content: 'BT /F4 9 Tf <0001000200030008> Tj ET' }], { fonts: '/F4 70 0 R', extra: skiaFont(70, overlapping) }));
    expect(extract(pdf).pages[0]).toMatchObject({ text: 'ABa\uFFFD', complete: false });
  });

  it('limita páginas, objetos y tamaño de archivo', () => {
    const pdf = simplePdf(['a'], ['b'], ['c']);
    expect(fatal(pdf, { maxPages: 2 })).toBe('LIMIT_PAGES');
    expect(fatal(pdf, { maxObjects: 5 })).toBe('LIMIT_OBJECTS');
    expect(fatal(pdf, { maxFileBytes: 100 })).toBe('LIMIT_FILE_SIZE');
    expect(issue(simplePdf(['texto largo']), { maxTextLength: 5 })).toEqual(['LIMIT_TEXT_LENGTH']);
  });

  it('distingue filtro no soportado, stream corrupto, /Length falso y contenido inválido', () => {
    const withStream = (dict: string, data: string): Buffer => classicPdf({ ...documentObjects([{ content: '' }]), 11: { dict, data } });
    expect(issue(withStream('/Filter /LZWDecode', 'x'))).toEqual(['PDF_FILTER_UNSUPPORTED']);
    expect(issue(withStream('/Filter /FlateDecode', 'no es zlib'))).toEqual(['PDF_STREAM_INVALID']);
    expect(issue(withStream('', text('(sin cerrar Tj')))).toEqual(['PDF_OBJECT_INVALID']);
    expect(issue(withStream('', '(a) Tj 5 zz'))).toEqual(['PDF_FONT_UNDECODABLE', 'PDF_CONTENT_INVALID']);
    const lying = Buffer.from(good.toString('latin1').replace(/\/Length \d+/, (found) => found.replace(/\d+/, (n) => String(Number(n) - 5).padStart(n.length))), 'latin1');
    expect(issue(lying)).toEqual(['PDF_STREAM_INVALID']);
  });

  it('nunca lanza ni se cuelga ante mutaciones deterministas del archivo', () => {
    const source = modernPdf(documentObjects([textPage('Hola'), { ...textPage('Mundo'), compress: true }]));
    let seed = 7;
    const next = (limit: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % limit;
    };
    for (let round = 0; round < 400; round += 1) {
      const mutated = Buffer.from(source);
      for (let i = 0; i < 4; i += 1) mutated[next(mutated.length)] = next(256);
      const evidence = validatePdf(mutated, { assertions: [{ type: 'pdf.textContains', text: 'Hola' }] });
      expect(['PASS', 'FAIL', 'INDETERMINATE', 'ERROR']).toContain(evidence.verdict);
      expect(evidence.code).not.toBe('INTERNAL_ERROR');
    }
  });
});
