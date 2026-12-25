import { describe, expect, it } from 'vitest';

import { createUtcpEngine, normalizeContract, type UtcpPolicy } from '../src/index.js';

import { errorOf, httpEvidence } from './helpers/contracts.js';

const at = (code: number): string => String.fromCharCode(code);
const contractFor = (urlTemplate: string) => {
  const names = [...urlTemplate.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1] ?? '');
  return {
    schemaVersion: '1', kind: 'http', contractId: 'demo', description: '', outputs: null, tags: [], origin: { type: 'openapi', locator: 'prueba' },
    inputs: { type: 'object', properties: Object.fromEntries(names.map((name) => [name, { type: 'string' }])), required: names, additionalProperties: false },
    invocation: {
      method: 'GET', urlTemplate, params: names.map((name) => ({ name, in: 'path', wireName: name })), bodyParam: null, headers: {}, authSchemes: [],
    },
  };
};
/** Motor que anota los nombres que se resuelven y no llega a conectar. */
function recording(http: UtcpPolicy['http'] = {}) {
  const lookups: string[] = [];
  const engine = createUtcpEngine({ policy: { http }, resolver: async (hostname) => {
    lookups.push(hostname);
    return [];
  } });
  return { engine, lookups };
}

const CONTROLS = [0x01, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1f, 0x20, 0x7f];
const HOSTILE_VALUES = [
  'x.evil.com', '@evil.com', 'u:p@evil.com', '/../', '..', '.', '//evil.com', '#', '?', ':80', '\\', '\\\\evil.com', '\t', '\r\n', ' ', '%2f', '%2e%2e', '%09', '{a}', '',
];

describe('plantilla de URL: el origen no depende de los argumentos', () => {
  const REJECTED: readonly string[] = [
    // El analizador de URL elimina TAB, LF y CR: tras quitarlos, el marcador queda dentro del host.
    ...['\t', '\n', '\r'].flatMap((control) => [
      `https://${control}/api.test.m{a}/v1`, `https:/${control}/api.test.m{a}/v1`, `https:${control}//api.test.m{a}/v1`, `https://${control}{a}.api.test/v1`,
      `http://${control}/10.0.0.{a}/v1`, `https://api.test${control}/{a}`, `https://api.test/v1/.${control}./{a}`,
    ]),
    `${at(0)}https://api.test/{a}`, ' https://api.test/{a}', 'https://api.test/{a} ', 'https://api.test/con espacio/{a}',
    // Barras de más, de menos o invertidas.
    'https:///api.test/{a}', 'https:////api.test.m{a}/v1', 'https:/api.test/{a}', 'https:api.test/{a}', 'https:/api.test.m{a}/v1', 'https:\\\\api.test\\{a}',
    'https://\\api.test.m{a}/v1', 'https://\\/api.test.m{a}/v1', 'https:/\\api.test/{a}', 'https://api.test\\{a}', 'https://api.test/v1\\{a}',
    'https:///api.test/v1', 'https:/api.test/v1', 'https:api.test/v1', 'https:\\\\api.test/v1', 'https://api.test\\v1',
    // Credenciales y arrobas.
    'https://u:p@api.test/{a}', 'https://u@api.test/{a}', 'https://@api.test/{a}', 'https://:@api.test/v1', 'https://{a}@api.test/v1', 'https://u:{a}@api.test/v1',
    // Marcador en el esquema, el host o el puerto.
    '{a}://api.test/v1', 'http{a}://api.test/v1', 'https://{a}/v1', 'https://{a}.api.test/v1', 'https://api.{a}.test/v1', 'https://api.test{a}', 'https://api.test{a}/v1',
    'https://api.test:{a}/v1', 'https://api.test:4{a}/v1', 'https://api.test:443{a}/v1', 'https://api.test:{a}',
    'http://[::{a}]/v1', 'http://[{a}]/v1', 'http://[::1]{a}/v1', 'http://10.0.0.{a}/v1', 'http://0x7f.0.0.{a}/v1',
    // Marcador fuera de la ruta y host que no se puede interpretar.
    'https://api.test?x={a}', 'https://api.test/?x={a}', 'https://api.test#{a}', 'https://api.test%2f{a}/v1', 'https://api%2ftest/{a}', 'https://api%40evil.test/{a}',
    'https://api%09test/{a}', 'http://[::1/{a}', 'https:///{a}',
  ];
  it.each(REJECTED.map((template) => [JSON.stringify(template), template]))('rechaza %s', (_name, template) => {
    expect(['contract_url_template_invalid', 'contract_embedded_secret', 'contract_invalid']).toContain(errorOf(() => normalizeContract(contractFor(template))).code);
  });

  it('rechaza un carácter de control o un espacio en cualquier posición', () => {
    for (const template of ['https://api.test:8443/v1/{a}?x=1', 'https://api.test/v1']) {
      for (const control of CONTROLS) {
        for (let i = 0; i <= template.length; i += 1) {
          const hostile = template.slice(0, i) + at(control) + template.slice(i);
          expect(errorOf(() => normalizeContract(contractFor(hostile))).code, JSON.stringify(hostile)).toBe('contract_url_template_invalid');
        }
      }
    }
  });

  /** Formas que se admiten, con el origen que ve quien las autoriza. Ninguna dirección literal es alcanzable: el guard las bloquea. */
  const ACCEPTED: readonly (readonly [template: string, origin: string])[] = [
    ['https://api.test/{a}', 'https://api.test'], ['https://api.test/v1/{a}/{b}', 'https://api.test'], ['https://api.test/v1/x{a}y?q=1', 'https://api.test'],
    ['https://api.test//{a}', 'https://api.test'], ['https://api.test/@{a}', 'https://api.test'], ['https://api.test/:{a}', 'https://api.test'],
    ['HTTPS://API.Test:443/{a}', 'https://api.test'], ['http://api.test:80/{a}', 'http://api.test'], ['http://api.test:8080/{a}', 'http://api.test:8080'],
    ['https://api.test./{a}', 'https://api.test.'], ['https://api%2etest/{a}', 'https://api.test'], ['https://api.%74est/{a}', 'https://api.test'],
    ['https://ñandú.test/{a}', 'https://xn--and-6ma2c.test'], ['https://xn--and-6ma2c.test/{a}', 'https://xn--and-6ma2c.test'],
    ['https://api。test/{a}', 'https://api.test'], ['https://ａpi.test/{a}', 'https://api.test'],
    ['http://2130706433/{a}', 'http://127.0.0.1'], ['http://0177.0.0.1/{a}', 'http://127.0.0.1'], ['http://0x7f000001/{a}', 'http://127.0.0.1'], ['http://127.1/{a}', 'http://127.0.0.1'],
    ['http://[::1]/{a}', 'http://[::1]'], ['http://[0:0:0:0:0:0:0:1]:8080/{a}', 'http://[::1]:8080'],
    ['https://api.test', 'https://api.test'], ['https://api.test?x=1', 'https://api.test'], ['https://api.test/v1', 'https://api.test'],
  ];
  it.each(ACCEPTED)('%s: con cualquier argumento, la petición va a %s', async (template, origin) => {
    const { engine, lookups } = recording();
    const { contractId, sha256: expectedSha256 } = engine.register(contractFor(template));
    const { host, hostname } = new URL(origin);
    for (const value of HOSTILE_VALUES) {
      lookups.length = 0;
      const args = Object.fromEntries([...template.matchAll(/\{([^{}]+)\}/g)].map((match) => [match[1], value]));
      const result = await engine.execute({ contractId, expectedSha256, args });
      if (result.code === 'path_segment_unsafe') {
        expect(lookups, value).toEqual([]);
        continue;
      }
      const { request, dispatched } = httpEvidence(result);
      expect(dispatched, value).toBe(false);
      expect(new URL(request.url), value).toMatchObject({ origin, host });
      expect(lookups.every((name) => name === hostname.replace(/\.$/, '')), value).toBe(true);
    }
  });
});

describe('allowedOrigins: comprobación del origen final', () => {
  it('bloquea antes de resolver un contrato de otro origen, aunque ya esté registrado', async () => {
    const { engine, lookups } = recording({ allowedOrigins: ['https://api.test'], allowPrivate: ['127.0.0.0/8'] });
    for (const url of ['https://api.test.evil.test/{a}', 'http://api.test/{a}', 'https://api.test:8443/{a}', 'https://api.test./{a}', 'http://127.0.0.1:9/{a}']) {
      const { contractId, sha256 } = engine.register(contractFor(url));
      const result = await engine.execute({ contractId, expectedSha256: sha256, args: { a: 'x' } });
      expect(result, url).toMatchObject({ status: 'blocked', code: 'blocked_origin_not_allowed', evidence: { dispatched: false } });
      expect((await engine.checkDestination(url.replace('{a}', 'x'))).verdicts.at(-1), url).toMatchObject({ allowed: false, code: 'blocked_origin_not_allowed' });
    }
    expect(lookups).toEqual([]);
    const { contractId, sha256 } = engine.register(contractFor('https://api.test/{a}'));
    expect((await engine.execute({ contractId, expectedSha256: sha256, args: { a: 'x' } })).code).toBe('blocked_dns_empty');
    expect(lookups).toEqual(['api.test']);
  });

  it('una lista vacía no autoriza ninguno', async () => {
    const { engine, lookups } = recording({ allowedOrigins: [] });
    expect((await engine.checkDestination('https://api.test/')).verdicts.at(-1)).toMatchObject({ code: 'blocked_origin_not_allowed' });
    expect(lookups).toEqual([]);
  });

  it.each(['https://api.test/', 'https://API.test', 'https://api.test:443', 'https://u@api.test', 'ftp://api.test', 'api.test', '*'])('no admite la entrada %s', (origin) => {
    expect(errorOf(() => createUtcpEngine({ policy: { http: { allowedOrigins: [origin] } } })).code).toBe('policy_invalid');
  });
});
