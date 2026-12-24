import { COST, hold, tick } from '../core/budget.js';
import { DocumentError, toDocumentError } from '../core/errors.js';
import { NumberMap, NumberSet } from '../core/keys.js';
import { DecompressionBudget, ParseBudget, type DocumentLimits } from '../core/limits.js';

import type { CMap } from './cmap.js';
import { applyFilter } from './filters.js';
import { Keyword, PdfDict, PdfLexer, PdfName, PdfRef, PdfStream, type PdfObject } from './lexer.js';

type XrefEntry =
  | { readonly kind: 'free' }
  | { readonly kind: 'offset'; readonly offset: number; readonly gen: number }
  | { readonly kind: 'packed'; readonly container: number; readonly index: number };

const XREF_ENTRY_BYTES = 96;

interface ObjectContainer {
  readonly data: Uint8Array;
  readonly offsets: readonly { readonly num: number; readonly offset: number }[];
}

function xrefError(reason: string): DocumentError {
  return new DocumentError('PDF_XREF_INVALID', reason);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** `\s` en latin1. */
function isLatin1Space(code: number): boolean {
  return code === 0x20 || (code >= 9 && code <= 13) || code === 0xa0;
}

function isDigitCode(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

/**
 * Hay un `N G obj` a partir de `from`. Busca `obj` y comprueba hacia atrás: las series que recorre no se
 * solapan entre dos apariciones, así que el coste es lineal.
 */
function hasObjectHeader(buffer: Buffer, from: number): boolean {
  const back = (at: number, matches: (code: number) => boolean): number => {
    let start = at;
    while (start > from && matches(buffer[start - 1])) start -= 1;
    return start;
  };
  let previous = from;
  for (let at = buffer.indexOf('obj', from); at >= 0; at = buffer.indexOf('obj', at + 3)) {
    tick(1 + ((at - previous) >> 4));
    previous = at;
    if (/\w/.test(String.fromCharCode(buffer[at + 3] ?? 0x20))) continue;
    let end = at;
    let complete = true;
    for (const matches of [isLatin1Space, isDigitCode, isLatin1Space, isDigitCode]) {
      const start = back(end, matches);
      complete &&= start < end;
      end = start;
    }
    if (complete && (end === from || isLatin1Space(buffer[end - 1]))) return true;
  }
  return false;
}

/** Objeto que se está leyendo: volver a pedirlo es una referencia circular. */
const LOADING = Symbol('loading');

/**
 * Acceso a objetos de un PDF. Es estricto a propósito: no reconstruye xref dañadas, porque un
 * documento "reparado" por heurística no es evidencia determinista de lo que emitió la aplicación.
 */
export class PdfFile {
  readonly trailer: PdfDict;
  readonly budget: DecompressionBudget;
  /** Lo que materializan la estructura, las fuentes y los CMaps, acumulado en todo el documento. */
  readonly parsed: ParseBudget;
  private readonly xref = new NumberMap<XrefEntry>();
  /** También se recuerdan los fallos: un objeto dañado y muy referenciado se analiza una vez. */
  private readonly cache = new NumberMap<PdfObject | DocumentError | typeof LOADING>();
  private readonly containers = new NumberMap<ObjectContainer>();
  /** CMaps ya interpretados: muchas fuentes pueden compartir el mismo stream. */
  readonly cmaps = new Map<PdfStream, CMap>();
  private readonly decoded = new Map<PdfStream, Uint8Array | DocumentError>();

  private constructor(private readonly bytes: Uint8Array, readonly limits: DocumentLimits) {
    this.budget = new DecompressionBudget(limits, Math.min(limits.maxEntryBytes, limits.maxPdfStreamBytes));
    this.parsed = ParseBudget.forStructure(limits);
    this.trailer = this.readXrefChain(this.findStartXref());
    if (this.trailer.get('Encrypt') !== null) {
      throw new DocumentError('PDF_ENCRYPTED', 'El PDF está cifrado (/Encrypt); no se intenta descifrar');
    }
    if (!(this.resolve(this.trailer.get('Root')) instanceof PdfDict)) {
      throw xrefError('El trailer no apunta a un catálogo /Root válido');
    }
  }

  static open(bytes: Uint8Array, limits: DocumentLimits): PdfFile {
    const head = Buffer.from(bytes.subarray(0, 1024)).toString('latin1');
    const start = head.search(/%PDF-\d/);
    if (start < 0) throw new DocumentError('PDF_HEADER_MISSING', 'No se encontró la cabecera %PDF- en los primeros 1024 bytes');
    if (start === 0) return new PdfFile(bytes, limits);
    // Con bytes previos a la cabecera, los offsets pueden contarse desde ella o desde el inicio.
    try {
      return new PdfFile(bytes.subarray(start), limits);
    } catch (error) {
      if (!(error instanceof DocumentError) || !['PDF_XREF_INVALID', 'PDF_OBJECT_OFFSET_INVALID'].includes(error.code)) throw error;
      return new PdfFile(bytes, limits);
    }
  }

  // ---------------------------------------------------------------- xref

  private findStartXref(): number {
    const buffer = Buffer.from(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    const at = buffer.lastIndexOf('startxref');
    if (at < 0) throw new DocumentError('PDF_STARTXREF_MISSING', 'Falta startxref: el archivo está truncado o no es un PDF completo');
    // Objetos posteriores = revisión incremental truncada; validar la anterior sería engañoso.
    if (hasObjectHeader(buffer, at)) {
      throw new DocumentError('PDF_TRAILING_REVISION', 'Hay objetos después del último startxref: actualización incremental incompleta');
    }
    const offset = new PdfLexer(this.bytes, at + 9, this.limits.maxDepth, false, this.parsed).next();
    if (!isCount(offset) || offset >= this.bytes.length) throw xrefError('startxref no contiene un offset válido');
    return offset;
  }

  private readXrefChain(first: number): PdfDict {
    const visited = new NumberSet();
    /** Los xref streams de archivos híbridos: releer uno no añade nada, porque la primera entrada gana. */
    const hybrids = new NumberSet();
    const pending = [first];
    let newest: PdfDict | null = null;
    while (pending.length > 0) {
      const offset = pending.shift() ?? 0;
      if (visited.has(offset)) throw xrefError('La cadena /Prev de xref contiene un ciclo');
      visited.add(offset);
      hold(COST.entry);
      if (visited.size > this.limits.maxObjects) throw this.tooManyObjects();
      const trailer = this.readXrefSection(offset);
      newest ??= trailer;
      const hybrid = trailer.get('XRefStm');
      const previous = trailer.get('Prev');
      // En archivos híbridos el xref stream tiene prioridad sobre las revisiones anteriores.
      if (hybrid !== null && trailer.get('Type') === null) {
        if (!isCount(hybrid)) throw xrefError('/XRefStm inválido');
        if (!hybrids.has(hybrid) && !visited.has(hybrid)) this.readXrefSection(hybrid);
        hybrids.add(hybrid);
      }
      if (previous !== null) {
        if (!isCount(previous)) throw xrefError('/Prev inválido');
        pending.push(previous);
      }
    }
    if (newest === null) throw xrefError('No hay ninguna sección xref');
    return newest;
  }

  private tooManyObjects(): DocumentError {
    return new DocumentError('LIMIT_OBJECTS', `El PDF declara más de ${this.limits.maxObjects} objetos`);
  }

  private setEntry(num: number, kind: XrefEntry['kind'], second: number, third: number): void {
    tick();
    if (this.xref.has(num)) return;
    if (this.xref.size >= this.limits.maxObjects) throw this.tooManyObjects();
    hold(XREF_ENTRY_BYTES);
    if (kind === 'offset') this.xref.set(num, { kind, offset: second, gen: third });
    else if (kind === 'packed') this.xref.set(num, { kind, container: second, index: third });
    else this.xref.set(num, { kind });
  }

  private readXrefSection(offset: number): PdfDict {
    if (offset >= this.bytes.length) throw xrefError(`Offset de xref fuera del archivo: ${offset}`);
    const lexer = new PdfLexer(this.bytes, offset, this.limits.maxDepth, false, this.parsed);
    const token = lexer.next();
    if (token instanceof Keyword && token.value === 'xref') return this.readClassicXref(lexer);
    if (isCount(token)) return this.readXrefStream(offset);
    throw xrefError(`No hay una sección xref en el offset ${offset}`);
  }

  private readClassicXref(lexer: PdfLexer): PdfDict {
    for (;;) {
      const start = lexer.next();
      if (start instanceof Keyword && start.value === 'trailer') break;
      const count = lexer.next();
      if (!isCount(start) || !isCount(count)) throw xrefError('Subsección de xref mal formada');
      if (count > this.limits.maxObjects) throw this.tooManyObjects();
      for (let i = 0; i < count; i += 1) {
        const offset = lexer.next();
        const gen = lexer.next();
        const kind = lexer.next();
        if (!isCount(offset) || !isCount(gen) || !(kind instanceof Keyword) || (kind.value !== 'n' && kind.value !== 'f')) {
          throw xrefError(`Entrada de xref mal formada para el objeto ${start + i}`);
        }
        this.setEntry(start + i, kind.value === 'n' && offset > 0 ? 'offset' : 'free', offset, gen);
      }
    }
    const trailer = new PdfLexer(this.bytes, lexer.pos, this.limits.maxDepth, true, this.parsed).next();
    if (!(trailer instanceof PdfDict)) throw xrefError('Falta el diccionario trailer');
    return trailer;
  }

  private readXrefStream(offset: number): PdfDict {
    const { value } = this.readIndirect(offset);
    if (!(value instanceof PdfStream) || !this.isName(value.dict.get('Type'), 'XRef')) {
      throw xrefError(`El objeto en el offset ${offset} no es un xref stream`);
    }
    const { dict } = value;
    const widths = dict.get('W');
    const size = dict.get('Size');
    if (!Array.isArray(widths) || widths.length < 3 || !widths.every((w) => isCount(w) && w <= 6) || !isCount(size)) {
      throw xrefError('El xref stream no tiene /W y /Size válidos');
    }
    const columns = widths.map(Number);
    const [typeWidth, secondWidth, thirdWidth] = columns;
    const rowSize = columns.reduce((sum, width) => sum + width, 0);
    const index = dict.get('Index') ?? [0, size];
    if (!Array.isArray(index) || index.length % 2 !== 0 || !index.every(isCount)) throw xrefError('/Index inválido');
    const ranges = index.map(Number);
    const data = this.decodeStream(value);
    let at = 0;
    const field = (width: number): number => {
      let result = 0;
      for (let i = 0; i < width; i += 1) result = result * 256 + data[at++];
      return result;
    };
    for (let i = 0; i < ranges.length; i += 2) {
      const [start, count] = [ranges[i], ranges[i + 1]];
      if (count > this.limits.maxObjects) throw this.tooManyObjects();
      if (rowSize === 0 || at + count * rowSize > data.length) throw xrefError('El xref stream está incompleto');
      for (let j = 0; j < count; j += 1) {
        const type = typeWidth === 0 ? 1 : field(typeWidth);
        const second = field(secondWidth);
        const third = field(thirdWidth);
        at += rowSize - typeWidth - secondWidth - thirdWidth;
        this.setEntry(start + j, type === 1 ? 'offset' : type === 2 ? 'packed' : 'free', second, third);
      }
    }
    return dict;
  }

  // ------------------------------------------------------------- objetos

  private readIndirect(offset: number): { num: number; gen: number; value: PdfObject } {
    const header = new PdfLexer(this.bytes, offset, this.limits.maxDepth, false, this.parsed);
    const [num, gen, keyword] = [header.next(), header.next(), header.next()];
    if (!isCount(num) || !isCount(gen) || !(keyword instanceof Keyword) || keyword.value !== 'obj') {
      throw new DocumentError('PDF_OBJECT_OFFSET_INVALID', `No hay un objeto indirecto en el offset ${offset} que declara la xref`);
    }
    const lexer = new PdfLexer(this.bytes, header.pos, this.limits.maxDepth, true, this.parsed);
    const value = lexer.object();
    if (value instanceof PdfDict) {
      const after = lexer.next();
      if (after instanceof Keyword && after.value === 'stream') return { num, gen, value: this.readStream(value, lexer.pos, num) };
    }
    return { num, gen, value };
  }

  private readStream(dict: PdfDict, keywordEnd: number, num: number): PdfStream {
    let start = keywordEnd;
    if (this.bytes[start] === 13) start += 1;
    if (this.bytes[start] === 10) start += 1;
    const length = this.resolve(dict.get('Length'));
    if (!isCount(length) || start + length > this.bytes.length) {
      throw new DocumentError('PDF_STREAM_INVALID', `El stream del objeto ${num} tiene un /Length inválido o está truncado`);
    }
    const end = new PdfLexer(this.bytes, start + length, this.limits.maxDepth, false, this.parsed);
    end.skipWhitespace();
    tick((end.pos - start - length) >> 4);
    if (Buffer.from(this.bytes.subarray(end.pos, end.pos + 9)).toString('latin1') !== 'endstream') {
      throw new DocumentError('PDF_STREAM_INVALID', `El /Length del objeto ${num} no coincide con la posición de endstream`);
    }
    return new PdfStream(dict, this.bytes.subarray(start, start + length));
  }

  private load(ref: PdfRef): PdfObject {
    tick();
    const entry = this.xref.get(ref.num);
    // Una referencia a un objeto inexistente o libre equivale a null (ISO 32000-1, 7.3.10).
    if (entry === undefined || entry.kind === 'free') return null;
    if (entry.kind === 'offset' && entry.gen !== ref.gen) return null;
    const cached = this.cache.get(ref.num);
    if (cached instanceof DocumentError) throw cached;
    if (cached === LOADING) {
      throw new DocumentError('PDF_REFERENCE_CYCLE', `Referencia indirecta circular en el objeto ${ref.num}`);
    }
    if (cached !== undefined) return cached;
    this.cache.set(ref.num, LOADING);
    try {
      let value: PdfObject;
      if (entry.kind === 'packed') {
        value = this.readPacked(ref.num, entry.container, entry.index);
      } else {
        const found = this.readIndirect(entry.offset);
        if (found.num !== ref.num || found.gen !== ref.gen) {
          throw new DocumentError(
            'PDF_OBJECT_OFFSET_INVALID',
            `La xref sitúa el objeto ${ref.num} en el offset ${entry.offset}, donde está el objeto ${found.num}`,
          );
        }
        value = found.value;
      }
      hold(COST.entry);
      this.cache.set(ref.num, value);
      return value;
    } catch (error) {
      const failure = toDocumentError(error);
      hold(COST.failure);
      this.cache.set(ref.num, failure);
      throw failure;
    }
  }

  private readPacked(num: number, containerNum: number, index: number): PdfObject {
    let container = this.containers.get(containerNum);
    if (container === undefined) {
      if (this.xref.get(containerNum)?.kind !== 'offset') {
        throw xrefError(`El object stream ${containerNum} no es un objeto directo del archivo`);
      }
      container = this.readContainer(containerNum);
      this.containers.set(containerNum, container);
    }
    const slot = container.offsets[index];
    if (slot?.num !== num) {
      throw new DocumentError('PDF_OBJECT_OFFSET_INVALID', `El object stream ${containerNum} no contiene el objeto ${num} en el índice ${index}`);
    }
    return new PdfLexer(container.data, slot.offset, this.limits.maxDepth, true, this.parsed).object();
  }

  private readContainer(num: number): ObjectContainer {
    const stream = this.load(new PdfRef(num, 0));
    if (!(stream instanceof PdfStream) || !this.isName(stream.dict.get('Type'), 'ObjStm')) {
      throw new DocumentError('PDF_OBJECT_INVALID', `El objeto ${num} no es un object stream`);
    }
    const count = this.resolve(stream.dict.get('N'));
    const first = this.resolve(stream.dict.get('First'));
    if (!isCount(count) || !isCount(first)) throw new DocumentError('PDF_OBJECT_INVALID', `Object stream ${num} sin /N o /First`);
    if (count > this.limits.maxObjects) throw this.tooManyObjects();
    const data = this.decodeStream(stream);
    const lexer = new PdfLexer(data, 0, this.limits.maxDepth, false, this.parsed);
    const offsets: { num: number; offset: number }[] = [];
    for (let i = 0; i < count; i += 1) {
      const [objectNum, offset] = [lexer.next(), lexer.next()];
      if (!isCount(objectNum) || !isCount(offset)) {
        throw new DocumentError('PDF_OBJECT_INVALID', `Cabecera del object stream ${num} mal formada`);
      }
      this.parsed.takeItems(1);
      hold(COST.entry);
      offsets.push({ num: objectNum, offset: first + offset });
    }
    return { data, offsets };
  }

  resolve(object: PdfObject): PdfObject {
    tick();
    let current = object;
    for (let hops = 0; current instanceof PdfRef; hops += 1) {
      if (hops > this.limits.maxDepth) {
        throw new DocumentError('PDF_REFERENCE_CYCLE', `Cadena de referencias circular o excesiva en el objeto ${current.num}`);
      }
      current = this.load(current);
    }
    return current;
  }

  get(dict: PdfDict, key: string): PdfObject {
    return this.resolve(dict.get(key));
  }

  dict(object: PdfObject): PdfDict | null {
    const value = this.resolve(object);
    if (value instanceof PdfDict) return value;
    return value instanceof PdfStream ? value.dict : null;
  }

  isName(object: PdfObject, name: string): boolean {
    const value = this.resolve(object);
    return value instanceof PdfName && value.name === name;
  }

  // ------------------------------------------------------------- streams

  /**
   * Contenido decodificado. Cada uso cuenta contra `maxTotalBytes`, aunque salga de la caché:
   * reinterpretar o concatenar mil veces el mismo stream cuesta como mil streams distintos.
   */
  decodeStream(stream: PdfStream): Uint8Array {
    const cached = this.decoded.get(stream);
    if (cached instanceof DocumentError) throw cached;
    if (cached !== undefined) {
      this.budget.consume(cached.length);
      return cached;
    }
    try {
      const data = this.runFilters(stream);
      if (data === stream.raw) this.budget.consume(data.length);
      else hold(data.length);
      hold(COST.entry);
      this.decoded.set(stream, data);
      return data;
    } catch (error) {
      const failure = toDocumentError(error);
      hold(COST.failure);
      this.decoded.set(stream, failure);
      throw failure;
    }
  }

  private runFilters(stream: PdfStream): Uint8Array {
    if (stream.dict.get('F') !== null) {
      throw new DocumentError('PDF_FILTER_UNSUPPORTED', 'Los streams en archivos externos no se soportan', 'indeterminate');
    }
    const filterValue = this.get(stream.dict, 'Filter');
    const paramsValue = this.get(stream.dict, 'DecodeParms');
    const filters = filterValue === null ? [] : Array.isArray(filterValue) ? filterValue : [filterValue];
    const params = Array.isArray(paramsValue) ? paramsValue : [paramsValue];
    if (filters.length > 16) throw new DocumentError('PDF_STREAM_INVALID', 'Cadena de filtros excesiva');
    let data = stream.raw;
    filters.forEach((item, index) => {
      const filter = this.resolve(item);
      if (!(filter instanceof PdfName)) throw new DocumentError('PDF_STREAM_INVALID', '/Filter inválido');
      const parms = this.dict(params[index] ?? null) ?? new PdfDict();
      const number = (key: string, fallback: number): number => {
        const value = this.get(parms, key);
        return typeof value === 'number' ? value : fallback;
      };
      data = applyFilter(
        filter.name,
        data,
        {
          predictor: number('Predictor', 1),
          colors: number('Colors', 1),
          bitsPerComponent: number('BitsPerComponent', 8),
          columns: number('Columns', 1),
        },
        this.budget,
      );
    });
    return data;
  }
}

