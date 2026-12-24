import { describe, expect, it } from 'vitest';

import { canonicalJson, ContractRegistry, hashContract, normalizeContract, sha256Hex } from '../src/index.js';

import { errorOf } from './helpers/contracts.js';

const base = {
  schemaVersion: '1', kind: 'http', contractId: 'users.get', description: 'd',
  inputs: { type: 'object', properties: { id: { type: 'string' }, q: { type: 'string' } }, required: ['id'], additionalProperties: false },
  outputs: null, tags: ['b', 'a'], origin: { type: 'openapi', locator: 'GET /users/{id}' },
  invocation: {
    method: 'GET', urlTemplate: 'http://api.test/users/{id}',
    params: [{ name: 'id', in: 'path', wireName: 'id' }, { name: 'q', in: 'query', wireName: 'q' }],
    bodyParam: null, headers: { Accept: 'application/json' }, authSchemes: [],
  },
};
const withInvocation = (change: Record<string, unknown>) => ({ ...base, invocation: { ...base.invocation, ...change } });

function reverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, reverseKeys(v)]));
}

describe('canonicalización y hash', () => {
  it('ordena claves a cualquier profundidad y conserva el orden de listas', () => {
    expect(canonicalJson({ b: [2, { d: 1, c: null }], a: 'x' })).toBe('{"a":"x","b":[2,{"c":null,"d":1}]}');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
  it.each([[{ a: undefined }], [Number.NaN], [new Date()], [() => 1], [[undefined]], [1n]])('rechaza valores no JSON (%#)', (value) => {
    expect(errorOf(() => canonicalJson(value)).code).toBe('canonical_unsupported_value');
  });
  it('rechaza ciclos con error tipado', () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(errorOf(() => canonicalJson(cycle)).code).toBe('canonical_unsupported_value');
  });
  it('el mismo contrato con claves, etiquetas y parámetros en otro orden produce el mismo hash', () => {
    const reordered = reverseKeys(withInvocation({ params: [...base.invocation.params].reverse() })) as Record<string, unknown>;
    expect(hashContract(normalizeContract({ ...reordered, tags: ['a', 'b', 'a'] }))).toBe(hashContract(normalizeContract(base)));
  });
  it('cualquier cambio de contenido cambia el hash', () => {
    const original = hashContract(normalizeContract(base));
    expect(hashContract(normalizeContract({ ...base, description: 'otra' }))).not.toBe(original);
    expect(hashContract(normalizeContract(withInvocation({ urlTemplate: 'http://evil.test/users/{id}' })))).not.toBe(original);
  });
});

describe('normalizeContract', () => {
  it('devuelve una copia inmutable desacoplada de la entrada', () => {
    const input = structuredClone(base);
    const contract = normalizeContract(input);
    input.description = 'mutada';
    expect(contract.description).toBe('d');
    expect(Object.isFrozen(contract.invocation)).toBe(true);
    expect(Object.isFrozen(contract.inputs.properties)).toBe(true);
  });
  it.each([
    ['campo extra', { ...base, extra: 1 }, 'contract_unknown_field'],
    ['id inválido', { ...base, contractId: '../x' }, 'contract_invalid'],
    ['kind desconocido', { ...base, kind: 'grpc' }, 'contract_invalid'],
    ['esquema no soportado', { ...base, inputs: { ...base.inputs, oneOf: [] } }, 'schema_unsupported_keyword'],
    ['método TRACE', withInvocation({ method: 'TRACE' }), 'contract_invalid'],
    ['host variable', withInvocation({ urlTemplate: 'http://{id}/x' }), 'contract_url_template_invalid'],
    ['host parcialmente variable', withInvocation({ urlTemplate: 'http://a.{id}.test/x' }), 'contract_url_template_invalid'],
    ['esquema variable', withInvocation({ urlTemplate: '{id}://a.test/x' }), 'contract_url_template_invalid'],
    ['marcador en consulta', withInvocation({ urlTemplate: 'http://a.test/?x={id}' }), 'contract_url_template_invalid'],
    ['marcador sin parámetro', withInvocation({ urlTemplate: 'http://a.test/{id}/{otro}' }), 'contract_param_unmapped'],
    ['credenciales en URL', withInvocation({ urlTemplate: 'http://u:p@a.test/{id}' }), 'contract_embedded_secret'],
    ['clave en consulta', withInvocation({ urlTemplate: 'http://a.test/{id}?api_key=x' }), 'contract_embedded_secret'],
    ['Authorization fija', withInvocation({ headers: { Authorization: 'Bearer x' } }), 'contract_embedded_secret'],
    ['Host fijo', withInvocation({ headers: { Host: 'x' } }), 'contract_header_forbidden'],
    ['salto de línea en cabecera', withInvocation({ headers: { 'x-a': 'a\r\nb: c' } }), 'contract_invalid'],
    ['cuerpo en GET', withInvocation({ params: [base.invocation.params[0]], bodyParam: 'q' }), 'contract_body_not_allowed'],
    ['entrada sin destino', withInvocation({ params: [base.invocation.params[0]] }), 'contract_param_unmapped'],
    ['no objeto', 'x', 'contract_invalid'],
  ])('rechaza %s', (_name, input, code) => {
    expect(errorOf(() => normalizeContract(input)).code).toBe(code);
  });
});

describe('ContractRegistry', () => {
  it('es idempotente, enlaza revisiones y registra también las reversiones', () => {
    const registry = new ContractRegistry();
    const first = registry.register(base);
    expect(first).toMatchObject({ revision: 1, previousSha256: null });
    expect(registry.register(reverseKeys(base))).toBe(first);
    const second = registry.register({ ...base, description: 'v2' });
    expect(second).toMatchObject({ revision: 2, previousSha256: first.sha256 });
    const third = registry.register(base);
    expect(third).toMatchObject({ revision: 3, sha256: first.sha256, previousSha256: second.sha256 });
    expect(registry.history('users.get').map((r) => r.revision)).toEqual([1, 2, 3]);
    expect(registry.list()).toEqual([third]);
  });
  it('detecta deriva y contratos ausentes', () => {
    const registry = new ContractRegistry();
    const first = registry.register(base);
    const second = registry.register({ ...base, description: 'v2' });
    expect(registry.resolve('users.get', first.sha256)).toEqual({ ok: false, code: 'contract_drift', current: second });
    expect(registry.resolve('users.get', second.sha256)).toEqual({ ok: true, record: second });
    expect(registry.resolve('otro', second.sha256)).toEqual({ ok: false, code: 'contract_not_found', current: null });
  });
});
