import { COST, heldBytes, hold, release, textCost, tick } from '../core/budget.js';
import { DocumentError } from '../core/errors.js';
import { NumberMap } from '../core/keys.js';
import type { DocumentLimits, ParseBudget } from '../core/limits.js';
import { disjointRanges, findRange } from '../core/ranges.js';

import { decodeUtf16Be, glyphNameToUnicode } from './encodings.js';
import { EOF, Keyword, PdfLexer, PdfName, PdfString, type Token } from './lexer.js';

interface CodeRange {
  readonly length: number;
  readonly low: number;
  readonly high: number;
}

/** Espacio de códigos: cada byte del código debe estar entre los de `low` y `high`. */
interface CodeSpace {
  readonly low: Uint8Array;
  readonly high: Uint8Array;
}

interface MappedRange extends CodeRange {
  /** Unidades UTF-16 del primer código; el resto incrementa la última. */
  readonly base: Uint8Array;
}

const MAX_CODESPACES = 64;
/** Longitud máxima del destino de un código (ISO 32000-1, 9.10.3). */
const MAX_TARGET_BYTES = 512;
/** Longitud máxima de un código. */
const MAX_CODE_BYTES = 4;

/** Clave numérica de un código de cuatro bytes como mucho. */
export function codeKey(length: number, code: number): number {
  return code * 8 + length;
}

function toNumber(bytes: Uint8Array): number {
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  return value;
}

/** Descarta destinos que no son texto: vacíos, NUL/controles, no caracteres y U+FFFD. */
export function usableText(text: string | null): string | null {
  if (text === null || text === '') return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufdd0-\ufdef\ufffd\ufffe\uffff]/.test(text)) return null;
  return text.replace(/[\t\n\r]/g, ' ');
}

/** Unidades UTF-16BE del destino; uno desmesurado no es texto de un código y queda sin correspondencia. */
function targetUnits(target: PdfString): Uint8Array {
  if (target.length > MAX_TARGET_BYTES) return new Uint8Array(0);
  const { bytes } = target;
  return bytes.length === 1 ? Uint8Array.of(0, bytes[0]) : bytes;
}

/** CMap embebido: espacios de código y, si es ToUnicode, correspondencias a texto. */
export class CMap {
  readonly codespaces: CodeSpace[] = [];
  private shortest = Infinity;
  /** Longitudes de código posibles según su primer byte. */
  private byFirstByte: (readonly CodeSpace[] | undefined)[] = [];
  private readonly chars = new NumberMap<string | null>();
  /** Códigos de más de cuatro bytes, que no caben en una clave numérica exacta. */
  private readonly longChars = new Map<string, string | null>();
  private kept = 0;
  private readonly ranges: MappedRange[] = [];
  /** Por longitud de código, ordenados y sin solapes. */
  private readonly indexed: MappedRange[][] = [];

  static parse(data: Uint8Array, limits: DocumentLimits, budget: ParseBudget): CMap {
    const cmap = new CMap();
    const lexer = new PdfLexer(data, 0, limits.maxDepth, false, budget);
    let operands: Token[] = [];
    let before = heldBytes();
    for (;;) {
      const token = lexer.next();
      if (token === EOF) {
        for (const length of [1, 2, 3, 4]) cmap.indexed[length] = disjointRanges(cmap.ranges.filter((item) => item.length === length));
        return cmap;
      }
      if (!(token instanceof Keyword)) {
        budget.takeItems(1);
        operands.push(token);
        continue;
      }
      if (token.value === 'endcodespacerange') cmap.addCodespaces(operands);
      else if (token.value === 'endbfchar') cmap.addChars(operands);
      else if (token.value === 'endbfrange') cmap.addRanges(operands);
      operands = [];
      // Los operandos del bloque se descartan: solo se retienen las correspondencias.
      release(heldBytes() - before - cmap.kept);
      cmap.kept = 0;
      before = heldBytes();
    }
  }

  private keep(bytes: number): void {
    hold(bytes);
    this.kept += bytes;
  }

  private addCodespaces(items: readonly Token[]): void {
    for (let i = 0; i + 1 < items.length; i += 2) {
      const [low, high] = [items[i], items[i + 1]];
      if (!(low instanceof PdfString) || !(high instanceof PdfString) || low.bytes.length !== high.bytes.length) {
        throw new DocumentError('PDF_OBJECT_INVALID', 'codespacerange mal formado');
      }
      if (this.codespaces.length >= MAX_CODESPACES) throw new DocumentError('LIMIT_OBJECTS', 'CMap con demasiados espacios de código');
      this.keep(COST.entry + 2 * low.length);
      this.codespaces.push({ low: low.bytes, high: high.bytes });
      this.shortest = Math.min(this.shortest, low.length);
      this.byFirstByte = [];
    }
  }

  private setChar(length: number, code: number, target: Token): void {
    tick();
    const text =
      target instanceof PdfString
        ? decodeUtf16Be(targetUnits(target))
        : target instanceof PdfName
          ? glyphNameToUnicode(target.name)
          : null;
    this.keep(COST.entry + textCost(text?.length ?? 0));
    if (length <= MAX_CODE_BYTES) this.chars.set(codeKey(length, code), usableText(text));
    else this.longChars.set(`${length}:${code}`, usableText(text));
  }

  private addChars(items: readonly Token[]): void {
    for (let i = 0; i + 1 < items.length; i += 2) {
      const source = items[i];
      if (!(source instanceof PdfString)) throw new DocumentError('PDF_OBJECT_INVALID', 'bfchar mal formado');
      this.setChar(source.bytes.length, toNumber(source.bytes), items[i + 1]);
    }
  }

  private addRanges(items: readonly Token[]): void {
    for (let i = 0; i + 2 < items.length; i += 3) {
      const [low, high, target] = [items[i], items[i + 1], items[i + 2]];
      if (!(low instanceof PdfString) || !(high instanceof PdfString)) {
        throw new DocumentError('PDF_OBJECT_INVALID', 'bfrange mal formado');
      }
      const { length } = low;
      const first = toNumber(low.bytes);
      tick(1 + (length >> 4));
      if (Array.isArray(target)) {
        target.forEach((item, index) => this.setChar(length, first + index, item));
      } else if (target instanceof PdfString) {
        this.keep(COST.entry * 2 + target.length);
        this.ranges.push({ length, low: first, high: toNumber(high.bytes), base: targetUnits(target) });
      } else {
        throw new DocumentError('PDF_OBJECT_INVALID', 'Destino de bfrange mal formado');
      }
    }
  }

  /** `undefined`: sin entrada. `null`: hay entrada, pero no lleva a texto utilizable. */
  lookup(length: number, code: number): string | null | undefined {
    const known = length <= MAX_CODE_BYTES ? this.chars.get(codeKey(length, code)) : this.longChars.get(`${length}:${code}`);
    if (known !== undefined) return known;
    const range = findRange(this.indexed[length] ?? [], code);
    if (range === undefined) return undefined;
    const units = Uint8Array.from(range.base);
    let text: string | null = null;
    if (units.length >= 2) {
      const last = units.length - 2;
      const value = ((units[last] << 8) | units[last + 1]) + (code - range.low);
      if (value <= 0xffff) {
        units[last] = value >> 8;
        units[last + 1] = value & 0xff;
        text = usableText(decodeUtf16Be(units));
      }
    }
    return text;
  }

  /** Longitud en bytes del código que empieza en `at`, según los espacios de código. */
  codeLength(bytes: Uint8Array, at: number): number {
    const first = bytes[at];
    let candidates = this.byFirstByte[first];
    if (candidates === undefined) {
      candidates = this.codespaces
        .filter(({ low, high }) => low.length > 0 && low.length <= MAX_CODE_BYTES && first >= low[0] && first <= high[0])
        .sort((a, b) => a.low.length - b.low.length);
      this.byFirstByte[first] = candidates;
    }
    for (const { low, high } of candidates) {
      if (at + low.length > bytes.length) break;
      let matches = true;
      for (let i = 1; matches && i < low.length; i += 1) matches = bytes[at + i] >= low[i] && bytes[at + i] <= high[i];
      if (matches) return low.length;
    }
    tick(candidates.length);
    return Math.min(bytes.length - at, this.shortest);
  }
}
