/**
 * Secretos que se reconocen por su forma (`Bearer x`, un JWT, una clave de API) o por el nombre que llevan pegado
 * (`password: x`, `?token=x`, `--password x`). Los que se cuentan con palabras los reconoce `credential-text.ts`.
 */
import { isBusinessCodeName } from './business-code.js';

export const REDACTED = '[REDACTED]';
/** Tramo de un texto, `[inicio, fin)`. */
export type Range = readonly [start: number, end: number];

const SENSITIVE_VARIABLE_STEMS = [
  'authorization', 'cookie', 'apikey', 'accesskey', 'privatekey', 'authkey', 'secret', 'token',
  'password', 'passwd', 'pwd', 'passphrase', 'credential', 'credencial', 'signature',
  'sessionid', 'sessid', 'storagestate', 'localstorage', 'sessionstorage',
  'samlresponse', 'samlrequest', 'contrasena', 'contrasenia',
] as const;

const SENSITIVE_VARIABLE_WORDS: ReadonlySet<string> = new Set([
  'auth', 'oauth', 'jwt', 'sig', 'ticket', 'session', 'sid', 'otp', 'totp', 'pin', 'nip', 'cvv', 'cvc', 'passcode',
  'bearer', 'assertion', 'clave', 'claves', 'firma', 'sesion',
]);

const SENSITIVE_VARIABLE_LAST_WORDS: ReadonlySet<string> = new Set(['key', 'keys', 'pass']);

const SENSITIVE_CODE_CONTEXT: ReadonlySet<string> = new Set([
  'access', 'verification', 'device', 'user', 'reset', 'login', 'recovery', 'verifier',
  'mfa', 'sms', 'otp', 'auth', 'security',
]);

const SECRET_VALUE_PATTERN = new RegExp([
  String.raw`\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}`,
  String.raw`\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]*)?`,
  String.raw`-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----`,
  String.raw`[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/?#'"<>@]{1,1024}@`,
  String.raw`\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,})\b`,
  String.raw`\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}\b`,
  String.raw`\bxox[baprs]-[A-Za-z0-9-]{10,}\b`,
  String.raw`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`,
  String.raw`\bsk-(?:ant|proj)-[A-Za-z0-9_-]{8,}`,
  String.raw`\bAIza[0-9A-Za-z_-]{20,}`,
].join('|'), 'gi');

const URL_PAIR_PATTERN = /[?&#;]([^=&#;\s]{1,128})=([^&#;\s]+)/g;
/** `nombre: valor`, también con adornos de Markdown, entre paréntesis o tras una barra. */
const INLINE_PAIR_PATTERN = /(?<![\p{L}\p{N}_.-])([\p{L}\p{N}_.-]{1,128})["'`*_)]{0,4}\s{0,8}[:=][*_]{0,3}\s{0,8}["'`*_(]{0,3}(?=[^\s"',}\]])/gu;
const OPTION_PATTERN = /(?<![\p{L}\p{N}_-])--([\p{L}][\w-]{0,127})\s{1,8}(?![-<])[^\s"'`]*["']?[^\s"'`]+/gu;
const ELEMENT_PATTERN = /<([\p{L}_][\p{L}\p{N}_:.-]{0,127})(?:\s[^<>]{0,256})?>\s{0,8}([^\s<][^<]*)<\//gu;

function variableWordsOf(name: string): string[] {
  return name.normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter(word => word !== '');
}

function safeDecodeComponent(raw: string): string {
  if (!raw.includes('%')) return raw;
  try { return decodeURIComponent(raw); } catch { return raw; }
}

export function isSensitiveModuleVariableName(name: string): boolean {
  const words = variableWordsOf(name);
  if (words.length === 0) return false;
  const joined = words.join('');
  if (SENSITIVE_VARIABLE_STEMS.some(stem => joined.includes(stem))) return true;
  if (words.some(word => SENSITIVE_VARIABLE_WORDS.has(word))) return true;
  if (SENSITIVE_VARIABLE_LAST_WORDS.has(words[words.length - 1])) return true;
  return words.includes('code') && (words.length === 1 || words.some(word => SENSITIVE_CODE_CONTEXT.has(word)));
}

/** Lo que se escribe tras un nombre para decir cómo es el dato, no cuál es: «Token: obligatorio». */
const DESCRIPTION = /^(?:obligatori[oa]s?|opcional(?:es)?|requerid[oa]s?|necesari[oa]s?|incorrect[oa]s?|inv[aá]lid[oa]s?|err[oó]ne[oa]s?|vac[ií][oa]s?|required|optional|mandatory|incorrect|invalid|wrong|empty|true|false|null)(?=$|[\s,;.)|*_])/iu;
/** Un código de salida o de error, no uno de acceso: `code: 1`, `code: 'ENOENT'`. */
const PLAIN_CODE = /^(?:\d{1,3}|[A-Z][A-Z_]{2,})(?![\p{L}\p{N}_-])/u;
/** Un código de catálogo: mayúsculas y cifras. */
const BUSINESS_VALUE = /^[\p{Lu}\d][\p{Lu}\d.-]{0,30}(?=$|[\s,;)])/u;
const DURATION = /^\d{1,4}\s?(?:s|seg|segundos?|min|minutos?|h|horas?|d[ií]as?|semanas?|meses|seconds?|minutes?|hours?|days?)(?![\p{L}\d])/iu;
const FIELD_LABEL = /^[\p{L}\p{N} ]{1,40}:(?!\S)/u;

/** En un texto corriente, un nombre sensible puede no llevar un secreto. En una variable, sí se da por hecho. */
function isPlainPair(text: string, name: string, value: number): boolean {
  if (DESCRIPTION.test(text.slice(value, value + 40))) return true;
  const word = name.toLowerCase();
  if (word === 'key' || word === 'data-key' || /^(?:module|project|case|execution|requirement|scope)_key$/.test(word) || /^(?:qap|blocked|assertion)_/.test(word)) return true;
  if (name === 'PASS') return /^\d{1,4}(?![\p{L}\p{N}])/u.test(text.slice(value, value + 8));
  if (word === 'code') return PLAIN_CODE.test(text.slice(value, value + 40));
  // «clave_banco: 012», como «Clave de banco: 012».
  if (isBusinessCodeName(variableWordsOf(name).join(' ')) && BUSINESS_VALUE.test(text.slice(value, value + 40))) return true;
  // «Inicio de sesión: pantalla de acceso». Un identificador de sesión lleva cifras, pero «sesión: 15 minutos» es un plazo.
  if (DURATION.test(text.slice(value, value + 40))) return true;
  // «Firma: electrónica», «Ticket: 4431». Una firma digital o un tique de acceso son largos.
  const short = text.slice(value, value + 14);
  if ((word === 'firma' && /^\p{L}{4,12}(?=$|[\s,.;)])/u.test(short)) || (word === 'ticket' && /^\d{1,6}(?=$|[\s,.;)])/.test(short))) return true;
  return (word === 'sesión' || word === 'sesion') && /^[^\s\d]{1,40}(?:\s|$)/.test(text.slice(value, value + 41));
}

/** Dónde hay un secreto con nombre o forma reconocibles. `strict` no admite las excepciones de un texto corriente. */
export function* secretMatches(text: string, strict: boolean): Generator<Range> {
  const shaped = new RegExp(SECRET_VALUE_PATTERN);
  for (let match = shaped.exec(text); match; match = shaped.exec(text)) {
    if (match[0].startsWith('-----')) {
      const close = text.indexOf('-----END', match.index);
      shaped.lastIndex = close < 0 ? text.length : close + 8;
    }
    yield [match.index, shaped.lastIndex];
  }
  if (/[?&#;]/.test(text)) {
    for (const match of text.matchAll(URL_PAIR_PATTERN)) {
      const [whole, name = '', value = ''] = match;
      if (value !== REDACTED && value !== '%5BREDACTED%5D' && isSensitiveModuleVariableName(safeDecodeComponent(name))) {
        yield [match.index, match.index + whole.length];
      }
    }
  }
  if (/[:=]/.test(text)) {
    const pair = new RegExp(INLINE_PAIR_PATTERN);
    let line = -1;
    const rest = /[^\s"',}\]]+/y;
    for (let match = pair.exec(text); match; match = pair.exec(text)) {
      const [whole, name = ''] = match;
      const at = match.index + whole.length;
      if (text.startsWith('[REDACTED', at) || !isSensitiveModuleVariableName(safeDecodeComponent(name))) continue;
      if (!strict && isPlainPair(text, name, at)) continue;
      const nextLine = whole.includes('\n');
      // «Contraseña:» y «Usuario:» en líneas seguidas son dos campos vacíos.
      if (!strict && nextLine && FIELD_LABEL.test(text.slice(at, at + 48))) continue;
      rest.lastIndex = at;
      rest.exec(text);
      // El final de línea se busca una sola vez por línea: hacerlo en cada par sería cuadrático.
      if (line < rest.lastIndex) line = endOfLine(text, rest.lastIndex);
      const end = valueEnd(text, at, rest.lastIndex, nextLine, line);
      yield [match.index, end];
      pair.lastIndex = Math.max(end, at);
    }
  }
  if (text.includes('--')) {
    for (const match of text.matchAll(OPTION_PATTERN)) {
      if (isSensitiveModuleVariableName(match[1] ?? '')) yield [match.index, match.index + match[0].length];
    }
  }
  if (text.includes('</')) {
    for (const match of text.matchAll(ELEMENT_PATTERN)) {
      const [whole, name = '', value = ''] = match;
      if (!value.startsWith(REDACTED) && (strict || !/^(?:code|key)$/i.test(name)) && isSensitiveModuleVariableName(name)) yield [match.index, match.index + whole.length];
    }
  }
}

function endOfLine(text: string, from: number): number {
  const at = text.indexOf('\n', from);
  return at < 0 ? text.length : at;
}

/** Un valor puede seguir en otras líneas: una lista, un bloque de YAML, unas comillas sin cerrar o una barra final. */
function valueEnd(text: string, start: number, end: number, nextLine: boolean, line: number): number {
  const quote = text[start - 1] ?? '';
  if (quote === '"' || quote === "'") {
    const close = text.indexOf(quote, start);
    return close < 0 ? text.length : close + 1;
  }
  if (!nextLine && /[\p{L}\p{N}]/u.test(text.slice(start, end)) && !/\\\s{0,8}$/.test(text.slice(Math.max(end - 1, line - 8), line))) return end;
  const blank = /\n[^\S\n]*\n/g;
  blank.lastIndex = end;
  return blank.exec(text)?.index ?? text.length;
}
