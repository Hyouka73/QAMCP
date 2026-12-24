import { textCost, tick } from '../core/budget.js';
import { DocumentError } from '../core/errors.js';
import { textKey } from '../core/keys.js';
import type { ParseBudget } from '../core/limits.js';
import { isDecimal, isDigits } from '../core/text.js';

export class PdfName {
  constructor(readonly name: string) {}
}
export class PdfString {
  /** Un carácter por byte (latin1): ocupa mucho menos que un typed array por cadena corta. */
  constructor(private readonly raw: string) {}
  get length(): number {
    return this.raw.length;
  }
  get bytes(): Uint8Array {
    return Buffer.from(this.raw, 'latin1');
  }
}
export class PdfRef {
  constructor(readonly num: number, readonly gen: number) {}
}
export class PdfDict {
  private readonly entries = new Map<string, PdfObject>();
  get(key: string): PdfObject {
    return this.entries.get(textKey(key)) ?? null;
  }
  set(key: string, value: PdfObject): void {
    this.entries.set(textKey(key), value);
  }
  get size(): number {
    return this.entries.size;
  }
  values(): Iterable<PdfObject> {
    return this.entries.values();
  }
}
export class PdfStream {
  constructor(readonly dict: PdfDict, readonly raw: Uint8Array) {}
}
export type PdfObject = null | boolean | number | PdfName | PdfString | PdfRef | PdfDict | PdfStream | PdfObject[];

/** Palabra suelta que no es un objeto: `obj`, `endobj`, operadores de contenido, `]`, `>>`… */
export class Keyword {
  constructor(readonly value: string) {}
}
export const EOF = Symbol('eof');
export type Token = PdfObject | Keyword | typeof EOF;

const WHITESPACE = 1;
const DELIMITER = 2;
const CLASS = new Uint8Array(256);
for (const code of [0, 9, 10, 12, 13, 32]) CLASS[code] = WHITESPACE;
for (const char of '()<>[]{}/%') CLASS[char.charCodeAt(0)] = DELIMITER;

export function isWhitespace(code: number): boolean {
  return CLASS[code] === WHITESPACE;
}

function hexValue(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  const upper = code & 0xdf;
  return upper >= 0x41 && upper <= 0x46 ? upper - 0x37 : -1;
}

/** Coste en elementos de los contenedores, aproximado a su huella en memoria. */
const ARRAY_COST = 2;
const DICT_COST = 4;
/** Memoria de cada objeto (medida: 42-66 bytes los simples, 226 un diccionario vacío y unos 30 por entrada). */
const OBJECT_BYTES = 48;
const DICT_BYTES = 256;
const ENTRY_BYTES = 32;
const ITEM_BYTES = 12;
const ESCAPES: Readonly<Record<string, number>> = { n: 10, r: 13, t: 9, b: 8, f: 12 };

/** Analizador léxico y de objetos, común a la estructura del archivo, contenidos y CMaps. */
export class PdfLexer {
  pos: number;
  private readonly buffer: Buffer;
  /** Hasta dónde se ha cobrado lo recorrido. */
  private charged: number;

  constructor(
    readonly bytes: Uint8Array,
    pos: number,
    private readonly maxDepth: number,
    /** Los content streams no admiten referencias indirectas (`1 0 R`). */
    private readonly allowRefs: boolean,
    private readonly budget: ParseBudget,
  ) {
    this.pos = pos;
    this.charged = pos;
    this.buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  /** Cobra al plazo los bytes recorridos desde la última vez. */
  private charge(): void {
    tick(1 + (Math.max(0, this.pos - this.charged) >> 4));
    this.charged = this.pos;
  }

  private malformed(reason: string): DocumentError {
    this.charge();
    return new DocumentError('PDF_OBJECT_INVALID', `${reason} (posición ${this.pos})`);
  }

  skipWhitespace(): void {
    const { bytes } = this;
    while (this.pos < bytes.length) {
      const code = bytes[this.pos];
      if (code === 0x25) {
        while (this.pos < bytes.length && bytes[this.pos] !== 10 && bytes[this.pos] !== 13) this.pos += 1;
      } else if (CLASS[code] === WHITESPACE) {
        this.pos += 1;
      } else {
        return;
      }
    }
  }

  private word(): string {
    const start = this.pos;
    while (this.pos < this.bytes.length && CLASS[this.bytes[this.pos]] === 0) this.pos += 1;
    this.budget.checkString(this.pos - start);
    return this.buffer.toString('latin1', start, this.pos);
  }

  /** Todo análisis de un PDF pasa por aquí. */
  next(depth = 0): Token {
    this.charge();
    if (depth > this.maxDepth) {
      throw new DocumentError('LIMIT_DEPTH', `Anidamiento de objetos PDF superior a ${this.maxDepth}`);
    }
    this.skipWhitespace();
    if (this.pos >= this.bytes.length) return EOF;
    const code = this.bytes[this.pos];
    if (CLASS[code] !== DELIMITER) return this.wordToken();
    this.pos += 1;
    switch (code) {
      case 0x2f:
        return this.name();
      case 0x28:
        return this.literalString();
      case 0x3c:
        if (this.bytes[this.pos] !== 0x3c) return this.hexString();
        this.pos += 1;
        return this.dict(depth);
      case 0x5b:
        return this.array(depth);
      case 0x3e:
        if (this.bytes[this.pos] !== 0x3e) throw this.malformed('">" inesperado');
        this.pos += 1;
        return new Keyword('>>');
      case 0x5d:
      case 0x7b:
      case 0x7d:
        return new Keyword(String.fromCharCode(code));
      default:
        throw this.malformed('")" sin apertura');
    }
  }

  /** Igual que `next`, pero exige un objeto. */
  object(depth = 0): PdfObject {
    const token = this.next(depth);
    if (token === EOF) throw this.malformed('Fin de datos inesperado');
    if (token instanceof Keyword) throw this.malformed(`Se esperaba un objeto y se encontró "${token.value.slice(0, 32)}"`);
    return token;
  }

  private wordToken(): Token {
    const word = this.word();
    if (isDecimal(word)) {
      const value = Number(word);
      if (this.allowRefs && isDigits(word)) {
        const gen = this.refSuffix();
        if (gen !== null) {
          this.budget.retain(OBJECT_BYTES);
          return new PdfRef(value, gen);
        }
      }
      return value;
    }
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'null') return null;
    return new Keyword(word);
  }

  private refSuffix(): number | null {
    const saved = this.pos;
    this.skipWhitespace();
    const gen = this.word();
    if (/^\d{1,5}$/.test(gen)) {
      this.skipWhitespace();
      if (this.word() === 'R') return Number(gen);
    }
    this.charge(); // lo adelantado se vuelve a leer
    this.pos = saved;
    this.charged = saved;
    return null;
  }

  private name(): PdfName {
    const raw = this.word();
    this.budget.takeString(raw.length);
    this.budget.retain(OBJECT_BYTES + textCost(raw.length));
    if (!raw.includes('#')) return new PdfName(raw);
    return new PdfName(raw.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))));
  }

  private literalString(): PdfString {
    const { bytes, budget } = this;
    const start = this.pos;
    let nesting = 1;
    let isPlain = true;
    let end = -1;
    // Primera pasada: localiza el cierre sin materializar nada, dentro del presupuesto.
    while (end < 0) {
      if (this.pos >= bytes.length) throw this.malformed('Cadena literal sin cerrar');
      // Un carácter ocupa como mucho cuatro bytes en el archivo (\\ddd).
      if (this.pos - start > budget.maxStringLength * 4) budget.checkString(this.pos - start);
      const code = bytes[this.pos++];
      if (code === 0x5c) {
        isPlain = false;
        this.pos += 1;
      } else if (code === 13) isPlain = false;
      else if (code === 0x28) nesting += 1;
      else if (code === 0x29) {
        nesting -= 1;
        if (nesting === 0) end = this.pos - 1;
      }
    }
    const raw = isPlain ? this.latin1(start, end) : this.unescape(start, end);
    budget.takeString(raw.length);
    budget.retain(OBJECT_BYTES + raw.length);
    return new PdfString(raw);
  }

  private latin1(start: number, end: number): string {
    this.budget.checkString(end - start);
    return this.buffer.toString('latin1', start, end);
  }

  private unescape(start: number, end: number): string {
    const { bytes } = this;
    const out = Buffer.allocUnsafe(end - start);
    let size = 0;
    for (let at = start; at < end; ) {
      const code = bytes[at++];
      if (code === 13) {
        // Un fin de línea sin escapar equivale a LF, sea CR, LF o CRLF.
        if (bytes[at] === 10) at += 1;
        out[size++] = 10;
      } else if (code !== 0x5c) {
        out[size++] = code;
      } else {
        const escaped = bytes[at++];
        if (escaped >= 0x30 && escaped <= 0x37) {
          let value = escaped - 0x30;
          for (let i = 0; i < 2 && bytes[at] >= 0x30 && bytes[at] <= 0x37; i += 1) value = value * 8 + bytes[at++] - 0x30;
          out[size++] = value & 0xff;
        } else if (escaped === 13) {
          if (bytes[at] === 10) at += 1;
        } else if (escaped !== 10) {
          out[size++] = ESCAPES[String.fromCharCode(escaped)] ?? escaped;
        }
      }
    }
    return out.toString('latin1', 0, size);
  }

  private hexString(): PdfString {
    const { bytes, budget } = this;
    const close = bytes.indexOf(0x3e, this.pos);
    tick(((close < 0 ? bytes.length : close) - this.pos) >> 6);
    if (close < 0) throw this.malformed('Cadena hexadecimal sin cerrar');
    const out = Buffer.allocUnsafe(Math.min((close - this.pos + 1) >> 1, budget.maxStringLength + 1));
    let size = 0;
    let high = -1;
    while (this.pos < close) {
      const code = bytes[this.pos++];
      if (CLASS[code] === WHITESPACE) continue;
      const value = hexValue(code);
      if (value < 0) throw this.malformed('Dígito hexadecimal inválido');
      if (high < 0) {
        high = value;
      } else {
        out[size++] = (high << 4) | value;
        budget.checkString(size);
        high = -1;
      }
    }
    this.pos = close + 1;
    if (high >= 0) out[size++] = high << 4;
    budget.takeString(size);
    budget.retain(OBJECT_BYTES + size);
    return new PdfString(out.toString('latin1', 0, size));
  }

  private array(depth: number): PdfObject[] {
    const items: PdfObject[] = [];
    this.budget.takeItems(ARRAY_COST);
    this.budget.retain(OBJECT_BYTES);
    for (;;) {
      const token = this.next(depth + 1);
      if (token === EOF) throw this.malformed('Array sin cerrar');
      if (token instanceof Keyword) {
        if (token.value === ']') return items;
        throw this.malformed(`Elemento de array inválido "${token.value.slice(0, 32)}"`);
      }
      this.budget.takeItems(1);
      this.budget.retain(ITEM_BYTES);
      items.push(token);
    }
  }

  private dict(depth: number): PdfDict {
    const dict = new PdfDict();
    this.budget.takeItems(DICT_COST);
    this.budget.retain(DICT_BYTES);
    for (;;) {
      const key = this.next(depth + 1);
      if (key instanceof Keyword && key.value === '>>') return dict;
      if (!(key instanceof PdfName)) throw this.malformed('Diccionario mal formado: se esperaba un nombre');
      this.budget.takeItems(2);
      this.budget.retain(ENTRY_BYTES);
      dict.set(key.name, this.object(depth + 1));
    }
  }
}
