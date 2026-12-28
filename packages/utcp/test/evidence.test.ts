import type http from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import { createUtcpEngine, sha256Hex, type UtcpExecutionResult, type UtcpPolicy } from '../src/index.js';
import { redactText } from '../src/redaction.js';

import { cliEvidence, httpEvidence, registerHttp } from './helpers/contracts.js';
import { LEAKY_HEADERS, LEAKY_LOCATIONS, LEAKY_TEXTS } from './helpers/leaks.js';
import { startServer, type ReceivedRequest, type TestServer } from './helpers/server.js';

const SECRET = 'SECRETO12345';
const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function call(
  handler: (req: ReceivedRequest, res: http.ServerResponse) => void,
  options: { evidenceExcerpts?: boolean } = {},
  policy: UtcpPolicy = {},
): Promise<UtcpExecutionResult> {
  const server = await startServer(handler);
  servers.push(server);
  const engine = createUtcpEngine({ policy: { ...policy, http: { ...policy.http, allowPrivate: [`127.0.0.1:${server.port}`] } } });
  return engine.execute({ ...registerHttp(engine, `http://127.0.0.1:${server.port}/`), ...options });
}
const runCli = (text: string, options: { evidenceExcerpts?: boolean } = {}) => {
  const engine = createUtcpEngine({ policy: { cli: { commands: { node: { executable: process.execPath } } } } });
  // El texto viaja codificado para que solo pueda aparecer en la evidencia a través de la salida.
  const code = `const t = Buffer.from('${Buffer.from(text).toString('base64')}', 'base64'); process.stdout.write(t); process.stderr.write(t)`;
  const record = engine.register(engine.discover({ type: 'cli', definition: { name: 'c', command: 'node', args: ['-e', code] } }).contracts[0]);
  return engine.execute({ contractId: 'c', expectedSha256: record.sha256, ...options });
};
const MODES = [['por defecto', {}], ['con extractos', { evidenceExcerpts: true }]] as const;

describe.each(MODES)('la evidencia %s no contiene secretos que emite el destino', (_mode, options) => {
  it.each(LEAKY_TEXTS)('cuerpo: %s', async (_name, text) => {
    const result = await call((_req, res) => res.end(text(SECRET)), options);
    expect(result).toMatchObject({ status: 'ok', output: { text: text(SECRET) } });
    expect(JSON.stringify(result.evidence)).not.toContain(SECRET);
  });
  it.each(LEAKY_HEADERS)('cabecera: %s', async (_name, headers) => {
    const result = await call((_req, res) => res.writeHead(200, headers(SECRET)).end('{}'), options);
    expect(result.status).toBe('ok');
    expect(JSON.stringify(result.evidence).toLowerCase()).not.toContain(SECRET.toLowerCase());
  });
  it.each(LEAKY_LOCATIONS)('redirección: %s', async (_name, location) => {
    for (const followRedirects of [false, true]) {
      const result = await call((_req, res) => res.writeHead(302, { location: location(SECRET) }).end(), options, {
        http: { followRedirects, maxRedirects: 1, timeoutMs: 1_000 },
      });
      expect(httpEvidence(result).redirects.length).toBeGreaterThan(0);
      expect(JSON.stringify(result).toLowerCase()).not.toContain(SECRET.toLowerCase());
    }
  });
  it.each([LEAKY_TEXTS[0], LEAKY_TEXTS[17]].flatMap((entry) => (entry ? [entry] : [])))('stdout y stderr: %s', async (_name, text) => {
    const result = await runCli(text(SECRET), options);
    expect(result).toMatchObject({ status: 'ok', output: { text: text(SECRET) } });
    expect(JSON.stringify(result.evidence)).not.toContain(SECRET);
  });
});

describe('evidencia por defecto', () => {
  it('describe el cuerpo y la salida solo con metadatos', async () => {
    const body = '{"nota":"texto libre"}';
    const http = httpEvidence(await call((_req, res) => res.setHeader('content-type', 'application/json; charset=utf-8').end(body)));
    expect(http.response?.body).toEqual({
      sha256: sha256Hex(body), bytes: body.length, contentType: 'application/json; charset=utf-8', complete: true, excerpt: null, excerptTruncated: false,
    });
    const cli = cliEvidence(await runCli('texto libre'));
    expect(cli.stdout).toEqual({ sha256: sha256Hex('texto libre'), bytes: 11, contentType: null, complete: true, excerpt: null, excerptTruncated: false });
  });

  it('conserva las cabeceras conocidas y bien formadas; del resto, longitud y huella', async () => {
    const known = {
      'content-type': 'text/html; charset=utf-8', 'content-length': '2', date: 'Tue, 22 Dec 2026 10:00:00 GMT', etag: 'W/"abc-1"',
      'cache-control': 'no-store, max-age=0', 'retry-after': '30', allow: 'GET, HEAD', 'last-modified': 'Tue, 22 Dec 2026 10:00:00 GMT',
    };
    const { response } = httpEvidence(await call((_req, res) => res.writeHead(200, {
      ...known, link: '<https://a.test/p?cursor=9>; rel="next"', refresh: '5; url=/otra?x=1', 'x-libre': 'valor', 'set-cookie': 'a=b',
    }).end('ok')));
    expect(response?.headers).toMatchObject({
      ...known,
      link: '<https://a.test/p?cursor=%5BREDACTED%5D>; rel="next"',
      refresh: expect.stringMatching(/^5;url=http:\/\/127\.0\.0\.1:\d+\/otra\?x=%5BREDACTED%5D$/) as string,
      'x-libre': `[OMITTED bytes=5 sha256=${sha256Hex('valor')}]`,
      'set-cookie': '[REDACTED]',
    });
  });

  it('de una URL del servidor conserva esquema, host, puerto, ruta y nombres de parámetro', async () => {
    const location = 'https://app.test:8443/auth/callback/v2?state=abc&page=2#seccion';
    const shown = 'https://app.test:8443/auth/callback/v2?state=%5BREDACTED%5D&page=%5BREDACTED%5D#%5BREDACTED%5D';
    const evidence = httpEvidence(await call((_req, res) => res.writeHead(302, { location }).end()));
    expect(evidence).toMatchObject({ redirects: [{ to: shown }], response: { headers: { location: shown } }, guardDecisions: [{}, { url: shown, host: 'app.test' }] });
  });

  it('un salto seguido viaja intacto y se muestra saneado en petición, origen y decisiones', async () => {
    const urls: string[] = [];
    const result = await call((req, res) => {
      urls.push(req.url);
      if (req.url === '/') res.writeHead(302, { location: `/a?x=${SECRET}` }).end();
      else if (req.url.startsWith('/a')) res.writeHead(302, { location: `/b?y=${SECRET}` }).end();
      else res.end('{}');
    }, {}, { http: { followRedirects: true } });
    expect(result.status).toBe('ok');
    expect(urls).toEqual(['/', `/a?x=${SECRET}`, `/b?y=${SECRET}`]);
    expect(httpEvidence(result).request.url).toMatch(/\/b\?y=%5BREDACTED%5D$/);
    expect(JSON.stringify(result.evidence)).not.toContain(SECRET);
  });

  it('una violación de salida no cita nombres de campo que el contrato no declara', async () => {
    const server = await startServer((_req, res) => res.end(JSON.stringify({ ok: 1, [SECRET]: { a: 1 } })));
    servers.push(server);
    const engine = createUtcpEngine({ policy: { http: { allowPrivate: [`127.0.0.1:${server.port}`] } } });
    for (const additionalProperties of [false, { type: 'string' }]) {
      const ref = registerHttp(engine, `http://127.0.0.1:${server.port}/`, {}, { outputs: { type: 'object', properties: { ok: {} }, additionalProperties } });
      const result = await engine.execute(ref);
      expect(result).toMatchObject({ code: 'output_schema_mismatch', violations: [{ path: '#/[propiedad no declarada 2]' }] });
      expect(JSON.stringify(result)).not.toContain(SECRET);
    }
  });

  it('propiedad: un token aleatorio en posiciones y estructuras variadas nunca aparece', async () => {
    const wrap: ((value: string) => string)[] = [
      (v) => v, (v) => JSON.stringify({ dato: v }), (v) => JSON.stringify([[v]]), (v) => JSON.stringify({ [v]: true }), (v) => encodeURIComponent(v),
      (v) => `<p>${v}</p>`, (v) => `a=1&b=${v}`, (v) => `linea\n${v}\n`, (v) => `https://x.test/?q=${v}`,
    ];
    let current = { token: '', body: '', headers: {} as Record<string, string>, status: 200 };
    const server = await startServer((_req, res) => res.writeHead(current.status, current.headers).end(current.body));
    servers.push(server);
    const engine = createUtcpEngine({ policy: { http: { allowPrivate: [`127.0.0.1:${server.port}`] } } });
    const ref = registerHttp(engine, `http://127.0.0.1:${server.port}/`, {}, { outputs: { type: 'object' } });
    for (let i = 0; i < 150; i += 1) {
      // Determinista: un fallo se reproduce con el mismo índice.
      const digest = sha256Hex(`caso-${i}`);
      const pick = <T>(items: readonly T[], at: number): T | undefined => items[Number.parseInt(digest.slice(at, at + 4), 16) % items.length];
      const token = digest.slice(32, 56);
      const embedded = [40, 44].reduce((text, at) => pick(wrap, at)?.(text) ?? text, token);
      const redirect = i % 3 === 0;
      current = {
        token, body: embedded, status: redirect ? 302 : (pick([200, 404, 500], 8) ?? 200),
        headers: { ...pick(LEAKY_HEADERS, 12)?.[1](token), ...(redirect ? { location: pick(LEAKY_LOCATIONS, 16)?.[1](token) ?? '/' } : {}) },
      };
      const result = await engine.execute(ref);
      expect(result.evidence, `caso ${i}`).not.toBeNull();
      expect(JSON.stringify(result.evidence).toLowerCase(), `caso ${i}`).not.toContain(token);
    }
  });
});

describe('extractos', () => {
  it('se piden en cada invocación y conservan lo que no es sensible', async () => {
    const body = '{ "id": 1212092628029698048, "nota": "hola", "token": "x" }';
    const result = await call((_req, res) => res.end(body), { evidenceExcerpts: true }, { excerptChars: 40 });
    expect(httpEvidence(result).response?.body).toMatchObject({ excerpt: '{"id":1212092628029698048,"nota":"hola",', excerptTruncated: true });
    const plain = '{ "nota": "sin cambios", "keyboard": "es" }';
    expect(httpEvidence(await call((_req, res) => res.end(plain), { evidenceExcerpts: true })).response?.body?.excerpt).toBe(plain);
  });
  it('rechaza un valor que no sea booleano', async () => {
    const options = JSON.parse('{"evidenceExcerpts":"no"}') as { evidenceExcerpts?: boolean };
    expect(await call((_req, res) => res.end(), options)).toMatchObject({ code: 'execution_options_invalid' });
  });
  it('sensitiveNames amplía los nombres reconocidos', async () => {
    const body = '{"numeroSocio":"77-ABC","socio":"visible"}';
    const result = await call((_req, res) => res.end(body), { evidenceExcerpts: true }, { sensitiveNames: ['numero_socio'] });
    expect(httpEvidence(result).response?.body?.excerpt).toBe('{"numeroSocio":"[REDACTED]","socio":"visible"}');
  });

  it('propiedad: un valor con nombre sensible se oculta bajo hasta cinco envoltorios', () => {
    const wrap: ((value: string) => string)[] = [
      (v) => JSON.stringify({ dato: v }), (v) => JSON.stringify([1, v]), (v) => `x=${encodeURIComponent(v)}`, (v) => `https://x.test/?q=${encodeURIComponent(v)}`,
      (v) => `<a href="${v.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')}">x</a>`, (v) => `registro ${v}`, (v) => `{"a": ${JSON.stringify(v)}`,
    ];
    for (let i = 0; i < 600; i += 1) {
      const digest = sha256Hex(`envoltorio-${i}`);
      const at = (k: number): number => Number.parseInt(digest.slice(k * 4, k * 4 + 4), 16);
      const token = digest.slice(40);
      let text = LEAKY_TEXTS[at(0) % LEAKY_TEXTS.length]?.[1](token) ?? '';
      for (let level = 1; level <= at(1) % 6; level += 1) text = wrap[at(level + 1) % wrap.length]?.(text) ?? text;
      expect(redactText(text), `caso ${i}: ${text}`).not.toContain(token);
    }
  });

  /** Milisegundos de CPU, que no cuentan lo que el proceso espera a que otros programas le dejen el procesador. */
  const cpuMs = (text: string): number => {
    const before = process.cpuUsage();
    redactText(text);
    const { user, system } = process.cpuUsage(before);
    return (user + system) / 1_000;
  };
  /**
   * El riesgo es un coste cuadrático, que bloquearía el servidor. Un límite en segundos medía además la velocidad y la
   * carga del equipo; aquí se compara el coste al multiplicar la entrada por 8: si es lineal crece unas 8 veces y si es
   * cuadrático, unas 64. Por debajo de `NEGLIGIBLE_MS` no importa cómo crezca, y la medida no es fiable.
   */
  const GROWTH = 8;
  const MAX_COST_GROWTH = 24;
  const NEGLIGIBLE_MS = 400;
  it.each<[name: string, count: number, build: (count: number) => string]>([
    ['llaves sin cerrar', 200_000, (n) => '{'.repeat(n)], ['llaves con clave', 50_000, (n) => '{"a":'.repeat(n)],
    ['comillas escapadas', 100_000, (n) => `"${'\\"'.repeat(n)}\\`], ['etiquetas', 80_000, (n) => '<a '.repeat(n)],
    ['atributos', 200_000, (n) => `<a ${'b'.repeat(n)}`], ['nombre largo', 300_000, (n) => 'a'.repeat(n)],
    ['porcentajes', 80_000, (n) => '%25'.repeat(n)], ['espacios', 200_000, (n) => `token${' '.repeat(n)}`],
    ['iguales', 200_000, (n) => '='.repeat(n)], ['corchetes con cadenas', 100_000, (n) => '["'.repeat(n)],
    ['entidades', 60_000, (n) => '&amp;'.repeat(n)], ['arrobas', 60_000, (n) => '://a'.repeat(n)],
  ])('el coste de una entrada hostil no crece más que su tamaño: %s', (_name, count, build) => {
    const small = Math.min(...[1, 2, 3].map(() => cpuMs(build(count / GROWTH))));
    const large = cpuMs(build(count));
    expect(large).toBeLessThan(Math.max(NEGLIGIBLE_MS, small * MAX_COST_GROWTH));
  }, 60_000);
  it('más allá de la profundidad admitida oculta el fragmento en vez de mostrarlo', () => {
    let text = `access_token=${SECRET}`;
    for (let i = 0; i < 14; i += 1) text = `x=${encodeURIComponent(text)}`;
    expect(redactText(text)).toContain('REDACTED');
    expect(redactText(text)).not.toContain(SECRET);
  });
});

describe('la petición real no cambia', () => {
  it('un argumento de nombre sensible en español viaja intacto y se oculta en la evidencia', async () => {
    const names = ['clave', 'contraseña', 'contrasena', 'passphrase', 'accessKey', 'sig', 'X-Auth-Key'];
    const server = await startServer((_req, res) => res.end('{}'));
    servers.push(server);
    const engine = createUtcpEngine({ policy: { http: { allowPrivate: [`127.0.0.1:${server.port}`] } } });
    for (const name of names) {
      const header = name.startsWith('X-');
      const inputs = { type: 'object', properties: { [name]: { type: 'string' } } };
      const ref = registerHttp(engine, `http://127.0.0.1:${server.port}/`, header ? { header_fields: [name] } : {}, { inputs });
      const result = await engine.execute({ ...ref, args: { [name]: SECRET } });
      const received = server.requests.at(-1);
      if (header) expect(received?.headers['x-auth-key']).toBe(SECRET);
      else expect(received?.url).toBe(`/?${encodeURIComponent(name)}=${SECRET}`);
      expect(JSON.stringify(result.evidence), name).not.toContain(SECRET);
    }
  });
  it('los nombres ampliados no retiran cabeceras al cambiar de origen ni vetan contratos que ya eran válidos', async () => {
    const other = await startServer((_req, res) => res.end('{}'));
    const origin = await startServer((_req, res) => res.writeHead(302, { location: `http://127.0.0.1:${other.port}/` }).end());
    servers.push(other, origin);
    const engine = createUtcpEngine({ policy: { http: { allowPrivate: ['127.0.0.0/8'], followRedirects: true } } });
    const inputs = { type: 'object', properties: { 'X-Auth-Key': { type: 'string' } } };
    const ref = registerHttp(engine, `http://127.0.0.1:${origin.port}/?code=ES`, { header_fields: ['X-Auth-Key'] }, { inputs });
    const result = await engine.execute({ ...ref, args: { 'X-Auth-Key': SECRET } });
    expect(origin.requests[0]?.url).toBe('/?code=ES');
    expect(other.requests[0]?.headers['x-auth-key']).toBe(SECRET);
    expect(JSON.stringify(result.evidence)).not.toContain(SECRET);
  });
});
