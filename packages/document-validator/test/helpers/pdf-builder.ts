import { deflateSync } from 'node:zlib';

/** Generador de PDF para pruebas. No importa nada de `src/`: escribe bytes según ISO 32000. */

export interface StreamSpec {
  readonly dict?: string;
  readonly data: string | Uint8Array;
  readonly compress?: boolean;
}
export type ObjectSpec = string | StreamSpec;
export type Objects = Record<number, ObjectSpec>;

const latin1 = (text: string): Buffer => Buffer.from(text, 'latin1');

export function serialize(spec: ObjectSpec): Buffer {
  if (typeof spec === 'string') return latin1(spec);
  const raw = typeof spec.data === 'string' ? latin1(spec.data) : Buffer.from(spec.data);
  const body = spec.compress === true ? deflateSync(raw) : raw;
  const filter = spec.compress === true ? '/Filter /FlateDecode ' : '';
  return Buffer.concat([latin1(`<< ${spec.dict ?? ''} ${filter}/Length ${body.length} >>\nstream\n`), body, latin1('\nendstream')]);
}

function writeObjects(prefix: Buffer, objects: Objects): { bytes: Buffer; offsets: Map<number, number> } {
  const offsets = new Map<number, number>();
  let bytes = prefix;
  for (const [num, spec] of Object.entries(objects)) {
    offsets.set(Number(num), bytes.length);
    bytes = Buffer.concat([bytes, latin1(`${num} 0 obj\n`), serialize(spec), latin1('\nendobj\n')]);
  }
  return { bytes, offsets };
}

export const HEADER = Buffer.concat([latin1('%PDF-1.7\n%'), Buffer.from([0xe2, 0xe3, 0xcf, 0xd3]), latin1('\n')]);

/** xref clásica con entradas de 20 bytes. */
export function classicPdf(objects: Objects, trailer = '', prefix = HEADER): Buffer {
  const { bytes, offsets } = writeObjects(prefix, objects);
  const size = Math.max(...offsets.keys()) + 1;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let num = 1; num < size; num += 1) {
    const offset = offsets.get(num);
    xref += offset === undefined ? '0000000000 00001 f \n' : `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  const tail = `trailer\n<< /Size ${size} /Root 1 0 R ${trailer} >>\nstartxref\n${bytes.length}\n%%EOF\n`;
  return Buffer.concat([bytes, latin1(xref + tail)]);
}

/** Actualización incremental: añade objetos, una xref parcial y /Prev. */
export function incrementalUpdate(base: Buffer, objects: Objects, trailer = ''): Buffer {
  const previous = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(base.toString('latin1'))?.[1] ?? '0';
  const { bytes, offsets } = writeObjects(base, objects);
  let xref = 'xref\n';
  for (const [num, offset] of offsets) xref += `${num} 1\n${String(offset).padStart(10, '0')} 00000 n \n`;
  const tail = `trailer\n<< /Size 100 /Root 1 0 R /Prev ${previous} ${trailer} >>\nstartxref\n${bytes.length}\n%%EOF\n`;
  return Buffer.concat([bytes, latin1(xref + tail)]);
}

/** PDF 1.5+: diccionarios en un object stream y xref stream con predictor PNG "Up", como Word o qpdf. */
export function modernPdf(objects: Objects, trailer = ''): Buffer {
  const packed = Object.entries(objects).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  const direct = Object.fromEntries(Object.entries(objects).filter(([, spec]) => typeof spec !== 'string'));
  const highest = Math.max(...Object.keys(objects).map(Number));
  const [containerNum, xrefNum] = [highest + 1, highest + 2];
  let index = '';
  let body = '';
  for (const [num, spec] of packed) {
    index += `${num} ${body.length} `;
    body += `${spec}\n`;
  }
  const container: StreamSpec = { dict: `/Type /ObjStm /N ${packed.length} /First ${index.length}`, data: index + body, compress: true };
  const { bytes, offsets } = writeObjects(HEADER, { ...direct, [containerNum]: container });
  offsets.set(xrefNum, bytes.length);
  const rows: number[][] = [];
  for (let num = 0; num <= xrefNum; num += 1) {
    const position = packed.findIndex(([key]) => Number(key) === num);
    const offset = offsets.get(num);
    if (position >= 0) rows.push([2, containerNum >> 8, containerNum & 255, position]);
    else if (offset !== undefined) rows.push([1, offset >> 8, offset & 255, 0]);
    else rows.push([0, 0, 0, 0]);
  }
  const filtered = rows.flatMap((row, i) => [2, ...row.map((value, j) => (value - (rows[i - 1]?.[j] ?? 0)) & 255)]);
  const data = deflateSync(Uint8Array.from(filtered));
  const dict = `<< /Type /XRef /Size ${xrefNum + 1} /W [1 2 1] /Root 1 0 R ${trailer} /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 >> /Length ${data.length} >>`;
  return Buffer.concat([
    bytes,
    latin1(`${xrefNum} 0 obj\n${dict}\nstream\n`),
    data,
    latin1(`\nendstream\nendobj\nstartxref\n${bytes.length}\n%%EOF\n`),
  ]);
}

export interface PageSpec {
  readonly content: string | Uint8Array;
  readonly compress?: boolean;
  /** Entradas adicionales del diccionario de página. */
  readonly extra?: string;
}

const FONTS = '/F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';

/** Objetos de un documento con páginas; /Resources se hereda desde /Pages. Libres a partir del 100. */
export function documentObjects(pages: readonly PageSpec[], options: { fonts?: string; resources?: string; extra?: Objects } = {}): Objects {
  const kids = pages.map((_, i) => `${10 + i * 2} 0 R`).join(' ');
  const objects: Objects = {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: `<< /Type /Pages /Count ${pages.length} /Kids [${kids}] /Resources << /Font << ${options.fonts ?? FONTS} >> ${options.resources ?? ''} >> >>`,
  };
  pages.forEach((page, i) => {
    objects[10 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${11 + i * 2} 0 R ${page.extra ?? ''} >>`;
    objects[11 + i * 2] = { data: page.content, compress: page.compress };
  });
  return { ...objects, ...options.extra };
}

export function textPage(...lines: string[]): PageSpec {
  const body = lines.map((line) => `(${line.replace(/([\\()])/g, '\\$1')}) Tj T*`).join('\n');
  return { content: `BT /F1 12 Tf 14 TL 72 720 Td\n${body}\nET` };
}

export function simplePdf(...pages: string[][]): Buffer {
  return classicPdf(documentObjects(pages.map((lines) => textPage(...lines))));
}

export function utf16Hex(text: string): string {
  return `<FEFF${[...Buffer.from(text, 'utf16le').swap16()].map((byte) => byte.toString(16).padStart(2, '0')).join('')}>`;
}

/** Fuente Type0/Identity-H con subconjunto, tal como la emite Skia (Chrome); `null` omite ToUnicode. */
export function skiaFont(first: number, bfchars: string | null): Objects {
  const toUnicode = bfchars === null ? '' : `/ToUnicode ${first + 2} 0 R`;
  const cmap = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo
<<  /Registry (Adobe)
/Ordering (UCS)
/Supplement 0
>> def
/CMapName /Adobe-Identity-UCS def
/CMapType 2 def
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
${bfchars ?? ''}
endcmap
CMapName currentdict /CMap defineresource pop
end
end`;
  return {
    [first]: `<< /Type /Font /Subtype /Type0 /BaseFont /AAAAAA+ArialMT /Encoding /Identity-H /DescendantFonts [${first + 1} 0 R] ${toUnicode} >>`,
    [first + 1]: '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /AAAAAA+ArialMT /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 /W [3 [277] 36 40 600] >>',
    [first + 2]: { data: cmap, compress: true },
  };
}
