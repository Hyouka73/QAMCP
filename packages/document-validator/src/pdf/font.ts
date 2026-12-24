import { COST, hold, release, textCost, tick } from '../core/budget.js';
import { toDocumentError } from '../core/errors.js';
import { NumberMap } from '../core/keys.js';
import { disjointRanges, findRange, type NumericRange } from '../core/ranges.js';

import { CMap, codeKey, usableText } from './cmap.js';
import {
  approximateWidth,
  decodeUtf16Be,
  glyphNameToUnicode,
  MAC_ROMAN,
  STANDARD,
  WIN_ANSI,
  type SimpleEncoding,
} from './encodings.js';
import type { PdfFile } from './file.js';
import { PdfDict, PdfName, PdfStream, type PdfObject } from './lexer.js';

export interface Glyph {
  /** `null`: el código no tiene correspondencia Unicode demostrable. */
  readonly text: string | null;
  /** Avance en unidades de espacio de texto (1 = 1 em). */
  readonly advance: number;
  /** Tw solo se aplica al código 32 de un byte. */
  readonly isWordSpace: boolean;
}

export interface FontDecoder {
  readonly name: string;
  readonly vertical: boolean;
  /** Por qué pueden quedar glifos sin texto. */
  readonly undecodableReason: string;
  decode(bytes: Uint8Array): Glyph[];
}

const BASE_ENCODINGS: ReadonlyMap<string, SimpleEncoding> = new Map([
  ['WinAnsiEncoding', WIN_ANSI],
  ['MacRomanEncoding', MAC_ROMAN],
  ['StandardEncoding', STANDARD],
]);
const NO_ENCODING: SimpleEncoding = new Array<null>(256).fill(null);
/** Glifos recordados por fuente y generación: con códigos de 4 bytes, un archivo puede usar millones distintos. */
const MAX_CACHED_GLYPHS = 65_536;
const GLYPH_BYTES = 128;
/** Tablas propias de cada fuente. */
const FONT_BYTES = 5_120;
/** Un nombre PDF tiene como mucho 127 bytes. Este se copia en la incidencia de cada texto sin decodificar. */
const MAX_FONT_NAME = 255;
const STANDARD_14 = /^(?:Helvetica|Courier|Times|Arial|CourierNew|TimesNewRoman)(?:[-,].*)?$/;

function baseFontName(file: PdfFile, font: PdfDict): string {
  const value = file.get(font, 'BaseFont');
  return value instanceof PdfName ? value.name.slice(0, MAX_FONT_NAME) : 'sin nombre';
}

function readCMap(file: PdfFile, stream: PdfStream): CMap {
  let cmap = file.cmaps.get(stream);
  if (cmap === undefined) {
    cmap = CMap.parse(file.decodeStream(stream), file.limits, file.parsed);
    file.cmaps.set(stream, cmap);
  }
  return cmap;
}

function readToUnicode(file: PdfFile, font: PdfDict): CMap | null {
  const value = file.get(font, 'ToUnicode');
  return value instanceof PdfStream ? readCMap(file, value) : null;
}

function numberOr(value: PdfObject, fallback: number): number {
  return typeof value === 'number' ? value : fallback;
}

// ------------------------------------------------------------ fuentes simples

function implicitEncoding(file: PdfFile, font: PdfDict, name: string): SimpleEncoding {
  const descriptor = file.dict(font.get('FontDescriptor'));
  if (file.isName(font.get('Subtype'), 'Type3')) return NO_ENCODING;
  if (descriptor === null) return STANDARD_14.test(name) ? STANDARD : NO_ENCODING;
  // Bit 3 (Symbolic): la codificación vive dentro del programa de la fuente, que no se interpreta.
  const symbolic = (numberOr(file.get(descriptor, 'Flags'), 4) & 4) !== 0;
  return symbolic ? NO_ENCODING : STANDARD;
}

function simpleEncoding(file: PdfFile, font: PdfDict, name: string): SimpleEncoding {
  const value = file.get(font, 'Encoding');
  if (value instanceof PdfName) return BASE_ENCODINGS.get(value.name) ?? NO_ENCODING;
  const implicit = implicitEncoding(file, font, name);
  if (!(value instanceof PdfDict)) return implicit;
  const base = file.get(value, 'BaseEncoding');
  const result = [...(base instanceof PdfName ? (BASE_ENCODINGS.get(base.name) ?? NO_ENCODING) : implicit)];
  const differences = file.get(value, 'Differences');
  if (Array.isArray(differences)) {
    file.parsed.takeItems(differences.length); // muchas fuentes pueden compartir la misma lista
    let code = 0;
    for (const raw of differences) {
      const item = file.resolve(raw);
      if (typeof item === 'number') code = item;
      else if (item instanceof PdfName) {
        if (code >= 0 && code < 256) result[code] = glyphNameToUnicode(item.name);
        code += 1;
      }
    }
  }
  return result;
}

function simpleFont(file: PdfFile, font: PdfDict): FontDecoder {
  const name = baseFontName(file, font);
  const toUnicode = readToUnicode(file, font);
  const encoding = simpleEncoding(file, font, name.replace(/^[A-Z]{6}\+/, ''));
  const widths = file.get(font, 'Widths');
  const firstChar = numberOr(file.get(font, 'FirstChar'), 0);
  const descriptor = file.dict(font.get('FontDescriptor'));
  const missingWidth = descriptor === null ? null : file.get(descriptor, 'MissingWidth');
  let scale = 0.001;
  if (file.isName(font.get('Subtype'), 'Type3')) {
    const matrix = file.get(font, 'FontMatrix');
    if (Array.isArray(matrix)) scale = Math.abs(numberOr(file.resolve(matrix[0] ?? null), 0.001));
  }
  const glyphs = new Array<Glyph | undefined>(256).fill(undefined);
  const glyph = (code: number): Glyph => {
    let mapped = toUnicode?.lookup(1, code);
    if (mapped === undefined) mapped = toUnicode?.lookup(2, code);
    const text = mapped === undefined ? usableText(encoding[code] ?? (code === 9 || code === 10 || code === 13 ? ' ' : null)) : mapped;
    const declared = Array.isArray(widths) ? file.resolve(widths[code - firstChar] ?? null) : null;
    const width = typeof declared === 'number' ? declared : typeof missingWidth === 'number' ? missingWidth : null;
    return {
      text,
      advance: width === null ? approximateWidth(text ?? ' ', name) / 1000 : width * scale,
      isWordSpace: code === 32,
    };
  };
  return {
    name,
    vertical: false,
    undecodableReason: `La fuente ${name} usa códigos sin ToUnicode ni codificación conocida`,
    decode: (bytes) => {
      const out: Glyph[] = [];
      tick(bytes.length);
      for (const code of bytes) out.push((glyphs[code] ??= glyph(code)));
      return out;
    },
  };
}

// --------------------------------------------------------- fuentes compuestas

function cidWidths(file: PdfFile, descendant: PdfDict | null): (cid: number) => number {
  const fallback = descendant === null ? 1000 : numberOr(file.get(descendant, 'DW'), 1000);
  const single = new NumberMap<number>();
  const ranges: (NumericRange & { readonly width: number })[] = [];
  const source = descendant === null ? null : file.get(descendant, 'W');
  if (Array.isArray(source)) file.parsed.takeItems(source.length); // una /W compartida se indexa por cada fuente
  const items = Array.isArray(source) ? source.map((item) => file.resolve(item)) : [];
  for (let i = 0; i < items.length; ) {
    tick();
    const first = numberOr(items[i], 0);
    const second = items[i + 1];
    if (Array.isArray(second)) {
      file.parsed.takeItems(second.length);
      hold(second.length * COST.entry);
      second.forEach((item, index) => {
        const cid = first + index;
        // Un CID es entero: cualquier otra clave nunca se consultaría.
        if (Number.isSafeInteger(cid)) single.set(cid, numberOr(file.resolve(item), fallback));
      });
      i += 2;
    } else {
      ranges.push({ low: first, high: numberOr(second, first), width: numberOr(items[i + 2] ?? null, fallback) });
      i += 3;
    }
  }
  const indexed = disjointRanges(ranges);
  return (cid) => single.get(cid) ?? findRange(indexed, cid)?.width ?? fallback;
}

function compositeFont(file: PdfFile, font: PdfDict): FontDecoder {
  const name = baseFontName(file, font);
  const toUnicode = readToUnicode(file, font);
  const encoding = file.get(font, 'Encoding');
  const encodingName = encoding instanceof PdfName ? encoding.name : '';
  const embedded = encoding instanceof PdfStream ? readCMap(file, encoding) : null;
  const identity = /^Identity-[HV]$/.test(encodingName);
  const unicodeCodes = /^Uni.*-(?:UCS2|UTF16)-[HV]$/.test(encodingName);
  const codespace = [embedded, toUnicode].find((cmap) => cmap !== null && cmap.codespaces.length > 0) ?? null;
  const descendants = file.get(font, 'DescendantFonts');
  const descendant = Array.isArray(descendants) ? file.dict(descendants[0] ?? null) : null;
  const widthOf = cidWidths(file, descendant);
  const vertical = encodingName.endsWith('-V');

  const glyph = (code: Uint8Array, value: number): Glyph => {
    const mapped = toUnicode?.lookup(code.length, value);
    const text = mapped === undefined ? (unicodeCodes ? usableText(decodeUtf16Be(code)) : null) : mapped;
    return {
      text,
      advance: vertical ? 1 : (identity ? widthOf(value) : widthOf(-1)) / 1000,
      isWordSpace: code.length === 1 && value === 32,
    };
  };

  // Dos generaciones: al llenarse la reciente se descarta la antigua. Un código que se repite sigue recordado
  // por muchos códigos distintos que traiga el archivo.
  let recent = new NumberMap<Glyph>();
  let older = new NumberMap<Glyph>();
  let recentBytes = 0;
  let olderBytes = 0;
  const remember = (key: number, known: Glyph): void => {
    if (recent.size >= MAX_CACHED_GLYPHS) {
      release(olderBytes);
      [older, olderBytes] = [recent, recentBytes];
      [recent, recentBytes] = [new NumberMap<Glyph>(), 0];
    }
    const bytes = GLYPH_BYTES + textCost(known.text?.length ?? 0);
    hold(bytes);
    recentBytes += bytes;
    recent.set(key, known);
  };

  return {
    name,
    vertical,
    undecodableReason:
      toUnicode === null
        ? `La fuente compuesta ${name} (${encodingName || 'CMap embebido'}) no tiene ToUnicode: sus códigos no son texto`
        : `El ToUnicode de la fuente ${name} no cubre todos los códigos usados`,
    decode: (bytes) => {
      const out: Glyph[] = [];
      for (let at = 0; at < bytes.length; ) {
        let length = 2;
        if (unicodeCodes) length = (bytes[at] & 0xfc) === 0xd8 ? 4 : 2;
        else if (!identity && codespace !== null) length = codespace.codeLength(bytes, at);
        const end = Math.min(bytes.length, at + Math.max(1, length));
        tick(1 + ((end - at) >> 4));
        let value = 0;
        for (let i = at; i < end; i += 1) value = value * 256 + bytes[i];
        // Un código de más de cuatro bytes no cabe en un número exacto: no se recuerda.
        const key = end - at <= 4 ? codeKey(end - at, value) : null;
        let known = key === null ? undefined : recent.get(key);
        if (known === undefined) {
          known = (key === null ? undefined : older.get(key)) ?? glyph(bytes.subarray(at, end), value);
          if (key !== null) remember(key, known);
        }
        out.push(known);
        at = end;
      }
      return out;
    },
  };
}

/** Fuente que no se pudo cargar: todo lo que dibuje queda como no decodificable, sin inventar texto. */
export function brokenFont(name: string, reason: string): FontDecoder {
  return {
    name,
    vertical: false,
    undecodableReason: reason,
    decode: (bytes) => (bytes.length === 0 ? [] : [{ text: null, advance: bytes.length * 0.5, isWordSpace: false }]),
  };
}

export function loadFont(file: PdfFile, object: PdfObject): FontDecoder {
  const font = file.dict(object);
  if (font === null) return brokenFont('sin nombre', 'El contenido usa una fuente que no existe en /Resources');
  hold(FONT_BYTES);
  try {
    return file.isName(font.get('Subtype'), 'Type0') ? compositeFont(file, font) : simpleFont(file, font);
  } catch (error) {
    const failure = toDocumentError(error);
    if (failure.code.startsWith('LIMIT_')) throw failure;
    const name = 'dañada';
    return brokenFont(name, `No se pudo interpretar una fuente: ${failure.message}`);
  }
}
