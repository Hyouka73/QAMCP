import vm from 'node:vm';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { assertSupportedSchema, validateAgainstSchema } from '../src/index.js';

import { errorOf } from './helpers/contracts.js';

describe('assertSupportedSchema (fail-closed)', () => {
  it.each([
    ['$ref', { $ref: '#/x' }], ['oneOf', { oneOf: [] }], ['anyOf', { anyOf: [] }], ['allOf', { allOf: [] }], ['not', { not: {} }],
    ['if', { if: {} }], ['patternProperties', { patternProperties: {} }], ['uniqueItems', { uniqueItems: true }],
    ['multipleOf', { multipleOf: 2 }], ['prefixItems', { prefixItems: [] }], ['errata', { minLenght: 3 }],
  ])('rechaza la palabra clave no soportada %s', (_name, schema) => {
    expect(errorOf(() => assertSupportedSchema(schema)).code).toBe('schema_unsupported_keyword');
  });
  it('detecta palabras clave no soportadas anidadas e indica dónde', () => {
    const schema = { type: 'object', properties: { a: { type: 'array', items: { oneOf: [] } } } };
    expect(errorOf(() => assertSupportedSchema(schema))).toEqual({ code: 'schema_unsupported_keyword', location: '#/properties/a/items/oneOf' });
    expect(errorOf(() => assertSupportedSchema({ additionalProperties: { not: {} } })).location).toBe('#/additionalProperties/not');
    expect(errorOf(() => assertSupportedSchema({ format: 'ipv4' })).code).toBe('schema_unsupported_keyword');
  });
  it.each([
    [{ type: 'date' }], [{ type: [] }], [{ required: 'a' }], [{ properties: [] }], [{ enum: [] }], [{ minLength: -1 }], [{ minimum: '1' }],
    [{ pattern: '(' }], [{ pattern: 'a'.repeat(513) }], [{ items: [] }], [{ additionalProperties: 'x' }], [null], ['x'],
  ])('rechaza el esquema mal formado %j', (schema) => {
    expect(errorOf(() => assertSupportedSchema(schema)).code).toBe('schema_invalid');
  });
  it('acepta anotaciones', () => {
    expect(() => assertSupportedSchema({ title: 't', description: 'd', default: 1, examples: [1], deprecated: true })).not.toThrow();
  });
});

describe('validateAgainstSchema', () => {
  afterEach(() => vi.restoreAllMocks());
  it.each([
    [{ type: 'string' }, 'a', 1, 'type'], [{ type: 'integer' }, 1, 1.5, 'type'], [{ type: 'number' }, 1.5, '1', 'type'],
    [{ type: 'null' }, null, 0, 'type'], [{ type: 'array' }, [], {}, 'type'], [{ type: 'object' }, {}, [], 'type'],
    [{ type: ['string', 'null'] }, null, 1, 'type'],
    [{ enum: ['a', { x: 1, y: 2 }] }, { y: 2, x: 1 }, 'b', 'enum'], [{ const: 0 }, 0, false, 'const'],
    [{ minimum: 1 }, 1, 0, 'minimum'], [{ maximum: 1 }, 1, 2, 'maximum'],
    [{ exclusiveMinimum: 1 }, 2, 1, 'exclusiveMinimum'], [{ exclusiveMaximum: 1 }, 0, 1, 'exclusiveMaximum'],
    [{ minLength: 2 }, 'ab', 'a', 'minLength'], [{ maxLength: 1 }, '😀', 'ab', 'maxLength'], [{ pattern: '^a+$' }, 'aa', 'ab', 'pattern'],
    [{ minItems: 1 }, [1], [], 'minItems'], [{ maxItems: 1 }, [1], [1, 2], 'maxItems'], [{ items: { type: 'string' } }, ['a'], [1], 'type'],
    [{ required: ['a'] }, { a: 1 }, {}, 'required'], [{ required: ['toString'] }, { toString: 1 }, {}, 'required'],
    [{ properties: { a: { type: 'string' } } }, { a: 'x' }, { a: 1 }, 'type'],
    [{ additionalProperties: false }, {}, { x: 1 }, 'additionalProperties'],
    [{ additionalProperties: { type: 'string' } }, { x: 'a' }, { x: 1 }, 'type'],
    [{ format: 'uuid' }, '123e4567-e89b-12d3-a456-426614174000', 'x', 'format'], [{ format: 'date' }, '2024-02-29', '2023-02-29', 'format'],
    [{ format: 'date-time' }, '2024-01-01T00:00:00Z', '2024-01-01', 'format'], [{ format: 'int32' }, 1, 2 ** 31, 'format'],
    [{ format: 'int64' }, 1, 2 ** 53, 'format'],
  ])('%j acepta %j y rechaza %j por %s', (schema, good, bad, keyword) => {
    // Aquí se prueba el veredicto, no el plazo de `pattern`: con el equipo saturado, 250 ms pueden pasar sin que se evalúe nada.
    // El plazo lo cubren «interrumpe un pattern…» y «transcurridos %d ms…».
    const runInContext = vm.runInContext.bind(vm);
    vi.spyOn(vm, 'runInContext').mockImplementation((code, context) => runInContext(code, context) as unknown);
    expect(() => assertSupportedSchema(schema)).not.toThrow();
    expect(validateAgainstSchema(schema, good)).toEqual([]);
    expect(validateAgainstSchema(schema, bad).map((v) => v.keyword)).toEqual([keyword]);
  });
  it('informa la ruta sin revelar el valor', () => {
    const violations = validateAgainstSchema({ properties: { u: { properties: { pin: { type: 'integer' } } } } }, { u: { pin: 's3creto' } });
    expect(violations).toEqual([{ path: '#/u/pin', keyword: 'type', message: 'Se esperaba integer' }]);
  });
  it('interrumpe un pattern con retroceso catastrófico y lo trata como rechazo', () => {
    const violations = validateAgainstSchema({ pattern: '^(a+)+$' }, `${'a'.repeat(60)}!`);
    expect(violations).toEqual([{ path: '#', keyword: 'pattern', message: 'La evaluación de pattern superó el tiempo máximo' }]);
  });
});

describe('presupuesto de validateAgainstSchema', () => {
  afterEach(() => vi.restoreAllMocks());
  const BUDGET = { keyword: 'budget', message: 'La validación superó el tiempo máximo' };
  const names = (count: number) => Array.from({ length: count }, (_, i) => `p${i}`);

  it.each([[99, 99], [100, 100], [101, 100], [1_000, 100]])('%i elementos de tipo erróneo dan %i violaciones, sin aviso de tiempo', (count, expected) => {
    const violations = validateAgainstSchema({ items: { type: 'string' } }, Array.from({ length: count }, () => 1));
    expect(violations).toHaveLength(expected);
    expect(new Set(violations.map((v) => v.keyword))).toEqual(new Set(['type']));
  });
  it('el tope de violaciones alcanza a required y additionalProperties', () => {
    expect(validateAgainstSchema({ required: names(1_000) }, {})).toHaveLength(100);
    expect(validateAgainstSchema({ additionalProperties: false }, Object.fromEntries(names(1_000).map((name) => [name, 1])))).toHaveLength(100);
  });

  it('admite justo antes de los 2000 ms y rechaza al cumplirse, nunca con una lista vacía', () => {
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValueOnce(0).mockReturnValue(1_999.9);
    expect(validateAgainstSchema({ items: { type: 'string' } }, ['a'])).toEqual([]);
    now.mockReturnValueOnce(0).mockReturnValue(2_000);
    expect(validateAgainstSchema({ items: { type: 'string' } }, ['a'])).toEqual([{ path: '#', ...BUDGET }]);
  });
  it('al agotarse conserva lo encontrado, añade un único aviso final y deja de recorrer', () => {
    let time = -500;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (time += 500));
    const violations = validateAgainstSchema({ items: { type: 'string' } }, [1, 'a', 1, 1, 1, 1, 1]);
    expect(violations).toEqual([{ path: '#/0', keyword: 'type', message: 'Se esperaba string' }, { path: '#/2', ...BUDGET }]);
    expect(now).toHaveBeenCalledTimes(5);
  });
  it.each([[0, 250], [1_750, 250], [1_900, 100], [1_999.6, 1]])('transcurridos %d ms, un pattern dispone de %i ms', (elapsed, timeout) => {
    vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(elapsed);
    const run = vi.spyOn(vm, 'runInContext').mockReturnValue(true);
    expect(validateAgainstSchema({ pattern: '^a$' }, 'a')).toEqual([]);
    expect(run.mock.calls[0]?.[2]).toEqual({ timeout });
  });
  it('miles de cadenas catastróficas terminan con un aviso budget', () => {
    const value = Array.from({ length: 1_500 }, () => `${'a'.repeat(30)}!`);
    const violations = validateAgainstSchema({ items: { type: 'string', pattern: '^(a+)+$' } }, value);
    expect(violations.at(-1)).toMatchObject(BUDGET);
    expect(violations.filter((v) => v.keyword === 'budget')).toHaveLength(1);
  }, 30_000);
});
