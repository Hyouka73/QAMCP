import { afterEach, describe, expect, it, vi } from 'vitest';

import { copyPlainJson, MAX_REQUEST_CHARACTERS, MAX_REQUEST_DEPTH, MAX_REQUEST_VALUES } from '../ports/document-request.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** `levels` listas, una dentro de otra. */
function nested(levels: number): unknown {
  let value: unknown = 1;
  for (let level = 0; level < levels; level += 1) value = [value];
  return value;
}

describe('copia de la solicitud', () => {
  it('fija los topes', () => {
    expect([MAX_REQUEST_CHARACTERS, MAX_REQUEST_VALUES, MAX_REQUEST_DEPTH]).toEqual([4_194_304, 50_000, 32]);
  });

  it('copia en profundidad: nada queda compartido con el original', () => {
    const original = { a: [{ b: 'c' }, null, true, false, 1.5, ''], d: {} };
    const copy = copyPlainJson(original);
    expect(copy).toEqual({ a: [{ b: 'c' }, null, true, false, 1.5, ''], d: {} });
    original.a.length = 0;
    expect(copy).toEqual({ a: [{ b: 'c' }, null, true, false, 1.5, ''], d: {} });
  });

  it('cuenta los caracteres de las cadenas y de las claves, hasta el tope justo', () => {
    const half = MAX_REQUEST_CHARACTERS / 2;
    expect(copyPlainJson({ k: 'x'.repeat(MAX_REQUEST_CHARACTERS - 1) })).not.toBeNull();
    expect(copyPlainJson({ k: 'x'.repeat(MAX_REQUEST_CHARACTERS) })).toBeNull();
    expect(copyPlainJson({ ['k'.repeat(MAX_REQUEST_CHARACTERS)]: 1 })).not.toBeNull();
    expect(copyPlainJson({ ['k'.repeat(MAX_REQUEST_CHARACTERS + 1)]: 1 })).toBeNull();
    expect(copyPlainJson({ a: { ['k'.repeat(half)]: 'x'.repeat(half) } })).toBeNull();
  });

  it('cuenta todos los valores, hasta el tope justo', () => {
    // La lista también es un valor.
    expect(copyPlainJson({ k: Array.from({ length: MAX_REQUEST_VALUES - 1 }, () => 1) })).not.toBeNull();
    expect(copyPlainJson({ k: Array.from({ length: MAX_REQUEST_VALUES }, () => 1) })).toBeNull();
    const pairs = Array.from({ length: MAX_REQUEST_VALUES / 2 }, () => [1]);
    expect(copyPlainJson({ k: pairs })).toBeNull();
    expect(copyPlainJson({ k: pairs.slice(1) })).not.toBeNull();
  });

  it('admite el anidamiento justo', () => {
    expect(copyPlainJson({ k: nested(MAX_REQUEST_DEPTH - 1) })).not.toBeNull();
    expect(copyPlainJson({ k: nested(MAX_REQUEST_DEPTH) })).toBeNull();
  });

  it('no enumera los índices de una lista que ya no cabe', () => {
    const list = Array.from({ length: MAX_REQUEST_VALUES + 1 }, () => 1);
    const enumerate = vi.spyOn(Reflect, 'ownKeys');
    expect(copyPlainJson({ k: list })).toBeNull();
    expect(enumerate.mock.calls.some(([target]) => target === list)).toBe(false);
  });

  it('la mayor solicitud admisible se copia sin detener el proceso más de unas décimas', () => {
    const wide = { k: Object.fromEntries(Array.from({ length: MAX_REQUEST_VALUES - 1 }, (_, index) => [`clave${index}`, index])) };
    const start = performance.now();
    expect(copyPlainJson(wide)).not.toBeNull();
    expect(performance.now() - start).toBeLessThan(500); // medido: menos de 100 ms
  });

  it('un Proxy, que puede contestar distinto a cada lectura, se rechaza sin leerlo', () => {
    let reads = 0;
    const handler: ProxyHandler<object> = {
      get: () => (reads += 1),
      getOwnPropertyDescriptor: () => {
        reads += 1;
        return { value: 1, enumerable: true, configurable: true };
      },
    };
    for (const value of [new Proxy({ a: 1 }, handler), { k: new Proxy({ a: 1 }, handler) }, { k: new Proxy([1], handler) }, { k: [new Proxy({}, handler)] }]) {
      expect(copyPlainJson(value)).toBeNull();
    }
    expect(reads).toBe(0);
  });

  it('rechaza dentro de una solicitud lo que JSON no conserva', () => {
    class Fechas extends Array {}
    const values = [
      undefined, Number.NaN, Infinity, 1n, Symbol('x'), () => 1, new Date(0), /x/, new Map(), Object.create({ a: 1 }), Object.assign([1], { extra: 1 }), new Array(2), Fechas.from([1]),
      { [Symbol('x')]: 1 }, Object.defineProperty({}, 'a', { value: 1, enumerable: false }), Object.defineProperty({}, 'a', { get: () => 1, enumerable: true }),
    ];
    for (const [index, value] of values.entries()) {
      expect(copyPlainJson({ k: value }), String(index)).toBeNull();
      expect(copyPlainJson({ k: [value] }), String(index)).toBeNull();
    }
    expect(copyPlainJson({ k: Object.assign(Object.create(null) as object, { a: 1 }) })).toEqual({ k: { a: 1 } });
  });

  it.each([[null], [undefined], [5], ['texto'], [true], [[]], [[{}]], [new Map()], [() => ({})]])('solo admite un objeto plano: %s', (value) => {
    expect(copyPlainJson(value)).toBeNull();
  });
});
