import type http from 'node:http';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createUtcpEngine, sha256Hex, type DnsResolver, type UtcpPolicy } from '../src/index.js';

import { httpEvidence, registerHttp } from './helpers/contracts.js';
import { startServer, type ReceivedRequest, type TestServer } from './helpers/server.js';
import { selfSignedCertificate } from './helpers/tls.js';

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
async function serve(handler: (req: ReceivedRequest, res: http.ServerResponse) => void, options?: Parameters<typeof startServer>[1]): Promise<TestServer> {
  const server = await startServer(handler, options);
  servers.push(server);
  return server;
}
const okServer = (options?: Parameters<typeof startServer>[1]) => serve((_req, res) => res.end('{"ok":true}'), options);
const redirectTo = (location: string, status = 302) => serve((_req, res) => res.writeHead(status, { location }).end());

const noDns: DnsResolver = async (hostname) => {
  throw new Error(`DNS inesperado: ${hostname}`);
};
const engineFor = (http: UtcpPolicy['http'], resolver: DnsResolver = noDns) => createUtcpEngine({ policy: { http }, resolver });

describe('outputValidation', () => {
  const outputs = { type: 'object', required: ['ausente'] };
  it.each([
    ['always', { id: 'x' }, 'output_schema_mismatch'], [undefined, { id: 'x' }, 'output_schema_mismatch'], ['never', { id: 'x' }, 'ok'],
    ['unless_sensitive', { id: 'x' }, 'output_schema_mismatch'], ['unless_sensitive', { api_key: 'x' }, 'ok'],
    ['otra', { id: 'x' }, 'execution_options_invalid'],
  ] as const)('%s con %j → %s', async (outputValidation, args, code) => {
    const server = await okServer();
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${server.port}`] });
    const inputs = { type: 'object', properties: { id: { type: 'string' }, api_key: { type: 'string' } } };
    const ref = registerHttp(engine, `http://127.0.0.1:${server.port}/`, {}, { inputs, outputs });
    const request = { ...ref, args, outputValidation } as Parameters<typeof engine.execute>[0];
    expect((await engine.execute(request)).code).toBe(code);
    expect(server.requests).toHaveLength(outputValidation === 'otra' ? 0 : 1);
  });
});

describe('invocación HTTP', () => {
  it('envía la petición tipada y captura evidencia completa con secretos redactados', async () => {
    const body = '{"id":7,"access_token":"tok-del-servidor","eco":"Bearer s3cr3t-llamador"}';
    const server = await serve((_req, res) => {
      res.writeHead(201, { 'content-type': 'application/json', 'set-cookie': 'sid=abc123', 'x-eco': 's3cr3t-llamador', 'x-libre': 'v' }).end(body);
    });
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${server.port}`] });
    const inputs = {
      type: 'object', required: ['id', 'payload'],
      properties: { id: { type: 'string' }, payload: { type: 'object' }, api_key: { type: 'string' }, tag: { type: 'array', items: { type: 'string' } } },
    };
    const ref = registerHttp(engine, `http://127.0.0.1:${server.port}/users/{id}`, { http_method: 'POST', body_field: 'payload', headers: { 'X-Fijo': '1' } }, { inputs });
    const result = await engine.execute({
      ...ref,
      args: { id: 'a/b ?#', payload: { z: 1, a: 'ñ' }, api_key: 'clave-en-query', tag: ['x', 'y'] },
      headers: { Authorization: 'Bearer s3cr3t-llamador' },
      evidenceExcerpts: true,
    });

    expect(result).toMatchObject({ status: 'ok', code: 'ok', output: { text: body, json: { id: 7 } } });
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]).toMatchObject({
      method: 'POST', url: '/users/a%2Fb%20%3F%23?api_key=clave-en-query&tag=x&tag=y', body: '{"a":"ñ","z":1}',
      headers: { authorization: 'Bearer s3cr3t-llamador', 'x-fijo': '1', host: `127.0.0.1:${server.port}` },
    });

    const evidence = httpEvidence(result);
    expect(evidence).toMatchObject({
      contract: { contractId: 'tool', revision: 1, sha256: ref.expectedSha256 },
      dispatched: true, connectedAddress: '127.0.0.1', redirects: [],
      request: { method: 'POST', headers: { authorization: '[REDACTED]', 'x-fijo': '1' }, bodySha256: sha256Hex('{"a":"ñ","z":1}'), bodyBytes: 16 },
      response: {
        status: 201, complete: true, headers: { 'set-cookie': '[REDACTED]', 'x-eco': '[REDACTED]', 'x-libre': `[OMITTED bytes=1 sha256=${sha256Hex('v')}]` },
        body: { sha256: sha256Hex(body), bytes: Buffer.byteLength(body), excerpt: '{"id":7,"access_token":"[REDACTED]","eco":"[REDACTED]"}', excerptTruncated: false },
      },
      timing: { timeoutMs: 30_000 },
    });
    expect(evidence.guardDecisions.map((v) => v.code)).toEqual(['allowed_by_allowlist']);
    const serialized = JSON.stringify(evidence);
    for (const secret of ['s3cr3t-llamador', 'clave-en-query', 'tok-del-servidor', 'abc123']) expect(serialized).not.toContain(secret);
  });

  it('usa el reloj inyectado', async () => {
    const server = await okServer();
    let tick = 0;
    const engine = createUtcpEngine({
      policy: { http: { allowPrivate: [`127.0.0.1:${server.port}`] } },
      clock: { now: () => 0, monotonic: () => (tick += 5), schedule: () => () => undefined },
    });
    const result = await engine.execute(registerHttp(engine, `http://127.0.0.1:${server.port}/`));
    expect(httpEvidence(result).timing).toEqual({ startedAt: '1970-01-01T00:00:00.000Z', durationMs: 5, timeoutMs: 30_000 });
  });

  it('un estado no 2xx es error, no éxito', async () => {
    const server = await serve((_req, res) => res.writeHead(500).end('fallo'));
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${server.port}`] });
    const result = await engine.execute(registerHttp(engine, `http://127.0.0.1:${server.port}/`));
    expect(result).toMatchObject({ status: 'error', code: 'http_status_error', cause: '500', output: { text: 'fallo' } });
  });

  it('valida la respuesta contra outputs', async () => {
    const server = await okServer();
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${server.port}`] });
    const ref = registerHttp(engine, `http://127.0.0.1:${server.port}/`, {}, { outputs: { type: 'object', required: ['id'] } });
    expect(await engine.execute(ref)).toMatchObject({
      status: 'contract_violation', code: 'output_schema_mismatch', violations: [{ path: '#/id', keyword: 'required' }], evidence: { dispatched: true },
    });
  });

  it('el plazo total aborta el socket aunque el servidor siga enviando datos', async () => {
    let closed = false;
    const server = await serve((_req, res) => {
      res.writeHead(200);
      const drip = setInterval(() => res.write('.'), 20);
      res.on('close', () => {
        closed = true;
        clearInterval(drip);
      });
    });
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${server.port}`], timeoutMs: 300 });
    const result = await engine.execute(registerHttp(engine, `http://127.0.0.1:${server.port}/`));
    expect(result).toMatchObject({ status: 'timeout', code: 'http_timeout', evidence: { dispatched: true, response: { complete: false } } });
    await expect.poll(() => closed).toBe(true);
    expect(server.requests).toHaveLength(1);
  });

  it('el plazo cubre un servidor que no responde y un DNS que no contesta', async () => {
    const server = await serve(() => undefined);
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${server.port}`], timeoutMs: 150 }, () => new Promise(() => undefined));
    expect(await engine.execute(registerHttp(engine, `http://127.0.0.1:${server.port}/`))).toMatchObject({
      status: 'timeout', code: 'http_timeout', evidence: { dispatched: true, response: null },
    });
    expect(await engine.execute(registerHttp(engine, 'http://lento.test/'))).toMatchObject({
      status: 'timeout', code: 'http_timeout', evidence: { dispatched: false },
    });
  });

  it('corta al superar el tope de respuesta', async () => {
    const server = await serve((_req, res) => res.end('x'.repeat(5_000)));
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${server.port}`], maxResponseBytes: 1_000 });
    const result = await engine.execute(registerHttp(engine, `http://127.0.0.1:${server.port}/`));
    expect(result).toMatchObject({ status: 'error', code: 'http_response_too_large', output: null });
    expect(httpEvidence(result).response).toMatchObject({ complete: false, body: { bytes: 1_000 } });
  });

  it('un fallo de conexión es un error tipado, sin reintentos', async () => {
    const server = await okServer();
    await server.close();
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${server.port}`] });
    expect(await engine.execute(registerHttp(engine, `http://127.0.0.1:${server.port}/`))).toMatchObject({
      status: 'error', code: 'http_network_error', cause: 'ECONNREFUSED', evidence: { dispatched: false },
    });
    const flaky = await serve((_req, res) => res.destroy());
    const other = engineFor({ allowPrivate: [`127.0.0.1:${flaky.port}`] });
    expect(await other.execute(registerHttp(other, `http://127.0.0.1:${flaky.port}/`))).toMatchObject({ status: 'error', code: 'http_network_error', cause: 'ECONNRESET' });
    expect(flaky.requests).toHaveLength(1);
  });

  it.each([['..'], ['.'], ['']])('un argumento de ruta "%s" no puede alterar la ruta', async (id) => {
    const server = await okServer();
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${server.port}`] });
    const ref = registerHttp(engine, `http://127.0.0.1:${server.port}/a/{id}/b`, {}, { inputs: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } });
    expect(await engine.execute({ ...ref, args: { id } })).toMatchObject({ status: 'contract_violation', code: 'path_segment_unsafe' });
    expect(server.connections()).toBe(0);
  });

  it.each([[{ Host: 'x' }], [{ 'x-a': 'a\r\nx-b: c' }], [{ 'Transfer-Encoding': 'chunked' }], [{ 'Proxy-Authorization': 'x' }]])(
    'rechaza la cabecera del llamador %j',
    async (headers) => {
      const server = await okServer();
      const engine = engineFor({ allowPrivate: [`127.0.0.1:${server.port}`] });
      const result = await engine.execute({ ...registerHttp(engine, `http://127.0.0.1:${server.port}/`), headers });
      expect(result).toMatchObject({ status: 'contract_violation', code: 'header_invalid' });
      expect(server.connections()).toBe(0);
    },
  );
});

describe('cancelación HTTP', () => {
  const cancelled = { status: 'error', code: 'cancelled', output: null, cause: null };

  it('con la señal ya abortada no resuelve ni conecta', async () => {
    const server = await okServer();
    const resolver = vi.fn<DnsResolver>(async () => ['127.0.0.1']);
    const engine = engineFor({ allowPrivate: [`api.test:${server.port}`] }, resolver);
    const result = await engine.execute({ ...registerHttp(engine, `http://api.test:${server.port}/`), signal: AbortSignal.abort() });
    expect(result).toMatchObject({ ...cancelled, evidence: { dispatched: false, response: null } });
    expect(resolver).not.toHaveBeenCalled();
    expect(server.connections()).toBe(0);
  });

  it('abortar durante la resolución DNS termina sin despachar', async () => {
    const controller = new AbortController();
    const engine = engineFor({}, () => {
      controller.abort();
      return new Promise(() => undefined);
    });
    expect(await engine.execute({ ...registerHttp(engine, 'http://lento.test/'), signal: controller.signal })).toMatchObject({ ...cancelled, evidence: { dispatched: false } });
  });

  it.each([['antes de la respuesta', false], ['a mitad del cuerpo', true]])('abortar %s cierra el socket y declara el despacho', async (_name, partial) => {
    const controller = new AbortController();
    let closed = false;
    const server = await serve((_req, res) => {
      res.on('close', () => {
        closed = true;
      });
      if (partial) res.write('{', () => controller.abort());
      else controller.abort();
    });
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${server.port}`] });
    const result = await engine.execute({ ...registerHttp(engine, `http://127.0.0.1:${server.port}/`), signal: controller.signal });
    expect(result).toMatchObject({ ...cancelled, evidence: { dispatched: true } });
    await expect.poll(() => closed).toBe(true);
    expect(server.requests).toHaveLength(1);
  });

  it('abortar en una redirección impide el salto siguiente', async () => {
    const controller = new AbortController();
    const target = await okServer();
    const origin = await redirectTo(`http://destino.test:${target.port}/`);
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${origin.port}`, `destino.test:${target.port}`], followRedirects: true }, async () => {
      controller.abort();
      return ['127.0.0.1'];
    });
    const result = await engine.execute({ ...registerHttp(engine, `http://127.0.0.1:${origin.port}/`), signal: controller.signal });
    expect(result).toMatchObject({ ...cancelled, evidence: { dispatched: true } });
    expect(target.connections()).toBe(0);
  });

  it('una señal que no se aborta no altera el resultado ni conserva escuchadores', async () => {
    const server = await okServer();
    const { signal } = new AbortController();
    const added = vi.spyOn(signal, 'addEventListener');
    const removed = vi.spyOn(signal, 'removeEventListener');
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${server.port}`] });
    expect(await engine.execute({ ...registerHttp(engine, `http://127.0.0.1:${server.port}/`), signal })).toMatchObject({ status: 'ok' });
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed.mock.calls).toEqual([['abort', added.mock.calls[0]?.[1]]]);
  });
});

describe('ataques SSRF', () => {
  it('sin allowlist, 127.0.0.1 y localhost quedan bloqueados y no reciben conexión', async () => {
    const server = await okServer();
    const engine = engineFor({}, async () => ['127.0.0.1']);
    for (const [url, code] of [
      [`http://127.0.0.1:${server.port}/`, 'blocked_loopback'],
      [`http://2130706433:${server.port}/`, 'blocked_loopback'],
      [`http://localhost:${server.port}/`, 'blocked_localhost_name'],
      [`http://publico.test:${server.port}/`, 'blocked_loopback'],
    ] as const) {
      expect(await engine.execute(registerHttp(engine, url))).toMatchObject({ status: 'blocked', code, evidence: { dispatched: false } });
    }
    expect(server.connections()).toBe(0);
  });

  it('esquema no permitido se bloquea al ejecutar', async () => {
    const engine = engineFor({});
    expect(await engine.execute(registerHttp(engine, 'file:///etc/passwd'))).toMatchObject({ status: 'blocked', code: 'blocked_scheme' });
  });

  it('por defecto no sigue redirecciones', async () => {
    const target = await okServer();
    const origin = await redirectTo(`http://127.0.0.1:${target.port}/`);
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${origin.port}`, `127.0.0.1:${target.port}`] });
    const result = await engine.execute(registerHttp(engine, `http://127.0.0.1:${origin.port}/`));
    expect(result).toMatchObject({ status: 'blocked', code: 'blocked_redirect_not_followed', evidence: { response: { status: 302, body: null } } });
    expect(target.connections()).toBe(0);
  });

  it.each([
    ['http://169.254.169.254/latest/meta-data/', 'blocked_metadata'],
    ['http://[::ffff:169.254.169.254]/', 'blocked_metadata'],
    ['http://metadata.google.internal/', 'blocked_metadata'],
    ['http://10.0.0.1/', 'blocked_private'],
    ['file:///etc/passwd', 'blocked_scheme'],
    ['http://user:pass@example.com/', 'blocked_credentials'],
  ])('con seguimiento activado, redirigir a %s termina en %s', async (location, code) => {
    const origin = await redirectTo(location);
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${origin.port}`], followRedirects: true });
    const result = await engine.execute(registerHttp(engine, `http://127.0.0.1:${origin.port}/`));
    expect(result).toMatchObject({ status: 'blocked', code });
    expect(httpEvidence(result).guardDecisions.map((v) => v.code)).toEqual(['allowed_by_allowlist', 'allowed_redirect', code]);
    expect(origin.requests).toHaveLength(1);
  });

  it('redirigir a un puerto local fuera de la allowlist no llega a conectar', async () => {
    const victim = await okServer();
    const origin = await redirectTo(`http://127.0.0.1:${victim.port}/`);
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${origin.port}`], followRedirects: true });
    expect(await engine.execute(registerHttp(engine, `http://127.0.0.1:${origin.port}/`))).toMatchObject({ status: 'blocked', code: 'blocked_loopback' });
    expect(origin.requests).toHaveLength(1);
    expect(victim.connections()).toBe(0);
  });

  // 127.0.0.2/32 hace de dirección "admitida" y 127.0.0.1 de víctima no admitida, en el mismo puerto.
  it('DNS rebinding: la conexión usa la dirección validada y no vuelve a resolver', async () => {
    const legitimate = await okServer({ host: '127.0.0.2' });
    const victim = await okServer({ host: '127.0.0.1', port: legitimate.port });
    let calls = 0;
    const engine = engineFor({ allowPrivate: ['127.0.0.2/32'] }, async () => {
      calls += 1;
      return [calls === 1 ? '127.0.0.2' : '127.0.0.1'];
    });
    const ref = registerHttp(engine, `http://rebind.test:${legitimate.port}/`);
    const first = await engine.execute(ref);
    expect(first).toMatchObject({ status: 'ok', evidence: { connectedAddress: '127.0.0.2' } });
    expect(calls).toBe(1);
    expect(legitimate.requests[0]?.headers.host).toBe(`rebind.test:${legitimate.port}`);

    expect(await engine.execute(ref)).toMatchObject({ status: 'blocked', code: 'blocked_loopback', evidence: { dispatched: false } });
    expect(legitimate.requests).toHaveLength(1);
    expect(victim.connections()).toBe(0);
  });

  it('DNS rebinding entre saltos: cada redirección se revalida', async () => {
    const legitimate = await serve((_req, res) => res.writeHead(302, { location: '/otra' }).end(), { host: '127.0.0.2' });
    const victim = await okServer({ host: '127.0.0.1', port: legitimate.port });
    let calls = 0;
    const engine = engineFor({ allowPrivate: ['127.0.0.2/32'], followRedirects: true }, async () => [++calls === 1 ? '127.0.0.2' : '127.0.0.1']);
    expect(await engine.execute(registerHttp(engine, `http://rebind.test:${legitimate.port}/`))).toMatchObject({ status: 'blocked', code: 'blocked_loopback' });
    expect(calls).toBe(2);
    expect(victim.connections()).toBe(0);
  });

  it('un nombre con direcciones pública y privada se bloquea entero', async () => {
    const victim = await okServer();
    const engine = engineFor({}, async () => ['8.8.8.8', '127.0.0.1']);
    const result = await engine.execute(registerHttp(engine, `http://mixto.test:${victim.port}/`));
    expect(result).toMatchObject({ status: 'blocked', code: 'blocked_loopback', evidence: { dispatched: false } });
    expect(httpEvidence(result).guardDecisions.at(-1)).toMatchObject({ phase: 'address', address: '127.0.0.1' });
    expect(victim.connections()).toBe(0);
  });

  it('prohíbe https → http y verifica TLS con la CA indicada', async () => {
    const plain = await okServer();
    const tls = selfSignedCertificate('seguro.test');
    const secure = await serve((_req, res) => res.writeHead(302, { location: `http://127.0.0.1:${plain.port}/` }).end(), { tls });
    const allowPrivate = [`127.0.0.1:${plain.port}`, `seguro.test:${secure.port}`];
    const resolver: DnsResolver = async () => ['127.0.0.1'];

    const trusted = engineFor({ allowPrivate, followRedirects: true, ca: tls.cert }, resolver);
    expect(await trusted.execute(registerHttp(trusted, `https://seguro.test:${secure.port}/`))).toMatchObject({ status: 'blocked', code: 'blocked_redirect_downgrade' });
    expect(secure.requests).toHaveLength(1);

    const untrusted = engineFor({ allowPrivate, followRedirects: true }, resolver);
    expect(await untrusted.execute(registerHttp(untrusted, `https://seguro.test:${secure.port}/`))).toMatchObject({
      status: 'error', code: 'http_network_error', cause: 'DEPTH_ZERO_SELF_SIGNED_CERT',
    });
    expect(secure.requests).toHaveLength(1);
    expect(plain.connections()).toBe(0);
  });

  it('elimina cabeceras sensibles al cambiar de origen y no las recupera al volver', async () => {
    let originPort = 0;
    const other = await serve((_req, res) => res.writeHead(302, { location: `http://127.0.0.1:${originPort}/fin` }).end());
    const origin = await serve((req, res) => {
      if (req.url === '/mismo') res.writeHead(302, { location: `http://127.0.0.1:${other.port}/` }).end();
      else if (req.url === '/fin') res.end('{}');
      else res.writeHead(302, { location: '/mismo' }).end();
    });
    originPort = origin.port;
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${origin.port}`, `127.0.0.1:${other.port}`], followRedirects: true });
    const ref = registerHttp(engine, `http://127.0.0.1:${origin.port}/`, { headers: { 'x-fijo': '1' } });
    const result = await engine.execute({ ...ref, headers: { Authorization: 'Bearer abcd', Cookie: 'a=b', 'X-Interna': 'zzzz' } });
    expect(result.status).toBe('ok');
    const seen = [...origin.requests, ...other.requests].map((r) => [r.url, r.headers.authorization, r.headers.cookie, r.headers['x-interna'], r.headers['x-fijo']]);
    expect(seen).toEqual([
      ['/', 'Bearer abcd', 'a=b', 'zzzz', '1'],
      ['/mismo', 'Bearer abcd', 'a=b', 'zzzz', '1'],
      ['/fin', undefined, undefined, undefined, '1'],
      ['/', undefined, undefined, undefined, '1'],
    ]);
    expect(httpEvidence(result).redirects.map((hop) => hop.strippedHeaders)).toEqual([[], ['authorization', 'cookie', 'x-interna'], []]);
  });

  it('allowedOrigins también limita los saltos', async () => {
    const target = await okServer();
    const start = await redirectTo(`http://127.0.0.1:${target.port}/`);
    const engine = engineFor({
      allowPrivate: [`127.0.0.1:${start.port}`, `127.0.0.1:${target.port}`], followRedirects: true, allowedOrigins: [`http://127.0.0.1:${start.port}`],
    });
    expect(await engine.execute(registerHttp(engine, `http://127.0.0.1:${start.port}/`))).toMatchObject({ status: 'blocked', code: 'blocked_origin_not_allowed' });
    expect(target.connections()).toBe(0);
  });

  it('limita el número de saltos', async () => {
    const loop = await redirectTo('/');
    const engine = engineFor({ allowPrivate: [`127.0.0.1:${loop.port}`], followRedirects: true, maxRedirects: 2 });
    expect(await engine.execute(registerHttp(engine, `http://127.0.0.1:${loop.port}/`))).toMatchObject({ status: 'blocked', code: 'blocked_redirect_limit' });
    expect(loop.requests).toHaveLength(3);
  });

  it('303 cambia a GET sin cuerpo; 307 a otro origen no reenvía el cuerpo', async () => {
    const target = await okServer();
    const allow = (server: TestServer) => ({ allowPrivate: [`127.0.0.1:${server.port}`, `127.0.0.1:${target.port}`], followRedirects: true });
    const post = { http_method: 'POST' };
    const tool = { inputs: { type: 'object', properties: { body: { type: 'object' } } } };

    const seeOther = await redirectTo(`http://127.0.0.1:${target.port}/`, 303);
    const a = engineFor(allow(seeOther));
    expect((await a.execute({ ...registerHttp(a, `http://127.0.0.1:${seeOther.port}/`, post, tool), args: { body: { x: 1 } } })).status).toBe('ok');
    expect(target.requests).toMatchObject([{ method: 'GET', body: '' }]);

    const temporary = await redirectTo(`http://127.0.0.1:${target.port}/`, 307);
    const b = engineFor(allow(temporary));
    expect(await b.execute({ ...registerHttp(b, `http://127.0.0.1:${temporary.port}/`, post, tool), args: { body: { x: 1 } } })).toMatchObject({
      status: 'blocked', code: 'blocked_redirect_cross_origin_body',
    });
    expect(target.requests).toHaveLength(1);
  });
});
