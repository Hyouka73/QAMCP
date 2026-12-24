import { performance } from 'node:perf_hooks';

import { describe, expect, it } from 'vitest';

import { tick, withBudget } from '../src/core/budget.js';
import { NumberMap, NumberSet, textKey, valueKey } from '../src/core/keys.js';
import { DEFAULT_LIMITS } from '../src/core/limits.js';
import { PdfDict } from '../src/pdf/lexer.js';

/** Textos distintos de igual longitud con el mismo prefijo, planos en memoria como los que lee el paquete. */
function similarTexts(count: number, length: number): string[] {
  const prefix = 'a'.repeat(length - 8);
  return Array.from({ length: count }, (_, i) => Buffer.from(prefix + String(i).padStart(8, '0'), 'latin1').toString('latin1'));
}

function elapsed(task: () => void): number {
  const start = performance.now();
  task();
  return performance.now() - start;
}

describe('claves que elige el documento', () => {
  it('textKey y valueKey no confunden valores distintos', () => {
    const texts = ['', 'a', '5', '~5', '~~5', '~=5', '~true', 'true', '05', '__proto__', 'constructor', ...similarTexts(20, 1_024), ...similarTexts(20, 1_025), ...similarTexts(20, 16_384), 'é'.repeat(2_000), '\ud800'.repeat(2_000), '\udc00'.repeat(2_000)];
    expect(new Set(texts.map(textKey)).size).toBe(texts.length);
    for (const text of texts) expect(textKey(`${text} `.slice(0, -1))).toBe(textKey(text));
    expect(new Set([...texts, 5, 0.5, -1, true, false].map(valueKey)).size).toBe(texts.length + 5);
    // Ninguna clave alcanza la longitud a partir de la cual V8 usa como hash la longitud, ni parece un índice.
    for (const text of texts) {
      expect(textKey(text).length).toBeLessThanOrEqual(1_025);
      expect(textKey(text)).not.toMatch(/^\d/);
    }
  });

  it('NumberMap y NumberSet se comportan como Map y Set con cualquier entero seguro', () => {
    const known = new Map<number, number>();
    const map = new NumberMap<number>();
    const set = new NumberSet();
    const keys = [0, -1, 1, 2 ** 31, 2 ** 32, -(2 ** 31), Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER];
    for (let i = 0; i < 20_000; i += 1) keys.push((i * 7_919) % 5_003, i * 2 ** 21 + 4, -i * 65_537);
    for (const [index, key] of keys.entries()) {
      expect(map.has(key)).toBe(known.has(key));
      known.set(key, index);
      map.set(key, index);
      set.add(key);
    }
    expect([map.size, set.size]).toEqual([known.size, known.size]);
    expect([...known].every(([key, value]) => map.get(key) === value && set.has(key))).toBe(true);
    expect(map.get(-2)).toBeUndefined();
  });

  // Con claves nativas, 3 800 textos tardan decenas de segundos: la cota es holgada aun con la máquina cargada.
  it.each([16_383, 16_384, 65_536])('miles de textos de %i caracteres con el mismo prefijo cuestan en proporción a su número', (length) => {
    const texts = similarTexts(length > 60_000 ? 1_000 : 3_800, length);
    const dictionary = new PdfDict();
    const ms = elapsed(() => {
      for (const [index, text] of texts.entries()) dictionary.set(text, index);
      for (const [index, text] of texts.entries()) if (dictionary.get(text) !== index) throw new Error(`Clave ${index}`);
    });
    expect(dictionary.size).toBe(texts.length);
    expect(ms).toBeLessThan(5_000);
  });

  it.each([1, 8, 8_192, 2 ** 20, 2 ** 32])('200 000 enteros en progresión de %i cuestan en proporción a su número', (step) => {
    const map = new NumberMap<number>();
    const ms = elapsed(() => {
      for (let i = 0; i < 200_000; i += 1) map.set(i * step, i);
      for (let i = 0; i < 200_000; i += 1) if (map.get(i * step) !== i) throw new Error(`Clave ${i}`);
    });
    expect(ms).toBeLessThan(3_000);
  });

  it('un bucle que cobra una unidad por vuelta y tarda mucho en cada una se corta cerca del plazo', () => {
    const slowTurn = (): void => {
      const until = performance.now() + 5;
      while (performance.now() < until);
    };
    let turns = 0;
    const run = (): void =>
      withBudget({ ...DEFAULT_LIMITS, maxEvaluationMs: 200 }, () => {
        for (; turns < 1_000; turns += 1) {
          tick();
          slowTurn();
        }
      });
    const ms = elapsed(() => expect(run).toThrow(expect.objectContaining({ code: 'LIMIT_EVALUATION_TIME' })));
    // 40 vueltas de plazo y, como mucho, 32 más hasta la siguiente lectura del reloj.
    expect(turns).toBeLessThanOrEqual(80);
    expect(ms).toBeLessThan(2_000);
  });
});
