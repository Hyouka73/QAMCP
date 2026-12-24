import { types } from 'node:util';

/** Caracteres de cadenas y claves que admite una solicitud. */
export const MAX_REQUEST_CHARACTERS = 4 * 1024 * 1024;
/**
 * Valores (escalares, listas y objetos) que admite una solicitud. Copiar la mayor admisible ocupa este proceso
 * menos de 100 ms. Rechazar un objeto con muchas más claves cuesta lo que enumerarlas: unos 260 ms con 200 000.
 */
export const MAX_REQUEST_VALUES = 50_000;
export const MAX_REQUEST_DEPTH = 32;

/**
 * Copia de una solicitud, o `null` si no es un objeto plano, es demasiado grande o contiene algo que no llegaría
 * igual al otro lado de un viaje en JSON. No basta con `JSON.stringify`, que cambia el significado en silencio:
 * `NaN` pasa a `null` (en `sheet.cell`, "vacía") y desaparecen las propiedades `undefined`, simbólicas o no
 * enumerables, también las desconocidas que el validador rechazaría. Un `Proxy` puede contestar cosas distintas a
 * cada lectura. La única diferencia admitida es `-0`, que llega como `0`: el validador no los distingue.
 */
export function copyPlainJson(value: unknown): Record<string, unknown> | null {
  let characters = 0;
  let values = 0;
  const count = (text: string): string => {
    characters += text.length;
    if (characters > MAX_REQUEST_CHARACTERS) throw notPlainJson();
    return text;
  };
  const read = (item: object, key: string | symbol, depth: number): unknown => {
    const property = Object.getOwnPropertyDescriptor(item, key);
    if (typeof key !== 'string' || property?.enumerable !== true) throw notPlainJson();
    count(key);
    // Un descriptor de acceso no tiene `value`: se rechaza como `undefined`, sin llegar a ejecutarlo.
    return copy(property.value, depth + 1);
  };
  const copyRecord = (item: object, depth: number): Record<string, unknown> => {
    const prototype: unknown = Object.getPrototypeOf(item);
    if (types.isProxy(item) || (prototype !== Object.prototype && prototype !== null)) throw notPlainJson();
    return Object.fromEntries(Reflect.ownKeys(item).map((key) => [key, read(item, key, depth)]));
  };
  const copyList = (item: readonly unknown[], depth: number): unknown[] => {
    // El tope va antes que enumerar los índices, que en una lista enorme tarda segundos. Las claves propias de una
    // lista sin huecos ni añadidos son sus índices y `length`.
    if (types.isProxy(item) || item.length > MAX_REQUEST_VALUES || Object.getPrototypeOf(item) !== Array.prototype || Reflect.ownKeys(item).length !== item.length + 1) {
      throw notPlainJson();
    }
    return Array.from({ length: item.length }, (_, index) => read(item, String(index), depth));
  };
  const copy = (item: unknown, depth: number): unknown => {
    values += 1;
    if (values > MAX_REQUEST_VALUES || depth > MAX_REQUEST_DEPTH) throw notPlainJson();
    if (item === null || typeof item === 'boolean' || Number.isFinite(item)) return item;
    if (typeof item === 'string') return count(item);
    // Lo que no es un objeto (`undefined`, funciones, símbolos…) se rechaza por su prototipo.
    return Array.isArray(item) ? copyList(item, depth) : copyRecord(item as object, depth);
  };
  try {
    return copyRecord(value as object, 0);
  } catch {
    return null;
  }
}

function notPlainJson(): TypeError {
  return new TypeError('not plain JSON');
}
