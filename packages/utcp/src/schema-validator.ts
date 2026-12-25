import vm from 'node:vm';

import { UtcpError } from './errors.js';
import { canonicalJson, isRecord } from './json.js';
import { exactInteger, type ParsedJson } from './parsed-json.js';

export interface SchemaViolation {
  /** Puntero al valor infractor, p. ej. `#/user/id`. Nunca incluye el valor (podría ser secreto). */
  readonly path: string;
  readonly keyword: string;
  readonly message: string;
}

const TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'];
/** Palabras clave sin efecto de validación según JSON Schema: se conservan, no restringen. */
const ANNOTATIONS = [
  '$schema', '$comment', 'title', 'description', 'default', 'examples', 'deprecated', 'readOnly', 'writeOnly',
];
const FORMATS = ['int32', 'int64', 'float', 'double', 'date', 'date-time', 'uuid', 'password'];
/** Se admiten como descripción; no se comprueban. */
const UNCHECKED_FORMATS = ['float', 'double', 'password'];
const COUNT_KEYWORDS = ['minLength', 'maxLength', 'minItems', 'maxItems'];
const NUMBER_KEYWORDS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'];
const MAX_PATTERN_LENGTH = 512;
const PATTERN_TIMEOUT_MS = 250;
/** Plazo de una validación completa: la evaluación es síncrona y bloquea a todo el proceso. */
const VALIDATION_TIMEOUT_MS = 2_000;
export const MAX_VIOLATIONS = 100;
const MAX_DEPTH = 64;

/**
 * Fail-closed: cualquier palabra clave (o `format`) que este validador no aplique
 * lanza `schema_unsupported_keyword`, de modo que el contrato no llega a registrarse.
 */
export function assertSupportedSchema(schema: unknown, location = '#', depth = 0): void {
  const invalid = (message: string, at = location): UtcpError => new UtcpError('schema_invalid', message, at);
  if (depth > MAX_DEPTH) throw invalid('Esquema demasiado profundo');
  if (!isRecord(schema)) throw invalid('El esquema debe ser un objeto');

  for (const [keyword, value] of Object.entries(schema)) {
    const at = `${location}/${keyword}`;
    if (ANNOTATIONS.includes(keyword)) continue;
    if (COUNT_KEYWORDS.includes(keyword)) {
      if (!Number.isInteger(value) || (value as number) < 0) throw invalid(`${keyword} debe ser un entero >= 0`, at);
      continue;
    }
    if (NUMBER_KEYWORDS.includes(keyword)) {
      if (typeof value !== 'number' || !Number.isFinite(value)) throw invalid(`${keyword} debe ser un número`, at);
      continue;
    }
    switch (keyword) {
      case 'type': {
        const types: unknown[] = Array.isArray(value) ? value : [value];
        if (types.length === 0 || types.some((t) => typeof t !== 'string' || !TYPES.includes(t))) {
          throw invalid('type desconocido', at);
        }
        break;
      }
      case 'required':
        if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
          throw invalid('required debe ser una lista de cadenas', at);
        }
        break;
      case 'properties':
        if (!isRecord(value)) throw invalid('properties debe ser un objeto', at);
        for (const [name, child] of Object.entries(value)) assertSupportedSchema(child, `${at}/${name}`, depth + 1);
        break;
      case 'additionalProperties':
        if (typeof value !== 'boolean') assertSupportedSchema(value, at, depth + 1);
        break;
      case 'items':
        assertSupportedSchema(value, at, depth + 1);
        break;
      case 'enum':
        if (!Array.isArray(value) || value.length === 0) throw invalid('enum debe ser una lista no vacía', at);
        break;
      case 'const':
        break;
      case 'pattern':
        if (typeof value !== 'string' || value.length > MAX_PATTERN_LENGTH) throw invalid('pattern inválido', at);
        try {
          new RegExp(value, 'u');
        } catch {
          throw invalid('pattern no es una expresión regular Unicode válida', at);
        }
        break;
      case 'format':
        if (typeof value !== 'string' || !FORMATS.includes(value)) {
          throw new UtcpError('schema_unsupported_keyword', `format no soportado: ${String(value)}`, at);
        }
        break;
      default:
        throw new UtcpError('schema_unsupported_keyword', `Palabra clave no soportada: ${keyword}`, at);
    }
  }
}

/**
 * Falso si ningún valor JSON incumpliría el esquema: `{}`, solo anotaciones, `{ properties: { a: {} } }`…
 * Validar contra él no comprueba nada.
 */
export function isRestrictive(schema: unknown): boolean {
  if (!isRecord(schema)) return false;
  return Object.entries(schema).some(([keyword, value]) => {
    switch (keyword) {
      case 'type': return TYPES.some((type) => type !== 'integer' && ![value].flat().includes(type));
      case 'minLength':
      case 'minItems': return value !== 0;
      case 'required': return Array.isArray(value) && value.length > 0;
      case 'properties': return isRecord(value) && Object.values(value).some(isRestrictive);
      case 'additionalProperties': return value === false || isRestrictive(value);
      case 'items': return isRestrictive(value);
      case 'format': return !UNCHECKED_FORMATS.includes(String(value));
      default: return !ANNOTATIONS.includes(keyword);
    }
  });
}

export interface ValidationOptions {
  /** JSON del que procede el valor. Con él, los enteros se comprueban sobre su texto y no sobre el `number` redondeado. */
  readonly source?: ParsedJson;
  /** Las rutas y mensajes no citan propiedades que el esquema no declara: en una respuesta, su nombre es texto ajeno. */
  readonly hideUndeclaredNames?: boolean;
}

/** Corta el recorrido entero, por profundo que sea. Nunca sale de este módulo. */
class ValidationStopped extends Error {}

/** Coste y resultado de una validación, compartidos por todo el recorrido. */
class Validation {
  public readonly violations: SchemaViolation[] = [];
  private readonly deadline = performance.now() + VALIDATION_TIMEOUT_MS;

  constructor(public readonly options: ValidationOptions) {}

  public fail(violation: SchemaViolation): void {
    this.violations.push(violation);
    if (this.violations.length >= MAX_VIOLATIONS) throw new ValidationStopped();
  }

  /** Milisegundos disponibles. Agotarlos deja una violación: una lista vacía equivaldría a «válido». */
  public remainingMs(path: string): number {
    const remaining = this.deadline - performance.now();
    if (remaining > 0) return remaining;
    this.violations.push({ path, keyword: 'budget', message: 'La validación superó el tiempo máximo' });
    throw new ValidationStopped();
  }
}

/**
 * Valida un valor contra un esquema ya aceptado por `assertSupportedSchema`. Lista vacía = válido.
 * Se detiene a los 2000 ms, con una última violación `budget`, o al reunir 100 violaciones.
 */
export function validateAgainstSchema(schema: unknown, value: unknown, options: ValidationOptions = {}): SchemaViolation[] {
  const run = new Validation(options);
  try {
    check(schema, value, '#', run, options.source?.numberText(options.source.root, ''));
  } catch (error) {
    if (!(error instanceof ValidationStopped)) throw error;
  }
  return run.violations;
}

/** `text` es la escritura original de un número que `value` puede no representar con exactitud. */
function check(schema: unknown, value: unknown, path: string, run: Validation, text?: string): void {
  run.remainingMs(path);
  if (!isRecord(schema)) return;
  const { options } = run;
  const fail = (keyword: string, message: string, at = path): void => run.fail({ path: at, keyword, message });

  if (schema.type !== undefined) {
    const types = (Array.isArray(schema.type) ? schema.type : [schema.type]) as string[];
    if (!types.some((type) => matchesType(type, value, text))) {
      fail('type', `Se esperaba ${types.join(' | ')}`);
      return;
    }
  }
  if (Array.isArray(schema.enum)) {
    const actual = canonicalJson(value);
    if (!schema.enum.some((option) => canonicalJson(option) === actual)) fail('enum', 'Valor fuera de enum');
  }
  if (Object.hasOwn(schema, 'const') && canonicalJson(schema.const) !== canonicalJson(value)) {
    fail('const', 'Valor distinto de const');
  }

  if (typeof value === 'string') checkString(schema, value, fail, () => run.remainingMs(path));
  if (typeof value === 'number') checkNumber(schema, value, text, fail);
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) fail('minItems', `Mínimo ${schema.minItems} elementos`);
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) fail('maxItems', `Máximo ${schema.maxItems} elementos`);
    if (schema.items !== undefined) value.forEach((item, i) => check(schema.items, item, `${path}/${i}`, run, options.source?.numberText(value, String(i))));
  }
  if (isRecord(value)) {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const name of (schema.required ?? []) as string[]) {
      if (!Object.hasOwn(value, name)) fail('required', `Falta la propiedad ${name}`, `${path}/${name}`);
    }
    Object.entries(value).forEach(([name, child], i) => {
      const childText = options.source?.numberText(value, name);
      if (Object.hasOwn(properties, name)) {
        check(properties[name], child, `${path}/${name}`, run, childText);
        return;
      }
      const shown = options.hideUndeclaredNames ? `[propiedad no declarada ${i + 1}]` : name;
      if (schema.additionalProperties === false) fail('additionalProperties', `Propiedad no permitida: ${shown}`, `${path}/${shown}`);
      else check(schema.additionalProperties, child, `${path}/${shown}`, run, childText);
    });
  }
}

type Fail = (keyword: string, message: string) => void;

function checkString(schema: Record<string, unknown>, value: string, fail: Fail, remainingMs: () => number): void {
  const length = Array.from(value).length;
  if (typeof schema.minLength === 'number' && length < schema.minLength) fail('minLength', `Longitud mínima ${schema.minLength}`);
  if (typeof schema.maxLength === 'number' && length > schema.maxLength) {
    fail('maxLength', `Longitud máxima ${schema.maxLength}`);
    return; // No se evalúa pattern sobre una entrada ya rechazada por tamaño.
  }
  if (typeof schema.pattern === 'string') {
    const outcome = testPattern(schema.pattern, value, remainingMs());
    if (outcome === 'timeout') fail('pattern', 'La evaluación de pattern superó el tiempo máximo');
    else if (outcome === 'mismatch') fail('pattern', 'No cumple pattern');
  }
  if (schema.format === 'uuid' && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) fail('format', 'No es uuid');
  if (schema.format === 'date' && !isDate(value)) fail('format', 'No es date');
  if (schema.format === 'date-time') {
    const match = /^(\d{4}-\d{2}-\d{2})[Tt]([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
    if (!match || !isDate(match[1] ?? '')) fail('format', 'No es date-time');
  }
}

function checkNumber(schema: Record<string, unknown>, rounded: number, text: string | undefined, fail: Fail): void {
  const exact = text === undefined ? null : exactInteger(text);
  const value = exact ?? rounded;
  const isInteger = text === undefined ? Number.isInteger(rounded) : exact !== null;
  if (typeof schema.minimum === 'number' && value < schema.minimum) fail('minimum', `Mínimo ${schema.minimum}`);
  if (typeof schema.maximum === 'number' && value > schema.maximum) fail('maximum', `Máximo ${schema.maximum}`);
  if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) {
    fail('exclusiveMinimum', `Debe ser mayor que ${schema.exclusiveMinimum}`);
  }
  if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) {
    fail('exclusiveMaximum', `Debe ser menor que ${schema.exclusiveMaximum}`);
  }
  if (schema.format === 'int32' && (!isInteger || value < -(2 ** 31) || value > 2 ** 31 - 1)) fail('format', 'No es int32');
  // Sin el texto original, un número fuera del rango seguro ya ha podido perder precisión: no se da por bueno.
  if (schema.format === 'int64' && (exact === null ? !Number.isSafeInteger(rounded) || !isInteger : exact < -(2n ** 63n) || exact >= 2n ** 63n)) {
    fail('format', text === undefined ? 'No es int64 representable sin pérdida' : 'No es int64');
  }
}

function matchesType(type: string, value: unknown, text: string | undefined): boolean {
  switch (type) {
    case 'null': return value === null;
    case 'array': return Array.isArray(value);
    case 'object': return isRecord(value);
    case 'integer': return text === undefined ? Number.isInteger(value) : exactInteger(text) !== null;
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    default: return typeof value === type;
  }
}

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

let patternContext: vm.Context | undefined;

/**
 * El patrón procede de un contrato externo y puede provocar retroceso catastrófico.
 * `vm` con timeout interrumpe de verdad la expresión regular; agotar el plazo cuenta como rechazo.
 */
function testPattern(pattern: string, value: string, remainingMs: number): 'match' | 'mismatch' | 'timeout' {
  patternContext ??= vm.createContext(Object.create(null) as object);
  // `vm` exige un entero mayor que cero.
  const timeout = Math.max(1, Math.floor(Math.min(PATTERN_TIMEOUT_MS, remainingMs)));
  const script = `new RegExp(${JSON.stringify(pattern)}, 'u').test(${JSON.stringify(value)})`;
  try {
    return vm.runInContext(script, patternContext, { timeout }) === true ? 'match' : 'mismatch';
  } catch {
    return 'timeout';
  }
}
