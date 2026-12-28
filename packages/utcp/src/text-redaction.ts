import { parseJson } from './parsed-json.js';
import { decodePercent, encode, NO_SECRETS, REDACTED, type SecretValues } from './secret-values.js';

/** Codificaciones anidadas que se analizan. Lo que quede más adentro se oculta entero. */
const MAX_DEPTH = 8;
const MAX_JSON_DEPTH = 64;
/** Caracteres que se pueden recorrer por cada carácter de entrada, sumando todas las capas. Al agotarse, se oculta el resto. */
const WORK_FACTOR = 64;
const BASE_WORK = 1_000_000;
/** Corchetes sin pareja tras los que se deja de buscar JSON incrustado: cada búsqueda llega al final del texto. */
const MAX_UNBALANCED = 16;

const NAME_CHARS = '\\p{L}\\p{N}\\p{M}_.-';
/** Sin nada de esto ninguna regla actúa y basta con buscar los valores conocidos: una entrada hostil trae miles de trozos así. */
const REDACTABLE = /["{[<&=:%+]|eyJ|bearer\s|basic\s|(?<!\S)-/i;
const LAST_ASSIGNMENT = new RegExp(`([${NAME_CHARS}]{1,128})["'\\]]?\\s{0,8}(?:=>|[:=])\\s{0,8}$`, 'u');
const ASSIGNMENT = new RegExp(`(?<![${NAME_CHARS}])([${NAME_CHARS}]{1,128})(["'\\\\\\]]{0,16}\\s{0,8}(?:=>|[:=])\\s{0,8}["'\\\\]{0,16})`, 'gu');
const STRUCTURE = /[=:%{}[\]<>&"\\]/;
/** Objetos y etiquetas que nombran un dato en un campo y lo llevan en otro: `{"name":"token","value":"x"}`. */
const NAME_FIELDS = ['name', 'key', 'id', 'field', 'header', 'param', 'property', 'nombre', 'campo'];
const VALUE_FIELDS = ['value', 'values', 'val', 'content', 'valor'];
const VOID_ELEMENTS = ['input', 'meta', 'link', 'img', 'br', 'hr', 'param'];

/**
 * Oculta los valores conocidos y los que delata su nombre, a través de JSON, XML/HTML, URL, formularios y
 * pares `nombre: valor`, aunque estén codificados unos dentro de otros. Es el mejor esfuerzo sobre un texto
 * ajeno: un secreto sin nombre reconocible sigue a la vista. Con `cut`, el texto se interrumpió.
 */
export function redactText(text: string, secrets: SecretValues = NO_SECRETS, cut = false): string {
  return new TextRedactor(secrets, BASE_WORK + text.length * WORK_FACTOR).redact(text, 0, cut);
}

class TextRedactor {
  constructor(private readonly secrets: SecretValues, private work: number) {}

  public redact(text: string, depth: number, cut = false): string {
    if (!this.spend(text.length)) return REDACTED;
    if (depth > MAX_DEPTH) return STRUCTURE.test(text) ? REDACTED : this.secrets.scrub(text);
    if (!REDACTABLE.test(text)) return this.secrets.scrub(text, cut);
    const json = /^\s*[{[]/.test(text) ? this.json(text, depth) : null;
    if (json !== null) return this.secrets.scrub(json);

    const shown = this.assignments(this.markup(this.secrets.scrub(text, cut), depth));
    // Después de las etiquetas: decodificar antes borraría el límite entre un atributo y su contenido.
    const decoded = decodeEntities(shown);
    const redacted = decoded === shown ? shown : this.redact(decoded, depth + 1);
    return redacted === decoded ? shown : redacted;
  }

  private spend(amount: number): boolean {
    this.work -= amount;
    return this.work >= 0;
  }

  private sensitive(name: string): boolean {
    return this.secrets.isSensitiveName(name);
  }

  /** Null si no es JSON. Devuelve el texto tal cual si no hay nada que ocultar. */
  private json(text: string, depth: number): string | null {
    // `JSON.parse` falla lento, y sin su cierre al final va a fallar.
    if (!/[}\]]/.test(text.trimEnd().at(-1) ?? '')) return null;
    const parsed = parseJson(text);
    if (parsed === null) return null;
    let changed = false;
    let keys = 0;
    const hide = (): string => {
      changed = true;
      return `"${REDACTED}"`;
    };
    const string = (value: string): string => {
      const redacted = this.redact(value, depth + 1);
      changed ||= redacted !== value;
      return JSON.stringify(redacted);
    };
    const show = (value: unknown, holder: object, key: string, level: number): string => {
      if (level > MAX_JSON_DEPTH) return hide();
      if (typeof value === 'string') return string(value);
      if (typeof value === 'number') {
        const shown = parsed.numberText(holder, key) ?? JSON.stringify(value);
        return this.secrets.scrub(shown) === shown ? shown : hide();
      }
      if (typeof value !== 'object' || value === null) return JSON.stringify(value);
      if (Array.isArray(value)) {
        const items = value as unknown[];
        return `[${items.map((item, i) => {
          const label = items[i - 1]; // ["authorization", "Bearer x"]
          const labelled = typeof label === 'string' && /^[\p{L}\p{N}_-]{1,64}$/u.test(label) && this.sensitive(label);
          return labelled && item !== null ? hide() : show(item, items, String(i), level + 1);
        }).join(',')}]`;
      }
      const entries = Object.entries(value);
      const named = entries.some(([name, item]) => typeof item === 'string' && NAME_FIELDS.includes(name.toLowerCase()) && this.sensitive(item));
      return `{${entries.map(([name, item]) => {
        keys += 1;
        const secret = item !== null && (this.sensitive(name) || (named && VALUE_FIELDS.includes(name.toLowerCase())));
        return `${string(name)}:${secret ? hide() : show(item, value, name, level + 1)}`;
      }).join(',')}}`;
    };
    const shown = show(parsed.value, parsed.root, '', 0);
    // Con una clave repetida, JSON.parse descarta un valor que sigue en el texto original.
    return changed || keys !== countKeys(text) ? shown : text;
  }

  /** Recorre cadenas entrecomilladas, corchetes y etiquetas; lo que queda entre ellos se trata palabra a palabra. */
  private markup(text: string, depth: number): string {
    const special = /["{[<]/g;
    let out = '';
    let i = 0;
    let unbalanced = 0;
    /** Lo siguiente es el valor de un nombre sensible; indica con qué comillas ocultarlo. */
    let pending: '"' | '' | null = null;
    while (i < text.length) {
      special.lastIndex = i;
      const at = special.exec(text)?.index ?? text.length;
      if (at > i) {
        let segment = text.slice(i, at);
        i = at;
        if (pending !== null && /\S/.test(segment)) {
          const quote: string = pending;
          segment = segment.replace(/^(\s*)[^\s,}\]]+/, (_whole, space: string) => `${space}${quote}${REDACTED}${quote}`);
          pending = null;
        }
        out += this.words(segment, depth);
        const assigned = LAST_ASSIGNMENT.exec(segment.slice(-160));
        if (assigned && this.sensitive(assigned[1] ?? '')) pending ??= '';
        continue;
      }
      if (text.startsWith(REDACTED, i)) {
        out += REDACTED;
        i += REDACTED.length;
        pending = null;
        continue;
      }
      const char = text[i] ?? '';
      if (char === '"') {
        const { end, closed } = stringEnd(text, i);
        const content = unescape(text.slice(i + 1, closed ? end - 1 : end));
        if (pending !== null) {
          out += `"${REDACTED}"`;
          pending = null;
        } else {
          const redacted = this.redact(content, depth + 1);
          out += redacted === content ? text.slice(i, end) : JSON.stringify(redacted).slice(0, closed ? undefined : -1);
          const colon = /\s{0,64}:\s{0,64}/y;
          colon.lastIndex = end;
          const separator = colon.exec(text)?.[0];
          if (separator !== undefined && this.sensitive(content)) {
            out += separator;
            i = end + separator.length;
            pending = '"';
            continue;
          }
        }
        i = end;
      } else if (char === '<') {
        pending = null;
        const tag = this.tag(text, i, depth);
        out += tag.shown;
        i = tag.end;
      } else {
        const wanted: boolean = pending !== null || (unbalanced < MAX_UNBALANCED && /[{[]\s{0,64}["{[\]}\d\-tfn]/y.test(text.slice(i, i + 66)));
        const end = wanted ? balancedEnd(text, i) : null;
        if (wanted && !this.spend((end ?? text.length) - i)) return out + REDACTED;
        if (wanted && end === null) unbalanced += 1;
        if (pending !== null) {
          out += `${pending}${REDACTED}${pending}`;
          pending = null;
          i = end ?? text.length;
          continue;
        }
        const json = end === null ? null : this.json(text.slice(i, end), depth);
        out += json ?? char;
        i = json === null || end === null ? i + 1 : end;
      }
    }
    return out;
  }

  /** Atributos y elementos de nombre sensible, con su contenido hasta el cierre o hasta el final si no lo hay. */
  private tag(text: string, start: number, depth: number): { shown: string; end: number } {
    const opening = /<([A-Za-z_][\w:.-]{0,127})/y;
    opening.lastIndex = start;
    const name = opening.exec(text)?.[1];
    if (name === undefined) return { shown: '<', end: start + 1 };
    const { end, closed } = tagEnd(text, start + 1 + name.length);
    const source = text.slice(start, end);
    // "a < b" o un "<" suelto no abren una etiqueta; una etiqueta cortada, sí.
    if (!closed && !/^<[\w:.-]+\s+[\w:.-]+\s*=/.test(source)) return { shown: '<', end: start + 1 };

    const attribute = /(?<![^\s"'=<>/])([^\s"'=<>/]{1,128})(\s{0,64}=\s{0,64})("[^"]*"?|'[^']*'?|[^\s"'>]+)/g;
    const labels = [...source.matchAll(attribute)].filter(([, key = '', , value = '']) =>
      NAME_FIELDS.includes(key.toLowerCase()) && this.sensitive(decodeEntities(value))).map(([, key = '']) => key.toLowerCase());
    const shown = source.replace(attribute, (whole, key: string, equals: string, value: string) => {
      const quote = /^["']/.exec(value)?.[0] ?? '';
      if (this.sensitive(key) || (labels.length > 0 && VALUE_FIELDS.includes(key.toLowerCase()))) return `${key}${equals}${quote}${REDACTED}${quote}`;
      const content = decodeEntities(quote === '' ? value : value.slice(1).replace(new RegExp(`${quote}$`), ''));
      const redacted = this.redact(content, depth + 1);
      return redacted === content ? whole : `${key}${equals}${quote}${encodeEntities(redacted)}${quote}`;
    });
    const element = name.slice(name.indexOf(':') + 1);
    const secret = this.sensitive(element) || (labels.some((label) => label !== 'id') && !VOID_ELEMENTS.includes(element.toLowerCase()));
    if (!closed || !secret || source.endsWith('/>')) return { shown, end };
    const closing = new RegExp(`</${name.replaceAll('.', '\\.')}\\s{0,64}>`, 'gi');
    closing.lastIndex = end;
    return { shown: shown + REDACTED, end: closing.exec(text)?.index ?? text.length };
  }

  private words(segment: string, depth: number): string {
    return segment.replace(/\S+/g, (word) => (/[=%+]/.test(word)
      ? word.split(/([?#&;])/).map((part) => this.pair(part, depth)).join('')
      : word));
  }

  /** `a=1`, `url=https://…` o un texto codificado. Los separadores de URL ya se han apartado: cada par se ve por sí mismo. */
  private pair(part: string, depth: number): string {
    const pieces = part.split('=');
    const named = pieces.findIndex((piece, i) => i < pieces.length - 1 && piece !== '' && this.sensitive(decodeName(piece)));
    if (named >= 0) return pieces.slice(named + 1).join('') === '' ? part : `${pieces.slice(0, named + 1).join('=')}=${REDACTED}`;
    return pieces.map((piece) => {
      if (!/[%+]/.test(piece)) return piece;
      const decoded = decodePercent(piece.replaceAll('+', ' '));
      const redacted = decoded === piece ? piece : this.redact(decoded, depth + 1);
      return redacted === decoded ? piece : encode(redacted);
    }).join('=');
  }

  /**
   * Repaso final sin gramática, para lo que las comillas sueltas, los registros o un texto cortado dejan fuera de
   * las estructuras anteriores: `nombre: valor`, `nombre=valor`, `--nombre valor`, `Bearer x`, JWT y credenciales de URL.
   */
  private assignments(text: string): string {
    const source = text
      .replace(/(?<![\w-])eyJ[\w-]{8,}\.[\w-]+(?:\.[\w-]*)?/g, REDACTED)
      .replace(/\b(bearer)(\s{1,8})[\w.~+/=-]{4,}/gi, `$1$2${REDACTED}`)
      .replace(/\b([Bb]asic\s{1,8})(?=[A-Za-z+/]*[A-Z0-9=])[A-Za-z0-9+/=]{8,}/g, `$1${REDACTED}`)
      .replace(/:\/\/[^\s/?#"'<>]{1,1024}@/g, `://${REDACTED}@`)
      .replace(/(?<!\S)(--?[\p{L}][\w-]{0,127})(\s{1,8})(?!-)\S+/gu, (whole, option: string, space: string) =>
        (this.sensitive(option) ? `${option}${space}${REDACTED}` : whole));

    if (!/[:=]/.test(source)) return source;
    ASSIGNMENT.lastIndex = 0;
    let out = '';
    let done = 0;
    for (let match = ASSIGNMENT.exec(source); match; match = ASSIGNMENT.exec(source)) {
      const [whole, name = '', separator = ''] = match;
      if (!this.sensitive(name)) continue;
      const start = match.index + whole.length;
      const value = valuePattern(separator);
      value.lastIndex = start;
      const found = value.exec(source)?.[0] ?? '';
      if (found === '') continue;
      out += source.slice(done, start) + (/^null\b/.test(found) ? found : REDACTED);
      done = start + found.length;
      ASSIGNMENT.lastIndex = done;
    }
    return out + source.slice(done);
  }
}

/** Hasta dónde llega el valor según cómo se escribió la asignación. */
function valuePattern(separator: string): RegExp {
  const quote = /(["'])$/.exec(separator)?.[1];
  if (quote !== undefined) return new RegExp(`[^${quote}\\\\\\r\\n]*`, 'y');
  if (/^["'\\\]]/.test(separator)) return /[^\s,}]+/y;
  // `Authorization: Bearer x`, `Cookie: a=1; b=2`, `clave: dos palabras`.
  if (separator.includes(':')) return /[^\r\n<]+/y;
  return /(?:(?:bearer|basic|digest|token)\s{1,8})?[^\s&;"'<>]+/iy;
}

function decodeName(name: string): string {
  let current = name;
  for (let i = 0; i < 3 && current.includes('%'); i += 1) current = decodePercent(current);
  return current;
}

function unescape(raw: string): string {
  if (!raw.includes('\\')) return raw;
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw.replace(/\\u([0-9a-f]{4})/gi, (_whole, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))).replace(/\\([^])/g, '$1');
  }
}

/** Posición tras la comilla de cierre, o el final del texto. */
function stringEnd(text: string, start: number): { end: number; closed: boolean } {
  for (let i = start + 1; i < text.length; i += 1) {
    if (text[i] === '\\') i += 1;
    else if (text[i] === '"') return { end: i + 1, closed: true };
  }
  return { end: text.length, closed: false };
}

function balancedEnd(text: string, start: number): number | null {
  let level = 0;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') i = stringEnd(text, i).end - 1;
    else if (char === '{' || char === '[') level += 1;
    else if (char === '}' || char === ']') {
      level -= 1;
      if (level === 0) return i + 1;
    }
  }
  return null;
}

function tagEnd(text: string, start: number): { end: number; closed: boolean } {
  let quote = '';
  for (let i = start; i < text.length; i += 1) {
    const char = text[i] ?? '';
    if (quote !== '') {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '>') return { end: i + 1, closed: true };
    else if (char === '<') return { end: i, closed: false };
  }
  return { end: text.length, closed: false };
}

/** Claves de un JSON válido, incluidas las repetidas que `JSON.parse` descarta. */
function countKeys(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '"') continue;
    i = stringEnd(text, i).end;
    while (/\s/.test(text[i] ?? '')) i += 1;
    if (text[i] === ':') count += 1;
    else i -= 1;
  }
  return count;
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", equals: '=', colon: ':', num: '#', quest: '?' };

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,6}));/gi, (whole, decimal?: string, hex?: string, name?: string) => {
    if (name !== undefined) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = decimal === undefined ? Number.parseInt(hex ?? '', 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function encodeEntities(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll("'", '&#39;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
