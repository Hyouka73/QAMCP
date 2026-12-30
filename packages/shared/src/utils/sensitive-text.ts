/**
 * Redacción de secretos en los textos que QAP muestra: la usan `module_context`, la salida del servidor MCP, el CLI, el
 * visor y los reportes. Es el mismo detector que decide qué se guarda (`credential-text.ts`).
 *
 * En una variable oculta el valor entero. En los demás textos, la frase que lleva el secreto: el resto se conserva.
 * Solo cambia lo que se muestra: los datos guardados en `.qa` y en la base de QAP siguen como estaban.
 */

import { redactCredentials } from './credential-text.js';
import { isSensitiveModuleVariableName, REDACTED, secretMatches } from './secret-shapes.js';

export { isSensitiveModuleVariableName };
export const REDACTED_MODULE_VARIABLE = REDACTED;

function isSensitiveVariableText(text: string): boolean {
  if (text === '' || text === REDACTED) return false;
  const composed = text.normalize('NFC');
  return !secretMatches(composed, true).next().done || redactCredentials(composed).count > 0;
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

/** Una dirección, una ruta o un selector no son frases: ahí solo cuenta un secreto con forma o nombre propios. */
const ADDRESS = /^(?:[/#.]|[a-z]:[\\/]|[a-z][a-z\d+.-]{0,31}:\/\/)\S*$/i;
/** Empieza como un selector, y cada parte separada por espacios también lo es. */
const SELECTOR_START = /^[\w-]*[#.[]/;
const SELECTOR_PART = /^(?:[>+~]|[a-z][\w-]*|[\w-]*[#.[:][\w#.:[\]="'^$*~|()-]*)$/;
/** Un identificador o el nombre de un dato: `credential_saved`, `API_KEY`, `cuenta-5a373e`, `app:id/clave`. */
const IDENTIFIER = /^[\w.:/-]+$/;
/** Los que forma QAP con partes separadas por dos puntos. */
const GAP_ID = /^gap:[\w.:-]+$/;
const isTechnical = (text: string): boolean => text.length <= 300 &&
  (ADDRESS.test(text) || IDENTIFIER.test(text) || (SELECTOR_START.test(text) && text.split(' ').every(part => SELECTOR_PART.test(part))));

function redactText(text: string): string {
  if (GAP_ID.test(text)) return text;
  if (isTechnical(text) && secretMatches(text.normalize('NFC'), false).next().done) return text;
  return redactCredentials(text).text;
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
  if (typeof value === 'string') return redactText(value);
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
