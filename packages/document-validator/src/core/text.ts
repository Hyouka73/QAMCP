/**
 * Operaciones de texto de coste lineal y por tramos. Las nativas (`replace`, `normalize`, `indexOf`…) no se
 * pueden interrumpir y algunas retienen un objeto por coincidencia: sobre texto del documento se usan solo
 * a través de este módulo, que cobra cada tramo al presupuesto de la llamada.
 */

import { hold, textCost, tick } from './budget.js';

const CHUNK = 1 << 16;
/** Fragmentos que se acumulan antes de compactarlos. */
const MAX_PARTS = 4_096;

function isHighSurrogate(unit: number): boolean {
  return (unit & 0xfc00) === 0xd800;
}

/** Texto construido por piezas sin un nodo por concatenación. */
export class TextBuilder {
  private done = '';
  private parts: string[] = [];
  length = 0;

  push(text: string): void {
    if (text === '') return;
    this.parts.push(text);
    this.length += text.length;
    if (this.parts.length >= MAX_PARTS) this.compact();
  }

  private compact(): void {
    tick(this.parts.length);
    this.done += this.parts.join('');
    this.parts = [];
  }

  toString(): string {
    this.compact();
    return this.done;
  }
}

/**
 * Aplica `transform` por tramos. Solo vale si el resultado de cada carácter no depende de sus vecinos, o si
 * `isCut` acepta únicamente posiciones donde partir no cambia el resultado.
 */
export function inChunks(text: string, transform: (chunk: string) => string, isCut?: (text: string, at: number) => boolean): string {
  tick(1 + (text.length >> 6));
  if (text.length <= CHUNK) return transform(text);
  const chunks: string[] = [];
  let changed = false;
  for (let at = 0; at < text.length; ) {
    let end = Math.min(text.length, at + CHUNK);
    if (isCut !== undefined) while (end < text.length && !isCut(text, end)) end += 1;
    else if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) end += 1;
    const chunk = text.slice(at, end);
    const result = transform(chunk);
    changed ||= result !== chunk;
    chunks.push(result);
    tick(end - at);
    at = end;
  }
  // Sin cambios se devuelve el original: evita una segunda copia de un texto de millones de caracteres.
  return changed ? chunks.join('') : text;
}

/**
 * Antes de este carácter se puede partir sin alterar NFC: no es una marca ni un jamo, que son lo único que
 * se combina hacia atrás en el plano básico. Se memoriza por unidad UTF-16 (1 = sí, 2 = no).
 */
const cuts = new Uint8Array(0x10000);

function startsSegment(text: string, at: number): boolean {
  const unit = text.charCodeAt(at);
  if (unit < 0x300) return true;
  if (unit >= 0xd800 && unit <= 0xdfff) return isHighSurrogate(unit) && !/^[\p{M}\u{16D67}]/u.test(text.slice(at, at + 2));
  cuts[unit] ||= /[\p{M}\u1160-\u11FF\uD7B0-\uD7FF]/u.test(text.charAt(at)) ? 2 : 1;
  return cuts[unit] === 1;
}

/** NFC por tramos. Las marcas seguidas ya deben estar acotadas (`checkMarks`): ordenarlas es cuadrático. */
export function toNfc(text: string): string {
  return inChunks(text, (chunk) => chunk.normalize('NFC'), startsSegment);
}

/** Espacio según `\s`, sin una expresión regular por carácter. */
export function isSpace(unit: number): boolean {
  if (unit <= 0x20) return unit === 0x20 || (unit >= 9 && unit <= 13);
  if (unit < 0xa0) return false;
  return unit === 0xa0 || unit === 0x1680 || (unit >= 0x2000 && unit <= 0x200a) || unit === 0x2028 || unit === 0x2029 || unit === 0x202f || unit === 0x205f || unit === 0x3000 || unit === 0xfeff;
}

/** `text.replace(/\s+/g, ' ').trim()`. */
export function collapseSpaces(text: string, trim = true): string {
  const out = new TextBuilder();
  let from = 0;
  let at = 0;
  while (at < text.length) {
    if ((at & 0xfff) === 0) tick(0x1000 >> 2);
    if (!isSpace(text.charCodeAt(at))) {
      at += 1;
      continue;
    }
    const start = at;
    do at += 1;
    while (at < text.length && isSpace(text.charCodeAt(at)));
    tick((at - start) >> 4);
    const isEdge = trim && (start === 0 || at === text.length);
    if (!isEdge && at - start === 1 && text.charCodeAt(start) === 0x20) continue;
    out.push(text.slice(from, start));
    if (!isEdge) out.push(' ');
    from = at;
  }
  if (from === 0) return text;
  out.push(text.slice(from));
  return out.toString();
}

/** Longitud a partir de la cual la búsqueda nativa, cuadrática en el peor caso, se sustituye por una lineal. */
const MAX_NATIVE_NEEDLE = 256;

/** `text.indexOf(needle, from)` por tramos y lineal también con textos periódicos. */
export function findText(text: string, needle: string, from = 0): number {
  if (needle === '') return from <= text.length ? from : -1;
  if (needle.length > MAX_NATIVE_NEEDLE) return findLinear(text, needle, from);
  for (let at = from; at + needle.length <= text.length; at += CHUNK) {
    const found = text.slice(at, at + CHUNK + needle.length - 1).indexOf(needle);
    tick(1 + (found < 0 ? CHUNK >> 2 : found >> 2));
    if (found >= 0) return at + found;
  }
  return -1;
}

/** Knuth-Morris-Pratt. */
function findLinear(text: string, needle: string, from: number): number {
  if (text.length - from < needle.length) return -1;
  const failure = new Int32Array(needle.length);
  for (let i = 1, k = 0; i < needle.length; i += 1) {
    tick();
    while (k > 0 && needle.charCodeAt(i) !== needle.charCodeAt(k)) k = failure[k - 1];
    if (needle.charCodeAt(i) === needle.charCodeAt(k)) k += 1;
    failure[i] = k;
  }
  for (let i = from, k = 0; i < text.length; i += 1) {
    if ((i & 0xfff) === 0) tick(0x1000);
    while (k > 0 && text.charCodeAt(i) !== needle.charCodeAt(k)) k = failure[k - 1];
    if (text.charCodeAt(i) === needle.charCodeAt(k)) k += 1;
    if (k === needle.length) return i - k + 1;
  }
  return -1;
}

function isDigit(unit: number): boolean {
  return unit >= 0x30 && unit <= 0x39;
}

/** Fin de la serie de dígitos que empieza en `at`. */
export function skipDigits(text: string, at: number): number {
  let end = at;
  while (end < text.length && isDigit(text.charCodeAt(end))) end += 1;
  tick((end - at) >> 6);
  return end;
}

/** `^\d+$`. */
export function isDigits(text: string): boolean {
  return text !== '' && skipDigits(text, 0) === text.length;
}

/** `^[+-]?(?:\d+\.?\d*|\.\d+)$`, con exponente opcional si se admite; una sola pasada. */
export function isDecimal(text: string, exponent = false): boolean {
  const isSign = (at: number): boolean => text[at] === '+' || text[at] === '-';
  const start = isSign(0) ? 1 : 0;
  const integerEnd = skipDigits(text, start);
  let end = integerEnd;
  if (text[end] === '.') {
    end = skipDigits(text, end + 1);
    if (integerEnd === start && end === integerEnd + 1) return false; // un punto sin dígitos
  } else if (integerEnd === start) return false;
  if (exponent && (text[end] === 'e' || text[end] === 'E')) {
    const digits = end + (isSign(end + 1) ? 2 : 1);
    end = skipDigits(text, digits);
    if (end === digits) return false;
  }
  return end === text.length;
}

/** V8 no copia un `slice` de 13 o más caracteres: guarda una referencia que retiene el texto de origen entero. */
const MIN_SLICE = 13;

function fitsLatin1(text: string): boolean {
  tick(1 + (text.length >> 5));
  // eslint-disable-next-line no-control-regex
  return !/[^\u0000-\u00FF]/.test(text);
}

function copy(text: string, isNarrow: boolean): string {
  if (text.length < MIN_SLICE) return text;
  const encoding = isNarrow ? 'latin1' : 'utf16le';
  return Buffer.from(text, encoding).toString(encoding);
}

/** Copia independiente de un fragmento que se va a retener más tiempo que el texto del que sale. Cobra lo que ocupa. */
export function keepText(text: string): string {
  const isNarrow = fitsLatin1(text);
  hold(isNarrow ? textCost(text.length / 2) : textCost(text.length));
  return copy(text, isNarrow);
}

/** `text + piece` sin retener el texto del que sale cada trozo; el primero puede retener el suyo. */
export function appendPiece(text: string, piece: string): string {
  return text === '' ? piece : text + copy(piece, fitsLatin1(piece));
}

/** Une textos para un motivo, que la evidencia recorta: miles de ellos pueden compartir una cadena de 1 MiB. */
export function joinTexts(texts: readonly string[], maximum: number): string {
  let length = 0;
  const end = texts.findIndex((text) => (length += text.length + 2) > maximum);
  return end < 0 ? texts.join(', ') : `${texts.slice(0, end + 1).join(', ')}… (${texts.length})`;
}
