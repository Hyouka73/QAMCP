import { describe, expect, it } from 'vitest';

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
