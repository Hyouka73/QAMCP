import { sha256Hex } from './json.js';
import { decodePercent, encode, NO_SECRETS, REDACTED, type SecretValues } from './secret-values.js';
import { redactText } from './text-redaction.js';

export { MIN_SEARCHABLE_SECRET, REDACTED, SecretValues } from './secret-values.js';
export { createNameMatcher, isCredentialName, isSensitiveName, type NameMatcher } from './sensitive-names.js';
export { redactText } from './text-redaction.js';

const HIDDEN = encodeURIComponent(REDACTED);
const INVALID_URL = '[INVALID_URL]';

/**
 * URL que aporta el llamador o el contrato: conserva lo que no es sensible. Oculta las credenciales, y los valores
 * conocidos o de nombre sensible en ruta, consulta y fragmento.
 */
export function redactUrl(raw: string, secrets: SecretValues = NO_SECRETS): string {
  if (!URL.canParse(raw)) return INVALID_URL;
  const [, authority = '', path = '', query = '', fragment = ''] =
    /^((?:[a-z][a-z0-9+.-]*:)?(?:[\\/]{2,}[^\\/?#]*)?)([^?#]*)(\?[^#]*)?(#[^]*)?$/i.exec(new URL(raw).href) ?? [];
  return secrets.scrub(authority.replace(/^([^\\/]*[\\/]{2,})[^]*@/, '$1'))
    + path.split('/').map((segment) => redactComponent(segment, secrets)).join('/')
    + redactPairs(query, secrets)
    + redactPairs(fragment, secrets);
}

/** `?a=1&b=2`, `#a=1` o `#/ruta?a=1`: conserva los separadores y todo lo que no se redacta. */
function redactPairs(text: string, secrets: SecretValues): string {
  return text.split(/([?#&;])/).map((part) => {
    const separator = part.indexOf('=');
    if (separator < 0) return redactComponent(part, secrets);
    const name = part.slice(0, separator);
    const value = secrets.isSensitiveName(decodePercent(name)) ? HIDDEN : redactComponent(part.slice(separator + 1), secrets);
    return `${redactComponent(name, secrets)}=${value}`;
  }).join('');
}

function redactComponent(text: string, secrets: SecretValues): string {
  for (const decoded of [decodePercent(text), decodePercent(text.replaceAll('+', ' '))]) {
    const redacted = redactText(decoded, secrets);
    if (redacted !== decoded) return encode(redacted);
  }
  return text;
}

/**
 * URL que emite el servidor (`Location`, `Link`…). El llamador no puede señalar sus secretos y el nombre no siempre
 * los delata: se conservan esquema, host, puerto, ruta y nombres de parámetro, y se ocultan todos los valores de la
 * consulta y el fragmento entero. De la ruta y los nombres se oculta además lo que parece un identificador opaco.
 */
export function redactServerUrl(raw: string, secrets: SecretValues, base?: string): string {
  if (!URL.canParse(raw, base)) return INVALID_URL;
  const url = new URL(raw, base);
  const scheme = isReadable(url.protocol.slice(0, -1), secrets) ? url.protocol : `${REDACTED}:`;
  if (!url.href.startsWith(`${url.protocol}//`)) return `${scheme}${HIDDEN}`;
  // Fuera de HTTP el "host" no pasa por DNS y puede ser cualquier texto.
  const web = url.protocol === 'http:' || url.protocol === 'https:';
  const host = web || url.host === '' || isReadable(url.hostname, secrets) ? secrets.scrub(url.host) : HIDDEN;
  let afterSensitive = false;
  const path = url.pathname.split('/').map((segment) => {
    const text = decodeFully(segment);
    const plain = /^[\p{L}\p{M}\p{N}\s._~-]*$/u.test(text) && isReadable(text, secrets)
      && !(afterSensitive && !/^(?:[a-z]{1,24}(?:[-_.]|$))*$/.test(text)); // `/token/Ab3` sí; `/auth/callback` no.
    afterSensitive = secrets.isSensitiveName(text);
    return plain ? segment : HIDDEN;
  }).join('/');
  const query = url.search.slice(1).split(/([&;])/).map((part) => {
    if (part === '' || part === '&' || part === ';') return part;
    const separator = part.indexOf('=');
    if (separator < 0) return HIDDEN;
    const name = decodeFully(part.slice(0, separator));
    const plain = /^[\p{L}\p{M}\p{N}_.$[\]-]{1,64}$/u.test(name) && isReadable(name, secrets);
    return `${plain ? part.slice(0, separator) : HIDDEN}=${HIDDEN}`;
  }).join('');
  return `${scheme}//${host}${path}${query === '' ? '' : `?${query}`}${url.hash === '' ? '' : `#${HIDDEN}`}`;
}

function decodeFully(text: string): string {
  let current = text;
  for (let i = 0; i < 4 && current.includes('%'); i += 1) current = decodePercent(current);
  return current; // Si aún queda un "%", no pasará por texto llano.
}

/**
 * Falso si contiene un valor conocido o un tramo con aspecto de identificador opaco: ocho o más caracteres con
 * alguna cifra (`a8f3c2d1`, un UUID) o 25 o más sin separador. Es una heurística: `/invitar/perro` se considera legible.
 */
function isReadable(text: string, secrets: SecretValues): boolean {
  return secrets.scrub(text) === text
    && !text.split(/[^\p{L}\p{M}\p{N}]+/u).some((chunk) => chunk.length >= 25 || (chunk.length >= 8 && /\p{N}/u.test(chunk)));
}

/** Credenciales y parámetros sensibles que trae una URL ajena, para buscarlos también en el resto de la evidencia. */
export function secretsInUrl(raw: string, secrets: SecretValues = NO_SECRETS): string[] {
  if (!URL.canParse(raw)) return [];
  const url = new URL(raw);
  const found = [url.username, url.password].map(decodePercent);
  for (const part of `${url.search}&${url.hash}`.split(/[?#&;]/)) {
    const separator = part.indexOf('=');
    if (separator > 0 && secrets.isSensitiveName(decodePercent(part.slice(0, separator)))) {
      found.push(decodePercent(part.slice(separator + 1).replaceAll('+', ' ')));
    }
  }
  return found;
}

/** Secretos que transporta una cabecera: el valor, la credencial tras el esquema, el par de Basic y cada cookie. */
export function secretsInHeader(name: string, value: string): string[] {
  const found = [value];
  const [, scheme = '', credential = ''] = /^(\S+)\s+(.+)$/.exec(value) ?? [];
  if (name === 'cookie') {
    for (const pair of value.split(';')) found.push(pair.slice(pair.indexOf('=') + 1).trim());
  } else if (credential) {
    found.push(credential);
    if (scheme.toLowerCase() === 'basic') {
      const pair = Buffer.from(credential, 'base64').toString('utf8');
      found.push(pair, pair.slice(pair.indexOf(':') + 1));
    }
  }
  return found;
}

/** Cabeceras de la petición: las fijan el contrato y el llamador, así que basta con ocultar lo sensible. */
export function redactRequestHeaders(
  headers: Readonly<Record<string, string>>,
  secrets: SecretValues,
  alwaysSecret: readonly string[],
): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [
    secrets.scrub(name), alwaysSecret.includes(name) || secrets.isSensitiveName(name) ? REDACTED : redactText(value, secrets),
  ]));
}

const HTTP_DATE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;
const DIGITS = /^\d{1,15}$/;
const CACHE_DIRECTIVE = '(?:no-store|no-cache|no-transform|must-revalidate|proxy-revalidate|must-understand|public|private|immutable|(?:max-age|s-maxage|stale-while-revalidate|stale-if-error)=\\d{1,15})';
/** Cabeceras que se muestran, y solo si su valor tiene la forma prevista. */
const SHOWN_HEADERS: Readonly<Record<string, readonly RegExp[]>> = {
  'content-type': [/^(?:application|audio|font|image|message|model|multipart|text|video)\/[a-z][a-z.+-]{0,63}(?:\s*;\s*charset="?(?:utf-?\d{1,2}|us-ascii|iso-8859-\d{1,2}|windows-\d{3,4})"?)?$/i],
  'content-length': [DIGITS],
  'content-encoding': [/^(?:gzip|br|deflate|zstd|compress|identity)$/i],
  'content-language': [/^[a-z]{2,3}(?:-[a-z]{2,4})?$/i],
  date: [HTTP_DATE],
  'last-modified': [HTTP_DATE],
  expires: [HTTP_DATE, /^(?:0|-1)$/],
  age: [DIGITS],
  'retry-after': [DIGITS, HTTP_DATE],
  'cache-control': [new RegExp(`^${CACHE_DIRECTIVE}(?:\\s*,\\s*${CACHE_DIRECTIVE})*$`, 'i')],
  allow: [/^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|TRACE|CONNECT)(?:\s*,\s*(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|TRACE|CONNECT))*$/],
  // Opaca por definición: es la única cabecera mostrada cuyo contenido no se puede comprobar.
  etag: [/^(?:W\/)?"[\x21\x23-\x7e]{0,128}"$/],
};

/**
 * Cabeceras de la respuesta. Las conocidas y bien formadas se muestran, con sus URL saneadas. Las de nombre sensible
 * o con un valor conocido se ocultan sin más. Del resto quedan el nombre, la longitud y la huella.
 */
export function redactResponseHeaders(headers: Readonly<Record<string, string>>, secrets: SecretValues, base: string): Record<string, string> {
  const shown: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    let label = isReadable(name, secrets) ? name : REDACTED;
    for (let i = 2; Object.hasOwn(shown, label); i += 1) label = `${REDACTED} ${i}`;
    shown[label] = redactResponseHeader(name, value, secrets, base);
  }
  return shown;
}

function redactResponseHeader(name: string, value: string, secrets: SecretValues, base: string): string {
  if (secrets.isSensitiveName(name)) return REDACTED;
  const withUrl = redactUrlHeader(name, value, secrets, base);
  if (withUrl !== null) return withUrl;
  if (secrets.scrub(value) !== value) return REDACTED;
  if (SHOWN_HEADERS[name]?.some((pattern) => pattern.test(value))) return value;
  return `[OMITTED bytes=${Buffer.byteLength(value)} sha256=${sha256Hex(value)}]`;
}

/** Null si la cabecera no lleva una URL o no tiene la forma prevista. */
function redactUrlHeader(name: string, value: string, secrets: SecretValues, base: string): string | null {
  if (name === 'location' || name === 'content-location') return redactServerUrl(value, secrets, base);
  if (name === 'refresh') {
    const [, delay, rest = ''] = /^\s*(\d{1,9})(?:\.\d*)?\s*(?:[;,]\s*([^]*))?$/.exec(value) ?? [];
    if (delay === undefined) return null;
    const target = rest.replace(/^url\s*=\s*/i, '').replace(/^(["'])([^]*)\1\s*$/, '$2');
    return target === '' ? delay : `${delay};url=${redactServerUrl(target, secrets, base)}`;
  }
  if (name !== 'link') return null;
  const links: string[] = [];
  const entry = /\s*<([^<>]*)>((?:\s*;\s*[\w*-]+\s*=\s*(?:"[^"]*"|[^\s",;]+))*)\s*(?:,|$)/y;
  while (entry.lastIndex < value.length) {
    const match = entry.exec(value);
    if (!match) return null;
    const rel = /;\s*rel\s*=\s*"?(next|prev|previous|first|last|self|canonical|alternate|preload|preconnect|stylesheet|describedby)"?\s*(?:;|$)/i.exec(match[2] ?? '')?.[1];
    links.push(`<${redactServerUrl(match[1] ?? '', secrets, base)}>${rel === undefined ? '' : `; rel="${rel.toLowerCase()}"`}`);
  }
  return links.length === 0 ? null : links.join(', ');
}

/** Tipo de contenido declarado, solo si tiene la forma prevista. */
export function shownContentType(value: string | undefined, secrets: SecretValues): string | null {
  if (value === undefined || secrets.scrub(value) !== value) return null;
  return SHOWN_HEADERS['content-type']?.some((pattern) => pattern.test(value)) ? value : null;
}
