/**
 * Redacción de secretos en los textos que QAP muestra: la usan `module_context`, las demás herramientas que devuelven
 * texto de documentos o de la memoria del proyecto, el CLI, el visor y los reportes. Reconoce un secreto por el nombre
 * que lo acompaña (`password: x`, `?token=x`) o por su forma (`Bearer x`, un JWT…), y oculta el texto entero.
 */

export const REDACTED_MODULE_VARIABLE = '[REDACTED]';

const SENSITIVE_VARIABLE_STEMS = [
  'authorization', 'cookie', 'apikey', 'accesskey', 'privatekey', 'authkey', 'secret', 'token',
  'password', 'passwd', 'pwd', 'passphrase', 'credential', 'credencial', 'signature',
  'sessionid', 'sessid', 'storagestate', 'localstorage', 'sessionstorage',
  'samlresponse', 'samlrequest', 'contrasena', 'contrasenia',
] as const;

const SENSITIVE_VARIABLE_WORDS: ReadonlySet<string> = new Set([
  'auth', 'oauth', 'jwt', 'sig', 'ticket', 'session', 'sid', 'otp', 'pin', 'cvv', 'cvc',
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
].join('|'), 'i');

const URL_PAIR_PATTERN = /[?&#;]([^=&#;\s]{1,128})=([^&#;\s]+)/g;
const INLINE_PAIR_PATTERN = /(?:^|[{,\s"'])([\p{L}\p{N}_.-]{1,128})["']?\s{0,8}[:=]\s{0,8}["']?([^\s"',}\]]+)/gu;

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

function isSensitiveVariableText(text: string): boolean {
  if (text === '' || text === REDACTED_MODULE_VARIABLE) return false;
  if (SECRET_VALUE_PATTERN.test(text)) return true;
  if (/[?&#;=]/.test(text)) {
    for (const [, rawKey = '', rawVal = ''] of text.matchAll(URL_PAIR_PATTERN)) {
      if (rawVal !== REDACTED_MODULE_VARIABLE && rawVal !== '%5BREDACTED%5D' && isSensitiveModuleVariableName(safeDecodeComponent(rawKey))) {
        return true;
      }
    }
  }
  if (/[:=]/.test(text)) {
    for (const [, rawKey = '', rawVal = ''] of text.matchAll(INLINE_PAIR_PATTERN)) {
      if (rawVal !== REDACTED_MODULE_VARIABLE && isSensitiveModuleVariableName(safeDecodeComponent(rawKey))) {
        return true;
      }
    }
  }
  return false;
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
 * Copia de `value` con cada texto que contenga un secreto sustituido por `[REDACTED]`. Conserva claves, números y
 * estructura: el nombre de una clave no basta para ocultar su valor, porque las respuestas usan `session` o `key` para
 * datos corrientes. La excepción son las variables, que se tratan por nombre, como en `module_context`.
 */
export function redactSensitiveTexts<T>(value: T): T {
  return redactTexts(value, 0) as T;
}

function redactTexts(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return isSensitiveVariableText(value) ? REDACTED_MODULE_VARIABLE : value;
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
