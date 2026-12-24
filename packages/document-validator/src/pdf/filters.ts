import { inflateSync } from 'node:zlib';

import { tick } from '../core/budget.js';
import { DocumentError } from '../core/errors.js';
import type { DecompressionBudget } from '../core/limits.js';

import { isWhitespace } from './lexer.js';

function invalid(reason: string): DocumentError {
  return new DocumentError('PDF_STREAM_INVALID', reason);
}

function unsupported(reason: string): DocumentError {
  return new DocumentError('PDF_FILTER_UNSUPPORTED', reason, 'indeterminate');
}

export interface PredictorParams {
  readonly predictor: number;
  readonly colors: number;
  readonly bitsPerComponent: number;
  readonly columns: number;
}

function flate(data: Uint8Array, budget: DecompressionBudget): Uint8Array {
  const allowance = budget.allowance();
  try {
    return inflateSync(data, { maxOutputLength: allowance });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE') throw budget.exceeded();
    budget.chargeFailure(data.length);
    throw invalid(`FlateDecode: ${error instanceof Error ? error.message : 'datos inválidos'}`);
  }
}

function asciiHex(data: Uint8Array, budget: DecompressionBudget): Uint8Array {
  const marker = data.indexOf(0x3e);
  const end = marker < 0 ? data.length : marker;
  const digits = Buffer.allocUnsafe(end + 1);
  let count = 0;
  for (let at = 0; at < end; at += 1) if (!isWhitespace(data[at])) digits[count++] = data[at];
  if (count % 2 !== 0) digits[count++] = 0x30;
  if (count / 2 > budget.allowance()) throw budget.exceeded();
  const out = Buffer.from(digits.toString('latin1', 0, count), 'hex');
  // Buffer.from se detiene en el primer dígito inválido.
  if (out.length !== count / 2) throw invalid('ASCIIHexDecode: dígito inválido');
  return out;
}

function ascii85(data: Uint8Array, budget: DecompressionBudget): Uint8Array {
  let zeros = 0;
  for (const code of data) if (code === 0x7a) zeros += 1;
  const capacity = zeros * 4 + Math.ceil((data.length - zeros) / 5) * 4;
  if (capacity > budget.allowance()) throw budget.exceeded();
  const out = new Uint8Array(capacity);
  let size = 0;
  let digits = 0;
  let value = 0;
  const flush = (): void => {
    if (digits === 1) throw invalid('ASCII85Decode: grupo final incompleto');
    for (let i = digits; i < 5; i += 1) value = value * 85 + 84;
    if (value > 0xffffffff) throw invalid('ASCII85Decode: grupo fuera de rango');
    for (let i = 0; i < digits - 1; i += 1) out[size++] = Math.floor(value / 256 ** (3 - i)) % 256;
    digits = 0;
    value = 0;
  };
  for (const code of data) {
    if (code === 0x7e) break;
    if (isWhitespace(code)) continue;
    if (code === 0x7a && digits === 0) {
      size += 4;
      continue;
    }
    if (code < 0x21 || code > 0x75) throw invalid('ASCII85Decode: carácter inválido');
    value = value * 85 + code - 0x21;
    digits += 1;
    if (digits === 5) flush();
  }
  if (digits > 0) flush();
  return out.subarray(0, size);
}

function unpredict(data: Uint8Array, params: PredictorParams): Uint8Array {
  const { predictor, colors, bitsPerComponent, columns } = params;
  if (predictor === 1) return data;
  if (predictor < 10 || predictor > 15) throw unsupported(`Predictor ${predictor} no soportado`);
  if (![colors, bitsPerComponent, columns].every((value) => Number.isInteger(value) && value > 0 && value <= 1_000_000)) {
    throw invalid('Parámetros de predictor inválidos');
  }
  const rowBytes = Math.ceil((colors * bitsPerComponent * columns) / 8);
  const step = Math.max(1, (colors * bitsPerComponent) >> 3);
  const stride = rowBytes + 1;
  if (data.length % stride !== 0) throw invalid('Los datos con predictor PNG no forman filas completas');
  const rows = data.length / stride;
  const out = new Uint8Array(rows * rowBytes);
  for (let row = 0; row < rows; row += 1) {
    tick(1 + (rowBytes >> 4));
    const type = data[row * stride];
    if (type > 4) throw invalid(`Filtro PNG ${type} inválido`);
    const base = row * rowBytes;
    for (let i = 0; i < rowBytes; i += 1) {
      const left = i >= step ? out[base + i - step] : 0;
      const up = row > 0 ? out[base + i - rowBytes] : 0;
      const corner = row > 0 && i >= step ? out[base + i - rowBytes - step] : 0;
      let prediction = 0;
      if (type === 1) prediction = left;
      else if (type === 2) prediction = up;
      else if (type === 3) prediction = (left + up) >> 1;
      else if (type === 4) {
        const estimate = left + up - corner;
        const [dl, du, dc] = [Math.abs(estimate - left), Math.abs(estimate - up), Math.abs(estimate - corner)];
        prediction = dl <= du && dl <= dc ? left : du <= dc ? up : corner;
      }
      out[base + i] = data[row * stride + 1 + i] + prediction;
    }
  }
  return out;
}

/** Un intento fallido de estos filtros recorre la entrada como mucho una vez por filtro: se cobra lo leído. */
function charged(data: Uint8Array, budget: DecompressionBudget, decode: (data: Uint8Array, budget: DecompressionBudget) => Uint8Array): Uint8Array {
  tick(data.length >> 4);
  try {
    return decode(data, budget);
  } catch (error) {
    budget.chargeFailure(data.length, 1);
    throw error;
  }
}

export function applyFilter(
  name: string,
  data: Uint8Array,
  params: PredictorParams,
  budget: DecompressionBudget,
): Uint8Array {
  let out: Uint8Array;
  switch (name) {
    case 'FlateDecode':
    case 'Fl':
      out = flate(data, budget);
      budget.consume(out.length);
      return unpredict(out, params);
    case 'ASCIIHexDecode':
    case 'AHx':
      out = charged(data, budget, asciiHex);
      break;
    case 'ASCII85Decode':
    case 'A85':
      out = charged(data, budget, ascii85);
      break;
    default:
      throw unsupported(`Filtro ${name} no soportado`);
  }
  budget.consume(out.length);
  return out;
}
