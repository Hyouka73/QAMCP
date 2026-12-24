import { hold, tick } from '../core/budget.js';
import type { DocumentIssue } from '../core/errors.js';

export type CellType = 'string' | 'number' | 'boolean' | 'error' | 'empty';

export interface Cell {
  /** Desde 1. */
  readonly row: number;
  /** Desde 1. */
  readonly column: number;
  readonly type: CellType;
  readonly value: string | number | boolean | null;
  /** Texto tal como está almacenado (tras resolver cadenas compartidas). */
  readonly raw: string;
  /** El formato numérico de la celda es de fecha u hora: `value` conserva el serial crudo. */
  readonly isDate: boolean;
  /** Fecha ISO sin zona (`AAAA-MM-DD` o `AAAA-MM-DDTHH:MM:SS`) cuando `isDate`. */
  readonly isoDate: string | null;
  /** `''` si es una fórmula compartida cuyo texto vive en otra celda; `null` si no hay fórmula. */
  readonly formula: string | null;
  /** `missing`: fórmula sin valor en caché. `stale`: el libro pide recalcular al abrir. */
  readonly cache: 'none' | 'valid' | 'missing' | 'stale';
}

export interface Sheet {
  readonly name: string;
  readonly state: 'visible' | 'hidden' | 'veryHidden';
  /** `false` para hojas de gráfico, diálogo o macro, que no tienen celdas. */
  readonly isWorksheet: boolean;
  /** `true` en hojas de macro: tienen celdas, pero no se leen. */
  readonly hasUnreadCells?: boolean;
  /** Última fila y columna con contenido (no la `<dimension>` declarada, que puede mentir). */
  readonly rowCount: number;
  readonly columnCount: number;
  cell(row: number, column: number): Cell;
  /** Celdas no vacías, por fila y columna. */
  cells(): Iterable<Cell>;
}

export interface Workbook {
  readonly format: 'xlsx' | 'csv';
  readonly sheets: readonly Sheet[];
  readonly issues: readonly DocumentIssue[];
}

export const MAX_ROWS = 1_048_576;
export const MAX_COLUMNS = 16_384;

export function columnName(column: number): string {
  let name = '';
  for (let rest = column; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  }
  return name;
}

export function columnIndex(name: string): number | null {
  if (!/^[A-Za-z]{1,7}$/.test(name)) return null;
  let index = 0;
  for (const char of name.toUpperCase()) index = index * 26 + char.charCodeAt(0) - 64;
  return index;
}

export function cellRef(row: number, column: number): string {
  return `${columnName(column)}${row}`;
}

export interface CellPosition {
  readonly row: number;
  readonly column: number;
}

/** `A1` con mayúsculas y sin `$`, la forma de casi todas las celdas de un libro; `null` si es otra. */
function parsePlainRef(ref: string): CellPosition | null {
  if (ref.length > 12) return null;
  let at = 0;
  let column = 0;
  for (; at < ref.length && at < 4; at += 1) {
    const letter = ref.charCodeAt(at) - 64;
    if (letter < 1 || letter > 26) break;
    column = column * 26 + letter;
  }
  const digits = at;
  let row = 0;
  for (; at < ref.length; at += 1) {
    const digit = ref.charCodeAt(at) - 48;
    if (digit < 0 || digit > 9) return null;
    row = row * 10 + digit;
  }
  return digits === 0 || digits === at || at - digits > 9 || ref[digits] === '0' ? null : { row, column };
}

export function parseCellRef(ref: string): CellPosition | null {
  const plain = parsePlainRef(ref);
  if (plain !== null) return plain;
  const match = /^\$?([A-Za-z]{1,7})\$?([1-9]\d{0,8})$/.exec(ref);
  if (match === null) return null;
  const column = columnIndex(match[1]);
  return column === null ? null : { row: Number(match[2]), column };
}

export interface CellRange {
  readonly from: CellPosition;
  readonly to: CellPosition;
}

export function parseRange(range: string): CellRange | null {
  const parts = range.split(':');
  if (parts.length > 2) return null;
  const first = parseCellRef(parts[0] ?? '');
  const second = parts.length === 2 ? parseCellRef(parts[1] ?? '') : first;
  if (first === null || second === null) return null;
  return {
    from: { row: Math.min(first.row, second.row), column: Math.min(first.column, second.column) },
    to: { row: Math.max(first.row, second.row), column: Math.max(first.column, second.column) },
  };
}

function emptyCell(row: number, column: number): Cell {
  return { row, column, type: 'empty', value: null, raw: '', isDate: false, isoDate: null, formula: null, cache: 'none' };
}

function compareCells(a: CellPosition, b: CellPosition): number {
  return a.row - b.row || a.column - b.column;
}

/** Memoria de una celda sin sus textos (medida: 144 bytes con un número). */
export const CELL_BYTES = 144;
/** Ranuras de una celda en la lista de entrada y en la ordenada, contando lo que sobra al crecer. */
const SLOT_BYTES = 32;

/**
 * Hoja respaldada por una sola lista de celdas ordenada; ambos formatos la comparten. Un mapa por fila
 * ocuparía más que las propias celdas en una hoja de una columna.
 */
export class GridSheet implements Sheet {
  private readonly sorted: readonly Cell[];
  readonly rowCount: number;
  readonly columnCount: number;

  constructor(
    readonly name: string,
    readonly state: Sheet['state'],
    readonly isWorksheet: boolean,
    cells: readonly Cell[],
    extent: { readonly rows: number; readonly columns: number } = { rows: 0, columns: 0 },
    readonly hasUnreadCells = false,
  ) {
    const sorted: Cell[] = [];
    let { rows: rowCount, columns: columnCount } = extent;
    let isSorted = true;
    hold(cells.length * SLOT_BYTES);
    for (const cell of cells) {
      tick();
      if (cell.type === 'empty' && cell.formula === null) continue;
      const last = sorted.at(-1);
      if (last !== undefined && compareCells(last, cell) > 0) isSorted = false;
      sorted.push(cell);
      rowCount = Math.max(rowCount, cell.row);
      columnCount = Math.max(columnCount, cell.column);
    }
    if (!isSorted) {
      sorted.sort((a, b) => {
        tick();
        return compareCells(a, b);
      });
    }
    this.sorted = sorted;
    this.rowCount = rowCount;
    this.columnCount = columnCount;
  }

  cell(row: number, column: number): Cell {
    const wanted = { row, column };
    let low = 0;
    let high = this.sorted.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const order = compareCells(this.sorted[middle], wanted);
      if (order === 0) return this.sorted[middle];
      if (order < 0) low = middle + 1;
      else high = middle - 1;
    }
    return emptyCell(row, column);
  }

  cells(): Iterable<Cell> {
    return this.sorted.values();
  }
}
