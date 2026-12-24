import { isSensitiveName as defaultRule, type NameMatcher } from './sensitive-names.js';

export const REDACTED = '[REDACTED]';

/**
 * Longitud mínima para buscar un valor secreto dentro de un texto. Con menos, "1" o "si" borrarían
 * media evidencia. Los valores más cortos se ocultan solo en la posición que ocupan en la petición,
 * y la evidencia informa de cuántos no se buscaron.
 */
export const MIN_SEARCHABLE_SECRET = 4;
const COMMON_LITERALS = ['true', 'false', 'null', 'undefined'];

/**
 * Valores secretos conocidos de una invocación, y la regla con la que se reconoce el nombre de los demás.
 * Se amplía si una redirección aporta credenciales nuevas.
 */
export class SecretValues {
  private readonly searchable = new Set<string>();
  private readonly skipped = new Set<string>();
  private patterns: RegExp[] | null = null;

  constructor(values: Iterable<string> = [], public readonly isSensitiveName: NameMatcher = defaultRule) {
    this.add(values);
  }

  public add(values: Iterable<string>): void {
    for (const value of values) {
      if (value === '') continue;
      if (value.length < MIN_SEARCHABLE_SECRET || COMMON_LITERALS.includes(value.toLowerCase())) this.skipped.add(value);
      else this.searchable.add(value);
    }
    this.patterns = null;
  }

  /** Valores conocidos que no se buscan en el texto por ser demasiado cortos o comunes. */
  public get notSearched(): number {
    return this.skipped.size;
  }

  /**
   * Sustituye cada aparición, sin distinguir mayúsculas (un host llega en minúsculas). Las apariciones
   * solapadas se funden: sustituir una a una dejaría a la vista el resto de la otra.
   * Con `cut`, el texto se interrumpió y puede terminar en el comienzo de un secreto.
   */
  public scrub(text: string, cut = false): string {
    this.patterns ??= [...this.searchable].flatMap(encodings).map((form) => new RegExp(escapeRegExp(form), 'gi'));
    const ranges: [number, number][] = [];
    for (const pattern of this.patterns) {
      pattern.lastIndex = 0;
      for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
        ranges.push([match.index, match.index + match[0].length]);
        pattern.lastIndex = match.index + 1;
      }
    }
    if (cut) {
      const start = this.partialTail(text);
      if (start < text.length) ranges.push([start, text.length]);
    }
    ranges.sort((a, b) => a[0] - b[0]);
    let out = '';
    let end = 0;
    for (const [from, to] of ranges) {
      if (from >= end) out += text.slice(end, from) + REDACTED;
      end = Math.max(end, to);
    }
    return out + text.slice(end);
  }

  /** Inicio del sufijo que coincide con el comienzo de algún secreto, o la longitud del texto. */
  private partialTail(text: string): number {
    let longest = 0;
    for (const form of [...this.searchable].flatMap(encodings)) {
      for (let size = Math.min(form.length - 1, text.length); size > longest && size >= MIN_SEARCHABLE_SECRET; size -= 1) {
        if (text.endsWith(form.slice(0, size))) longest = size;
      }
    }
    return text.length - longest;
  }
}

export const NO_SECRETS = new SecretValues();

/** Formas en que un valor aparece al viajar por una URL o dentro de JSON. Otras codificaciones no se cubren. */
function encodings(value: string): string[] {
  const json = JSON.stringify(value).slice(1, -1);
  const ascii = json.replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const percent = encode(value);
  const form = new URLSearchParams([['', value]]).toString().slice(1);
  return [...new Set([value, json, ascii, json.replaceAll('/', '\\/'), percent, encodeURI(replaceLoneSurrogates(value)), percent.replaceAll('%20', '+'), form])];
}

function replaceLoneSurrogates(text: string): string {
  return text.replace(/\p{Surrogate}/gu, '\ufffd');
}

export function encode(text: string): string {
  return encodeURIComponent(replaceLoneSurrogates(text));
}

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
}

/** Bytes de `%XX` a texto, tramo a tramo: un `%` suelto no impide decodificar el resto. */
export function decodePercent(text: string): string {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => Buffer.from(run.replaceAll('%', ''), 'hex').toString('utf8'));
}
