import { borrow, hold, textCost, tick } from '../core/budget.js';
import type { DocumentCode } from '../core/codes.js';
import { DocumentError, type DocumentIssue } from '../core/errors.js';
import type { DocumentLimits } from '../core/limits.js';
import { checkMarks } from '../core/search-text.js';
import { isDigits, skipDigits, TextBuilder } from '../core/text.js';
import { CP1252 } from '../pdf/encodings.js';

import { CELL_BYTES, cellRef, GridSheet, type Cell, type Workbook } from './model.js';

export interface CsvOptions {
  /** Un solo carácter. Por defecto `,`. No se autodetecta. */
  readonly delimiter?: string;
  /** Por defecto `utf-8` estricto: bytes inválidos son ERROR, no caracteres de reemplazo. */
  readonly encoding?: 'utf-8' | 'windows-1252' | 'utf-16le';
  /** Separador decimal de los números. Por defecto `.`. */
  readonly decimalSeparator?: '.' | ',';
  /** Separador de miles admitido. Por defecto, ninguno. */
  readonly thousandsSeparator?: '.' | ',' | ' ';
}

export interface ResolvedCsvOptions {
  readonly delimiter: string;
  readonly encoding: 'utf-8' | 'windows-1252' | 'utf-16le';
  readonly decimalSeparator: string;
  readonly thousandsSeparator: string | null;
}

export interface CsvWorkbook extends Workbook {
  /** Total de filas irregulares y comillas sueltas; `structure` solo detalla las primeras. */
  readonly structureTotal: number;
  readonly structure: readonly { readonly code: DocumentCode; readonly row: number; readonly detail: string }[];
}

const DECODE_CHUNK = 1 << 16;
const CSV_OPTION_KEYS = ['delimiter', 'encoding', 'decimalSeparator', 'thousandsSeparator'];

export function resolveCsvOptions(options: CsvOptions | undefined): ResolvedCsvOptions {
  const invalid = (reason: string): DocumentError => new DocumentError('OPTIONS_INVALID', reason);
  for (const key of Object.keys(options ?? {})) {
    if (!CSV_OPTION_KEYS.includes(key)) throw invalid(`Opción CSV desconocida: ${key}`);
  }
  const { delimiter = ',', encoding = 'utf-8', decimalSeparator = '.', thousandsSeparator = null } = options ?? {};
  if (typeof delimiter !== 'string' || delimiter.length !== 1 || /["\r\n]/.test(delimiter)) {
    throw invalid('delimiter debe ser un único carácter distinto de comillas y saltos de línea');
  }
  if (!['utf-8', 'windows-1252', 'utf-16le'].includes(encoding)) throw invalid('encoding debe ser utf-8, windows-1252 o utf-16le');
  if (!['.', ','].includes(decimalSeparator)) throw invalid('decimalSeparator debe ser "." o ","');
  if (thousandsSeparator !== null && !['.', ',', ' '].includes(thousandsSeparator)) {
    throw invalid('thousandsSeparator debe ser ".", "," o espacio');
  }
  if (thousandsSeparator === decimalSeparator) throw invalid('thousandsSeparator y decimalSeparator no pueden coincidir');
  return { delimiter, encoding, decimalSeparator, thousandsSeparator };
}

/** Número en texto según los separadores declarados; `null` si no lo es (incluye "NaN" e "Infinity"). */
export function parseNumberText(text: string, options: Pick<ResolvedCsvOptions, 'decimalSeparator' | 'thousandsSeparator'>): number | null {
  const trimmed = text.trim();
  const sign = /^[+-]/.exec(trimmed)?.[0] ?? '';
  // El exponente, si lo hay, empieza en la última "e" y solo le siguen un signo y dígitos.
  const mark = Math.max(trimmed.lastIndexOf('e'), trimmed.lastIndexOf('E'));
  const digits = mark + (/[+-]/.test(trimmed.charAt(mark + 1)) ? 2 : 1);
  const hasExponent = mark >= sign.length && digits < trimmed.length && skipDigits(trimmed, digits) === trimmed.length;
  const parts = trimmed.slice(sign.length, hasExponent ? mark : undefined).split(options.decimalSeparator, 3);
  if (parts.length > 2) return null;
  let integer = parts[0];
  if (options.thousandsSeparator !== null && integer.includes(options.thousandsSeparator)) {
    const groups = integer.split(options.thousandsSeparator);
    if (!/^\d{1,3}$/.test(groups[0]) || !groups.slice(1).every((group) => /^\d{3}$/.test(group))) return null;
    integer = groups.join('');
  }
  const fraction = parts[1];
  if ((integer !== '' && !isDigits(integer)) || (fraction !== undefined && fraction !== '' && !isDigits(fraction))) return null;
  if (integer === '' && (fraction ?? '') === '') return null;
  const value = Number(`${sign}${integer || '0'}.${fraction || '0'}${hasExponent ? trimmed.slice(mark) : ''}`);
  return Number.isFinite(value) ? value : null;
}

function decode(bytes: Uint8Array, encoding: ResolvedCsvOptions['encoding']): string {
  if (encoding === 'windows-1252') {
    // Por tramos: una lista con un elemento por carácter ocupa ocho veces el archivo.
    const chunks: string[] = [];
    const units = Buffer.allocUnsafe(Math.min(bytes.length, DECODE_CHUNK) * 2);
    for (let start = 0; start < bytes.length; start += DECODE_CHUNK) {
      tick(DECODE_CHUNK >> 3);
      const chunk = bytes.subarray(start, start + DECODE_CHUNK);
      for (let i = 0; i < chunk.length; i += 1) {
        const char = CP1252[chunk[i]];
        if (char === null) throw new DocumentError('CSV_ENCODING_INVALID', `Byte 0x${chunk[i].toString(16)} sin asignar en windows-1252`);
        units.writeUInt16LE(char.charCodeAt(0), i * 2);
      }
      chunks.push(units.toString('utf16le', 0, chunk.length * 2));
    }
    return chunks.join('');
  }
  tick(bytes.length >> 5);
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes); // descarta el BOM
  } catch {
    throw new DocumentError('CSV_ENCODING_INVALID', `El archivo no es ${encoding} válido`);
  }
}

const BINARY_SIGNATURES: readonly (readonly [string, string])[] = [
  ['PK\u0003\u0004', 'ZIP/XLSX'],
  ['%PDF-', 'PDF'],
  ['\u00d0\u00cf\u0011\u00e0', 'XLS/OLE'],
];

export function readCsvWorkbook(bytes: Uint8Array, options: ResolvedCsvOptions, limits: DocumentLimits): CsvWorkbook {
  const head = Buffer.from(bytes.subarray(0, 8)).toString('latin1');
  const signature = BINARY_SIGNATURES.find(([magic]) => head.startsWith(magic));
  if (signature !== undefined) throw new DocumentError('CSV_BINARY_CONTENT', `El contenido no es CSV: tiene firma de ${signature[1]}`);
  // Al decodificar conviven los trozos y el texto unido, a dos bytes por carácter.
  const text = borrow(4 * bytes.length, () => decode(bytes, options.encoding));
  // Los campos son fragmentos de este texto, que queda retenido entero con ellos.
  hold(text.length === bytes.length && options.encoding === 'utf-8' ? text.length : 2 * text.length);
  if (text.includes('\0')) throw new DocumentError('CSV_BINARY_CONTENT', 'El contenido no es CSV: contiene caracteres NUL');
  const cells: Cell[] = [];
  const structure: { code: DocumentCode; row: number; detail: string }[] = [];
  let structureTotal = 0;
  const report = (code: DocumentCode, detail: string): void => {
    structureTotal += 1;
    if (structure.length < limits.maxReportedFindings) structure.push({ code, row, detail });
  };
  const checkLength = (length: number, column: number): void => {
    if (length > limits.maxStringLength) {
      throw new DocumentError('LIMIT_STRING_LENGTH', `El campo ${cellRef(row, column)} excede el límite de ${limits.maxStringLength} caracteres`);
    }
  };
  const { delimiter } = options;
  let at = 0;
  let row = 0;
  let columnCount = 0;
  let fieldCount = 0;

  /** Lee un campo y deja `at` en el delimitador, el fin de línea o el final. */
  const readField = (column: number): string => {
    tick(4);
    if (text[at] !== '"') {
      const start = at;
      let stray = false;
      let bareCr = false;
      while (at < text.length && text[at] !== delimiter && text[at] !== '\n') {
        if (text[at] === '\r') {
          if (text[at + 1] === '\n') break;
          bareCr = true;
        }
        stray ||= text[at] === '"';
        at += 1;
      }
      tick((at - start) >> 3);
      if (stray) report('CSV_STRAY_QUOTE', `Comilla dentro de un campo sin entrecomillar en ${cellRef(row, column)}`);
      if (bareCr) report('CSV_BARE_CR', `Retorno de carro suelto en ${cellRef(row, column)}`);
      checkLength(at - start, column);
      return text.slice(start, at);
    }
    const value = new TextBuilder();
    const start = at;
    at += 1;
    for (;;) {
      const quote = text.indexOf('"', at);
      if (quote < 0) {
        throw new DocumentError('CSV_UNTERMINATED_QUOTE', `Comillas sin cerrar en el campo que empieza en ${cellRef(row, column)}`);
      }
      tick(1 + ((quote - at) >> 6));
      checkLength(value.length + quote - at, column);
      value.push(text.slice(at, quote));
      at = quote + 1;
      if (text[at] !== '"') break;
      value.push('"');
      at += 1;
    }
    if (at < text.length && text[at] !== delimiter && text[at] !== '\n' && !text.startsWith('\r\n', at)) {
      throw new DocumentError('CSV_INVALID_QUOTE', `Texto después de las comillas de cierre en ${cellRef(row, column)}`);
    }
    if (value.length === at - start - 2) return text.slice(start + 1, at - 1);
    hold(textCost(value.length)); // con comillas dobladas ya no es un fragmento del texto
    return value.toString();
  };

  let expectedFields: number | null = null;
  while (at < text.length) {
    row += 1;
    let column = 0;
    for (;;) {
      column += 1;
      fieldCount += 1;
      if (fieldCount > limits.maxCells) throw new DocumentError('LIMIT_CELLS', `El CSV excede ${limits.maxCells} campos`);
      const raw = readField(column);
      if (raw !== '') {
        checkMarks(raw, limits, `El campo ${cellRef(row, column)}`);
        hold(CELL_BYTES + textCost(0));
        cells.push({ row, column, type: 'string', value: raw, raw, isDate: false, isoDate: null, formula: null, cache: 'none' });
      }
      if (text[at] !== delimiter) break;
      at += 1;
    }
    at += text[at] === '\r' ? 2 : 1;
    columnCount = Math.max(columnCount, column);
    expectedFields ??= column;
    if (column !== expectedFields) {
      report('CSV_RAGGED_ROW', `La fila ${row} tiene ${column} campos; se esperaban ${expectedFields}`);
    }
  }
  const issues = structure.map(({ code, detail }): DocumentIssue => ({ code, severity: 'indeterminate', reason: detail }));
  return {
    format: 'csv',
    sheets: [new GridSheet('csv', 'visible', true, cells, { rows: row, columns: columnCount })],
    issues,
    structure,
    structureTotal,
  };
}
