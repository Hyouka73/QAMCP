import { hold, tick } from './budget.js';

/** Un rango y sus copias al ordenar y recortar. */
const RANGE_BYTES = 160;

export interface NumericRange {
  readonly low: number;
  readonly high: number;
}

/**
 * Prepara rangos para búsqueda binaria. Si se solapan (entrada mal formada), cada uno se recorta
 * donde empieza el siguiente: así el coste de búsqueda no depende de cuántos rangos traiga el archivo.
 */
export function disjointRanges<T extends NumericRange>(ranges: readonly T[]): T[] {
  hold(ranges.length * RANGE_BYTES);
  tick(ranges.length);
  const isSorted = ranges.every((range, index) => index === 0 || ranges[index - 1].low <= range.low);
  const sorted = isSorted ? ranges : [...ranges].sort((a, b) => {
    tick();
    return a.low - b.low;
  });
  return sorted.map((range, index) => {
    const next = sorted[index + 1];
    return next !== undefined && next.low <= range.high ? { ...range, high: next.low - 1 } : range;
  });
}

export function findRange<T extends NumericRange>(sorted: readonly T[], value: number): T | undefined {
  let low = 0;
  let high = sorted.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const range = sorted[middle];
    if (value < range.low) high = middle - 1;
    else if (value > range.high) low = middle + 1;
    else return range;
  }
  return undefined;
}
