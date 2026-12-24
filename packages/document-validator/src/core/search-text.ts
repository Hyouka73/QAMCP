/**
 * Forma canónica de búsqueda: el mismo plegado para el texto extraído y para el buscado. Solo iguala
 * lo que se ve igual; mayúsculas, diacríticos, superíndices y fracciones se conservan.
 *
 * `normalize` reordena cada secuencia de marcas combinantes con coste cuadrático: todo texto de longitud
 * libre pasa por `checkMarks` antes de llegar a las funciones de este módulo.
 */

import { borrow, COST, hold, release, textCost, tick } from './budget.js';
import { DocumentError } from './errors.js';
import { NumberMap } from './keys.js';
import type { DocumentLimits } from './limits.js';
import { collapseSpaces, findText, inChunks, isSpace, TextBuilder, toNfc } from './text.js';

/** Separadores que el PDF no escribe y se infieren por posición (no caracteres: no pueden venir del archivo). */
export const INFERRED_SPACE = '\uFDD0';
export const INFERRED_LINE = '\uFDD1';
const SOFT_HYPHEN = '\u00AD';

/** Uso privado: el archivo no dice qué carácter representa el glifo. */
export const PRIVATE_USE = /[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u;
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDCF\uFDF0-\uFDFF\uFE70-\uFEFC]/;

const IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;
// eslint-disable-next-line no-control-regex
const ONLY_ASCII = /^[\u0000-\u007E]*$/;
/**
 * No se pliegan: "10²" no es "102", "1½" no es "11/2" y "①" no es "1". Superíndices y subíndices,
 * fracciones, números y letras en círculo o cuadro, y unidades cuadradas con exponente.
 */
const KEPT = /[\p{No}ªº℠™№\u207A-\u207E\u208A-\u208E\u2460-\u24FF\u3196-\u319F\u3200-\u32FF\u339F-\u33A6\u33A8\u33AF\u{1F100}-\u{1F2FF}]|(?![\uFF00-\uFFEF])\p{Lm}/u;
/** Mismo dibujo con códigos distintos; muchas fuentes comparten el glifo y el PDF solo conserva uno. */
const SAME_GLYPH: ReadonlyMap<string, string> = new Map([
  ['\u2010', '-'], ['\u2011', '-'], ['\u2044', '/'], ['\u2215', '/'], ['\u2206', '\u0394'], ['\u2219', '\u00B7'], ['\u02C9', '\u00AF'], ['\u00D0', '\u0110'],
]);
/** Expansión máxima de un carácter: acota el tamaño de la forma canónica. */
const MAX_EXPANSION = 4;
const MAX_KNOWN = 65_536;
const known = new Map<string, string>();

function foldSimple(char: string): string {
  if (IGNORABLE.test(char)) return '';
  if (/[\u0085\u2028\u2029]/.test(char)) return '\n';
  if (/\s/.test(char)) return ' ';
  return SAME_GLYPH.get(char) ?? char;
}

function foldChar(char: string): string {
  let folded = known.get(char);
  if (folded !== undefined) return folded;
  folded = foldSimple(char);
  if (folded === char && !KEPT.test(char)) {
    const compatible = char.normalize('NFKC');
    // "´" se descompone en espacio + acento: partiría la palabra.
    if (compatible.length <= MAX_EXPANSION && !/^ ./su.test(compatible)) folded = Array.from(compatible, foldSimple).join('');
  }
  if (known.size < MAX_KNOWN) known.set(char, folded);
  return folded;
}

/** Unidades UTF-16 que el plegado no cambia (1); nunca las de un par sustituto. */
const unfolded = new Uint8Array(0x10000);

/** Un recorrido directo: `replace` con función cuesta varias veces más y retiene todas las coincidencias. */
function foldChunk(chunk: string, keepSoftHyphen: boolean): string {
  const out: string[] = [];
  let from = 0;
  for (let at = 0; at < chunk.length; ) {
    const unit = chunk.charCodeAt(at);
    if (unit < 0x7f || unfolded[unit] === 1 || (keepSoftHyphen && unit === 0xad)) {
      at += 1;
      continue;
    }
    const char = String.fromCodePoint(chunk.codePointAt(at) ?? 0);
    const folded = foldChar(char);
    if (folded !== char) {
      out.push(chunk.slice(from, at), folded);
      from = at + char.length;
    } else if (unit < 0xd800 || unit > 0xdfff) unfolded[unit] = 1;
    at += char.length;
  }
  return from === 0 ? chunk : out.join('') + chunk.slice(from);
}

export function canonicalText(text: string, keepSoftHyphen = false): string {
  tick(1 + (text.length >> 6));
  if (ONLY_ASCII.test(text)) return text;
  // Al transformar por tramos conviven el texto, los tramos y su unión.
  return borrow(4 * text.length, () => toNfc(inChunks(toNfc(text), (chunk) => foldChunk(chunk, keepSoftHyphen))));
}

const STARTER = 1;
const MARK = 2;
const VANISHES = 3;
/** Clase de cada unidad UTF-16 fuera de los pares sustitutos; 0 si aún no se ha calculado. */
const classes = new Uint8Array(0x10000);

/** El dakuten de medio ancho no es una marca, pero el plegado lo convierte en una. */
function classify(char: string): number {
  if (IGNORABLE.test(char)) return VANISHES;
  return /[\p{M}\uFF9E\uFF9F]/u.test(char) ? MARK : STARTER;
}

/**
 * Rechaza secuencias de marcas combinantes que ningún texto legible tiene, antes de normalizarlas. Lo que
 * el plegado elimina (ignorables y el salto tras un guion opcional) no las interrumpe: al quitarlo se unen.
 */
export function checkMarks(text: string, limits: Pick<DocumentLimits, 'maxCombiningMarks'>, where: string): void {
  let run = 0;
  for (let at = 0; at < text.length; at += 1) {
    if ((at & 0xfff) === 0) tick(0x400);
    const unit = text.charCodeAt(at);
    if (unit < 0x300 && unit !== 0xad) {
      if (unit !== 10 || text[at - 1] !== SOFT_HYPHEN) run = 0;
      continue;
    }
    let kind: number;
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const char = String.fromCodePoint(text.codePointAt(at) ?? 0);
      kind = classify(char);
      at += char.length - 1;
    } else {
      kind = classes[unit] ||= classify(text[at]);
      if (text[at] === INFERRED_LINE && text[at - 1] === SOFT_HYPHEN) kind = VANISHES;
    }
    if (kind === STARTER) run = 0;
    else if (kind === MARK) run += 1;
    if (run > limits.maxCombiningMarks) {
      throw new DocumentError('LIMIT_COMBINING_MARKS', `${where} tiene más de ${limits.maxCombiningMarks} marcas combinantes seguidas: no es texto legible`);
    }
  }
}

export interface TextForm {
  /** Colapsa espacios y saltos, y recorta los extremos. */
  readonly collapse: boolean;
  readonly lower: boolean;
}

function lower(text: string): string {
  // La sigma final depende del contexto, no del texto; igualarla permite además trabajar por tramos.
  return inChunks(text, (chunk) => chunk.toLowerCase().replace(/ς/g, 'σ'));
}

/** Un guion opcional a final de línea es, por definición, una palabra partida: se une. */
export function searchForm(text: string, form: TextForm): string {
  const joined = text.includes(SOFT_HYPHEN) ? inChunks(text, (chunk) => chunk.replace(/\u00AD\n/g, ''), (all, at) => all[at] !== '\n') : text;
  const canonical = canonicalText(joined);
  const spaced = form.collapse ? collapseSpaces(canonical) : canonical;
  return form.lower ? lower(spaced) : spaced;
}

/** Longitud en forma de búsqueda del texto anterior a `at`, y si queda un espacio por contar. */
interface Mark {
  readonly at: number;
  readonly length: number;
  readonly pendingSpace: boolean;
}

/** Caracteres entre dos marcas del índice. */
const MARK_EVERY = 4_096;
const BLANK = -1;

/**
 * Correspondencia entre un texto y su forma de búsqueda, solo para la evidencia. Se recorre una vez por
 * página, no una por texto encontrado.
 */
export class OriginalText {
  private readonly marks: Mark[] = [];
  /** Longitud plegada de cada carácter distinto; `BLANK` si es un espacio que se colapsa. */
  private readonly widths = new Map<string, number>();

  constructor(private readonly raw: string, private readonly form: TextForm) {
    let next = 0;
    hold((raw.length / MARK_EVERY) * COST.entry * 2);
    this.walk({ at: 0, length: 0, pendingSpace: false }, (mark) => {
      if (mark.at >= next) {
        this.marks.push(mark);
        next = mark.at + MARK_EVERY;
      }
      return true;
    }, () => next);
  }

  private width(char: string): number {
    let width = this.widths.get(char);
    if (width === undefined) {
      const folded = canonicalText(char);
      if (this.form.collapse && /^\s+$/.test(folded)) width = BLANK;
      else width = (this.form.lower ? lower(folded) : folded).length;
      if (this.widths.size < MAX_KNOWN) this.widths.set(char, width);
    }
    return width;
  }

  /** Recorre desde `from`; llama a `visit` antes de cada carácter situado en `stopAt()` o después. */
  private walk(from: Mark, visit: (mark: Mark) => boolean, stopAt: () => number): void {
    const { raw } = this;
    let { at, length, pendingSpace } = from;
    while (at < raw.length) {
      tick();
      if (at >= stopAt() && !visit({ at, length, pendingSpace })) return;
      if (raw[at] === SOFT_HYPHEN && raw[at + 1] === '\n') {
        at += 2;
        continue;
      }
      const unit = raw.charCodeAt(at);
      const char = (unit & 0xfc00) === 0xd800 ? String.fromCodePoint(raw.codePointAt(at) ?? 0) : raw[at];
      const width = this.width(char);
      if (width === BLANK) pendingSpace = length > 0;
      else if (width > 0) {
        if (pendingSpace) length += 1;
        pendingSpace = false;
        length += width;
      }
      at += char.length;
    }
    visit({ at, length, pendingSpace });
  }

  /** Fragmento que produce `wanted`, situado en `[start, end)` de la forma de búsqueda. */
  fragment(wanted: string, start: number, end: number): string {
    const { raw, form } = this;
    let low = 0;
    let high = this.marks.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.marks[middle].length <= start) low = middle;
      else high = middle - 1;
    }
    let from = -1;
    let at = 0;
    let before = this.marks[low]?.at ?? 0;
    if (this.marks.length > 0) {
      this.walk(this.marks[low], (mark) => {
        if (from < 0 && mark.length > start) from = before;
        before = mark.at;
        at = mark.at;
        return mark.length < end;
      }, () => 0);
    }
    const fragment = raw.slice(Math.max(0, from), at);
    // Una composición entre caracteres vecinos (kana, jamo) puede desplazar la cuenta: se da contexto.
    return searchForm(fragment, form) === wanted.trim() || !form.collapse ? fragment : raw.slice(Math.max(0, from - 16), at + 16);
  }
}

// ------------------------------------------------------------- lecturas alternativas

const ACCENTS: Readonly<Record<string, string>> = {
  '`': '\u0300', '´': '\u0301', 'ˆ': '\u0302', '˜': '\u0303', '¯': '\u0304', '˘': '\u0306', '˙': '\u0307', '¨': '\u0308', '˚': '\u030A', '˝': '\u030B', 'ˇ': '\u030C', '¸': '\u0327', '˛': '\u0328',
};
const DOTLESS: Readonly<Record<string, string>> = { 'ı': 'i', 'ȷ': 'j' };

/** Acentos dibujados aparte (LaTeX): "´o" u "o´" pueden verse como "ó". De una en una: cada lectura copia el texto. */
function* withAccents(text: string): Iterable<string> {
  if (!/[`´ˆ˜¯˘˙¨˚˝ˇ¸˛]/.test(text)) return;
  yield toNfc(joinAccents(text, true));
  yield toNfc(joinAccents(text, false));
}

/** Letra que empieza en `at`; `''` si no lo es. */
function letterAt(text: string, at: number): string {
  const unit = text.charCodeAt(at);
  if (unit < 0x80) return (unit | 0x20) >= 0x61 && (unit | 0x20) <= 0x7a ? text[at] : '';
  if (Number.isNaN(unit)) return '';
  const char = String.fromCodePoint(text.codePointAt(at) ?? 0);
  return /\p{L}/u.test(char) ? char : '';
}

/** Une cada acento suelto con la letra que le sigue (o le precede), con un separador entre ambos como mucho. */
function joinAccents(text: string, accentFirst: boolean): string {
  const isInferred = (unit: number): boolean => unit === 0xfdd0 || unit === 0xfdd1;
  const out = new TextBuilder();
  let from = 0;
  for (let at = 0; at < text.length; ) {
    if ((at & 0xfff) === 0) tick(0x400);
    const first = accentFirst ? (ACCENTS[text[at]] === undefined ? '' : text[at]) : letterAt(text, at);
    const next = at + first.length;
    if (first === '') {
      at += 1;
      continue;
    }
    const separator = text.charCodeAt(next);
    const second = isInferred(separator) || (accentFirst && isSpace(separator)) ? next + 1 : next;
    const letter = accentFirst ? letterAt(text, second) : first;
    const accent = ACCENTS[accentFirst ? first : text[second]] as string | undefined;
    if (letter === '' || accent === undefined) {
      at = next;
      continue;
    }
    tick();
    out.push(text.slice(from, at));
    out.push(DOTLESS[letter] ?? letter);
    out.push(accent);
    from = at = second + (accentFirst ? letter.length : 1);
  }
  if (from === 0) return text;
  out.push(text.slice(from));
  return out.toString();
}

/** Hueco entre dos caracteres: espacios, guiones y separadores inferidos. */
const GAPS = /[\s\-\u00AD\uFDD0\uFDD1]+/g;
const UNCERTAIN = /[\u00AD\uFDD0\uFDD1]/;
const MAX_GAP = 16;
/** Comparaciones por búsqueda; al agotarlas no se concluye. */
const MAX_STEPS = 20_000_000;
/** Huecos distintos que se recuerdan por búsqueda: un archivo puede traer millones. */
const MAX_KNOWN_GAPS = 65_536;

function isGap(unit: number): boolean {
  return isSpace(unit) || unit === 0x2d || unit === 0xad || unit === 0xfdd0 || unit === 0xfdd1;
}

function removeGaps(text: string): string {
  return inChunks(text, (chunk) => chunk.replace(GAPS, ''));
}

/** `wanted` se obtiene de `units` quitando cualquiera de las opcionales. Coste: el producto de sus longitudes. */
function spells(units: readonly { readonly char: string; readonly optional: boolean }[], wanted: string): boolean {
  let reached = new Uint8Array(wanted.length + 1);
  reached[0] = 1;
  for (const { char, optional } of units) {
    tick(1 + (wanted.length >> 4));
    const next = new Uint8Array(wanted.length + 1);
    for (let at = 0; at <= wanted.length; at += 1) {
      if (reached[at] === 0) continue;
      if (optional) next[at] = 1;
      if (wanted[at] === char) next[at + 1] = 1;
    }
    reached = next;
  }
  return reached[wanted.length] === 1;
}

/** `wanted` es una lectura posible de `gap`, donde lo inferido y los guiones de corte son opcionales. */
function gapAllows(gap: string, wanted: string, collapse: boolean): boolean {
  const found = collapse ? collapseSpaces(gap, false) : gap;
  if (found === wanted) return true;
  if (!UNCERTAIN.test(found)) return false;
  if (found.length > MAX_GAP) return true;
  if (/^[-\u00AD]\s*\uFDD0?\uFDD1\s*$/.test(found)) return /^-?\s?$/.test(wanted);
  const units: { char: string; optional: boolean }[] = [];
  if (collapse) {
    // Una serie de separadores es un solo espacio, opcional si toda ella es inferida.
    for (const [run] of found.matchAll(/[\s\uFDD0\uFDD1]+|[^\s\uFDD0\uFDD1]/g)) {
      if (run === SOFT_HYPHEN) units.push({ char: '-', optional: true });
      else if (run === '-') units.push({ char: '-', optional: false });
      else units.push({ char: ' ', optional: !/\s/.test(run) });
    }
  } else {
    const inferred: Readonly<Record<string, string>> = { [SOFT_HYPHEN]: '-', [INFERRED_SPACE]: ' ', [INFERRED_LINE]: '\n' };
    for (const char of found) units.push({ char: inferred[char] ?? char, optional: inferred[char] !== undefined });
  }
  return spells(units, wanted);
}

function positions(text: string): Int32Array {
  const found = new Int32Array(text.length);
  let count = 0;
  for (let at = 0; at < text.length; at += 1) {
    if ((at & 0xfff) === 0) tick(0x400);
    if (!isGap(text.charCodeAt(at))) found[count++] = at;
  }
  return found.subarray(0, count);
}

function someEdge(gap: string, wanted: string, collapse: boolean, side: 'start' | 'end'): boolean {
  if (wanted === '') return true;
  tick(gap.length >> 4);
  if (!UNCERTAIN.test(gap)) return side === 'start' ? gap.endsWith(wanted) : gap.startsWith(wanted);
  const near = side === 'start' ? gap.slice(-MAX_GAP) : gap.slice(0, MAX_GAP);
  return Array.from(near, (_, cut) => (side === 'start' ? near.slice(cut) : near.slice(0, cut + 1))).some((part) => gapAllows(part, wanted, collapse));
}

/**
 * Fragmento de `text` que podría leerse como `needle`; `''` si se agotó el presupuesto; `null` si no hay.
 * Con `skipLiteral` no cuentan las apariciones que ya encuentra la búsqueda literal.
 */
function findLoosely(text: string, squeezed: string, needle: string, collapse: boolean, skipLiteral: boolean): string | null {
  const letters = needle.replace(GAPS, '');
  const first = letters === '' ? -1 : findText(squeezed, letters);
  if (first < 0) return null;
  // Las posiciones ocupan cuatro bytes por carácter: solo se calculan si las letras aparecen.
  return borrow(4 * text.length, () => compareGaps(text, squeezed, needle, letters, first, collapse, skipLiteral));
}

function compareGaps(text: string, squeezed: string, needle: string, letters: string, first: number, collapse: boolean, skipLiteral: boolean): string | null {
  const [places, wanted] = [positions(text), positions(needle)];
  const between = (source: string, list: Int32Array, index: number): string =>
    source.slice(index === 0 ? 0 : list[index - 1] + 1, index === list.length ? source.length : list[index]);
  /** Un texto periódico repite los mismos huecos millones de veces, y uno largo se cruza en cada aparición solapada. */
  const short = new Map<string, boolean>();
  let long = new NumberMap<boolean>();
  const allows = (place: number, index: number): boolean => {
    const length = places[place] - places[place - 1] - 1;
    const isLong = length > MAX_GAP;
    const position = place * (letters.length + 1) + index;
    const spelled = isLong ? '' : `${index}:${between(text, places, place)}`;
    let allowed = isLong ? long.get(position) : short.get(spelled);
    if (allowed === undefined) {
      tick(8 + (length >> 4));
      allowed = gapAllows(between(text, places, place), between(needle, wanted, index), collapse);
      if (short.size >= MAX_KNOWN_GAPS) short.clear();
      if (long.size >= MAX_KNOWN_GAPS) long = new NumberMap();
      if (isLong) long.set(position, allowed);
      else short.set(spelled, allowed);
    }
    return allowed;
  };
  let steps = 0;
  for (let at = first; at >= 0; at = findText(squeezed, letters, at + 1)) {
    let matches = true;
    for (let i = 1; matches && i < letters.length; i += 1) {
      steps += 1;
      tick();
      if (places[at + i] - places[at + i - 1] === 1 && wanted[i] - wanted[i - 1] === 1) continue;
      matches = allows(at + i, i);
    }
    const end = at + letters.length;
    if (
      matches &&
      someEdge(between(text, places, at), between(needle, wanted, 0), collapse, 'start') &&
      someEdge(between(text, places, end), between(needle, wanted, letters.length), collapse, 'end')
    ) {
      const found = visible(text.slice(places[at], places[end - 1] + 1));
      const literal = (collapse ? collapseSpaces(found, false) : found).replaceAll(SOFT_HYPHEN, '');
      tick(found.length >> 3);
      if (!skipLiteral || !needle.includes(literal)) return found;
    }
    steps += 1;
    if (steps > MAX_STEPS) return '';
  }
  return null;
}

function visible(marked: string): string {
  return inChunks(marked, (chunk) => chunk.replaceAll(INFERRED_SPACE, ' ').replaceAll(INFERRED_LINE, '\n'));
}

/** Texto de un ámbito preparado para buscar lecturas posibles; sirve para todas las aserciones que lo comparten. */
export class LooseText {
  readonly bytes: number;
  private readonly text: string;
  private readonly squeezed: string;

  /** `marked` lleva los separadores inferidos. */
  constructor(marked: string, lowerCase: boolean) {
    this.bytes = 2 * textCost(marked.length);
    hold(this.bytes);
    const canonical = canonicalText(marked, true);
    this.text = lowerCase ? lower(canonical) : canonical;
    this.squeezed = removeGaps(this.text);
  }

  dispose(): void {
    release(this.bytes);
  }

  /**
   * Busca `needle` (ya en forma de búsqueda) admitiendo que lo inferido o ambiguo no exista: espacios y
   * saltos por posición, guiones de corte y acentos sueltos.
   */
  possibleReading(needle: string, collapse: boolean, skipLiteral = false): { readonly text: string; readonly byPosition: boolean } | null {
    const direct = findLoosely(this.text, this.squeezed, needle, collapse, skipLiteral);
    if (direct !== null) return { text: direct, byPosition: true };
    if (needle.normalize('NFD') === needle) return null;
    return borrow(2 * textCost(this.text.length), () => {
      for (const accented of withAccents(this.text)) {
        const found = findLoosely(accented, removeGaps(accented), needle, collapse, skipLiteral);
        if (found !== null) return { text: found, byPosition: false };
      }
      return null;
    });
  }
}

/** Lecturas completas que también podrían corresponder a la página: sirven para contrastar una regex. */
export function* alternativeTexts(marked: string): Iterable<{ readonly text: string; readonly byPosition: boolean }> {
  const plain = canonicalText(marked);
  const without = (text: string, inferred: RegExp): string => inChunks(text, (chunk) => chunk.replace(inferred, ''));
  // Partir solo ante un guion: lo que precede a un salto inferido nunca queda en otro tramo.
  const joined = inChunks(plain, (chunk) => chunk.replace(/-[\s\uFDD0]*\uFDD1/g, ''), (all, at) => all[at] === '-' || !isGap(all.charCodeAt(at)));
  const byPosition: readonly (() => string)[] = [
    () => without(plain, /\uFDD0/g),
    () => without(plain, /\uFDD1/g),
    () => without(plain, /[\uFDD0\uFDD1]/g),
    () => joined,
    () => without(joined, /\uFDD0/g),
    () => inChunks(canonicalText(marked, true), (chunk) => chunk.replaceAll(SOFT_HYPHEN, '-')),
  ];
  for (const reading of byPosition) yield { text: visible(reading()), byPosition: true };
  for (const reading of withAccents(plain)) yield { text: visible(reading), byPosition: false };
}

/** Copias del texto vivas a la vez mientras se contrastan sus lecturas. */
export const READING_COPIES = 12;

/** El orden visual de un texto de derecha a izquierda no permite buscarlo en orden lógico. */
export function hasRightToLeft(text: string): boolean {
  return RIGHT_TO_LEFT.test(text);
}

// ------------------------------------------------------------- expresiones regulares

const ESCAPED_CODE = /^\\(?:u([0-9A-Fa-f]{4})|x([0-9A-Fa-f]{2})|u\{([0-9A-Fa-f]{1,6})\})/;

/**
 * Aplica el plegado a los caracteres literales (o `\uXXXX`) de un patrón. Dentro de una clase no se
 * puede sustituir un carácter por varios: se conserva y se avisa con `partial`.
 */
export function canonicalPattern(source: string, unicode: boolean): { readonly pattern: string; readonly partial: boolean } {
  const pattern = source.normalize('NFC');
  let result = '';
  let partial = false;
  let inClass = false;
  for (let at = 0; at < pattern.length; ) {
    let token = String.fromCodePoint(pattern.codePointAt(at) ?? 0);
    let char: string | null = token;
    if (token === '\\') {
      const code = ESCAPED_CODE.exec(pattern.slice(at, at + 12));
      const isCode = code !== null && (code[3] === undefined || unicode);
      token = isCode ? code[0] : pattern.slice(at, at + 2);
      const value = isCode ? Number.parseInt(code[1] ?? code[2] ?? code[3], 16) : null;
      char = value === null || value > 0x10ffff ? null : String.fromCodePoint(value);
    } else if (token === '[') inClass = true;
    else if (token === ']') inClass = false;
    at += token.length;
    const folded = char === null || char <= '\u007E' ? char : canonicalText(char);
    if (folded === char || folded === null) result += token;
    else if (inClass) {
      result += token;
      partial = true;
    } else result += `(?:${folded.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')})`;
  }
  return { pattern: result, partial };
}
