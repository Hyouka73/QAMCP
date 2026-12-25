import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';

import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';

import { createCapabilityPorts, type PortResult, type UtcpHostConfig, type UtcpInvocation, type UtcpPort } from '../ports/index.js';

const SECRET = 'tok-ultra-secreto-123';
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ port: number; hits: () => number }> {
  let hits = 0;
  const server = createServer((req, res) => {
    hits += 1;
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  return { port: (server.address() as AddressInfo).port, hits: () => hits };
}

function unwrap<T>(result: PortResult<T, string>): T {
  if (!result.ok) throw new Error(`${result.failure.code}: ${result.failure.message}`);
  return result.value;
}

function openapi(port: number) {
  return {
    type: 'openapi' as const,
    baseUrl: `http://127.0.0.1:${port}`,
    document: {
      openapi: '3.0.0',
      info: { title: 'demo', version: '1' },
      paths: {
        '/orders/{id}': {
          get: {
            operationId: 'getOrder',
            parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
            responses: { 200: { description: 'ok' } },
          },
        },
        '/broken': {
          get: {
            operationId: 'broken',
            parameters: [{ name: 'c', in: 'cookie', required: true, schema: { type: 'string' } }],
            responses: { 200: { description: 'ok' } },
          },
        },
      },
    },
  };
}

const utcpWith = (utcp: UtcpHostConfig): UtcpPort => createCapabilityPorts({ utcp }).utcp;

async function invokeOrder(port: UtcpPort, serverPort: number, headers?: Record<string, string>): Promise<UtcpInvocation> {
  const { candidates } = unwrap(port.discoverContracts(openapi(serverPort)));
  const { contractId, sha256 } = unwrap(port.registerContract(candidates[0]?.contract));
  return unwrap(await port.invoke({ contractId, expectedSha256: sha256, args: { id: '7' }, ...(headers ? { headers } : {}) }));
}

describe('UtcpPort', () => {
  it('descubre, propaga los rechazos, registra e invoca contra el destino permitido', async () => {
    const server = await serve((_req, res) => res.setHeader('content-type', 'application/json').end('{"id":"7"}'));
    const port = utcpWith({ http: { allowPrivate: [`127.0.0.1:${server.port}`] } });

    const discovery = unwrap(port.discoverContracts(openapi(server.port)));
    expect(discovery.candidates).toHaveLength(1);
    expect(discovery.rejected).toHaveLength(1);
    expect(discovery.rejected[0]?.code).toBe('openapi_parameter_unsupported');
    expect(discovery.rejected[0]?.source).toContain('/broken');

    const invocation = await invokeOrder(port, server.port);
    expect(invocation).toMatchObject({ status: 'ok', code: 'ok', dispatched: true, violations: [] });
    expect(invocation.readImmediateData()).toEqual({ output: { text: '{"id":"7"}', json: { id: '7' } }, cliArgv: null });
    expect(unwrap(port.listContracts())).toHaveLength(1);
    expect(server.hits()).toBe(1);
  });

  it('serializar el resultado no arrastra la salida ni las credenciales', async () => {
    const server = await serve((_req, res) => res.end(JSON.stringify({ access_token: SECRET, nota: 'dato' })));
    const port = utcpWith({ http: { allowPrivate: [`127.0.0.1:${server.port}`] } });
    const invocation = await invokeOrder(port, server.port, { authorization: `Bearer ${SECRET}` });

    expect(invocation.readImmediateData().output?.text).toContain(SECRET);
    expect(JSON.stringify(invocation)).not.toContain(SECRET);
    expect(Object.keys(JSON.parse(JSON.stringify(invocation)) as object).sort()).toEqual(
      ['accreditation', 'code', 'contract', 'dispatched', 'evidence', 'message', 'sensitiveInputs', 'status', 'violations'],
    );
  });

  describe('la evidencia persistible no contiene secretos conocidos', () => {
    const VALUE = 'valor-sensible-9876';
    const manual = (url: string, name: string) => ({
      type: 'utcp_manual' as const,
      document: {
        tools: [{
          name: 'tool', inputs: { type: 'object', required: [name], properties: { [name]: { type: 'string' } } },
          tool_call_template: { call_template_type: 'http', url },
        }],
      },
    });
    const invoke = async (port: UtcpPort, source: Parameters<UtcpPort['discoverContracts']>[0], request: { args: object; headers?: Record<string, string>; evidenceExcerpts?: boolean }) => {
      const { contractId, sha256 } = unwrap(port.registerContract(unwrap(port.discoverContracts(source)).candidates[0]?.contract));
      return unwrap(await port.invoke({ contractId, expectedSha256: sha256, ...request }));
    };
    const loopback = async (handler: Parameters<typeof serve>[0]) => {
      const urls: string[] = [];
      const server = await serve((req, res) => {
        urls.push(req.url ?? '');
        handler(req, res);
      });
      return { urls, base: `http://127.0.0.1:${server.port}`, port: utcpWith({ http: { allowPrivate: [`127.0.0.1:${server.port}`] } }) };
    };

    it('argumento sensible en la ruta', async () => {
      const { urls, base, port } = await loopback((_req, res) => res.end('{}'));
      const invocation = await invoke(port, manual(`${base}/bot{token}/me`, 'token'), { args: { token: VALUE } });
      expect(urls).toEqual([`/bot${VALUE}/me`]);
      expect(invocation).toMatchObject({ status: 'ok', evidence: { request: { url: `${base}/bot%5BREDACTED%5D/me` } } });
      expect(JSON.stringify(invocation)).not.toContain(VALUE);
    });

    it('valor de Authorization repetido en la consulta', async () => {
      const { urls, base, port } = await loopback((_req, res) => res.end('{}'));
      const invocation = await invoke(port, manual(`${base}/`, 'ref'), { args: { ref: VALUE }, headers: { authorization: `Bearer ${VALUE}` } });
      expect(urls).toEqual([`/?ref=${VALUE}`]);
      expect(invocation.status).toBe('ok');
      expect(JSON.stringify(invocation)).not.toContain(VALUE);
    });

    it('programa CLI que repite un argumento sin marcar por stdout y stderr', async () => {
      const args = ['-e', 'const v = process.argv[1]; process.stdout.write("out " + v); process.stderr.write("err " + v)'];
      const port = utcpWith({ cli: { cwd: tmpdir(), commands: { eco: { executable: process.execPath, argsPrefix: args } } } });
      const definition = {
        name: 'eco', command: 'eco', args: [...args, { param: 'dato' }], inputs: { type: 'object', properties: { dato: { type: 'string' } } },
      };
      const invocation = await invoke(port, { type: 'cli', definition }, { args: { dato: VALUE }, evidenceExcerpts: true });
      expect(invocation).toMatchObject({ status: 'ok', evidence: { stdout: { excerpt: 'out [REDACTED]' }, stderr: { excerpt: 'err [REDACTED]' } } });
      expect(JSON.stringify(invocation)).not.toContain(VALUE);
      expect(invocation.readImmediateData()).toMatchObject({ output: { text: `out ${VALUE}` } });
      expect(invocation.readImmediateData().cliArgv?.at(-1)).toBe(VALUE);
    });

    it('fragmento de Location con un token', async () => {
      const { base, port } = await loopback((_req, res) => res.writeHead(302, { location: 'https://app.test/cb#access_token=SECRETO123' }).end());
      const invocation = await invoke(port, manual(`${base}/`, 'ref'), { args: { ref: 'x' } });
      const shown = 'https://app.test/cb#%5BREDACTED%5D';
      expect(invocation).toMatchObject({
        status: 'blocked', evidence: { redirects: [{ to: shown }], response: { headers: { location: shown } }, guardDecisions: [{}, { url: shown }] },
      });
      expect(JSON.stringify(invocation)).not.toContain('SECRETO123');
    });
  });

  describe.each([['por defecto', {}], ['con extractos', { evidenceExcerpts: true }]] as const)('secretos que emite el destino, evidencia %s', (_mode, options) => {
    const TOKEN = 'SECRETO12345';
    const enc = encodeURIComponent;
    const source = (base: string) => ({
      type: 'utcp_manual' as const,
      document: { tools: [{ name: 'tool', tool_call_template: { call_template_type: 'http', url: `${base}/` } }] },
    });
    const invoke = async (port: UtcpPort, origin: Parameters<UtcpPort['discoverContracts']>[0]) => {
      const { contractId, sha256 } = unwrap(port.registerContract(unwrap(port.discoverContracts(origin)).candidates[0]?.contract));
      return unwrap(await port.invoke({ contractId, expectedSha256: sha256, ...options }));
    };
    const respond = async (handler: (res: ServerResponse) => void) => {
      const server = await serve((_req, res) => handler(res));
      return invoke(utcpWith({ http: { allowPrivate: [`127.0.0.1:${server.port}`] } }), source(`http://127.0.0.1:${server.port}`));
    };

    it.each([
      [`redirigiendo a url=https://app.test/cb?access_token=${TOKEN}`], [`next=https://app.test/cb#access_token=${TOKEN}`],
      [`<meta http-equiv="refresh" content="0;url=https://app.test/cb?access_token=${TOKEN}">`],
      [JSON.stringify({ raw: JSON.stringify({ access_token: TOKEN }) })], [JSON.stringify({ token: { value: TOKEN } })], [JSON.stringify({ tokens: [TOKEN] })],
      [`<access_token>${TOKEN}</access_token>`], [`data=a%3D1%26access_token%3D${TOKEN}`],
    ])('cuerpo %s', async (body) => {
      const invocation = await respond((res) => res.end(body));
      expect(invocation.status).toBe('ok');
      expect(invocation.readImmediateData().output?.text).toBe(body);
      expect(JSON.stringify(invocation)).not.toContain(TOKEN);
    });

    it.each([
      [`https://cuenta.blob.core.windows.net/c/z?sv=1&sig=${TOKEN}`], [`/cb?code=${TOKEN}`], [`https://app.test/cb?SAMLResponse=${TOKEN}`],
      [`https://a.test/?r=${enc(`https://b.test/?u=${enc(`https://c.test/#access_token=${TOKEN}`)}`)}`],
    ])('Location %s', async (location) => {
      const invocation = await respond((res) => res.writeHead(302, { location }).end());
      expect(invocation).toMatchObject({ status: 'blocked', evidence: { redirects: [{ status: 302 }] } });
      expect(JSON.stringify(invocation)).not.toContain(TOKEN);
    });

    it('cabecera Refresh', async () => {
      const invocation = await respond((res) => res.setHeader('refresh', `0;url=https://app.test/cb#access_token=${TOKEN}`).end('{}'));
      expect(invocation).toMatchObject({ status: 'ok', evidence: { response: { headers: { refresh: '0;url=https://app.test/cb#%5BREDACTED%5D' } } } });
      expect(JSON.stringify(invocation)).not.toContain(TOKEN);
    });

    it('proceso que imprime una URL con un token', async () => {
      const args = ['-e', `process.stdout.write("login ok url=https://a/?access_token=" + "SECRETO" + 12345)`];
      const port = utcpWith({ cli: { cwd: tmpdir(), commands: { login: { executable: process.execPath, argsPrefix: args } } } });
      const invocation = await invoke(port, { type: 'cli', definition: { name: 'login', command: 'login', args } });
      expect(invocation.readImmediateData().output?.text).toContain(TOKEN);
      expect(JSON.stringify(invocation)).not.toContain(TOKEN);
    });
  });

  it('el puerto no activa extractos por su cuenta', async () => {
    const server = await serve((_req, res) => res.end('texto libre'));
    const invocation = await invokeOrder(utcpWith({ http: { allowPrivate: [`127.0.0.1:${server.port}`] } }), server.port);
    expect(invocation).toMatchObject({ status: 'ok', evidence: { response: { body: { bytes: 11, excerpt: null } } } });
  });

  it('un identificador de 64 bits no es una violación y su valor exacto queda señalado', async () => {
    const server = await serve((_req, res) => res.setHeader('content-type', 'application/json').end('{"id":1212092628029698048}'));
    const port = utcpWith({ http: { allowPrivate: [`127.0.0.1:${server.port}`] } });
    const responses = { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'integer', format: 'int64' } } } } } } };
    const { candidates } = unwrap(port.discoverContracts({
      type: 'openapi', baseUrl: `http://127.0.0.1:${server.port}`, document: { openapi: '3.0.0', paths: { '/x': { get: { operationId: 'x', responses } } } },
    }));
    const { contractId, sha256 } = unwrap(port.registerContract(candidates[0]?.contract));
    const invocation = unwrap(await port.invoke({ contractId, expectedSha256: sha256 }));
    expect(invocation.status).toBe('ok');
    expect(invocation.readImmediateData().output?.unsafeIntegers).toEqual([{ path: '#/id', text: '1212092628029698048' }]);
  });

  it('avisa de los contratos cuya salida no se validará', () => {
    const { notices } = unwrap(utcpWith({}).discoverContracts(openapi(1)));
    expect(notices).toMatchObject([{ code: 'output_not_validated', contractId: 'getOrder', reason: 'not_declared' }]);
  });

  it('nunca acredita requisitos de negocio ni ofrece un veredicto', async () => {
    const server = await serve((_req, res) => res.end('ok'));
    const invocation = await invokeOrder(utcpWith({ http: { allowPrivate: [`127.0.0.1:${server.port}`] } }), server.port);

    expectTypeOf<UtcpInvocation['accreditation']['accreditsBusinessRequirements']>().toEqualTypeOf<false>();
    expect(invocation.accreditation.accreditsBusinessRequirements).toBe(false);
    expect(invocation.accreditation.scope).toBe('invocation_and_data_preparation');
    expect(Object.isFrozen(invocation.accreditation)).toBe(true);
    expect(invocation).not.toHaveProperty('verdict');
    expect(invocation).not.toHaveProperty('qap');
  });

  it('bloquea por defecto los destinos privados sin llegar a conectar', async () => {
    const server = await serve((_req, res) => res.end('no'));
    const port = utcpWith({});
    const invocation = await invokeOrder(port, server.port);
    expect(invocation).toMatchObject({ status: 'blocked', code: 'blocked_loopback', dispatched: false });
    expect(invocation.accreditation.accreditsBusinessRequirements).toBe(false);
    expect(unwrap(await port.checkDestination(`http://127.0.0.1:${server.port}/`)).allowed).toBe(false);
    expect(server.hits()).toBe(0);
  });

  it('conserva dispatched en un fallo posterior a la conexión', async () => {
    const server = await serve((_req, res) => {
      res.statusCode = 500;
      res.end('fallo');
    });
    const invocation = await invokeOrder(utcpWith({ http: { allowPrivate: [`127.0.0.1:${server.port}`] } }), server.port);
    expect(invocation).toMatchObject({ status: 'error', code: 'http_status_error', dispatched: true });
    expect(invocation.accreditation.accreditsBusinessRequirements).toBe(false);
  });

  it('no ejecuta nada si el hash revisado no es el vigente', async () => {
    const server = await serve((_req, res) => res.end('no'));
    const port = utcpWith({ http: { allowPrivate: [`127.0.0.1:${server.port}`] } });
    const { candidates } = unwrap(port.discoverContracts(openapi(server.port)));
    const { contractId } = unwrap(port.registerContract(candidates[0]?.contract));
    expect(unwrap(await port.invoke({ contractId, expectedSha256: '0'.repeat(64), args: { id: '7' } })))
      .toMatchObject({ status: 'contract_violation', code: 'contract_drift', dispatched: false, evidence: null });
    expect(server.hits()).toBe(0);
  });

  const cliSource = {
    type: 'cli' as const,
    definition: {
      name: 'seed', command: 'seed', args: [{ param: 'value' }],
      inputs: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
    },
  };

  it('no permite ningún comando CLI por defecto', async () => {
    const port = utcpWith({});
    const { candidates } = unwrap(port.discoverContracts(cliSource));
    const { contractId, sha256 } = unwrap(port.registerContract(candidates[0]?.contract));
    expect(unwrap(await port.invoke({ contractId, expectedSha256: sha256, args: { value: 'x' } })))
      .toMatchObject({ status: 'blocked', code: 'cli_command_not_allowed', dispatched: false });
  });

  it('la evidencia CLI guarda la huella de argv, no los argumentos', async () => {
    const definition = { ...cliSource.definition, args: ['-e', 'process.stdout.write("hecho")', { param: 'value' }] };
    const port = utcpWith({
      cli: { cwd: tmpdir(), commands: { seed: { executable: process.execPath, argsPrefix: ['-e', 'process.stdout.write("hecho")'] } } },
    });
    const { candidates } = unwrap(port.discoverContracts({ type: 'cli', definition }));
    const { contractId, sha256 } = unwrap(port.registerContract(candidates[0]?.contract));
    const invocation = unwrap(await port.invoke({ contractId, expectedSha256: sha256, args: { value: SECRET } }));

    expect(invocation).toMatchObject({ status: 'ok', dispatched: true });
    expect(invocation.evidence).toMatchObject({ kind: 'cli', argv: { count: 3 } });
    expect(invocation.readImmediateData().cliArgv?.at(-1)).toBe(SECRET);
    expect(invocation.readImmediateData().output?.text).toBe('hecho');
    expect(JSON.stringify(invocation)).not.toContain(SECRET);
  });

  it('traduce los errores de la librería a fallos tipados', () => {
    const port = utcpWith({});
    expect(port.discoverContracts({ type: 'openapi', document: { openapi: '2.0' } }))
      .toMatchObject({ ok: false, failure: { code: 'openapi_unsupported_version' } });
    expect(port.registerContract({ contractId: 'x' })).toMatchObject({ ok: false, failure: { code: 'contract_invalid' } });
  });

  it('sin configurar, todas las operaciones devuelven capability_unavailable', async () => {
    const { utcp, availability } = createCapabilityPorts();
    const expected = {
      ok: false,
      failure: { code: 'capability_unavailable', capability: 'utcp', reason: 'not_configured', message: 'El host no ha configurado UTCP.' },
    };
    expect(utcp.discoverContracts(cliSource)).toEqual(expected);
    expect(utcp.registerContract({})).toEqual(expected);
    expect(utcp.listContracts()).toEqual(expected);
    expect(await utcp.checkDestination('https://example.com')).toEqual(expected);
    expect(await utcp.invoke({ contractId: 'x', expectedSha256: 'y' })).toEqual(expected);
    expect(availability.utcp).toEqual({ available: false, failure: expected.failure });
  });

  it('una política inválida no lanza al componer', () => {
    const { utcp } = createCapabilityPorts({ utcp: { cli: { cwd: tmpdir(), commands: { x: { executable: 'node' } } } } });
    expect(utcp.listContracts()).toEqual({
      ok: false,
      failure: {
        code: 'capability_unavailable', capability: 'utcp', reason: 'invalid_configuration',
        message: 'Configuración de UTCP inválida: executable debe ser una ruta absoluta.',
      },
    });
  });
});
