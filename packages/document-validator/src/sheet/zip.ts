import { crc32, inflateRawSync } from 'node:zlib';

import { COST, hold, textCost, tick } from '../core/budget.js';
import { DocumentError } from '../core/errors.js';
import { textKey } from '../core/keys.js';
import { DecompressionBudget, type DocumentLimits } from '../core/limits.js';

interface ZipEntry {
  readonly name: string;
  readonly flags: number;
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly offset: number;
}

const END_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const MAX_COMMENT = 0xffff;
const ZIP64_MARK = 0xffffffff;
/** Mínimo que admite zlib. */
const MIN_CHUNK = 64;

function invalid(reason: string): DocumentError {
  return new DocumentError('ZIP_INVALID', reason);
}

/** Lector ZIP mínimo guiado por el directorio central; verifica tamaño y CRC de cada parte leída. */
export class ZipArchive {
  private readonly buffer: Buffer;
  /** Los nombres de parte OPC no distinguen mayúsculas. */
  private readonly entries = new Map<string, ZipEntry>();
  private readonly budget: DecompressionBudget;

  constructor(bytes: Uint8Array, limits: DocumentLimits) {
    this.buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.budget = new DecompressionBudget(limits);
    const end = this.findEnd();
    const count = this.buffer.readUInt16LE(end + 10);
    const size = this.buffer.readUInt32LE(end + 12);
    const start = this.buffer.readUInt32LE(end + 16);
    if (this.buffer.readUInt16LE(end + 4) !== 0 || this.buffer.readUInt16LE(end + 6) !== 0) {
      throw invalid('Los ZIP multivolumen no se soportan');
    }
    if (count === 0xffff || size === ZIP64_MARK || start === ZIP64_MARK) throw invalid('El directorio ZIP64 no se soporta');
    if (count > limits.maxZipEntries) {
      throw new DocumentError('LIMIT_ZIP_ENTRIES', `El ZIP tiene ${count} entradas; el límite es ${limits.maxZipEntries}`);
    }
    if (start + size > end) throw invalid('El directorio central está fuera del archivo');
    this.readDirectory(start, start + size, count);
  }

  private findEnd(): number {
    const last = this.buffer.length - 22;
    for (let at = last; at >= Math.max(0, last - MAX_COMMENT); at -= 1) {
      if (this.buffer.readUInt32LE(at) === END_SIGNATURE && at + 22 + this.buffer.readUInt16LE(at + 20) === this.buffer.length) return at;
    }
    throw invalid('No se encontró el fin del directorio central: archivo truncado o no ZIP');
  }

  private readDirectory(start: number, end: number, count: number): void {
    const { buffer } = this;
    let at = start;
    for (let i = 0; i < count; i += 1) {
      if (at + 46 > end || buffer.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw invalid('Directorio central mal formado');
      const nameEnd = at + 46 + buffer.readUInt16LE(at + 28);
      const extraEnd = nameEnd + buffer.readUInt16LE(at + 30);
      const next = extraEnd + buffer.readUInt16LE(at + 32);
      if (next > end) throw invalid('Directorio central mal formado');
      tick(1 + ((next - at) >> 4));
      hold(COST.entry * 3 + 2 * textCost(nameEnd - at - 46));
      const name = buffer.toString('utf8', at + 46, nameEnd).replace(/\\/g, '/').replace(/^\/+/, '');
      const sizes = this.resolveZip64(
        [buffer.readUInt32LE(at + 24), buffer.readUInt32LE(at + 20), buffer.readUInt32LE(at + 42)],
        nameEnd,
        extraEnd,
      );
      const key = textKey(name.toLowerCase());
      if (this.entries.has(key)) throw invalid(`La entrada ${name} está duplicada`);
      this.entries.set(key, {
        name,
        flags: buffer.readUInt16LE(at + 8),
        method: buffer.readUInt16LE(at + 10),
        crc: buffer.readUInt32LE(at + 16),
        size: sizes[0],
        compressedSize: sizes[1],
        offset: sizes[2],
      });
      at = next;
    }
  }

  /** Algunos productores por streaming guardan tamaños de 64 bits aun en archivos pequeños. */
  private resolveZip64(values: [number, number, number], start: number, end: number): [number, number, number] {
    if (!values.includes(ZIP64_MARK)) return values;
    for (let at = start; at + 4 <= end; ) {
      const size = this.buffer.readUInt16LE(at + 2);
      const bodyEnd = at + 4 + size;
      if (this.buffer.readUInt16LE(at) === 1 && bodyEnd <= end) {
        let cursor = at + 4;
        const wide = values.map((value) => {
          if (value !== ZIP64_MARK) return value;
          if (cursor + 8 > bodyEnd) throw invalid('Campo ZIP64 incompleto');
          const result = Number(this.buffer.readBigUInt64LE(cursor));
          cursor += 8;
          return result;
        });
        return [wide[0], wide[1], wide[2]];
      }
      at = bodyEnd;
    }
    throw invalid('Falta el campo ZIP64 de una entrada');
  }

  has(name: string): boolean {
    return this.entries.has(textKey(name.toLowerCase()));
  }

  read(name: string): Uint8Array {
    const entry = this.entries.get(textKey(name.toLowerCase()));
    if (entry === undefined) throw new DocumentError('XLSX_PART_MISSING', `Falta la parte ${name}`);
    const { buffer } = this;
    if ((entry.flags & 1) !== 0) throw new DocumentError('ZIP_ENTRY_ENCRYPTED', `La entrada ${entry.name} está cifrada`);
    if (entry.method !== 0 && entry.method !== 8) {
      throw new DocumentError('ZIP_METHOD_UNSUPPORTED', `La entrada ${entry.name} usa el método ZIP ${entry.method}`);
    }
    if (entry.offset + 30 > buffer.length || buffer.readUInt32LE(entry.offset) !== LOCAL_SIGNATURE) {
      throw invalid(`Cabecera local de ${entry.name} inválida`);
    }
    const start = entry.offset + 30 + buffer.readUInt16LE(entry.offset + 26) + buffer.readUInt16LE(entry.offset + 28);
    const raw = buffer.subarray(start, start + entry.compressedSize);
    if (raw.length !== entry.compressedSize) throw invalid(`La entrada ${entry.name} está truncada`);
    const allowance = this.budget.allowance();
    if (entry.size > allowance) throw this.budget.exceeded();
    const data = entry.method === 0 ? raw : this.inflate(raw, allowance, entry);
    this.budget.consume(data.length);
    if (data.length !== entry.size) throw invalid(`El tamaño de ${entry.name} no coincide con el declarado`);
    if (crc32(data) !== entry.crc) throw new DocumentError('ZIP_CRC_MISMATCH', `El CRC de ${entry.name} no coincide`);
    return data;
  }

  private inflate(raw: Uint8Array, allowance: number, { name, size }: ZipEntry): Uint8Array {
    try {
      // En un solo trozo del tamaño declarado: por trozos, zlib los une al final y duplica el pico.
      return inflateRawSync(raw, { maxOutputLength: allowance, chunkSize: Math.max(MIN_CHUNK, size + 1) });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE') throw this.budget.exceeded();
      throw invalid(`No se pudo descomprimir ${name}: ${error instanceof Error ? error.message : 'datos inválidos'}`);
    }
  }
}
