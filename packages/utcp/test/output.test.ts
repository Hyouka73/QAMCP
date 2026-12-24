import { describe, expect, it } from 'vitest';

import { createUtcpEngine } from '../src/index.js';

import { registerHttp } from './helpers/contracts.js';
import { startServer } from './helpers/server.js';

async function invoke(outputs: unknown, body: string, contentType?: string) {
  const server = await startServer((_req, res) => {
    if (contentType !== undefined) res.setHeader('content-type', contentType);
    res.end(body);
  });
  try {
    const engine = createUtcpEngine({ policy: { http: { allowPrivate: [`127.0.0.1:${server.port}`] } } });
    return await engine.execute(registerHttp(engine, `http://127.0.0.1:${server.port}/`, {}, { outputs }));
  } finally {
    await server.close();
  }
}

describe('validación de la salida', () => {
  const withId = { required: ['id'], properties: { id: { type: 'integer' } } };
  it.each([
    ['falta un campo', withId, '{}', undefined, 'required'],
    ['campo de otro tipo', withId, '{"id":"x"}', undefined, 'type'],
    ['const anidado', { properties: { ok: { const: true } } }, '{"ok":false}', undefined, 'const'],
    ['minimum', { minimum: 5 }, '1', undefined, 'minimum'],
    ['items', { items: { type: 'number' } }, '["a"]', undefined, 'type'],
    ['tipo múltiple sin segunda oportunidad', { type: ['string', 'null'] }, '123', undefined, 'type'],
    ['JSON declarado que no es cadena', { type: 'string' }, '123', 'application/json', 'type'],
    ['JSON declarado ilegible', { type: 'string' }, 'hola', 'application/problem+json; charset=utf-8', 'type'],
    ['página HTML ante un esquema de objeto sin type', withId, '<html>', 'text/html', 'type'],
    ['cuerpo vacío ante un esquema de objeto', withId, '', undefined, 'type'],
    ['texto ante un esquema numérico', { minimum: 5 }, 'hola', undefined, 'type'],
    ['longitud del texto', { type: 'string', maxLength: 2 }, 'hola', undefined, 'maxLength'],
  ])('incumplimiento: %s', async (_name, schema, body, contentType, keyword) => {
    expect(await invoke(schema, body, contentType)).toMatchObject({
      status: 'contract_violation', code: 'output_schema_mismatch', violations: [{ keyword }], accreditation: { accreditsBusinessRequirements: false },
    });
  });

  it.each([
    ['objeto', withId, '{"id":1}', undefined], ['texto numérico', { type: 'string', pattern: '^\\d+$' }, '123', undefined],
    ['cadena JSON', { type: 'string', maxLength: 4 }, '"hola"', 'application/json'], ['texto plano entrecomillado', { type: 'string', minLength: 6 }, '"hola"', 'text/plain'],
    ['texto con esquema libre', {}, 'hola', undefined], ['enum de texto', { enum: ['hola'] }, 'hola', undefined], ['null admitido', { type: ['string', 'null'] }, 'null', undefined],
  ])('cumplimiento: %s', async (_name, schema, body, contentType) => {
    expect(await invoke(schema, body, contentType)).toMatchObject({ status: 'ok', output: { text: body } });
  });
});

describe('enteros fuera del rango seguro', () => {
  const id = { type: 'object', properties: { id: { type: 'integer', format: 'int64' } } };
  it.each([
    ['identificador grande', id, '{"id":1212092628029698048}', [{ path: '#/id', text: '1212092628029698048' }]],
    ['máximo int64', id, '{"id":9223372036854775807}', [{ path: '#/id', text: '9223372036854775807' }]],
    ['mínimo int64', id, '{"id":-9223372036854775808}', [{ path: '#/id', text: '-9223372036854775808' }]],
    ['sin format', { items: { type: 'integer' } }, '[1,9007199254740993]', [{ path: '#/1', text: '9007199254740993' }]],
    ['con exponente', { type: 'integer' }, '1.5e18', [{ path: '#', text: '1.5e18' }]],
    ['uint64', { type: 'integer', minimum: 0 }, '18446744073709551615', [{ path: '#', text: '18446744073709551615' }]],
    ['no declarado en el esquema', { type: 'object' }, '{"a":[{"b":12345678901234567890}]}', [{ path: '#/a/0/b', text: '12345678901234567890' }]],
  ])('se aceptan y se señala su valor exacto: %s', async (_name, schema, body, unsafeIntegers) => {
    expect(await invoke(schema, body, 'application/json')).toMatchObject({ status: 'ok', output: { text: body, unsafeIntegers } });
  });
  it.each([
    ['mayor que int64', id, '{"id":9223372036854775808}', 'format'], ['menor que int64', id, '{"id":-9223372036854775809}', 'format'],
    ['con parte decimal que number pierde', id, '{"id":9007199254740993.5}', 'type'], ['decimal que number redondea a un entero seguro', { type: 'integer' }, '4503599627370497.4', 'type'],
    ['int32', { format: 'int32' }, '1212092628029698048', 'format'], ['máximo que number confunde', { maximum: 9007199254740992 }, '9007199254740993', 'maximum'],
  ])('incumplimiento: %s', async (_name, schema, body, keyword) => {
    expect(await invoke(schema, body, 'application/json')).toMatchObject({ code: 'output_schema_mismatch', violations: [{ keyword }] });
  });
  it.each([['{"id":7}'], ['{"id":9007199254740991}'], ['{"id":1.0}'], ['{"id":1e3}']])('%s no lleva señal', async (body) => {
    const result = await invoke(id, body);
    expect(result.status).toBe('ok');
    expect(JSON.stringify(result)).not.toContain('unsafeIntegers');
  });
  it('un anidamiento extremo no impide la respuesta', async () => {
    const body = `${'['.repeat(50_000)}12345678901234567890${']'.repeat(50_000)}`;
    expect(await invoke(undefined, body)).toMatchObject({ status: 'ok', evidence: { response: { body: { bytes: body.length } } } });
  });
});
