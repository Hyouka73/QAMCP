/**
 * Contenedores indexados por claves que elige el documento. `Map` y `Set` nativos solo son lineales si las
 * claves se reparten bien, y un documento puede hacer que no:
 *
 * - V8 no calcula el hash de una cadena de 16 384 caracteres o más: usa su longitud. Miles de cadenas largas
 *   de igual longitud caen en el mismo cubo y cada operación las compara una a una.
 * - Las cadenas que parecen un índice (`"8192"`) y los números usan un hash sin sal, y se pueden elegir para
 *   que coincidan.
 *
 * Regla: toda clave de texto pasa por `textKey` y toda clave numérica usa `NumberMap`. Las claves que son
 * objetos no necesitan defensa: su hash es aleatorio.
 */

import { createHash, randomInt } from 'node:crypto';

import { onCallEnd, tick } from './budget.js';

/** A partir de aquí una cadena se sustituye por su resumen; muy por debajo del umbral de V8. */
const MAX_PLAIN_KEY = 1_024;
/** Últimos textos largos resumidos: un millón de celdas pueden compartir una cadena de 1 MiB. */
const MAX_RECENT = 4;

let recent: { readonly text: string; readonly key: string }[] = [];
onCallEnd(() => {
  recent = [];
});

function longKey(text: string): string {
  // Con la misma cadena la comparación es inmediata; con otra de igual longitud cuesta mucho menos que resumirla.
  for (const known of recent) if (known.text === text) return known.key;
  tick(text.length >> 3);
  const key = `~#${createHash('sha256').update(text, 'utf16le').digest('base64')}`;
  recent = [{ text, key }, ...recent.slice(0, MAX_RECENT - 1)];
  return key;
}

/** Clave equivalente a `text` para un `Map` o `Set`: dos textos distintos nunca dan la misma. */
export function textKey(text: string): string {
  if (text.length > MAX_PLAIN_KEY) return longKey(text);
  const first = text.charCodeAt(0);
  // Un dígito inicial podría ser un índice; la virgulilla marca las claves transformadas.
  return (first >= 0x30 && first <= 0x39) || first === 0x7e ? `~${text}` : text;
}

/** Como `textKey`, para valores de celda: `"5"`, `5` y `true` son claves distintas. */
export function valueKey(value: string | number | boolean): string {
  return typeof value === 'string' ? textKey(value) : typeof value === 'number' ? `~=${value}` : `~${value}`;
}

// Sal por proceso: el documento no puede calcular qué claves coinciden. Los multiplicadores son impares para
// que la mezcla sea biyectiva sobre 32 bits.
const SALTS = [randomInt(2 ** 32), randomInt(2 ** 32)] as const;
const FACTORS = [randomInt(2 ** 31) * 2 + 1, randomInt(2 ** 31) * 2 + 1, randomInt(2 ** 31) * 2 + 1] as const;

function mix(key: number): number {
  const high = Math.imul((key / 0x1_0000_0000) ^ SALTS[1], FACTORS[1]);
  let hash = Math.imul((key >>> 0) ^ SALTS[0], FACTORS[0]);
  hash ^= hash >>> 15;
  hash = Math.imul(hash ^ high ^ (high >>> 13), FACTORS[2]);
  return hash ^ (hash >>> 16);
}

const FIRST_SLOTS = 16;

/** Mapa con claves enteras (hasta 2^53) y hash con sal. No admite borrar entradas sueltas. */
export class NumberMap<V> {
  /** Posición más uno en `keys` y `values`; 0 si está libre. Direccionamiento abierto, a media carga como mucho. */
  private slots = new Int32Array(FIRST_SLOTS);
  private keys = new Float64Array(FIRST_SLOTS / 2);
  private values: V[] = [];

  get size(): number {
    return this.values.length;
  }

  private find(key: number): number {
    const mask = this.slots.length - 1;
    let at = mix(key) & mask;
    while (this.slots[at] !== 0 && this.keys[this.slots[at] - 1] !== key) at = (at + 1) & mask;
    return at;
  }

  has(key: number): boolean {
    return this.slots[this.find(key)] !== 0;
  }

  get(key: number): V | undefined {
    const index = this.slots[this.find(key)];
    return index === 0 ? undefined : this.values[index - 1];
  }

  set(key: number, value: V): void {
    const at = this.find(key);
    if (this.slots[at] !== 0) {
      this.values[this.slots[at] - 1] = value;
      return;
    }
    this.keys[this.values.length] = key;
    this.values.push(value);
    this.slots[at] = this.values.length;
    if (this.values.length === this.keys.length) this.grow();
  }

  private grow(): void {
    const { keys } = this;
    tick(keys.length >> 3);
    this.slots = new Int32Array(this.slots.length * 2);
    this.keys = new Float64Array(keys.length * 2);
    this.keys.set(keys);
    for (let index = 0; index < keys.length; index += 1) this.slots[this.find(keys[index])] = index + 1;
  }
}

/** Conjunto de enteros con la misma defensa que `NumberMap`. */
export class NumberSet {
  private readonly known = new NumberMap<true>();

  get size(): number {
    return this.known.size;
  }

  has(key: number): boolean {
    return this.known.has(key);
  }

  add(key: number): void {
    this.known.set(key, true);
  }
}
