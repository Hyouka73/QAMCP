/**
 * Redacción de secretos en los textos que QAP muestra: la usan `module_context`, las demás herramientas que devuelven
 * texto de documentos o de la memoria del proyecto, el CLI, el visor y los reportes. Reconoce un secreto por el nombre
 * que lo acompaña (`password: x`, `?token=x`, «la contraseña es x») o por su forma (`Bearer x`, un JWT…).
 *
 * En una variable oculta el valor entero. En los demás textos, la frase que lleva el secreto: el resto se conserva.
 * Solo cambia lo que se muestra: los datos guardados en `.qa` y en la base de QAP siguen como estaban.
 */

import { describedSecrets, sentencesOf, type Range } from './described-secret.js';

export const REDACTED_MODULE_VARIABLE = '[REDACTED]';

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
const DESCRIPTION = /^(?:obligatori[oa]s?|opcional(?:es)?|requerid[oa]s?|necesari[oa]s?|required|optional|mandatory|true|false|null)(?=$|[\s,;.)|*_])/iu;
/** Un código de salida o de error, no uno de acceso: `code: 1`, `code: 'ENOENT'`. */
const PLAIN_CODE = /^(?:\d{1,3}|[A-Z][A-Z_]{2,})(?![\p{L}\p{N}_-])/u;
const FIELD_LABEL = /^[\p{L}\p{N} ]{1,40}:(?!\S)/u;

/** En un texto corriente, un nombre sensible puede no llevar un secreto. En una variable, sí se da por hecho. */
function isPlainPair(text: string, name: string, value: number): boolean {
  if (DESCRIPTION.test(text.slice(value, value + 40))) return true;
  const word = name.toLowerCase();
  if (word === 'key' || word === 'data-key' || /^(?:qap|blocked)_/.test(word)) return true;
  if (name === 'PASS') return /^\d{1,4}(?![\p{L}\p{N}])/u.test(text.slice(value, value + 8));
  if (word === 'code') return PLAIN_CODE.test(text.slice(value, value + 40));
  // «Inicio de sesión: pantalla de acceso». Un identificador de sesión lleva cifras.
  return (word === 'sesión' || word === 'sesion') && /^[^\s\d]{1,40}(?:\s|$)/.test(text.slice(value, value + 41));
}

/** Dónde hay un secreto con nombre o forma reconocibles. `strict` no admite las excepciones de un texto corriente. */
function* secretMatches(text: string, strict: boolean): Generator<Range> {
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
      if (value !== REDACTED_MODULE_VARIABLE && value !== '%5BREDACTED%5D' && isSensitiveModuleVariableName(safeDecodeComponent(name))) {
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
      if (!value.startsWith(REDACTED_MODULE_VARIABLE) && (strict || !/^(?:code|key)$/i.test(name)) && isSensitiveModuleVariableName(name)) yield [match.index, match.index + whole.length];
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

function isSensitiveVariableText(text: string): boolean {
  if (text === '' || text === REDACTED_MODULE_VARIABLE) return false;
  const composed = text.normalize('NFC');
  return !secretMatches(composed, true).next().done || !describedSecrets(composed).next().done;
}

/** Oculta cada frase que lleva un secreto. Devuelve el texto tal cual si no hay ninguno. */
function redactSentences(text: string): string {
  if (text === REDACTED_MODULE_VARIABLE) return text;
  // La ñ y los acentos pueden llegar como dos caracteres, por ejemplo al copiar de un PDF.
  const composed = text.normalize('NFC');
  const found = [...secretMatches(composed, false), ...describedSecrets(composed)].sort((a, b) => a[0] - b[0]);
  if (found.length === 0) return text;
  let out = '';
  let shown = 0;
  let next = 0;
  let reach = -1;
  for (const [start, end] of sentencesOf(composed)) {
    // Un secreto que ocupa varias líneas deja una sola marca.
    const continues = reach > start;
    for (let range = found[next]; range !== undefined && range[0] < end; range = found[++next]) reach = Math.max(reach, range[1]);
    if (reach <= start) continue;
    if (!continues) out += composed.slice(shown, start) + REDACTED_MODULE_VARIABLE;
    shown = end;
  }
  return out + composed.slice(shown);
}

function hasSensitiveVariableContent(value: unknown, depth = 0): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return isSensitiveVariableText(value);
  if (typeof value !== 'object') return false;
  if (depth > 8) return true;
  if (Array.isArray(value)) return value.some(item => hasSensitiveVariableContent(item, depth + 1));
  return Object.entries(value as Record<string, unknown>).some(
    ([key, item]) => isSensitiveModuleVariableName(key) || hasSensitiveVariableContent(item, depth + 1),
  );
}

/**
 * Redacta variables sensibles del módulo por nombre o por patrón de credencial/secreto en su valor,
 * preservando en texto plano únicamente las variables operativas no sensibles.
 */
export function redactModuleVariableValue(name: string, value: unknown): string {
  if (isSensitiveModuleVariableName(name) || hasSensitiveVariableContent(value)) {
    return REDACTED_MODULE_VARIABLE;
  }
  const rendered = String(value);
  return isSensitiveVariableText(rendered) ? REDACTED_MODULE_VARIABLE : rendered;
}

const MAX_TEXT_DEPTH = 64;
/** Objetos cuyas claves son nombres de variable: `variables` de un módulo y las compartidas de un flujo. */
const VARIABLE_HOLDERS = ['variables', 'sharedVariables', 'shared_variables'];

/**
 * Copia de `value` con cada frase que contenga un secreto sustituida por `[REDACTED]`. Conserva claves, números y
 * estructura: el nombre de una clave no basta para ocultar su valor, porque las respuestas usan `session` o `key` para
 * datos corrientes. La excepción son las variables, que se tratan por nombre, como en `module_context`.
 */
export function redactSensitiveTexts<T>(value: T): T {
  return redactTexts(value, 0) as T;
}

function redactTexts(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return redactSentences(value);
  if (typeof value !== 'object' || value === null) return value;
  if (depth > MAX_TEXT_DEPTH) return REDACTED_MODULE_VARIABLE;
  if (Array.isArray(value)) return value.map(item => redactTexts(item, depth + 1));
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]: [string, unknown]) => [
    key, VARIABLE_HOLDERS.includes(key) ? redactVariables(item, depth + 1) : redactTexts(item, depth + 1),
  ]));
}

function redactVariables(value: unknown, depth: number): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return redactTexts(value, depth);
  return Object.fromEntries(Object.entries(value).map(([name, item]: [string, unknown]) => [
    name, isSensitiveModuleVariableName(name) || hasSensitiveVariableContent(item) ? REDACTED_MODULE_VARIABLE : item,
  ]));
}
