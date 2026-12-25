import type http from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import { createUtcpEngine, type UtcpPolicy } from '../src/index.js';
import { createNameMatcher, isCredentialName, isSensitiveName, redactText, redactUrl, SecretValues, secretsInHeader } from '../src/redaction.js';

import { cliEvidence, errorOf, httpEvidence, registerHttp } from './helpers/contracts.js';
import { startServer, type ReceivedRequest, type TestServer } from './helpers/server.js';

const SECRET = 'valor-sensible-9876';
const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function setup(handler: (req: ReceivedRequest, res: http.ServerResponse) => void, policy: UtcpPolicy['http'] = {}) {
  const server = await startServer(handler);
  servers.push(server);
  const engine = createUtcpEngine({ policy: { http: { ...policy, allowPrivate: [`127.0.0.1:${server.port}`] } } });
  return { server, engine, base: `http://127.0.0.1:${server.port}` };
}
const strings = (...names: string[]) => ({
  inputs: { type: 'object', required: names, properties: Object.fromEntries(names.map((name) => [name, { type: 'string' }])) },
});

describe('SecretValues', () => {
  it.each([
    ['literal', 'x a/b c&d"ñ y'], ['mayúsculas', 'x A/B C&D"Ñ y'], ['encodeURIComponent', 'x a%2Fb%20c%26d%22%C3%B1 y'], ['hex en minúsculas', 'x a%2fb%20c%26d%22%c3%b1 y'],
    ['formulario', 'x a%2Fb+c%26d%22%C3%B1 y'], ['JSON', 'x a/b c&d\\"ñ y'], ['JSON ASCII', 'x a/b c&d\\"\\u00f1 y'],
  ])('encuentra el valor en su forma %s', (_name, text) => {
    expect(new SecretValues(['a/b c&d"ñ']).scrub(text)).toBe('x [REDACTED] y');
  });
  it('funde las apariciones solapadas en lugar de dejar el resto a la vista', () => {
    expect(new SecretValues(['abcd', 'cdefgh']).scrub('-abcdefgh-')).toBe('-[REDACTED]-');
    expect(new SecretValues(['secreto', 'REDACTED']).scrub('secreto')).toBe('[REDACTED]');
  });
  it('no busca valores cortos o comunes, y lo declara', () => {
    const secrets = new SecretValues(['1', 'abc', 'true', '', 'abcd']);
    expect(secrets.scrub('1 abc true abcd')).toBe('1 abc true [REDACTED]');
    expect(secrets.notSearched).toBe(3);
  });
  it('en un texto cortado oculta el comienzo de un secreto', () => {
    const secrets = new SecretValues([SECRET]);
    expect(secrets.scrub('eco valor-sens', true)).toBe('eco [REDACTED]');
    expect(secrets.scrub('eco valor-sens')).toBe('eco valor-sens');
  });
  it('extrae las credenciales de Basic y de cada cookie', () => {
    const basic = `Basic ${Buffer.from(`ana:${SECRET}`).toString('base64')}`;
    expect(secretsInHeader('authorization', basic)).toContain(SECRET);
    expect(secretsInHeader('cookie', `a=1; sid=${SECRET}`)).toContain(SECRET);
  });
});

describe('nombres sensibles', () => {
  it.each([
    'token', 'access_token', 'accessToken', 'ACCESS-TOKEN', 'tokens', 'token2', 'idToken', 'PHPSESSID', 'JSESSIONID', 'sig', 'X-Amz-Signature', 'code', 'code_verifier', 'device_code',
    'jwt', 'ticket', 'SAMLResponse', 'SAMLRequest', 'key', 'api_key', 'apiKey', 'APIKey', 'apikey', 'accessKey', 'AccountKey', 'X-Auth-Key', 'X-Custom-Token', 'auth', 'oauth_verifier',
    'clave', 'claveAcceso', 'contraseña', 'CONTRASEÑA', 'contrasen\u0303a', 'contrasena', 'credenciales', 'secreto', 'firma', 'passphrase', 'password1', 'db_pass', 'secret', 'client_secret',
    'credential', 'session', 'sessionId', 'Cookie', 'Proxy-Authorization', 'form.password', 'user[password]',
  ])('%s lo es', (name) => {
    expect(isSensitiveName(name)).toBe(true);
  });
  it.each([
    'keyboard', 'monkey', 'author', 'authority', 'design', 'assign', 'signal', 'passenger', 'compass', 'passed', 'status_code', 'countryCode', 'codec', 'decode', 'keyCount', 'keyword',
    'obsession', 'side', 'pinned', 'spin', 'enclave', 'autoclave', 'confirma', 'ticketing', 'id', 'name', 'url', 'state', '', '123',
  ])('%s no lo es', (name) => {
    expect(isSensitiveName(name)).toBe(false);
  });
  it('los nombres añadidos coinciden por palabras completas', () => {
    const matches = createNameMatcher(['numero_socio']);
    expect(['numeroSocio', 'X-Numero-Socio', 'token'].map((name) => matches?.(name))).toEqual([true, true, true]);
    expect(['socio', 'numero', 'numeroSocios'].map((name) => matches?.(name))).toEqual([false, false, false]);
    expect(createNameMatcher(['-1'])).toBeNull();
    expect(errorOf(() => createUtcpEngine({ policy: { sensitiveNames: [''] } }))).toEqual({ code: 'policy_invalid', location: '#/sensitiveNames' });
  });
  it('el criterio que afecta a la petición no se amplía', () => {
    expect(['X-Api-Key', 'authorization', 'x-token'].every(isCredentialName)).toBe(true);
    expect(['X-Auth-Key', 'clave', 'code', 'sig'].some(isCredentialName)).toBe(false);
  });
});

describe('redactUrl y redactText', () => {
  it.each([
    ['https://a.test/cb#access_token=S3&state=x', 'https://a.test/cb#access_token=%5BREDACTED%5D&state=x'],
    ['https://a.test/#/ruta?token=S3', 'https://a.test/#/ruta?token=%5BREDACTED%5D'],
    ['https://a.test/#access%5Ftoken=S3', 'https://a.test/#access%5Ftoken=%5BREDACTED%5D'],
    ['https://a.test/?next=https%3A%2F%2Fb.test%2F%23id_token%3DS3', 'https://a.test/?next=https%3A%2F%2Fb.test%2F%23id_token%3D%5BREDACTED%5D'],
    ['https://u:S3@a.test/x', 'https://a.test/x'],
    ['https://a.test/x?a=1&b=%20c#fin', 'https://a.test/x?a=1&b=%20c#fin'],
  ])('%s → %s', (url, expected) => {
    expect(redactUrl(url)).toBe(expected);
  });
  it('redacta las credenciales de una URL dentro de un texto', () => {
    expect(redactText('ver https://u:S3@a.test/x')).toBe('ver https://[REDACTED]@a.test/x');
  });
});

describe('la evidencia HTTP no contiene secretos conocidos', () => {
  it('argumento sensible en la ruta: ni en la petición ni en las decisiones del guard', async () => {
    const { server, engine, base } = await setup((_req, res) => res.end('{}'));
    const result = await engine.execute({ ...registerHttp(engine, `${base}/bot{token}/me`, {}, strings('token')), args: { token: SECRET } });
    expect(result.status).toBe('ok');
    expect(server.requests[0]?.url).toBe(`/bot${SECRET}/me`);
    expect(httpEvidence(result).request.url).toBe(`${base}/bot%5BREDACTED%5D/me`);
    expect(JSON.stringify(result.evidence)).not.toContain(SECRET);
  });

  it('el valor de una cabecera del llamador se borra también de la consulta', async () => {
    const { server, engine, base } = await setup((_req, res) => res.end('{}'));
    const result = await engine.execute({
      ...registerHttp(engine, `${base}/`, {}, strings('ref')), args: { ref: SECRET }, headers: { Authorization: `Bearer ${SECRET}` },
    });
    expect(server.requests[0]).toMatchObject({ url: `/?ref=${SECRET}`, headers: { authorization: `Bearer ${SECRET}` } });
    expect(JSON.stringify(result.evidence)).not.toContain(SECRET);
  });

  it.each([
    ['sensitiveArgs', { type: 'string' }, { sensitiveArgs: ['dato'] }], ['format: password', { type: 'string', format: 'password' }, {}],
  ])('un argumento marcado con %s se oculta aunque el servidor lo repita', async (_name, schema, options) => {
    const { engine, base } = await setup((req, res) => res.setHeader('x-eco', req.url).end(JSON.stringify({ eco: req.url, [SECRET]: 1 })));
    const ref = registerHttp(engine, `${base}/`, {}, { inputs: { type: 'object', properties: { dato: schema } } });
    const args = { dato: SECRET };
    const result = await engine.execute({ ...ref, args, ...options });
    expect(result).toMatchObject({ status: 'ok', output: { json: { eco: `/?dato=${SECRET}` } } });
    expect(JSON.stringify(result.evidence)).not.toContain(SECRET);
    expect(JSON.stringify((await engine.execute({ ...ref, args: { dato: 'publico-1234' } })).evidence).includes('publico-1234')).toBe(_name === 'sensitiveArgs');
  });

  it('alcanza los campos sensibles anidados en el cuerpo', async () => {
    const { engine, base } = await setup((req, res) => res.end(`recibido ${(JSON.parse(req.body) as { user: { password: string } }).user.password}`));
    const tool = { inputs: { type: 'object', properties: { body: { type: 'object' } } } };
    const result = await engine.execute({ ...registerHttp(engine, `${base}/`, { http_method: 'POST' }, tool), args: { body: { user: { password: SECRET } } }, evidenceExcerpts: true });
    expect(httpEvidence(result).response?.body?.excerpt).toBe('recibido [REDACTED]');
  });

  it('un valor corto se oculta en su posición y se declara que no se buscó en los textos', async () => {
    const { engine, base } = await setup((_req, res) => res.end('sin 12 falsos 12 positivos'));
    const result = await engine.execute({ ...registerHttp(engine, `${base}/p{pin}`, {}, strings('pin')), args: { pin: '12' }, sensitiveArgs: ['pin'], evidenceExcerpts: true });
    const evidence = httpEvidence(result);
    expect(evidence.request.url).toBe(`${base}/p%5BREDACTED%5D`);
    expect(evidence.guardDecisions[0]?.url).toBe(`${base}/p%5BREDACTED%5D`);
    expect(evidence.response?.body?.excerpt).toBe('sin 12 falsos 12 positivos');
    expect(evidence.redaction).toEqual({ valuesNotSearched: 1 });
  });

  it.each([
    [`https://app.test/cb#access_token=${SECRET}`], [`/cb#access_token=${SECRET}`], [`https://ana:${SECRET}@app.test/`], [`https://${SECRET}.app.test/?x=${SECRET}`],
  ])('redirección a %s', async (location) => {
    const { engine, base } = await setup((_req, res) => res.writeHead(302, { location, 'x-eco': SECRET }).end());
    const result = await engine.execute({ ...registerHttp(engine, `${base}/`), headers: location.includes('?x') ? { 'x-clave': SECRET } : {} });
    expect(result).toMatchObject({ status: 'blocked', code: 'blocked_redirect_not_followed' });
    expect(httpEvidence(result).redirects).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('un secreto que aparece en un salto se borra también de lo que venga después', async () => {
    const { server, engine, base } = await setup((req, res) => {
      if (req.url === '/') res.writeHead(302, { location: `/fin?token=${SECRET}` }).end();
      else res.end(`eco ${SECRET}`);
    }, { followRedirects: true });
    const result = await engine.execute(registerHttp(engine, `${base}/`));
    expect(result.status).toBe('ok');
    expect(server.requests[1]?.url).toBe(`/fin?token=${SECRET}`);
    expect(JSON.stringify(result.evidence)).not.toContain(SECRET);
  });

  it('un cuerpo cortado por tamaño no deja a la vista medio secreto', async () => {
    const { engine, base } = await setup((_req, res) => res.end(`eco ${SECRET}`), { maxResponseBytes: 14 });
    const result = await engine.execute({ ...registerHttp(engine, `${base}/`), headers: { 'x-clave': SECRET }, evidenceExcerpts: true });
    expect(httpEvidence(result).response?.body?.excerpt).toBe('eco [REDACTED]');
  });

  it('las violaciones de salida no citan secretos usados como nombre de campo', async () => {
    const { engine, base } = await setup((_req, res) => res.end(JSON.stringify({ [SECRET]: 1 })));
    const ref = registerHttp(engine, `${base}/`, {}, { outputs: { type: 'object', additionalProperties: false } });
    const result = await engine.execute({ ...ref, headers: { 'x-clave': SECRET } });
    expect(result).toMatchObject({ code: 'output_schema_mismatch' });
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('una cabecera marcada como sensible se retira al cambiar de origen', async () => {
    const other = await setup((_req, res) => res.end('{}'));
    const origin = await setup((_req, res) => res.writeHead(302, { location: `${other.base}/` }).end());
    const engine = createUtcpEngine({ policy: { http: { allowPrivate: ['127.0.0.0/8'], followRedirects: true } } });
    const ref = registerHttp(engine, `${origin.base}/`, { header_fields: ['x-dato'] }, strings('x-dato'));
    const result = await engine.execute({ ...ref, args: { 'x-dato': SECRET }, sensitiveArgs: ['x-dato'] });
    expect(origin.server.requests[0]?.headers['x-dato']).toBe(SECRET);
    expect(other.server.requests[0]?.headers['x-dato']).toBeUndefined();
    expect(httpEvidence(result).redirects[0]?.strippedHeaders).toEqual(['x-dato']);
  });

  it.each([[['datos']], ['dato'], [[1]]])('rechaza sensitiveArgs %j en vez de ignorarlo', async (sensitiveArgs) => {
    const { server, engine, base } = await setup((_req, res) => res.end());
    const ref = registerHttp(engine, `${base}/`, {}, strings('dato'));
    const request = { ...ref, args: { dato: SECRET }, sensitiveArgs: sensitiveArgs as string[] };
    expect(await engine.execute(request)).toMatchObject({ status: 'contract_violation', code: 'execution_options_invalid' });
    expect(server.connections()).toBe(0);
  });
});

describe('la evidencia CLI no contiene secretos conocidos', () => {
  const ECHO = 'const [a] = process.argv.slice(1); process.stdout.write("out " + a); process.stderr.write("err " + a + " " + process.env.API_TOKEN)';
  const run = (arg: Record<string, unknown>, options: { sensitiveArgs?: string[] } = {}) => {
    const engine = createUtcpEngine({ policy: { cli: { commands: { node: { executable: process.execPath } }, env: { API_TOKEN: 'token-del-entorno' } } } });
    const definition = { name: 'c', command: 'node', args: ['-e', ECHO, '--', arg], inputs: { type: 'object', properties: { valor: { type: 'string' } } } };
    const record = engine.register(engine.discover({ type: 'cli', definition }).contracts[0]);
    return engine.execute({ contractId: 'c', expectedSha256: record.sha256, args: { valor: SECRET }, evidenceExcerpts: true, ...options });
  };

  it.each([
    ['sensitiveArgs', { param: 'valor' }, { sensitiveArgs: ['valor'] }, '[REDACTED]'],
    ['el nombre de la opción', { param: 'valor', option: '--password', style: 'equals' }, {}, '--password=[REDACTED]'],
  ])('oculta en argv, stdout y stderr el argumento señalado por %s', async (_name, arg, options, shown) => {
    const result = await run(arg, options);
    expect(result).toMatchObject({ status: 'ok' });
    const evidence = cliEvidence(result);
    expect(evidence.argv.at(-1)).toBe(shown);
    expect(evidence.stdout.excerpt).toBe(`out ${shown}`);
    expect(evidence.stderr.excerpt).toBe(`err ${shown} [REDACTED]`);
    expect(JSON.stringify(evidence)).not.toContain(SECRET);
    expect(result.unredactedArgv?.at(-1)).toContain(SECRET);
    if (result.status === 'ok') expect(result.output?.text).toContain(SECRET);
  });
});
