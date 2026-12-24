import { heldBytes, hold, release, tick } from '../core/budget.js';
import { DocumentError } from '../core/errors.js';
import { textKey } from '../core/keys.js';
import type { DocumentLimits } from '../core/limits.js';
import { isSpace, keepText, TextBuilder } from '../core/text.js';

export interface XmlAttributes {
  /** Valor por nombre calificado tal como aparece (`r`, `xml:space`). */
  get(name: string): string | undefined;
  /** Valor de un atributo con prefijo cualquiera y ese nombre local (`r:id`, `ns1:id`). */
  prefixed(localName: string): string | undefined;
}

export interface XmlHandler {
  open?(name: string, attributes: XmlAttributes): void;
  close?(name: string): void;
  /** `preserve` refleja el `xml:space` heredado. */
  text?(value: string, preserve: boolean): void;
}

const NAMED: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** OOXML no pasa de unas decenas de atributos por elemento. */
const MAX_ATTRIBUTES = 1_000;
/** Caracteres de una entidad, sin `&` ni `;`. */
const MAX_ENTITY_BODY = 12;
/** La declaración XML está al principio y mide decenas de caracteres. */
const MAX_DECLARATION = 1_024;
/** Bytes que se decodifican de una vez. */
const WINDOW_BYTES = 1 << 18;
/** Una etiqueta tiene que caber entera en la ventana. Aun así, admite un atributo máximo escrito con entidades. */
const MIN_TAG_LENGTH = 1 << 16;
const LONGEST_ENTITY = 4;
/** `<![CDATA[`. */
const LONGEST_MARKER = 9;
const BANG = 0x21;
const QUESTION = 0x3f;
const SLASH = 0x2f;

function malformed(reason: string): DocumentError {
  return new DocumentError('XML_MALFORMED', reason);
}

function notDecodable(): DocumentError {
  return malformed('El XML no es UTF-8 ni UTF-16 válido');
}

function tooLong(maxLength: number): DocumentError {
  return new DocumentError('LIMIT_STRING_LENGTH', `Un texto del XML excede el límite de ${maxLength} caracteres`);
}

function decodeEntity(entity: string): string {
  const named = Object.hasOwn(NAMED, entity) ? NAMED[entity] : undefined;
  if (named !== undefined) return named;
  const numeric = /^#(?:x([0-9A-Fa-f]+)|(\d+))$/.exec(entity);
  const code = numeric === null ? 0 : numeric[1] === undefined ? Number(numeric[2]) : Number.parseInt(numeric[1], 16);
  if (code === 0 || code > 0x10ffff) throw malformed(`Entidad XML inválida: &${entity};`);
  return String.fromCodePoint(code);
}

/** Sustituye las entidades una a una: se detiene en cuanto el resultado excede el límite. */
function decodeEntities(text: string, maxLength: number): string {
  let next = text.indexOf('&');
  if (next < 0) return text;
  const out = new TextBuilder();
  let at = 0;
  for (; next >= 0; next = text.indexOf('&', at)) {
    tick(1 + ((next - at) >> 6));
    out.push(text.slice(at, next));
    const body = text.slice(next + 1, next + 2 + MAX_ENTITY_BODY);
    const end = body.indexOf(';');
    if (end < 0 || body.lastIndexOf('&', end) >= 0) throw malformed('Entidad XML inválida: &;');
    out.push(decodeEntity(body.slice(0, end)));
    if (out.length > maxLength) throw tooLong(maxLength);
    at = next + 2 + end;
  }
  out.push(text.slice(at));
  if (out.length > maxLength) throw tooLong(maxLength);
  return out.toString();
}

/** CRLF y CR → LF. `text` es un tramo: sin `replace`, que con millones de CR retiene un nodo por coincidencia. */
function normalizeNewlines(text: string): string {
  return text.includes('\r') ? text.split('\r\n').join('\n').split('\r').join('\n') : text;
}

/**
 * Texto de una parte XML, decodificado por tramos. Solo está en memoria la ventana que se analiza: el documento
 * entero, en UTF-16 y con los saltos normalizados, ocuparía varias veces lo que ocupa descomprimido.
 */
class XmlWindow {
  text = '';
  /** Primera posición de `text` sin consumir. */
  at = 0;
  private from = 0;
  /** CR final de un tramo: podría formar CRLF con el siguiente. */
  private carry = '';
  private charged = 0;
  private readonly decoder: TextDecoder;

  constructor(private readonly bytes: Uint8Array) {
    const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
    this.decoder = new TextDecoder(utf16 ?? 'utf-8', { fatal: true });
    // Se valida entero antes de empezar, para que el resultado no dependa de dónde esté el byte inválido.
    for (let from = 0; from < bytes.length; from += WINDOW_BYTES) this.decode(from, Math.min(bytes.length, from + WINDOW_BYTES));
  }

  private decode(from: number, end: number): string {
    tick((end - from) >> 3);
    try {
      return this.decoder.decode(this.bytes.subarray(from, end), { stream: end < this.bytes.length });
    } catch {
      throw notDecodable();
    }
  }

  get length(): number {
    return this.text.length - this.at;
  }

  get isLast(): boolean {
    return this.from >= this.bytes.length;
  }

  /** Descarta lo consumido y añade otro tramo, tan largo al menos como lo pendiente. `false` si no quedan. */
  more(): boolean {
    const { bytes, from } = this;
    if (from >= bytes.length) return false;
    const end = Math.min(bytes.length, from + Math.max(WINDOW_BYTES, this.length));
    // La ventana, el tramo decodificado y el normalizado conviven un momento, a dos bytes por carácter.
    this.charge(2 * this.length + 6 * (end - from));
    let next = this.carry + this.decode(from, end);
    this.carry = end < bytes.length && next.endsWith('\r') ? '\r' : '';
    if (this.carry !== '') next = next.slice(0, -1);
    this.text = this.text.slice(this.at) + normalizeNewlines(next);
    this.at = 0;
    this.from = end;
    return true;
  }

  private charge(size: number): void {
    if (size > this.charged) hold(size - this.charged);
    else release(this.charged - size);
    this.charged = size;
  }

  dispose(): void {
    this.charge(0);
  }
}

function checkDeclaration(text: string): void {
  const declared = /^<\?xml[^>]*\sencoding\s*=\s*["']([^"']+)["']/.exec(text.slice(0, MAX_DECLARATION))?.[1]?.toLowerCase();
  if (declared !== undefined && !['utf-8', 'utf8', 'utf-16', 'us-ascii', 'ascii'].includes(declared)) {
    throw malformed(`Codificación XML no soportada: ${declared}`);
  }
}

/** Fin del texto que ya se puede entregar: no parte una entidad ni un "]]>", ni siquiera si acaban en el tramo siguiente. */
function safeEnd(text: string, from: number): number {
  let end = text.length - 2;
  if (text.startsWith(']]>', end - 1) || text.startsWith(']]>', end - 2)) end -= 2;
  const entity = text.lastIndexOf('&', end);
  if (entity >= end - MAX_ENTITY_BODY - 2 && entity >= 0) end = entity;
  return Math.max(from, end);
}

const NO_ATTRIBUTES: ReadonlyMap<string, string> = new Map();

class OpenTag implements XmlAttributes {
  constructor(
    readonly name: string,
    private readonly attributes: ReadonlyMap<string, string>,
    /** Atributos de nombre desmesurado, que en el mapa figuran resumidos. */
    private readonly long: readonly (readonly [string, string])[],
    readonly isEmpty: boolean,
  ) {}

  get(name: string): string | undefined {
    return this.attributes.get(textKey(name));
  }

  prefixed(localName: string): string | undefined {
    const suffix = `:${localName}`;
    for (const [qualified, value] of this.attributes) if (qualified.endsWith(suffix)) return value;
    return this.long.find(([qualified]) => qualified.endsWith(suffix))?.[1];
  }
}

function localName(qualified: string): string {
  const colon = qualified.indexOf(':');
  return colon < 0 ? qualified : qualified.slice(colon + 1);
}

/** Lector de una etiqueta: una sola pasada, sin expresiones regulares sobre texto sin acotar. */
class TagScanner {
  private source = '';
  at = 0;
  /** Nombre de la última etiqueta leída, para los mensajes; `''` si no lo tenía. */
  tagName = '';
  /** La lectura llegó al final de la ventana: si falló, puede ser porque falta texto. */
  isCut = false;

  constructor(private readonly maxStringLength: number) {}

  /** Etiqueta de apertura cuyo nombre empieza en `at`; `null` si está incompleta o mal formada. */
  read(source: string, at: number): OpenTag | null {
    this.source = source;
    this.at = at;
    this.isCut = false;
    const name = this.name();
    this.tagName = name;
    if (name === '') return null;
    let attributes: Map<string, string> | null = null;
    const long: [string, string][] = [];
    for (let found = this.attribute(); found !== null; found = this.attribute()) {
      attributes ??= new Map();
      const key = textKey(found.name);
      if (attributes.has(key)) throw malformed(`Atributo duplicado: ${found.name.slice(0, 64)}`);
      if (attributes.size >= MAX_ATTRIBUTES) throw new DocumentError('LIMIT_ITEMS', `Un elemento XML tiene más de ${MAX_ATTRIBUTES} atributos`);
      const value = decodeEntities(found.value, this.maxStringLength);
      if (value.length > this.maxStringLength) throw tooLong(this.maxStringLength);
      attributes.set(key, value);
      if (key.length !== found.name.length) long.push([found.name, value]);
    }
    const isEmpty = this.tagEnd();
    return isEmpty === null ? null : new OpenTag(name, attributes ?? NO_ATTRIBUTES, long, isEmpty);
  }

  private isNamePart(at: number): boolean {
    const unit = this.source.charCodeAt(at);
    // Fuera: / > = < " ' & y espacios.
    return !(unit === 0x2f || unit === 0x3e || unit === 0x3d || unit === 0x3c || unit === 0x22 || unit === 0x27 || unit === 0x26 || isSpace(unit));
  }

  /** Nombre en la posición actual; `''` si no hay. */
  private name(): string {
    const start = this.at;
    while (this.at < this.source.length && this.isNamePart(this.at)) this.at += 1;
    this.isCut ||= this.at >= this.source.length;
    tick(1 + ((this.at - start) >> 4));
    return this.source.slice(start, this.at);
  }

  private spaces(): number {
    const start = this.at;
    while (this.at < this.source.length && isSpace(this.source.charCodeAt(this.at))) this.at += 1;
    this.isCut ||= this.at >= this.source.length;
    tick((this.at - start) >> 4);
    return this.at - start;
  }

  private skip(char: string): boolean {
    this.isCut ||= this.at >= this.source.length;
    if (this.source[this.at] !== char) return false;
    this.at += 1;
    return true;
  }

  /** Atributo precedido de espacio; si no lo hay o está mal formado, `null` y no avanza. */
  private attribute(): { readonly name: string; readonly value: string } | null {
    const start = this.at;
    const found = this.readAttribute();
    if (found === null) this.at = start;
    return found;
  }

  private readAttribute(): { readonly name: string; readonly value: string } | null {
    if (this.spaces() === 0) return null;
    const name = this.name();
    if (name === '') return null;
    this.spaces();
    if (!this.skip('=')) return null;
    this.spaces();
    const quote = this.source[this.at];
    if (quote !== '"' && quote !== "'") return null;
    const from = this.at + 1;
    const end = this.source.indexOf(quote, from);
    tick(((end < 0 ? this.source.length : end) - from) >> 6);
    this.isCut ||= end < 0;
    if (end < 0) return null;
    const value = this.source.slice(from, end);
    if (value.includes('<')) return null;
    this.at = end + 1;
    return { name, value };
  }

  /** Fin de etiqueta: `null` si no está; `true` si es de elemento vacío. */
  private tagEnd(): boolean | null {
    this.spaces();
    const isEmpty = this.skip('/');
    return this.skip('>') ? isEmpty : null;
  }
}

/**
 * Analizador XML por eventos, suficiente para OOXML. Comprueba el balance de etiquetas y rechaza
 * DOCTYPE, con lo que no hay entidades propias, externas ni expansión exponencial.
 *
 * Todo atributo se limita a `maxStringLength`. Un texto largo se entrega en varios trozos, y es el receptor
 * quien limita los que conserva: el espacio entre elementos puede ser largo y no se retiene.
 */
export function parseXml(bytes: Uint8Array, handler: XmlHandler, limits: Pick<DocumentLimits, 'maxDepth' | 'maxStringLength'>): void {
  const window = new XmlWindow(bytes);
  try {
    parseWindow(window, handler, limits);
  } finally {
    window.dispose();
  }
}

function parseWindow(window: XmlWindow, handler: XmlHandler, limits: Pick<DocumentLimits, 'maxDepth' | 'maxStringLength'>): void {
  const { maxDepth, maxStringLength } = limits;
  const maxTagLength = Math.max(MIN_TAG_LENGTH, LONGEST_ENTITY * maxStringLength);
  const tag = new TagScanner(maxStringLength);
  const stack: { readonly name: string; readonly preserve: boolean }[] = [];
  /** Último nombre visto en cada nivel, copiado para no retener la ventana de la que sale, y lo cobrado por él. */
  const names: { readonly name: string; readonly held: number }[] = [];
  const nameAt = (depth: number, name: string): string => {
    const last = names.at(depth);
    if (last?.name === name) return last.name;
    release(last?.held ?? 0);
    const before = heldBytes();
    const kept = keepText(name);
    names[depth] = { name: kept, held: heldBytes() - before };
    return kept;
  };
  let rootSeen = false;

  const emitText = (raw: string, literal: boolean): void => {
    if (raw === '') return;
    tick(raw.length >> 5);
    const top = stack.at(-1);
    if (top === undefined) {
      if (raw.trim() !== '' || literal) throw malformed('Texto fuera del elemento raíz');
      return;
    }
    if (!literal && raw.includes(']]>')) throw malformed('"]]>" fuera de CDATA');
    handler.text?.(literal ? raw : decodeEntities(raw, maxStringLength), top.preserve);
  };
  /** Avanza hasta después de `marker`; `visit` recibe por trozos lo que hay antes. */
  const skipPast = (marker: string, visit?: (raw: string) => void): void => {
    for (;;) {
      const found = window.text.indexOf(marker, window.at);
      const end = found >= 0 ? found : Math.max(window.at, window.text.length - marker.length + 1);
      tick((end - window.at) >> 6);
      visit?.(window.text.slice(window.at, end));
      window.at = end;
      if (found >= 0) break;
      if (!window.more()) throw malformed(`Falta "${marker}"`);
    }
    window.at += marker.length;
  };
  /** Pide más texto para una etiqueta a medias; `false` si no hay más. */
  const extendTag = (): boolean => {
    if (window.length > maxTagLength) throw new DocumentError('LIMIT_STRING_LENGTH', `Una etiqueta XML excede el límite de ${maxTagLength} caracteres`);
    return window.more();
  };
  const closeTag = (): string => {
    let end = window.text.indexOf('>', window.at);
    while (end < 0) {
      if (!extendTag()) throw malformed('Falta ">"');
      end = window.text.indexOf('>', window.at);
    }
    tick((end - window.at) >> 6);
    const name = window.text.slice(window.at + 2, end).trimEnd();
    window.at = end + 1;
    return name;
  };
  const openTag = (): OpenTag => {
    for (;;) {
      const found = tag.read(window.text, window.at + 1);
      if (found !== null) {
        window.at = tag.at;
        return found;
      }
      if (!tag.isCut || !extendTag()) {
        throw malformed(tag.tagName === '' ? 'Etiqueta sin nombre' : `Etiqueta <${tag.tagName.slice(0, 64)}> mal formada`);
      }
    }
  };

  window.more();
  checkDeclaration(window.text);
  for (;;) {
    tick();
    const next = window.text.indexOf('<', window.at);
    if (next < 0) {
      const end = window.isLast ? window.text.length : safeEnd(window.text, window.at);
      emitText(window.text.slice(window.at, end), false);
      window.at = end;
      if (!window.more()) break;
      continue;
    }
    emitText(window.text.slice(window.at, next), false);
    window.at = next;
    while (window.length < LONGEST_MARKER && window.more());
    const { text, at } = window;
    const kind = text.charCodeAt(at + 1);
    if (kind === BANG && text.startsWith('<!--', at)) {
      window.at += 4;
      skipPast('-->');
    } else if (kind === BANG && text.startsWith('<![CDATA[', at)) {
      window.at += 9;
      skipPast(']]>', (raw) => emitText(raw, true));
    } else if (kind === QUESTION) {
      window.at += 2;
      skipPast('?>');
    } else if (kind === BANG) {
      throw new DocumentError('XML_DOCTYPE_FORBIDDEN', 'El XML declara un DOCTYPE; no se admite');
    } else if (kind === SLASH) {
      const name = closeTag();
      const open = stack.pop();
      if (open?.name !== name) throw malformed(`Etiqueta de cierre inesperada: </${name.slice(0, 64)}>`);
      handler.close?.(localName(name));
    } else {
      const opened = openTag();
      const { name } = opened;
      const local = localName(name);
      if (stack.length === 0 && rootSeen) throw malformed('Más de un elemento raíz');
      rootSeen = true;
      if (stack.length >= maxDepth) throw new DocumentError('LIMIT_DEPTH', `Anidamiento XML superior a ${maxDepth}`);
      handler.open?.(local, opened);
      if (opened.isEmpty) {
        handler.close?.(local);
      } else {
        const space = opened.get('xml:space');
        const preserve = space === undefined ? (stack.at(-1)?.preserve ?? false) : space === 'preserve';
        stack.push({ name: nameAt(stack.length, name), preserve });
      }
    }
  }
  if (stack.length > 0) throw malformed(`Elemento sin cerrar: <${stack.at(-1)?.name.slice(0, 64) ?? ''}>`);
  if (!rootSeen) throw malformed('El documento XML está vacío');
}
