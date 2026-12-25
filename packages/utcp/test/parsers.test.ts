import { describe, expect, it } from 'vitest';

import { createUtcpEngine, parseCliDefinition, parseOpenApi, parseUtcpManual } from '../src/index.js';

import { errorOf } from './helpers/contracts.js';

const http = { call_template_type: 'http', url: 'http://api.test/users/{id}', http_method: 'POST', header_fields: ['x-trace'], body_field: 'payload' };
const inputs = {
  type: 'object', required: ['id'],
  properties: { id: { type: 'string' }, 'x-trace': { type: 'string' }, payload: { type: 'object' }, verbose: { type: 'boolean' } },
};

describe('parseUtcpManual', () => {
  it('asigna cada entrada a ruta, cabecera, cuerpo o consulta', () => {
    const { contracts, rejected } = parseUtcpManual({ utcp_version: '1.0', tools: [{ name: 'create', inputs, tool_call_template: http }] }, { namespace: 'crm' });
    expect(rejected).toEqual([]);
    expect(contracts[0]).toMatchObject({
      kind: 'http', contractId: 'crm.create',
      invocation: {
        method: 'POST', bodyParam: 'payload',
        params: [
          { name: 'id', in: 'path', wireName: 'id' },
          { name: 'verbose', in: 'query', wireName: 'verbose' },
          { name: 'x-trace', in: 'header', wireName: 'x-trace' },
        ],
      },
    });
  });
  it('las nomenclaturas 0.x y 1.x producen el mismo contrato', () => {
    const { call_template_type: type, ...rest } = http;
    const modern = parseUtcpManual({ tools: [{ name: 't', inputs, tool_call_template: http }] });
    const legacy = parseUtcpManual({ tools: [{ name: 't', inputs, tool_provider: { provider_type: type, ...rest } }] });
    expect(legacy.contracts).toHaveLength(1);
    expect(legacy.contracts).toEqual(modern.contracts);
  });
  it('acepta herramientas CLI', () => {
    const { contracts } = parseUtcpManual({
      tools: [{ name: 'c', inputs: { type: 'object', properties: { f: { type: 'string' } } }, tool_call_template: { call_template_type: 'cli', command: 'node', args: ['x.js', { param: 'f' }] } }],
    });
    expect(contracts[0]?.invocation).toEqual({ command: 'node', args: [{ type: 'literal', value: 'x.js' }, { type: 'param', name: 'f', allowLeadingDash: false }] });
  });
  it.each([
    ['campo desconocido', { ...http, retries: 3 }, 'manual_unknown_field'],
    ['auth', { ...http, auth: { auth_type: 'api_key', api_key: 'x' } }, 'manual_auth_unsupported'],
    ['variable', { ...http, headers: { 'x-env': '$ENV' } }, 'manual_variable_unsupported'],
    ['protocolo', { call_template_type: 'mcp' }, 'manual_unsupported_protocol'],
    ['ambos tipos', { ...http, provider_type: 'http' }, 'manual_ambiguous_field'],
    ['content_type', { ...http, content_type: 'text/xml' }, 'contract_unsupported_content_type'],
    ['sin url', { call_template_type: 'http' }, 'manual_invalid'],
    ['header_fields inexistente', { ...http, header_fields: ['nope'] }, 'contract_param_unmapped'],
    ['commands de shell', { call_template_type: 'cli', commands: [{ command: 'rm -rf /' }] }, 'manual_unknown_field'],
  ])('rechaza de forma visible: %s', (_name, template, code) => {
    const { contracts, rejected } = parseUtcpManual({ tools: [{ name: 't', inputs, tool_call_template: template }] });
    expect(contracts).toEqual([]);
    expect(rejected.map((r) => [r.source, r.error.code])).toEqual([['t', code]]);
  });
  it('un elemento inválido o duplicado no oculta los demás', () => {
    const tool = { name: 'ok', inputs, tool_call_template: http };
    const { contracts, rejected } = parseUtcpManual({ tools: [null, tool, tool, { name: 'x' }] });
    expect(contracts.map((c) => c.contractId)).toEqual(['ok']);
    expect(rejected.map((r) => r.error.code)).toEqual(['manual_invalid', 'contract_duplicate_id', 'manual_invalid']);
  });
  it('admite 500 herramientas y rechaza el manual con 501', () => {
    const tools = (count: number) => ({ tools: Array.from({ length: count }, (_, i) => ({ name: `t${i}`, tool_call_template: { call_template_type: 'http', url: 'http://api.test/' } })) });
    expect(parseUtcpManual(tools(500)).contracts).toHaveLength(500);
    expect(errorOf(() => parseUtcpManual(tools(501)))).toEqual({ code: 'manual_invalid', location: '#/tools' });
  });
  it.each([[null, 'manual_invalid'], [[], 'manual_invalid'], [{}, 'manual_invalid'], [{ tools: {} }, 'manual_invalid'], [{ tools: [], x: 1 }, 'manual_unknown_field']])(
    'documento inválido %j → %s',
    (document, code) => {
      expect(errorOf(() => parseUtcpManual(document)).code).toBe(code);
    },
  );
});

describe('parseOpenApi', () => {
  const doc = (paths: unknown, extra: Record<string, unknown> = {}) => ({ openapi: '3.0.3', servers: [{ url: 'https://api.test/v1/' }], paths, ...extra });

  it('convierte operaciones, hereda parámetros, incrusta $ref y traduce particularidades 3.0', () => {
    const { contracts, rejected } = parseOpenApi(doc({
      '/users/{id}': {
        parameters: [{ $ref: '#/components/parameters/Id' }],
        put: {
          operationId: 'updateUser', tags: ['users'], security: [{ bearer: [] }],
          parameters: [{ name: 'dry', in: 'query', schema: { type: 'boolean' } }],
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/User' } } } },
        },
      },
    }, {
      components: {
        parameters: { Id: { name: 'id', in: 'path', required: true, schema: { type: 'integer', format: 'int64', minimum: 0, exclusiveMinimum: true } } },
        schemas: { User: { type: 'object', 'x-internal': 1, properties: { name: { type: 'string', nullable: true, example: 'Ana' } } } },
      },
    }));
    expect(rejected).toEqual([]);
    expect(contracts[0]).toMatchObject({
      contractId: 'updateUser', tags: ['users'],
      inputs: {
        required: ['body', 'id'], additionalProperties: false,
        properties: {
          id: { type: 'integer', format: 'int64', exclusiveMinimum: 0 },
          body: { type: 'object', properties: { name: { type: ['string', 'null'] } } },
        },
      },
      invocation: { method: 'PUT', urlTemplate: 'https://api.test/v1/users/{id}', bodyParam: 'body', authSchemes: ['bearer'] },
    });
  });
  it('sin operationId deriva un id estable; baseUrl y variables de servidor', () => {
    expect(parseOpenApi(doc({ '/a/{b}/c': { get: { parameters: [{ name: 'b', in: 'path', schema: {} }] } } })).contracts[0]?.contractId).toBe('get_a_b_c');
    const variables = { servers: [{ url: 'https://{env}.test', variables: { env: { default: 'qa' } } }] };
    expect(parseOpenApi(doc({ '/a': { get: {} } }, variables)).contracts[0]).toMatchObject({ invocation: { urlTemplate: 'https://qa.test/a' } });
    expect(parseOpenApi(doc({ '/a': { get: {} } }), { baseUrl: 'http://127.0.0.1:1' }).contracts[0]).toMatchObject({ invocation: { urlTemplate: 'http://127.0.0.1:1/a' } });
  });
  it.each([
    ['ref externa', { requestBody: { $ref: 'http://evil/x' } }, 'openapi_ref_invalid'],
    ['ref rota', { requestBody: { $ref: '#/nope' } }, 'openapi_ref_invalid'],
    ['ref cíclica', { requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Node' } } } } }, 'openapi_ref_cycle'],
    ['expansión exponencial', { requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/B0' } } } } }, 'openapi_too_complex'],
    ['multipart', { requestBody: { content: { 'multipart/form-data': {} } } }, 'contract_unsupported_content_type'],
    ['cookie', { parameters: [{ name: 's', in: 'cookie', schema: {} }] }, 'openapi_parameter_unsupported'],
    ['deepObject', { parameters: [{ name: 's', in: 'query', style: 'deepObject', schema: {} }] }, 'openapi_parameter_unsupported'],
    ['mismo nombre en dos ubicaciones', { parameters: [{ name: 's', in: 'query', schema: {} }, { name: 's', in: 'header', schema: {} }] }, 'openapi_parameter_conflict'],
    ['oneOf', { requestBody: { content: { 'application/json': { schema: { oneOf: [] } } } } }, 'schema_unsupported_keyword'],
    ['parámetro __proto__', { parameters: [{ name: '__proto__', in: 'query', schema: {} }] }, 'openapi_invalid'],
  ])('rechaza %s', (_name, operation, code) => {
    const schemas: Record<string, unknown> = { Node: { type: 'object', properties: { next: { $ref: '#/components/schemas/Node' } } }, B20: { type: 'string' } };
    for (let i = 0; i < 20; i += 1) {
      const next = { $ref: `#/components/schemas/B${i + 1}` };
      schemas[`B${i}`] = { type: 'object', properties: { a: next, b: next } };
    }
    const { contracts, rejected } = parseOpenApi(doc({ '/x': { post: operation } }, { components: { schemas } }));
    expect(contracts).toEqual([]);
    expect(rejected.map((r) => [r.source, r.error.code])).toEqual([['POST /x', code]]);
  });
  describe('esquema de respuesta', () => {
    const json = (schema: unknown) => ({ content: { 'application/json': { schema } } });
    const discover = (operation: Record<string, unknown>, method = 'get') => parseOpenApi(doc({ '/x': { [method]: { operationId: 'op', ...operation } } }, {
      components: { schemas: { User: { type: 'object', required: ['id', 'pin'], properties: { id: { type: 'integer' }, pin: { type: 'string', writeOnly: true } } } } },
    }));

    it('importa el de las respuestas 2xx y no exige las propiedades writeOnly', () => {
      const user = json({ $ref: '#/components/schemas/User' });
      const { contracts, notices } = discover({ responses: { 200: user, '2XX': user, 404: { description: 'no' } } });
      expect(notices).toEqual([]);
      expect(contracts[0]?.outputs).toMatchObject({ type: 'object', required: ['id'] });
    });
    it.each([
      ['sin responses', {}, 'not_declared', 'get'],
      ['solo default', { responses: { default: json({ type: 'object' }) } }, 'not_declared', 'get'],
      ['sin cuerpo', { responses: { 204: { description: 'vacía' } } }, 'not_declared', 'get'],
      ['otro formato', { responses: { 200: { content: { 'text/csv': { schema: {} } } } } }, 'not_declared', 'get'],
      ['200 con cuerpo y 204 sin él', { responses: { 200: json({ type: 'object' }), 204: {} } }, 'ambiguous', 'get'],
      ['JSON o CSV', { responses: { 200: { content: { 'application/json': { schema: {} }, 'text/csv': {} } } } }, 'ambiguous', 'get'],
      ['oneOf', { responses: { 200: json({ oneOf: [] }) } }, 'unsupported_schema', 'get'],
      ['$ref rota', { responses: { 200: json({ $ref: '#/nope' }) } }, 'unsupported_schema', 'get'],
      ['HEAD', { responses: { 200: json({ type: 'object' }) } }, 'no_body', 'head'],
    ])('admite el contrato pero avisa: %s', (_name, operation, reason, method) => {
      const { contracts, rejected, notices } = discover(operation, method);
      expect(rejected).toEqual([]);
      expect(contracts[0]?.outputs).toBeNull();
      expect(notices).toMatchObject([{ code: 'output_not_validated', contractId: 'op', source: `${method.toUpperCase()} /x`, reason }]);
    });
    it.each([
      ['vacío', {}, {}], ['solo ejemplo', { example: { id: 1 } }, {}], ['solo nullable', { nullable: true }, {}], ['anotaciones', { title: 't', description: 'd' }, undefined],
      ['propiedades libres', { properties: { a: {} }, required: [], additionalProperties: true }, undefined], ['todos los tipos', { type: ['object', 'array', 'string', 'number', 'boolean', 'null'] }, undefined],
      ['format sin comprobación', { format: 'double', minLength: 0 }, undefined], ['lista libre anidada', { items: { items: {} } }, undefined],
    ])('un esquema sin restricciones se conserva y avisa: %s', (_name, schema, outputs) => {
      const { contracts, notices } = discover({ responses: { 200: json(schema) } });
      expect(contracts[0]?.outputs).toEqual(outputs ?? schema);
      expect(notices).toMatchObject([{ code: 'output_not_validated', contractId: 'op', reason: 'unrestricted_schema', message: expect.stringContaining('esquema sin restricciones') as string }]);
    });
    it.each([
      [{ type: 'object' }], [{ type: 'number' }], [{ enum: [1] }], [{ const: null }], [{ required: ['a'] }], [{ properties: { a: { type: 'string' } } }], [{ additionalProperties: false }],
      [{ items: { minimum: 0 } }], [{ format: 'uuid' }], [{ minItems: 1 }],
    ])('%j restringe y no avisa', (schema) => {
      expect(discover({ responses: { 200: json(schema) } }).notices).toEqual([]);
    });
    it('los manuales y las definiciones CLI avisan igual', () => {
      const { notices } = parseUtcpManual({ tools: [{ name: 'a', inputs, tool_call_template: http, outputs: {} }] });
      const cli = createUtcpEngine().discover({ type: 'cli', definition: { name: 'c', command: 'node', outputs: { description: 'libre' } } });
      expect([...notices, ...cli.notices].map((notice) => [notice.contractId, notice.reason])).toEqual([['a', 'unrestricted_schema'], ['c', 'unrestricted_schema']]);
    });
    it('un manual sin outputs también avisa', () => {
      const tool = { inputs, tool_call_template: http };
      const { notices } = parseUtcpManual({ tools: [{ name: 'a', ...tool }, { name: 'b', ...tool, outputs: { type: 'object' } }] });
      expect(notices.map((notice) => [notice.contractId, notice.reason])).toEqual([['a', 'not_declared']]);
    });
  });
  describe('presupuesto por documento', () => {
    const MAX_CHARS = 16_777_216;
    const LONG = 'x'.repeat(1_000_000);
    const json = (schema: unknown) => ({ content: { 'application/json': { schema } } });
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    const operations = (count: number, operation: unknown) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`/o${i}`, { post: operation }]));
    const props = (count: number, schema: unknown) => ({ type: 'object', properties: Object.fromEntries(Array.from({ length: count }, (_, i) => [`p${i}`, schema])) });
    const discover = (paths: unknown, schemas: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
      parseOpenApi(doc(paths, { components: { schemas }, ...extra }));

    it('admite 500 operaciones y rechaza 501', () => {
      expect(discover(operations(500, {})).contracts).toHaveLength(500);
      expect(errorOf(() => discover(operations(501, {})))).toEqual({ code: 'openapi_too_complex', location: '#/paths//o500/post' });
    });

    // Cada operación expande 1000 nodos: la referencia, su destino y 998 propiedades.
    it.each([
      ['la petición', { requestBody: json(ref('Big')) }],
      ['la respuesta, cuyos errores no impiden admitir el contrato', { responses: { 200: json(ref('Big')) } }],
    ])('admite 100 000 nodos acumulados y rechaza uno más en %s', (_name, operation) => {
      const schemas = { Big: props(998, { type: 'string' }) };
      const { contracts, rejected } = discover(operations(100, operation), schemas);
      expect([contracts.length, rejected.length]).toEqual([100, 0]);
      expect(errorOf(() => discover({ ...operations(100, operation), '/z': { post: { requestBody: json({}) } } }, schemas)).code).toBe('openapi_too_complex');
    });

    it('admite 16 777 216 caracteres y rechaza uno más', () => {
      const fixed = 'https://api.test/v1/'.length + ref('L').$ref.length + 'description'.length;
      const withDescription = (length: number) => discover({ '/x': { post: { requestBody: json(ref('L')) } } }, { L: { description: 'x'.repeat(length) } });
      expect(withDescription(MAX_CHARS - fixed).contracts).toHaveLength(1);
      expect(errorOf(() => withDescription(MAX_CHARS - fixed + 1)).code).toBe('openapi_too_complex');
    }, 30_000);

    it.each<[string, unknown, Record<string, unknown>, Record<string, unknown>?]>([
      ['una description compartida por $ref', { '/x': { post: { requestBody: json(props(17, ref('L'))) } } }, { L: { type: 'string', description: LONG } }],
      ['un enum compartido entre operaciones', operations(17, { requestBody: json(ref('L')) }), { L: { enum: [LONG] } }],
      ['un nombre de propiedad compartido', operations(17, { requestBody: json(ref('L')) }), { L: { properties: { [LONG]: {} } } }],
      ['un items que no es un objeto', operations(17, { requestBody: json(ref('L')) }), { L: { items: [LONG] } }],
      ['un nombre de parámetro compartido', operations(17, { parameters: [ref('L')] }), { L: { name: LONG, in: 'query', schema: {} } }],
      ['un esquema de seguridad global', operations(17, {}), {}, { security: [{ [LONG]: [] }] }],
      ['una variable de servidor repetida', operations(1, {}), {}, { servers: [{ url: `https://a.test/${'{v}'.repeat(17)}`, variables: { v: { default: LONG } } }] }],
    ])('un documento pequeño no puede multiplicar %s', (_name, paths, schemas, extra) => {
      expect(errorOf(() => discover(paths, schemas, extra)).code).toBe('openapi_too_complex');
    });

    it('superar el tope de una operación no invalida las demás', () => {
      const { contracts, rejected } = discover({ '/a': { post: { requestBody: json(props(20_000, {})) } }, '/b': { post: {} } });
      expect(contracts.map((contract) => contract.contractId)).toEqual(['post_b']);
      expect(rejected.map((r) => r.error.code)).toEqual(['openapi_too_complex']);
    });

    it('un valor que no es JSON rechaza solo su operación', () => {
      const cyclic: Record<string, unknown> = {};
      cyclic.self = cyclic;
      const { contracts, rejected } = discover({ '/a': { post: { requestBody: json({ default: cyclic }) } }, '/b': { post: {} } });
      expect(contracts).toHaveLength(1);
      expect(rejected.map((r) => r.error.code)).toEqual(['canonical_unsupported_value']);
    });
  });
  it('servidor relativo o ausente exige baseUrl', () => {
    expect(parseOpenApi(doc({ '/x': { get: {} } }, { servers: [{ url: '/v1' }] })).rejected[0]?.error.code).toBe('openapi_server_missing');
  });
  it.each([
    [null, 'openapi_invalid'], [{ swagger: '2.0' }, 'openapi_unsupported_version'], [{ openapi: '4.0.0' }, 'openapi_unsupported_version'],
    [{ openapi: '3.1.0' }, 'openapi_invalid'], [{ openapi: '3.1.0', paths: { x: {} } }, 'openapi_invalid'],
  ])('documento inválido %j → %s', (document, code) => {
    expect(errorOf(() => parseOpenApi(document)).code).toBe(code);
  });
});

describe('parseCliDefinition', () => {
  const definition = { name: 'c', command: 'node', args: [{ param: 'p' }], inputs: { type: 'object', properties: { p: { type: 'string' } } } };
  it('genera un contrato CLI', () => {
    expect(parseCliDefinition(definition)).toMatchObject({ kind: 'cli', contractId: 'c', invocation: { command: 'node' } });
  });
  it.each([
    [null, 'cli_definition_invalid'],
    [{ ...definition, shell: true }, 'cli_definition_invalid'],
    [{ ...definition, command: '' }, 'cli_definition_invalid'],
    [{ ...definition, args: 'p' }, 'cli_definition_invalid'],
    [{ ...definition, args: [{ param: 'p', option: '--x', allowLeadingDash: true }] }, 'cli_definition_invalid'],
    [{ ...definition, args: [{ param: 'p', option: '--x y' }] }, 'contract_invalid'],
    [{ ...definition, args: [] }, 'contract_param_unmapped'],
    [{ ...definition, args: [{ param: 'p' }, { param: 'z' }] }, 'contract_param_unmapped'],
  ])('rechaza %j → %s', (input, code) => {
    expect(errorOf(() => parseCliDefinition(input)).code).toBe(code);
  });
});
