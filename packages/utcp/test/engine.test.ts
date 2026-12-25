import { readFileSync } from 'node:fs';

import { describe, expect, expectTypeOf, it } from 'vitest';

import { ACCREDITATION_NOTICE, createUtcpEngine, isCredentialName, type UtcpAccreditation, type UtcpExecutionResult } from '../src/index.js';

import { registerHttp } from './helpers/contracts.js';
import { startServer } from './helpers/server.js';

const inputs = { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 3 } } };

describe('engine.execute', () => {
  it('rechaza la deriva antes de ejecutar', async () => {
    const server = await startServer((_req, res) => res.end());
    try {
      const engine = createUtcpEngine({ policy: { http: { allowPrivate: [`127.0.0.1:${server.port}`] } } });
      const old = registerHttp(engine, `http://127.0.0.1:${server.port}/v1`);
      const current = registerHttp(engine, `http://127.0.0.1:${server.port}/v2`);
      expect(await engine.execute(old)).toMatchObject({
        status: 'contract_violation', code: 'contract_drift', contract: { revision: 2, sha256: current.expectedSha256 }, evidence: null,
      });
      expect(server.connections()).toBe(0);
    } finally {
      await server.close();
    }
  });

  it.each([
    [{ id: 'larguísimo' }, ['maxLength']], [{}, ['required']], [{ id: 'a', extra: 1 }, ['additionalProperties']], [[], []], ['x', []], [{ id: undefined }, []],
  ])('argumentos inválidos %j', async (args, keywords) => {
    const engine = createUtcpEngine();
    const ref = registerHttp(engine, 'http://api.test/{id}', {}, { inputs });
    const result = await engine.execute({ ...ref, args });
    expect(result).toMatchObject({ status: 'contract_violation', code: 'arguments_invalid', evidence: null });
    if (result.status === 'contract_violation') expect(result.violations.map((v) => v.keyword)).toEqual(keywords);
  });

  it('los argumentos no declarados también se limitan a 100 violaciones', async () => {
    const engine = createUtcpEngine();
    const args = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`x${i}`, 1]));
    const result = await engine.execute({ ...registerHttp(engine, 'http://api.test/', {}, { inputs: { type: 'object' } }), args });
    expect(result).toMatchObject({ status: 'contract_violation', code: 'arguments_invalid' });
    if (result.status === 'contract_violation') expect(result.violations).toHaveLength(100);
  });

  it('no permite ampliar el plazo de la política', async () => {
    const engine = createUtcpEngine({ policy: { http: { timeoutMs: 100 } } });
    const ref = registerHttp(engine, 'http://api.test/');
    for (const timeoutMs of [101, 0, 1.5, Number.NaN]) {
      expect(await engine.execute({ ...ref, timeoutMs })).toMatchObject({ status: 'contract_violation', code: 'execution_options_invalid' });
    }
  });

  it('checkDestination consulta el guard sin conectar', async () => {
    const engine = createUtcpEngine({ resolver: async () => ['10.0.0.1'] });
    expect((await engine.checkDestination('http://interno.test/')).verdicts.map((v) => v.code)).toEqual(['allowed_public', 'blocked_private']);
  });
});

describe('sensitiveInputs', () => {
  const text = { type: 'string' };
  // El guard bloquea la dirección privada: basta llegar al ejecutor, sin red.
  const execute = (properties: Record<string, unknown>, args: Record<string, unknown>, options: { sensitiveArgs?: string[] } = {}, sensitiveNames: string[] = []) => {
    const engine = createUtcpEngine({ policy: { sensitiveNames } });
    return engine.execute({ ...registerHttp(engine, 'http://10.0.0.1/', { http_method: 'POST' }, { inputs: { type: 'object', properties } }), args, ...options });
  };

  it.each([
    ['por nombre', { access_token: text }, { access_token: 'abc' }, []],
    ['por format: password', { ref: { ...text, format: 'password' } }, { ref: 'abc' }, []],
    ['por un nombre anidado', { body: { type: 'object' } }, { body: { password: 'abc' } }, []],
    ['por un nombre de la política', { numeroSocio: text }, { numeroSocio: '77' }, ['numero_socio']],
  ])('true %s', async (_name, properties, args, sensitiveNames) => {
    expect(await execute(properties, args, {}, sensitiveNames)).toMatchObject({ status: 'blocked', sensitiveInputs: true });
  });

  it('false en una llamada corriente, aunque el llamador use sensitiveArgs o el argumento sensible falte', async () => {
    expect(await execute({ id: text }, { id: '7' })).toMatchObject({ status: 'blocked', sensitiveInputs: false });
    expect(await execute({ id: text }, { id: '7' }, { sensitiveArgs: ['id'] })).toMatchObject({ status: 'blocked', sensitiveInputs: false });
    expect(await execute({ token: text }, {})).toMatchObject({ status: 'blocked', sensitiveInputs: false });
  });

  it('false si se rechaza antes de invocar', async () => {
    expect(await execute({ token: text }, { token: 1 })).toMatchObject({ code: 'arguments_invalid', sensitiveInputs: false });
    expect(await createUtcpEngine().execute({ contractId: 'nada', expectedSha256: '' })).toMatchObject({ code: 'contract_not_found', sensitiveInputs: false });
  });

  it.each([[{ API_TOKEN: 'abc' }, true], [{ API_TOKEN: '' }, false], [{ MODO: 'abc' }, false]])('entorno CLI %j → %s', async (env, expected) => {
    const engine = createUtcpEngine({ policy: { cli: { commands: {}, env } } });
    const record = engine.register(engine.discover({ type: 'cli', definition: { name: 'c', command: 'x' } }).contracts[0]);
    expect(await engine.execute({ contractId: 'c', expectedSha256: record.sha256 })).toMatchObject({ code: 'cli_command_not_allowed', sensitiveInputs: expected });
    // El entorno no viaja en una petición HTTP.
    expect(await engine.execute(registerHttp(engine, 'http://10.0.0.1/'))).toMatchObject({ status: 'blocked', sensitiveInputs: false });
  });
});

it('isCredentialName se exporta para las políticas del host', () => {
  expect(['Authorization', 'cookie', 'X-Api-Key'].every(isCredentialName)).toBe(true);
  expect(isCredentialName('x-trace')).toBe(false);
});

describe('regla normativa de acreditación', () => {
  it('por tipos: ningún resultado puede declarar que acredita requisitos de negocio', () => {
    expectTypeOf<UtcpExecutionResult['accreditation']>().toEqualTypeOf<UtcpAccreditation>();
    expectTypeOf<UtcpAccreditation['accreditsBusinessRequirements']>().toEqualTypeOf<false>();
    expectTypeOf<{ scope: 'invocation_and_data_preparation'; accreditsBusinessRequirements: true; notice: typeof ACCREDITATION_NOTICE }>()
      .not.toExtend<UtcpAccreditation>();
  });

  it('en ejecución: todos los estados la llevan y es inmutable', async () => {
    const server = await startServer((req, res) => {
      if (req.url === '/ok') res.end('{}');
      else if (req.url === '/error') res.writeHead(500).end();
    });
    try {
      const engine = createUtcpEngine({ policy: { http: { allowPrivate: [`127.0.0.1:${server.port}`], timeoutMs: 200 } } });
      const base = `http://127.0.0.1:${server.port}`;
      const results = [
        await engine.execute(registerHttp(engine, `${base}/ok`)),
        await engine.execute(registerHttp(engine, `${base}/error`)),
        await engine.execute(registerHttp(engine, `${base}/cuelga`)),
        await engine.execute(registerHttp(engine, 'http://10.0.0.1/')),
        await engine.execute({ contractId: 'nada', expectedSha256: '' }),
      ];
      expect(results.map((r) => r.status)).toEqual(['ok', 'error', 'timeout', 'blocked', 'contract_violation']);
      for (const result of results) {
        expect(result.accreditation).toEqual({
          scope: 'invocation_and_data_preparation', accreditsBusinessRequirements: false, notice: ACCREDITATION_NOTICE,
        });
        expect(Object.isFrozen(result) && Object.isFrozen(result.accreditation)).toBe(true);
      }
    } finally {
      await server.close();
    }
  });
});

it('el paquete no declara binario ni depende del SDK de MCP', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as Record<string, unknown>;
  expect(manifest.bin).toBeUndefined();
  expect(JSON.stringify(manifest)).not.toContain('modelcontextprotocol');
});
