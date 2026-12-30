import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CapabilityRuntime, type CapabilityOptions, type UtcpToolConfig } from '../capability-runtime.js';
import { UtcpHandler } from '../handlers/utcp.handler.js';

import { testHost } from './fixtures/authorized-host.js';
import { closeAll, connect, eventLog, gate, isAlive, onClose, reply, temporaryDirectory, until, type Reply, type Session } from './fixtures/capability-tools.js';

/** Todo lo que puede lanzar un proceso o agotar un presupuesto de validación. */
const SLOW = 30_000;
/**
 * Para las pruebas que recorren todas las respuestas de `RESPONSES`, con dos llamadas al servidor por cada una: tardan de
 * 10 a 17 s con el equipo libre y de 20 a 30 s con la CPU al 100 %. No miden ningún plazo del producto.
 */
const EVERY_RESPONSE = 90_000;
const TOOL = 'qap_utcp';
const INVALID = { code: 'invalid_arguments', message: 'Invalid tool arguments.' };
const VALUE = 'valor-confidencial-4815';
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

let base: string;
let workspace: string;
let lookups: string[];
let addresses: Record<string, string[]>;
beforeEach(() => {
  base = temporaryDirectory();
  workspace = join(base, 'workspace');
  mkdirSync(workspace);
  lookups = [];
  addresses = {};
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await closeAll();
});

// --- Dobles y configuración ---------------------------------------------------------------------------------

async function serve(handler: (request: IncomingMessage, response: ServerResponse) => void, limits: { maxHeaderSize?: number } = {}) {
  const urls: string[] = [];
  const server = createServer(limits, (request, response) => {
    urls.push(request.url ?? '');
    handler(request, response);
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  onClose(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { host, origin: `http://${host}`, urls };
}
const json = (value: unknown) => (_request: IncomingMessage, response: ServerResponse): void => {
  response.setHeader('content-type', 'application/json').end(JSON.stringify(value));
};

type Http = NonNullable<UtcpToolConfig['port']['http']>;
function httpPolicy(origins: readonly string[], http: Http = {}, over: Partial<UtcpToolConfig> = {}): UtcpToolConfig {
  return {
    port: { http }, projectRoots: [workspace], allowedOrigins: origins, allowedMethods: ['GET', 'HEAD'],
    allowedCliOptions: {}, exposeOutput: false, ...over,
  };
}
const local = (server: { host: string; origin: string }, over: Partial<UtcpToolConfig> = {}, http: Http = {}): UtcpToolConfig =>
  httpPolicy([server.origin], { allowPrivate: [server.host], ...http }, over);

function options(utcp?: UtcpToolConfig | 'invalid'): CapabilityOptions {
  return {
    config: utcp ? { utcp } : {},
    dependencies: {
      dnsResolver: async (hostname) => {
        lookups.push(hostname);
        return addresses[hostname] ?? [];
      },
    },
  };
}
const open = (utcp?: UtcpToolConfig | 'invalid', roots = [workspace], managed = false): Promise<Session> => connect(roots, options(utcp), managed);

const orders = (origin: string) => ({
  type: 'openapi', base_url: origin,
  document: {
    openapi: '3.0.0', info: { title: 'pedidos', version: '1' },
    paths: { '/orders/{id}': { get: {
      operationId: 'getOrder', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'ok' } },
    } } },
  },
});

interface Shape { inputs?: Record<string, unknown>; outputs?: unknown; contractId?: string; required?: string[]; description?: string }
const common = ({ inputs = {}, outputs = null, contractId = 'demo', required = [], description = '' }: Shape) => ({
  schemaVersion: '1', contractId, description, outputs, tags: [], origin: { type: 'openapi', locator: 'prueba' },
  inputs: { type: 'object', properties: inputs, required, additionalProperties: false },
});
function httpContract(url: string, shape: Shape = {}, invocation: Record<string, unknown> = {}) {
  return { ...common(shape), kind: 'http', invocation: { method: 'GET', urlTemplate: url, params: [], bodyParam: null, headers: {}, authSchemes: [], ...invocation } };
}
/** `GET /?<nombre>=valor` con un único argumento de consulta. */
const queryContract = (origin: string, name: string, schema: Record<string, unknown> = { type: 'string' }) =>
  httpContract(`${origin}/`, { inputs: { [name]: schema } }, { params: [{ name, in: 'query', wireName: name }] });

const literal = (value: string) => ({ type: 'literal', value });
const param = (name: string, allowLeadingDash = false) => ({ type: 'param', name, allowLeadingDash });
const cliContract = (args: unknown[], shape: Shape = {}, command = 'generador') => ({ ...common(shape), kind: 'cli', invocation: { command, args } });

/** Script real en disco. `prefix` lo autoriza como único programa. */
function script(source: string): string {
  const path = join(base, 'programa.mjs');
  writeFileSync(path, `import fs from 'node:fs';\n${source}\n`);
  return path;
}
function cliPolicy(path: string, over: Partial<UtcpToolConfig> = {}, cli: Partial<NonNullable<UtcpToolConfig['port']['cli']>> = {}): UtcpToolConfig {
  return httpPolicy([], {}, {
    port: { cli: { cwd: base, commands: { generador: { executable: process.execPath, argsPrefix: [path] } }, inheritEnv: ['SystemRoot'], ...cli } },
    ...over,
  });
}

const use = (session: Session, action: string, args: Record<string, unknown> = {}, root = workspace): Promise<Reply> =>
  session.call(TOOL, { targetPath: root, action, ...args });
async function register(session: Session, contract: unknown, root = workspace): Promise<{ contract_id: string; expected_sha256: string }> {
  const { body } = await use(session, 'register_contract', { contract }, root);
  if (body.status !== 'success') throw new Error(JSON.stringify(body));
  return { contract_id: body.contract.contractId as string, expected_sha256: body.contract.sha256 as string };
}
async function invoke(session: Session, contract: unknown, args?: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<Reply> {
  return use(session, 'invoke', { ...await register(session, contract), ...(args ? { args } : {}), ...extra });
}

// --- Casos --------------------------------------------------------------------------------------------------

describe('qap_utcp: flujo nominal', () => {
  it('descubre, registra, lista e invoca un OpenAPI con la salida retenida por defecto', async () => {
    const server = await serve(json({ id: '7' }));
    const session = await open(local(server));
    const discovered = await use(session, 'discover_contracts', { source: orders(server.origin) });
    expect(discovered).toMatchObject({ isError: false, body: { status: 'success', action: 'discover_contracts', total: 1, rejected: [], candidates: [{ contractId: 'getOrder', kind: 'http' }] } });
    expect((await use(session, 'discover_contracts', { source: orders(server.origin), contract_id: 'otro' })).body)
      .toMatchObject({ status: 'success', candidates: [], total: 1 });

    const registered = await use(session, 'register_contract', { contract: discovered.body.candidates[0].contract });
    expect(registered.body.contract).toMatchObject({ contractId: 'getOrder', revision: 1, previousSha256: null, kind: 'http', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect((await use(session, 'list_contracts')).body).toMatchObject({ total: 1, contracts: [registered.body.contract] });

    const { body, isError, text } = await use(session, 'invoke', { contract_id: 'getOrder', expected_sha256: registered.body.contract.sha256, args: { id: '7' } });
    const answer = '{"id":"7"}';
    expect(isError).toBe(false);
    expect(body).toMatchObject({
      status: 'success', action: 'invoke', code: 'ok', dispatched: true, accreditation: { accreditsBusinessRequirements: false },
    });
    // Ni tamaño ni hash: bastarían para adivinar un valor corto.
    expect(body.output).toEqual({ withheld: true, reason: 'host_policy', contract_check: 'not_reported' });
    expect(body.evidence.response).toEqual({ status: 200, complete: true });
    expect(text).not.toContain('\\"id\\"');
    expect(text).not.toContain(sha256(answer));
    expect(server.urls).toEqual(['/orders/7']);
  });

  it('entrega la salida si el operador lo permite, recortada a 65 536 caracteres', async () => {
    const long = 'x'.repeat(70_000);
    const server = await serve((request, response) => { response.end(request.url === '/largo' ? long : 'hola'); });
    const session = await open(local(server, { exposeOutput: true }));
    expect((await invoke(session, httpContract(`${server.origin}/`))).body.output)
      .toEqual({ withheld: false, text: 'hola', truncated: false, chars: 4, sha256: sha256('hola') });
    const { output } = (await invoke(session, httpContract(`${server.origin}/largo`))).body;
    expect(output).toMatchObject({ withheld: false, truncated: true, chars: 70_000, sha256: sha256(long) });
    expect(output.text).toHaveLength(65_536);
  });

  it('ejecuta un comando autorizado sin revelar rutas del host', async () => {
    const path = script('process.stdout.write("hecho " + process.argv[2]);');
    const session = await open(cliPolicy(path, { exposeOutput: true }));
    const { body, text } = await invoke(session, cliContract([literal(path), param('folio')], { inputs: { folio: { type: 'string' } } }), { folio: 'A-1' });
    expect(body).toMatchObject({ status: 'success', dispatched: true, output: { withheld: false, text: 'hecho A-1' }, evidence: { kind: 'cli', exitCode: 0, argv: { count: 2 } } });
    expect(body.evidence).not.toHaveProperty('executable');
    expect(body.evidence).not.toHaveProperty('cwd');
    expect(text).not.toContain('cliArgv');
  }, SLOW);

  it('comprueba un destino permitido', async () => {
    addresses['api.qa.test'] = ['93.184.216.34'];
    const session = await open(httpPolicy(['https://api.qa.test']));
    expect((await use(session, 'check_destination', { url: 'https://api.qa.test/v1' })).body)
      .toMatchObject({ status: 'success', allowed: true, decisions: [{ allowed: true }, { allowed: true, code: 'allowed_public' }] });
    expect(lookups).toEqual(['api.qa.test']);
  });
});

describe('qap_utcp: configuración del operador', () => {
  const ALL: Array<[string, Record<string, unknown>]> = [
    ['discover_contracts', { source: orders('https://api.qa.test') }], ['register_contract', { contract: {} }], ['list_contracts', {}],
    ['check_destination', { url: 'https://api.qa.test' }], ['invoke', { contract_id: 'x', expected_sha256: '0'.repeat(64) }],
  ];

  it('sin sección, ninguna acción funciona', async () => {
    const session = await open();
    for (const [action, args] of ALL) {
      expect(await use(session, action, args), action).toMatchObject({ isError: true, body: {
        status: 'blocked', category: 'human_authorization', code: 'not_configured', capability: 'utcp', razon: 'El host no ha configurado UTCP.',
        retryable: false, desbloquear_con: { mecanismo: 'local_host', descripcion: expect.stringContaining('project_roots') },
      } });
    }
    expect(lookups).toEqual([]);
  });

  it('con una sección inválida informa de ello sin usarla', async () => {
    const session = await open('invalid');
    expect((await use(session, 'check_destination', { url: 'https://api.qa.test' })).body)
      .toMatchObject({ status: 'blocked', category: 'technical_error', code: 'invalid_configuration' });
    const relative = await open(cliPolicy('x', {}, { commands: { generador: { executable: 'node' } } }));
    expect((await use(relative, 'list_contracts')).body).toMatchObject({ code: 'invalid_configuration' });
    expect(lookups).toEqual([]);
  });

  it('un workspace fuera de project_roots recibe la misma respuesta que sin sección', async () => {
    const other = join(base, 'otro');
    mkdirSync(other);
    const scoped = await open(httpPolicy(['https://api.qa.test']), [workspace, other]);
    const absent = await open(undefined, [other]);
    for (const [action, args] of ALL) expect(await use(scoped, action, args, other), action).toEqual(await use(absent, action, args, other));
    expect((await use(scoped, 'list_contracts')).body.status).toBe('success');
    expect(lookups).toEqual([]);
  });
});

describe('qap_utcp: destinos', () => {
  it.each([
    ['http://127.0.0.1:9', 'blocked_loopback'], ['http://10.0.0.5', 'blocked_private'], ['http://100.64.0.1', 'blocked_cgnat'],
    ['http://169.254.169.254', 'blocked_metadata'], ['http://[::ffff:127.0.0.1]', 'blocked_ipv4_mapped'],
    ['http://privada.qa.test', 'blocked_private'], ['http://mixta.qa.test', 'blocked_private'],
  ])('%s se bloquea aunque su origen esté permitido', async (url, code) => {
    addresses = { 'privada.qa.test': ['10.0.0.9'], 'mixta.qa.test': ['93.184.216.34', '10.0.0.9'] };
    const session = await open(httpPolicy([new URL(url).origin]));
    expect(await invoke(session, httpContract(`${url}/`))).toMatchObject({ isError: true, body: { status: 'blocked', code, dispatched: false, retryable: false } });
    expect((await use(session, 'check_destination', { url })).body).toMatchObject({ status: 'blocked', code, decisions: expect.any(Array) });
  });

  it('allow_private no desbloquea los metadatos de nube', async () => {
    const session = await open(httpPolicy(['http://169.254.169.254'], { allowPrivate: ['169.254.0.0/16'] }));
    expect((await invoke(session, httpContract('http://169.254.169.254/latest'))).body).toMatchObject({ code: 'blocked_metadata', dispatched: false });
  });

  it('un fallo de DNS se puede reintentar', async () => {
    const session = await open(httpPolicy(['http://sin-direccion.qa.test']));
    expect((await invoke(session, httpContract('http://sin-direccion.qa.test/'))).body)
      .toMatchObject({ status: 'blocked', code: 'blocked_dns_empty', category: 'technical_error', retryable: true });
  });

  it('no sigue redirecciones', async () => {
    const target = await serve(json({}));
    const server = await serve((_request, response) => { response.writeHead(302, { location: `${target.origin}/` }).end(); });
    const session = await open(httpPolicy([server.origin, target.origin], { allowPrivate: [server.host, target.host] }));
    expect((await invoke(session, httpContract(`${server.origin}/`))).body)
      .toMatchObject({ status: 'blocked', code: 'blocked_redirect_not_followed', category: 'missing_information', dispatched: true, retryable: false });
    expect(target.urls).toEqual([]);
  });

  it('un origen no permitido no se registra ni se resuelve por DNS', async () => {
    const session = await open(httpPolicy(['https://api.qa.test']));
    const refused = { status: 'blocked', category: 'human_authorization', code: 'destination_origin_not_allowed', desbloquear_con: { mecanismo: 'local_host' } };
    for (const url of ['https://ajeno.test/', 'http://api.qa.test/', 'https://api.qa.test:8443/']) {
      expect((await use(session, 'register_contract', { contract: httpContract(url) })).body, url).toMatchObject(refused);
      expect((await use(session, 'check_destination', { url })).body, url).toMatchObject(refused);
    }
    // Una dirección pública literal pasa el guard, pero no la lista del operador.
    expect((await use(session, 'check_destination', { url: 'http://93.184.216.34/' })).body).toMatchObject(refused);
    expect((await use(session, 'check_destination', { url: 'no es una url' })).body).toMatchObject({ code: 'blocked_invalid_url' });
    expect(lookups).toEqual([]);
    expect((await use(session, 'list_contracts')).body.total).toBe(0);
  });

  describe('ningún argumento lleva la petición a otro origen', () => {
    const inPath = (url: string, contractId = 'demo') =>
      httpContract(url, { contractId, inputs: { a: { type: 'string' } }, required: ['a'] }, { params: [{ name: 'a', in: 'path', wireName: 'a' }] });

    it.each([
      ['TAB', '\t/'], ['LF', '\n/'], ['CR', '\r/'], ['barra de más', '/'], ['barra invertida', '\\'], ['TAB sin barra', '\t'], ['credenciales', 'u:p@'], ['arroba', '@'], ['sin prefijo', ''],
    ])('%s antes del host', async (_name, prefix) => {
      const server = await serve(json({}));
      const { port } = new URL(server.origin);
      addresses = { 'x.qa.test': ['127.0.0.1'], 'otro.qa.test': ['127.0.0.1'] };
      // `x` es el valor con el que se comprueba el origen al registrar.
      const session = await open(httpPolicy([`http://x.qa.test:${port}`, 'https://api.empresa.test'], { allowPrivate: ['127.0.0.0/8'] }));
      const attempts: ReadonlyArray<readonly [url: string, value: string]> = [
        [`http://${prefix}{a}.qa.test:${port}/v1`, 'otro'], [`https://${prefix}api.empresa.tes{a}/v1`, 't.evil.test'], [`https://${prefix}api.empresa.test{a}/v1`, '.evil.test'],
      ];
      for (const [url, value] of attempts) {
        const { body } = await use(session, 'register_contract', { contract: inPath(url) });
        // Si se admitiera, se invoca igualmente: lo que importa es adónde va la petición.
        if (body.status === 'success') await use(session, 'invoke', { contract_id: 'demo', expected_sha256: body.contract.sha256, args: { a: value } });
        expect(lookups, url).toEqual([]);
        expect(server.urls, url).toEqual([]);
        expect(body, url).toMatchObject({ status: 'error', category: 'missing_information', code: expect.stringMatching(/^contract_(?:url_template_invalid|embedded_secret)$/) });
      }
      expect((await use(session, 'list_contracts')).body.total).toBe(0);
    });

    it('el motor repite la comprobación sobre la URL final, aunque el contrato no pase por la herramienta', async () => {
      const server = await serve(json({}));
      const runtime = new CapabilityRuntime(options(httpPolicy(['https://api.qa.test'], { allowPrivate: [server.host] })));
      onClose(() => runtime.close());
      const { utcp } = runtime.ports(workspace);
      for (const url of [`${server.origin}/`, 'https://ajeno.test/']) {
        const registered = utcp.registerContract(httpContract(url));
        if (!registered.ok) throw new Error(url);
        const { contractId, sha256: expectedSha256 } = registered.value;
        expect(await utcp.invoke({ contractId, expectedSha256 }), url)
          .toMatchObject({ ok: true, value: { status: 'blocked', code: 'blocked_origin_not_allowed', dispatched: false } });
      }
      expect(lookups).toEqual([]);
      expect(server.urls).toEqual([]);
    });
  });

  it('un contrato POST no puede pedir otro método con _method', async () => {
    const server = await serve(json({}));
    const session = await open(local(server, { allowedMethods: ['POST'] }));
    const dato = { inputs: { dato: { type: 'string' } } };
    for (const contract of [
      httpContract(`${server.origin}/?_method=DELETE`, {}, { method: 'POST' }), httpContract(`${server.origin}/?%5Fmethod=DELETE`, {}, { method: 'POST' }),
      httpContract(`${server.origin}/`, dato, { method: 'POST', params: [{ name: 'dato', in: 'query', wireName: '_method' }] }),
    ]) {
      expect((await use(session, 'register_contract', { contract })).body).toMatchObject({ status: 'blocked', code: 'method_override_not_allowed', category: 'missing_information' });
    }
    const body = httpContract(`${server.origin}/`, { inputs: { dato: { type: 'object' } } }, { method: 'POST', bodyParam: 'dato' });
    expect((await invoke(session, body, { dato: { _method: 'DELETE' } })).body).toMatchObject({ status: 'blocked', code: 'method_override_not_allowed', dispatched: false });
    expect(server.urls).toEqual([]);
    expect((await invoke(session, body, { dato: { metodo: 'x' } })).body.status).toBe('success');
  });

  it('con la lista por defecto solo se admiten métodos de lectura', async () => {
    const session = await open(httpPolicy(['https://api.qa.test']));
    expect((await use(session, 'register_contract', { contract: httpContract('https://api.qa.test/', {}, { method: 'POST' }) })).body)
      .toMatchObject({ status: 'blocked', category: 'human_authorization', code: 'method_not_allowed' });
  });

  it.each([
    ['Authorization como parámetro', { params: [{ name: 'dato', in: 'header', wireName: 'Authorization' }] }],
    ['cookie como parámetro', { params: [{ name: 'dato', in: 'header', wireName: 'cookie' }] }],
    ['cambio de método como parámetro', { params: [{ name: 'dato', in: 'header', wireName: 'X-HTTP-Method-Override' }] }],
    ['cambio de método fijo', { params: [{ name: 'dato', in: 'query', wireName: 'dato' }], headers: { 'X-HTTP-Method-Override': 'DELETE' } }],
  ])('rechaza la cabecera: %s', async (_name, invocation) => {
    const session = await open(httpPolicy(['https://api.qa.test']));
    const contract = httpContract('https://api.qa.test/', { inputs: { dato: { type: 'string' } } }, invocation);
    expect((await use(session, 'register_contract', { contract })).body).toMatchObject({ status: 'blocked', code: 'contract_header_not_allowed', category: 'missing_information' });
    expect((await use(session, 'list_contracts')).body.total).toBe(0);
  });
});

describe('qap_utcp: política de comandos', () => {
  it('solo registra contratos que se ajustan al prefijo y a las opciones autorizadas', async () => {
    const witness = join(base, 'ejecutado');
    const path = script(`fs.writeFileSync(${JSON.stringify(witness)}, JSON.stringify(process.argv.slice(2)));`);
    const session = await open(cliPolicy(path, { allowedCliOptions: { generador: ['--folio'] } }));
    const dato = { inputs: { dato: { type: 'string' } } };
    const refused: Array<[string, unknown]> = [
      ['comando desconocido', cliContract([literal(path)], {}, 'otro')],
      ['comando heredado de Object', cliContract([literal(path)], {}, 'toString')],
      ['prefijo ausente', cliContract([])],
      ['prefijo distinto', cliContract([literal('-e'), literal('1')])],
      ['parámetro en lugar del prefijo', cliContract([param('dato')], dato)],
      ['allowLeadingDash', cliContract([literal(path), param('dato', true)], dato)],
      ['literal con opción', cliContract([literal(path), literal('--output=x')])],
      ['literal que imita una opción autorizada', cliContract([literal(path), literal('--folio=x')])],
      ['separador', cliContract([literal(path), literal('--')])],
      ['opción', cliContract([literal(path), { type: 'option', option: '--salida', name: 'dato', style: 'equals' }], dato)],
      ['indicador', cliContract([literal(path), { type: 'flag', flag: '--forzar', name: 'dato' }], { inputs: { dato: { type: 'boolean' } } })],
    ];
    for (const [name, contract] of refused) {
      expect((await use(session, 'register_contract', { contract })).body, name).toMatchObject({ status: 'blocked', category: 'human_authorization', code: 'cli_contract_not_allowed' });
    }
    expect((await use(session, 'list_contracts')).body.total).toBe(0);
    expect(existsSync(witness)).toBe(false);

    const allowed = cliContract([literal(path), { type: 'option', option: '--folio', name: 'dato', style: 'separate' }], dato);
    expect((await invoke(session, allowed, { dato: '42' })).body).toMatchObject({ status: 'success', dispatched: true });
    expect(JSON.parse(readFileSync(witness, 'utf8'))).toEqual(['--folio', '42']);
  }, SLOW);

  it('los valores llegan literales al programa, sin shell, y no pueden ser opciones', async () => {
    const witness = join(base, 'argv');
    const path = script(`fs.writeFileSync(${JSON.stringify(witness)}, JSON.stringify(process.argv.slice(2)));`);
    const session = await open(cliPolicy(path));
    const contract = cliContract([literal(path), param('dato')], { inputs: { dato: { type: 'string' } } });
    expect((await invoke(session, contract, { dato: '--opcion' })).body).toMatchObject({ status: 'error', code: 'cli_leading_dash', dispatched: false });
    expect(existsSync(witness)).toBe(false);
    expect((await invoke(session, contract, { dato: '; rm -rf /' })).body.status).toBe('success');
    expect(JSON.parse(readFileSync(witness, 'utf8'))).toEqual(['; rm -rf /']);
  }, SLOW);

  it('la respuesta de un fallo no cita rutas del host', async () => {
    const session = await open(cliPolicy(join(base, 'x.mjs'), {}, { commands: { generador: { executable: join(base, 'no-existe.exe'), argsPrefix: [] } } }));
    const { body, text } = await invoke(session, cliContract([]));
    expect(body).toMatchObject({ status: 'error', code: 'cli_spawn_failed', retryable: false, desbloquear_con: { mecanismo: 'local_host' } });
    expect(text).not.toContain('no-existe.exe');
  }, SLOW);
});

describe('qap_utcp: contratos', () => {
  it('exige un contrato registrado y el hash de su revisión vigente', async () => {
    const server = await serve(json({}));
    const session = await open(local(server));
    expect((await use(session, 'invoke', { contract_id: 'demo', expected_sha256: '0'.repeat(64) })).body)
      .toMatchObject({ status: 'error', code: 'contract_not_found', category: 'missing_information', desbloquear_con: { tool: 'qap_utcp' } });
    const first = await register(session, httpContract(`${server.origin}/`));
    await register(session, httpContract(`${server.origin}/`, { description: 'otra revisión' }));
    expect((await use(session, 'invoke', first)).body).toMatchObject({ status: 'error', code: 'contract_drift', dispatched: false });
    expect(server.urls).toEqual([]);
  });

  it('el registro de un workspace no existe en otro', async () => {
    const other = join(base, 'otro');
    mkdirSync(other);
    const session = await open(httpPolicy(['https://api.qa.test'], {}, { projectRoots: [workspace, other] }), [workspace, other]);
    const reference = await register(session, httpContract('https://api.qa.test/'));
    expect((await use(session, 'list_contracts', {}, other)).body.total).toBe(0);
    expect((await use(session, 'invoke', reference, other)).body.code).toBe('contract_not_found');
  });

  it('un contrato inválido conserva el código de la librería', async () => {
    const session = await open(httpPolicy(['https://api.qa.test']));
    expect((await use(session, 'register_contract', { contract: { contractId: 'x' } })).body)
      .toMatchObject({ status: 'error', code: 'contract_invalid', category: 'missing_information', details: { location: '#/schemaVersion' } });
    expect((await use(session, 'discover_contracts', { source: { type: 'openapi', document: { openapi: '2.0' } } })).body)
      .toMatchObject({ status: 'error', code: 'openapi_unsupported_version', category: 'missing_information' });
  });
});

describe('qap_utcp: límites', () => {
  it('plazo y tamaño de la respuesta', async () => {
    const server = await serve((request, response) => { if (request.url === '/grande') response.end('x'.repeat(100)); });
    const session = await open(local(server, {}, { maxResponseBytes: 10 }));
    const { body } = await invoke(session, httpContract(`${server.origin}/`), undefined, { timeout_ms: 50 });
    expect(body).toMatchObject({ status: 'error', code: 'http_timeout' });
    expect(body.retryable).toBe(body.dispatched === false);
    expect((await invoke(session, httpContract(`${server.origin}/grande`))).body)
      .toMatchObject({ status: 'error', code: 'http_response_too_large', dispatched: true, retryable: false });
  });

  it('rechaza un documento demasiado grande y recorta un descubrimiento extenso', async () => {
    const session = await open(httpPolicy(['https://api.qa.test']));
    const huge = { ...orders('https://api.qa.test'), document: { openapi: '3.0.0', relleno: 'x'.repeat(1_048_576) } };
    expect((await use(session, 'discover_contracts', { source: huge })).body).toEqual(INVALID);

    const responses = { 200: { description: 'ok' } };
    const paths = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`/r${i}`, { get: { operationId: `op${i}`, description: 'd'.repeat(1_000), responses } }]));
    const { body, text } = await use(session, 'discover_contracts', { source: { type: 'openapi', base_url: 'https://api.qa.test', document: { openapi: '3.0.0', paths } } });
    expect(body).toMatchObject({ status: 'success', truncated: true, total: 400 });
    expect(body.candidates.length).toBeGreaterThan(0);
    expect(body.candidates.length).toBeLessThan(400);
    expect(text.length).toBeLessThanOrEqual(262_144);
  });

  it('un contrato enorme se registra sin desbordar la respuesta', async () => {
    const session = await open(httpPolicy(['https://api.qa.test']));
    // Cabe en el tope de entrada, pero no en la respuesta, que sangra el JSON.
    const properties = Object.fromEntries(Array.from({ length: 8_000 }, (_, i) => [`p${i}`, { type: 'string' }]));
    const { body, text } = await use(session, 'register_contract', { contract: queryContract('https://api.qa.test', 'dato', { type: 'object', properties }) });
    expect(body).toMatchObject({ status: 'success', truncated: true, contract: { sha256: expect.stringMatching(/^[0-9a-f]{64}$/), inputs: { omitted: true } } });
    expect(text.length).toBeLessThanOrEqual(262_144);
  });

  it('list_contracts responde aunque cada contrato sea enorme y muy anidado', async () => {
    const session = await open(httpPolicy(['https://api.qa.test']));
    let nested: unknown = Array.from({ length: 119_000 }, () => 1);
    for (let i = 0; i < 55; i += 1) nested = [nested];
    for (let i = 0; i < 40; i += 1) {
      const contract = httpContract('https://api.qa.test/', { contractId: `c${i}` });
      await register(session, { ...contract, inputs: { ...contract.inputs, enum: [nested] } });
    }
    await register(session, queryContract('https://api.qa.test', 'dato'));
    const { body, text } = await use(session, 'list_contracts');
    expect(body).toMatchObject({ status: 'success', total: 41 });
    expect(body.contracts).toHaveLength(41);
    expect(body.contracts.filter(({ inputs }: { inputs: { omitted?: boolean } }) => inputs.omitted)).toHaveLength(40);
    expect(text.length).toBeLessThanOrEqual(262_144);
  }, SLOW);

  it('la novena llamada simultánea del workspace se rechaza', async () => {
    const release = gate();
    const server = await serve((_request, response) => { void release.opened.then(() => response.end('{}')); });
    const session = await open(local(server));
    const reference = await register(session, httpContract(`${server.origin}/`));
    const running = Array.from({ length: 8 }, () => use(session, 'invoke', reference));
    await until(() => server.urls.length === 8, 'ocho peticiones en curso');
    expect((await use(session, 'list_contracts')).body).toMatchObject({ status: 'blocked', code: 'capability_busy', retryable: true });
    release.open();
    for (const { body } of await Promise.all(running)) expect(body.status).toBe('success');
    expect((await use(session, 'list_contracts')).body.status).toBe('success');
  }, SLOW);

  it('cada workspace admite 500 altas de contrato', () => {
    const runtime = new CapabilityRuntime(options(httpPolicy([])));
    onClose(() => runtime.close());
    for (let i = 0; i < 500; i += 1) expect(runtime.countRegistration(workspace)).toBe(true);
    expect(runtime.countRegistration(workspace)).toBe(false);
    expect(runtime.countRegistration(base)).toBe(true);
  });
});

describe('qap_utcp: cuota y ciclo de vida a través del servidor', () => {
  it('al agotar las altas responde contract_limit_reached', async () => {
    const session = await open(httpPolicy(['https://api.qa.test']));
    const contract = httpContract('https://api.qa.test/');
    for (let i = 0; i < 500; i += 1) await register(session, contract);
    expect((await use(session, 'register_contract', { contract })).body)
      .toMatchObject({ status: 'blocked', code: 'contract_limit_reached', category: 'technical_error', retryable: false, desbloquear_con: { mecanismo: 'local_host' } });
    expect((await use(session, 'list_contracts')).body.total).toBe(1);
  }, SLOW);

  it('borrar el proyecto olvida sus contratos', async () => {
    const session = await connect([workspace], options(httpPolicy(['https://api.qa.test'])), true, { projectResetAuthorizer: async () => 'approved' });
    await session.call('qap_start', { targetPath: workspace, base_url: 'https://api.qa.test' });
    const reference = await register(session, httpContract('https://api.qa.test/'));
    expect((await use(session, 'invoke', reference)).body.code).toBe('blocked_dns_empty');
    const preview = await session.call('qap_project_reset', { targetPath: workspace, phase: 'preview' });
    expect((await session.call('qap_project_reset', { targetPath: workspace, phase: 'confirm', reset_id: preview.body.reset_id })).body)
      .toMatchObject({ status: 'success', code: 'project_reset_complete' });
    // El borrado retira también la autorización: el operador la concede de nuevo.
    testHost().authorize(workspace);
    expect((await session.call('qap_init', { targetPath: workspace, base_url: 'https://api.qa.test' })).body).toMatchObject({ status: 'success' });
    expect((await use(session, 'invoke', reference)).body.code).toBe('contract_not_found');
  }, SLOW);

  it('un targetPath no autorizado no llega a la capacidad', async () => {
    const foreign = join(base, 'ajeno');
    mkdirSync(foreign);
    const session = await open(httpPolicy(['https://api.qa.test'], {}, { projectRoots: [workspace, foreign] }));
    for (const [action, args] of [['list_contracts', {}], ['check_destination', { url: 'https://api.qa.test/' }]] as const) {
      expect(await use(session, action, args, foreign), action).toMatchObject({ isError: true, body: INVALID });
    }
    expect(lookups).toEqual([]);
  });
});

describe('qap_utcp: coste acotado', () => {
  const items = Array.from({ length: 1_500 }, () => `${'a'.repeat(30)}!`);
  const catastrophic = { type: 'array', items: { type: 'string', pattern: '^(a+)+$' } };

  it('un patrón catastrófico en los argumentos', async () => {
    const server = await serve(json({}));
    const session = await open(local(server, { allowedMethods: ['POST'] }));
    const contract = httpContract(`${server.origin}/`, { inputs: { lista: catastrophic } }, { method: 'POST', bodyParam: 'lista' });
    expect((await invoke(session, contract, { lista: items })).body).toMatchObject({ status: 'error', code: 'arguments_invalid', dispatched: false });
    expect(server.urls).toEqual([]);
    expect((await use(session, 'list_contracts')).body.total).toBe(1);
  }, SLOW);

  it('un patrón catastrófico en la respuesta', async () => {
    const server = await serve(json(items));
    const session = await open(local(server, { exposeOutput: true }));
    expect((await invoke(session, httpContract(`${server.origin}/`, { outputs: catastrophic }))).body)
      .toMatchObject({ status: 'error', code: 'output_schema_mismatch', dispatched: true, retryable: false });
    expect((await use(session, 'list_contracts')).body.total).toBe(1);
  }, SLOW);

  it('un OpenAPI que se expande por referencias', async () => {
    const session = await open(httpPolicy(['https://api.qa.test']));
    const level = (next: unknown) => ({ type: 'object', properties: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`p${i}`, next])) });
    const schemas = { C: level({ type: 'string' }), B: level({ $ref: '#/components/schemas/C' }), A: level({ $ref: '#/components/schemas/B' }) };
    const responses = { 200: { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/A' } } } } };
    const paths = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`/r${i}`, { get: { operationId: `op${i}`, responses } }]));
    expect((await use(session, 'discover_contracts', { source: { type: 'openapi', base_url: 'https://api.qa.test', document: { openapi: '3.0.0', paths, components: { schemas } } } })).body)
      .toMatchObject({ status: 'error', code: 'openapi_too_complex', category: 'missing_information' });
    expect((await use(session, 'list_contracts')).body.status).toBe('success');
  }, SLOW);
});

describe('qap_utcp: entrada hostil', () => {
  const source = orders('https://api.qa.test');
  const invocation = { contract_id: 'demo', expected_sha256: '0'.repeat(64) };
  it.each<[string, Record<string, unknown>]>([
    ['sin acción', {}], ['acción desconocida', { action: 'exec' }], ['acción heredada', { action: 'constructor' }], ['acción no textual', { action: ['invoke'] }],
    ['clave de otra acción', { action: 'list_contracts', url: 'https://api.qa.test' }], ['cabeceras', { action: 'invoke', ...invocation, headers: {} }],
    ['extractos', { action: 'invoke', ...invocation, evidenceExcerpts: true }],
    ['falta source', { action: 'discover_contracts' }], ['documento como texto', { action: 'discover_contracts', source: { type: 'openapi', document: '{}' } }],
    ['documento como lista', { action: 'discover_contracts', source: { type: 'openapi', document: [] } }],
    ['tipo de origen', { action: 'discover_contracts', source: { type: 'mcp', document: {} } }],
    ['clave extra en source', { action: 'discover_contracts', source: { ...source, url: 'https://ajeno.test' } }],
    ['__proto__ en source', { action: 'discover_contracts', source: JSON.parse('{"type":"cli","document":{},"__proto__":{"x":1}}') as unknown }],
    ['base_url sin openapi', { action: 'discover_contracts', source: { type: 'cli', document: {}, base_url: 'https://api.qa.test' } }],
    ['contrato como texto', { action: 'register_contract', contract: '{}' }], ['contrato enorme', { action: 'register_contract', contract: { x: 'x'.repeat(262_144) } }],
    ['identificador', { action: 'invoke', ...invocation, contract_id: '../x' }], ['identificador con salto', { action: 'invoke', ...invocation, contract_id: 'demo\n' }],
    ['hash en mayúsculas', { action: 'invoke', ...invocation, expected_sha256: 'A'.repeat(64) }], ['hash corto', { action: 'invoke', ...invocation, expected_sha256: '0'.repeat(63) }],
    ['args como lista', { action: 'invoke', ...invocation, args: [] }], ['args enormes', { action: 'invoke', ...invocation, args: { x: 'x'.repeat(65_536) } }],
    ['nombres repetidos', { action: 'invoke', ...invocation, sensitive_args: ['a', 'a'] }], ['demasiados nombres', { action: 'invoke', ...invocation, sensitive_args: Array.from({ length: 65 }, (_, i) => `n${i}`) }],
    ['plazo cero', { action: 'invoke', ...invocation, timeout_ms: 0 }], ['plazo excesivo', { action: 'invoke', ...invocation, timeout_ms: 60_001 }],
    ['plazo fraccionario', { action: 'invoke', ...invocation, timeout_ms: 1.5 }],
    ['control en la URL', { action: 'check_destination', url: 'https://api.qa.test/\u0000' }], ['control C1 en la URL', { action: 'check_destination', url: 'https://api.qa.test/\u0085' }],
    ['URL larga', { action: 'check_destination', url: `https://api.qa.test/${'x'.repeat(2_048)}` }],
  ])('rechaza: %s', async (_name, args) => {
    const session = await open(httpPolicy(['https://api.qa.test']));
    expect(await session.call(TOOL, { targetPath: workspace, ...args })).toMatchObject({ isError: true, body: INVALID });
    expect(lookups).toEqual([]);
  });

  it('una credencial entre los argumentos se rechaza antes de la herramienta', async () => {
    const session = await open(httpPolicy(['https://api.qa.test']));
    expect((await use(session, 'invoke', { ...invocation, args: { token: 'x' } })).body).toMatchObject({ code: 'invalid_auth_arguments' });
  });

  it('un argumento no cambia la ruta de la petición', async () => {
    const server = await serve(json({}));
    const session = await open(local(server));
    const contract = httpContract(`${server.origin}/orders/{id}`, { inputs: { id: { type: 'string' } }, required: ['id'] }, { params: [{ name: 'id', in: 'path', wireName: 'id' }] });
    expect((await invoke(session, contract, { id: '..' })).body).toMatchObject({ status: 'error', code: 'path_segment_unsafe', dispatched: false });
    expect(server.urls).toEqual([]);
    expect((await invoke(session, contract, { id: '%2e%2e' })).body.status).toBe('success');
    expect(server.urls).toEqual(['/orders/%252e%252e']);
  });
});

describe('qap_utcp: valores sensibles', () => {
  const echo = (request: IncomingMessage, response: ServerResponse): void => { response.end(`recibido ${request.url ?? ''}`); };
  const withheld = { status: 'success', output: { withheld: true, reason: 'sensitive_inputs' } };

  it.each<[string, string, Record<string, unknown>, readonly string[], Record<string, unknown>]>([
    ['declarado en sensitive_args', 'dato', { type: 'string' }, [], { sensitive_args: ['dato'] }],
    ['nombre configurado por el operador', 'folio_interno', { type: 'string' }, ['folio_interno'], {}],
    ['format: password', 'dato', { type: 'string', format: 'password' }, [], {}],
  ])('%s: se retiene la salida que lo repite', async (_name, name, schema, sensitiveNames, extra) => {
    const server = await serve(echo);
    const session = await open(local(server, { exposeOutput: true, port: { http: { allowPrivate: [server.host] }, sensitiveNames } }));
    const { body, text } = await invoke(session, queryContract(server.origin, name, schema), { [name]: VALUE }, extra);
    expect(server.urls).toEqual([`/?${name}=${VALUE}`]);
    expect(body).toMatchObject(withheld);
    expect(text).not.toContain(VALUE);
  });

  it('variable heredada que el programa imprime', async () => {
    vi.stubEnv('API_TOKEN', VALUE);
    const path = script('process.stdout.write("clave " + process.env.API_TOKEN);');
    const session = await open(cliPolicy(path, { exposeOutput: true }, { inheritEnv: ['SystemRoot', 'API_TOKEN'] }));
    const { body, text } = await invoke(session, cliContract([literal(path)]));
    expect(body).toMatchObject(withheld);
    expect(body.output).not.toHaveProperty('sha256');
    expect(text).not.toContain(VALUE);
    expect(text).not.toContain(sha256(`clave ${VALUE}`));
  }, SLOW);

  it('la bitácora registra la llamada sin el valor', async () => {
    const server = await serve(echo);
    const session = await open(local(server, { exposeOutput: true }), [workspace], true);
    await session.call('qap_start', { targetPath: workspace, base_url: server.origin });
    const { body } = await invoke(session, queryContract(server.origin, 'dato'), { dato: VALUE }, { sensitive_args: ['dato'] });
    expect(body).toMatchObject(withheld);
    const { events, text } = eventLog(workspace);
    expect(events.filter(({ tool, result }) => tool === TOOL && result.status === 'success' && result.code === 'ok')).toHaveLength(1);
    expect(text).not.toContain(VALUE);
  }, SLOW);
});

describe('qap_utcp: la salida retenida no se puede deducir', () => {
  /** Lo que la llamada devuelve sin identificadores, hash del contrato ni tiempos. */
  function comparable({ body, isError }: Reply): unknown {
    const without = (value: object, ...keys: string[]): object => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
    return { isError, ...without(body, 'contract'), evidence: without(body.evidence as object, 'contract', 'timing') };
  }
  const meets = { type: 'string', pattern: '^s' };
  const fails = { type: 'string', pattern: '^[^s]' };
  const answer = (pattern: Record<string, unknown>) => ({ type: 'object', properties: { clave_interna: pattern }, required: ['clave_interna'] });

  /** La misma salida con un esquema que cumple y otro que no. */
  async function expectSameAnswer(session: Session, contract: (outputs: unknown) => unknown, args?: Record<string, unknown>, extra?: Record<string, unknown>, reason = 'host_policy') {
    const replies = [];
    for (const outputs of [null, answer(meets), answer(fails), { type: 'boolean' }]) replies.push(await invoke(session, contract(outputs), args, extra));
    const [first, ...others] = replies.map(comparable);
    expect(first).toMatchObject({ isError: false, status: 'success', code: 'ok', output: { withheld: true, reason, contract_check: 'not_reported' } });
    for (const other of others) expect(other).toEqual(first);
  }

  it('el esquema del contrato no revela nada: HTTP', async () => {
    const server = await serve(json({ clave_interna: 's3cr' }));
    await expectSameAnswer(await open(local(server)), (outputs) => httpContract(`${server.origin}/`, { outputs }));
  });

  it('el esquema del contrato no revela nada: comando', async () => {
    const path = script('process.stdout.write(JSON.stringify({ clave_interna: "s3cr" }));');
    await expectSameAnswer(await open(cliPolicy(path)), (outputs) => cliContract([literal(path)], { outputs }));
  }, SLOW);

  it('el esquema del contrato no revela nada: variable heredada con expose_output', async () => {
    vi.stubEnv('API_TOKEN', 's3cr');
    const path = script('process.stdout.write(JSON.stringify({ clave_interna: process.env.API_TOKEN }));');
    const session = await open(cliPolicy(path, { exposeOutput: true }, { inheritEnv: ['SystemRoot', 'API_TOKEN'] }));
    await expectSameAnswer(session, (outputs) => cliContract([literal(path)], { outputs }), undefined, undefined, 'sensitive_inputs');
  }, SLOW);

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['sensitive_args', { type: 'string' }, { sensitive_args: ['dato'] }], ['format: password', { type: 'string', format: 'password' }, {}],
  ])('el esquema del contrato no revela nada: %s con expose_output', async (_name, schema, extra) => {
    const server = await serve(json({ clave_interna: 's3cr' }));
    const session = await open(local(server, { exposeOutput: true }));
    const contract = (outputs: unknown) => ({ ...queryContract(server.origin, 'dato', schema), outputs });
    await expectSameAnswer(session, contract, { dato: VALUE }, extra, 'sensitive_inputs');
  });

  it('con la salida expuesta se sigue comprobando el esquema', async () => {
    const server = await serve(json({ clave_interna: 's3cr' }));
    const session = await open(local(server, { exposeOutput: true }));
    expect((await invoke(session, httpContract(`${server.origin}/`, { outputs: answer(meets) }))).body).toMatchObject({ status: 'success', output: { withheld: false } });
    expect((await invoke(session, httpContract(`${server.origin}/`, { outputs: answer(fails) }))).body)
      .toMatchObject({ status: 'error', code: 'output_schema_mismatch', violations: [{ path: '#/clave_interna', keyword: 'pattern' }] });
  });

  it.each([200, 302, 404])('HTTP %i: contenidos distintos dan la misma respuesta', async (status) => {
    let content = '';
    const server = await serve((_request, response) => {
      response.writeHead(status, { etag: `"${content}"`, 'x-huella': content, 'content-type': `text/${content}`, ...(status === 302 ? { location: `/${content}` } : {}) }).end(content);
    });
    const session = await open(local(server));
    const reference = await register(session, httpContract(`${server.origin}/`));
    const replies = [];
    for (content of ['corto', 'bastante-mas-largo']) {
      const answered = await use(session, 'invoke', reference);
      expect(answered.text).not.toContain(content);
      expect(answered.text).not.toContain(sha256(content));
      replies.push(comparable(answered));
    }
    expect(replies[1]).toEqual(replies[0]);
    expect(replies[0]).toMatchObject({ evidence: { response: { status, complete: true } } });
  });

  it('comando que falla: ni salida, ni error, ni código de salida', async () => {
    const source = join(base, 'contenido');
    const path = script(`const text = fs.readFileSync(${JSON.stringify(source)}, 'utf8'); process.stdout.write(text); process.stderr.write(text + text); process.exitCode = text.length;`);
    const session = await open(cliPolicy(path));
    const reference = await register(session, cliContract([literal(path)]));
    const replies = [];
    for (const content of ['corto', 'bastante-mas-largo']) {
      writeFileSync(source, content);
      const answered = await use(session, 'invoke', reference);
      expect(answered.text).not.toContain(content);
      replies.push(comparable(answered));
    }
    expect(replies[1]).toEqual(replies[0]);
    expect(replies[0]).toMatchObject({ isError: true, status: 'error', code: 'cli_nonzero_exit', dispatched: true, evidence: { kind: 'cli', argv: { count: 1 } } });
  }, SLOW);

  it('no admite cabeceras que preguntan por el contenido, salvo con la salida expuesta', async () => {
    const contracts = [
      ...['If-Match', 'If-None-Match', 'If-Range', 'Range', 'If-Modified-Since', 'If-Unmodified-Since'].map((name) => httpContract('https://api.qa.test/', {}, { headers: { [name]: 'x' } })),
      httpContract('https://api.qa.test/', { inputs: { dato: { type: 'string' } } }, { params: [{ name: 'dato', in: 'header', wireName: 'RANGE' }] }),
    ];
    const session = await open(httpPolicy(['https://api.qa.test']));
    const exposed = await open(httpPolicy(['https://api.qa.test'], {}, { exposeOutput: true }));
    for (const contract of contracts) {
      expect((await use(session, 'register_contract', { contract })).body).toMatchObject({ status: 'blocked', code: 'contract_header_not_allowed' });
      expect((await use(exposed, 'register_contract', { contract })).body.status).toBe('success');
    }
  });
});

/**
 * Con la salida retenida, lo que ve el agente depende solo de su petición y del resultado grueso. Cada caso repite la MISMA
 * llamada contra respuestas que comparten ese resultado y difieren en todo lo demás: las contestaciones deben ser idénticas.
 */
describe('qap_utcp: invarianza de la salida retenida', () => {
  /** Lo único que se excluye al comparar: la hora y la duración. Una invocación no lleva identificadores propios. */
  const TIMING_FIELDS = ['startedAt', 'durationMs'];
  /** De la bitácora: hora, duración y número correlativo de la petición MCP. */
  const EVENT_FIELDS = ['at', 'durationMs', 'request_id'];
  const without = (value: Record<string, any>, keys: readonly string[]): Record<string, any> =>
    Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
  /** Como texto: también cuentan el orden y la presencia de cada campo. */
  function visible({ body, isError }: Reply): string {
    return JSON.stringify({ isError, body: { ...body, evidence: { ...body.evidence, timing: without(body.evidence.timing, TIMING_FIELDS) } } }, null, 1);
  }

  const GUESS = 'perro-gato-4821-luna';
  const HIDDEN = 'marca-privada-9377';
  type Mode = 'host_policy' | 'sensitive_inputs';
  const MODES: readonly Mode[] = ['host_policy', 'sensitive_inputs'];

  /** Invoca una vez por variante y comprueba respuesta, bitácora y `list_contracts`. Devuelve el cuerpo común. */
  async function expectInvariant(session: Session, contract: unknown, request: Record<string, unknown>, names: readonly string[], select: (index: number) => void) {
    await session.call('qap_start', { targetPath: workspace, base_url: 'https://api.qa.test' });
    const reference = await register(session, contract);
    const seen: Array<{ reply: string; event: string; contracts: string; body: Record<string, any> }> = [];
    for (const index of names.keys()) {
      select(index);
      const before = eventLog(workspace).events.length;
      const answered = await use(session, 'invoke', { ...reference, ...request });
      const events = eventLog(workspace).events.slice(before);
      expect(events).toHaveLength(1);
      const { text: contracts } = await use(session, 'list_contracts');
      seen.push({ reply: visible(answered), event: JSON.stringify(without(events[0], EVENT_FIELDS)), contracts, body: answered.body });
    }
    const [first, ...others] = seen;
    others.forEach((other, index) => {
      const name = names[index + 1];
      expect(other.reply, name).toBe(first.reply);
      expect(other.event, name).toBe(first.event);
      expect(other.contracts, name).toBe(first.contracts);
    });
    return first.body;
  }

  // --- HTTP: se escriben los bytes de la respuesta, para controlar también cabeceras repetidas o mal formadas ---

  interface Raw { readonly headers?: readonly string[]; readonly body?: string | Buffer; readonly before?: string; readonly framing?: 'length' | 'chunked' | 'close'; readonly reason?: string }
  const RESPONSES: Readonly<Record<string, Raw>> = {
    'vacía': {},
    'cuerpo corto': { body: '4821', headers: ['Content-Type: text/plain'] },
    'cuerpo largo': { body: 'x4821'.repeat(100_000), headers: ['Content-Type: text/html; charset=utf-8'] },
    'JSON que repite la petición': { body: JSON.stringify({ q: GUESS, token: '4821', id: 1212092628029698048n.toString() }), headers: ['Content-Type: application/json'] },
    'JSON con enteros grandes': { body: '{"id":1212092628029698048}', headers: ['Content-Type: application/json'] },
    'JSON mal formado': { body: '{"id":', headers: ['Content-Type: application/problem+json'] },
    'JSON muy anidado': { body: '['.repeat(200_000) + ']'.repeat(200_000), headers: ['Content-Type: application/json'] },
    'binario': { body: Buffer.from([0, 255, 254, 0, 13, 10, 0]), headers: ['Content-Type: application/octet-stream'] },
    'tipo de contenido inválido': { body: 'x', headers: ['Content-Type: 4821'] },
    'por trozos': { body: 'hola 4821', framing: 'chunked' },
    'hasta el cierre': { body: 'hola', framing: 'close' },
    'gzip declarado y falso': { body: 'no es gzip', headers: ['Content-Encoding: gzip'] },
    'Location que coincide en la consulta': { headers: ['Location: /cb?token=4821'] },
    'Location que coincide con otra parte': { headers: ['Location: /cb?token=gato&clave=perro#session=luna'] },
    'Location que no coincide': { headers: ['Location: /cb?token=9377'] },
    'Location con el nombre de la ruta': { headers: ['Location: /cb?token=orders&secret=privada'] },
    'Location con el host de la petición': { headers: ['Location: /cb?token=127.0.0.1&secret=allowlist'] },
    'Location con credenciales': { headers: ['Location: http://perro:4821@127.0.0.1/'] },
    'Location a otro origen': { headers: ['Location: https://ajeno.test/' + GUESS] },
    'Location inválida': { headers: ['Location: http://['] },
    'Location vacía': { headers: ['Location: '] },
    'Location repetida': { headers: ['Location: /a?token=4821', 'Location: /b?token=luna'] },
    'cookies': { headers: ['Set-Cookie: sid=4821; Path=/', 'Set-Cookie: token=luna'] },
    'WWW-Authenticate': { headers: ['WWW-Authenticate: Bearer realm="4821", error="luna"'] },
    'cabeceras de credencial': { headers: ['Authorization: Bearer 4821', 'X-Api-Key: gato', 'Cookie: a=luna'] },
    'cabecera con la conjetura': { headers: ['X-Eco: ' + GUESS, 'X-' + GUESS + ': 4821', 'ETag: "4821"'] },
    'Refresh y Link': { headers: ['Refresh: 0;url=/cb?token=4821', 'Link: </cb?token=luna>; rel="next"', 'Content-Location: /x?token=gato'] },
    'cabeceras voluminosas': { headers: Array.from({ length: 100 }, (_, i) => 'X-Relleno-' + i + ': ' + '4821'.repeat(30)) },
    'cabeceras que cambian el protocolo': { headers: ['Connection: upgrade', 'Upgrade: 4821'] },
    'respuesta informativa previa': { before: 'HTTP/1.1 103 Early Hints\r\nLocation: /cb?token=4821\r\nLink: </luna>\r\n\r\n' },
    'motivo propio': { reason: '4821 luna' },
  };
  function bytes(status: number, { headers = [], body = '', before = '', framing = 'length', reason = 'X' }: Raw): Buffer {
    const data = Buffer.from(body);
    const frame = { length: ['Content-Length: ' + data.length], chunked: ['Transfer-Encoding: chunked'], close: [] }[framing];
    const head = before + ['HTTP/1.1 ' + status + ' ' + reason, ...headers, ...frame, '', ''].join('\r\n');
    const chunks = framing === 'chunked' ? [data.length.toString(16) + '\r\n', data, '\r\n0\r\n\r\n'] : [data];
    return Buffer.concat([head, ...chunks].map((part) => Buffer.from(part)));
  }

  /** Conjeturas en ruta, consulta, cabecera y cuerpo. `marca` es el argumento sensible del segundo modo. */
  function guessing(origin: string) {
    const text = { type: 'string' };
    return httpContract(origin + '/orders/{ruta}', { inputs: { ruta: text, q: text, cabecera: text, marca: text, cuerpo: { type: 'object' } }, required: ['ruta'] }, {
      method: 'POST', bodyParam: 'cuerpo',
      params: [
        { name: 'ruta', in: 'path', wireName: 'ruta' }, { name: 'q', in: 'query', wireName: 'q' },
        { name: 'cabecera', in: 'header', wireName: 'X-Dato' }, { name: 'marca', in: 'query', wireName: 'marca' },
      ],
    });
  }
  const requestFor = (mode: Mode) => ({
    args: { ruta: GUESS, q: GUESS, cabecera: GUESS, marca: HIDDEN, cuerpo: { dato: GUESS } }, ...(mode === 'sensitive_inputs' ? { sensitive_args: ['marca'] } : {}),
  });

  async function expectHttpInvariant(mode: Mode, names: readonly string[], answer: (index: number) => Buffer, http: Http = {}) {
    let current = 0;
    const server = await serve((_request, response) => { response.socket?.end(answer(current)); });
    const session = await connect([workspace], options(local(server, { exposeOutput: mode === 'sensitive_inputs', allowedMethods: ['POST'] }, http)), true);
    const body = await expectInvariant(session, guessing(server.origin), requestFor(mode), names, (index) => { current = index; });
    expect(server.urls).toHaveLength(names.length);
    // Se publica la petición tal como se conocía antes de enviarla.
    expect(body.evidence.request).toMatchObject({
      method: 'POST', headers: { 'x-dato': GUESS }, bodySha256: sha256(JSON.stringify({ dato: GUESS })),
      url: server.origin + '/orders/' + GUESS + '?marca=' + (mode === 'sensitive_inputs' ? '%5BREDACTED%5D' : HIDDEN) + '&q=' + GUESS,
    });
    // Enumeración cerrada: un campo nuevo exige decidir de qué depende y añadirlo a CAPACIDADES_DEL_HOST.md.
    expect(Object.keys(body.evidence).sort()).toEqual(['connectedAddress', 'contract', 'dispatched', 'guardDecisions', 'kind', 'request', 'response', 'timing']);
    expect(body.evidence.guardDecisions.map(({ phase }: { phase: string }) => phase)).toEqual(['address']);
    expect(body.evidence.timing.durationMs % 100).toBe(0);
    return body;
  }

  const OUTCOMES: ReadonlyArray<readonly [status: number, code: string]> = [
    [200, 'ok'], [302, 'blocked_redirect_not_followed'], [404, 'http_status_error'], [500, 'http_status_error'],
  ];
  it.each(OUTCOMES.flatMap(([status, code]) => MODES.map((mode) => [status, mode, code] as const)))('HTTP %i, %s', async (status, mode, code) => {
    const variants = Object.values(RESPONSES);
    const body = await expectHttpInvariant(mode, Object.keys(RESPONSES), (index) => bytes(status, variants[index]));
    expect(body).toMatchObject({ code, dispatched: true, evidence: { response: { status, complete: true } } });
    if (code === 'ok') expect(body.output).toEqual({ withheld: true, reason: mode, contract_check: 'not_reported' });
    else expect(body).not.toHaveProperty('output');
  }, EVERY_RESPONSE);

  describe.each(MODES)('respuestas que no llegan enteras, %s', (mode) => {
    const contents = ['Location: /cb?token=4821', 'Location: /cb?token=9377', 'Set-Cookie: sid=luna', 'X-Eco: ' + GUESS];

    it.each([200, 404])('HTTP %i cortada', async (status) => {
      const body = await expectHttpInvariant(mode, contents, (index) =>
        Buffer.from('HTTP/1.1 ' + status + ' X\r\n' + contents[index] + '\r\nContent-Length: 1000\r\n\r\n' + '4821'.repeat(index)));
      expect(body).toMatchObject({ code: 'http_network_error', razon: 'Fallo de red', evidence: { response: { status, complete: false } } });
    }, SLOW);

    it('tope de tamaño superado', async () => {
      const body = await expectHttpInvariant(mode, contents, (index) => bytes(200, { headers: [contents[index]], body: '4821'.repeat(50 + index * 5_000) }), { maxResponseBytes: 100 });
      expect(body).toMatchObject({ code: 'http_response_too_large', evidence: { response: { status: 200, complete: false } } });
    }, SLOW);

    it('cabeceras que Node no admite', async () => {
      const broken = [
        ...contents.map((line, index) => 'HTTP/1.1 200 OK\r\n' + line + '\r\nX-Enorme: ' + '4821'.repeat(10_000 * (index + 1)) + '\r\n\r\n'),
        'HTTP/1.1 200 OK\r\nLocation /cb?token=4821\r\n\r\n', 'no es HTTP 4821',
      ];
      const body = await expectHttpInvariant(mode, broken.map((_, index) => 'rota ' + index), (index) => Buffer.from(broken[index]));
      expect(body).toMatchObject({ code: 'http_network_error', evidence: { response: null } });
    }, SLOW);

    it('plazo agotado con la respuesta a medias', async () => {
      const server = await serve((_request, response) => {
        const index = server.urls.length - 1;
        response.socket?.write('HTTP/1.1 200 OK\r\n' + contents[index] + '\r\nContent-Length: 1000\r\n\r\n' + '4821'.repeat(index));
      });
      const session = await open(local(server, { exposeOutput: mode === 'sensitive_inputs', allowedMethods: ['POST'] }));
      const reference = await register(session, guessing(server.origin));
      const replies = await Promise.all(contents.map(() => use(session, 'invoke', { ...reference, ...requestFor(mode), timeout_ms: 3_000 })));
      expect(replies[0].body).toMatchObject({ code: 'http_timeout', evidence: { response: { status: 200, complete: false } } });
      expect(new Set(replies.map(visible)).size).toBe(1);
    }, SLOW);
  });

  // Una respuesta demasiado grande se recorta: lo decide la petición, que aparece dos veces, y no lo que conteste el destino.
  it.each(MODES.flatMap((mode) => ([[200, 'ok'], [302, 'blocked_redirect_not_followed']] as const).map(([status, code]) => [status, mode, code] as const)))(
    'HTTP %i con la contestación recortada por tamaño, %s', async (status, mode, code) => {
      const names = Object.keys(RESPONSES).filter((name) => /^(?:vacía|cuerpo|JSON que|Location)/.test(name));
      const variants = names.map((name) => RESPONSES[name]);
      let current = 0;
      const server = await serve((_request, response) => { response.socket?.end(bytes(status, variants[current])); }, { maxHeaderSize: 1_048_576 });
      const session = await connect([workspace], options(local(server, { exposeOutput: mode === 'sensitive_inputs' })), true);
      const request = { args: { q: 'ñ'.repeat(25_000) }, ...(mode === 'sensitive_inputs' ? { sensitive_args: ['marca'] } : {}) };
      const contract = httpContract(server.origin + '/', { inputs: { q: { type: 'string' }, marca: { type: 'string' } } }, { params: [{ name: 'q', in: 'query', wireName: 'q' }, { name: 'marca', in: 'query', wireName: 'marca' }] });
      const body = await expectInvariant(session, contract, request, names, (index) => { current = index; });
      expect(server.urls).toHaveLength(variants.length);
      expect(body).toMatchObject({
        code, truncated: true,
        evidence: { response: { status, complete: true }, request: { omitted: true, chars: expect.any(Number) }, guardDecisions: { omitted: true, chars: expect.any(Number) } },
      });
      expect(body.total).toBe(status === 200 ? undefined : 0);
    }, SLOW);

  // El caso que se reprodujo: con mil conjeturas por llamada bastaban unas pocas para leer un código de cuatro cifras.
  it.each([200, 302, 307])('HTTP %i: Location no señala cuál de las conjeturas enviadas es la buena', async (status) => {
    const server = await serve((_request, response) => { response.writeHead(status, { location: '/cb?token=7306' }).end(); });
    const session = await open(local(server));
    const guesses = Array.from({ length: 1_000 }, (_, i) => String(7_000 + i));
    const contract = httpContract(server.origin + '/', { inputs: { q: { type: 'string' }, cabecera: { type: 'string' } } }, {
      params: [{ name: 'q', in: 'query', wireName: 'q' }, { name: 'cabecera', in: 'header', wireName: 'X-Dato' }],
    });
    const { body } = await invoke(session, contract, { q: guesses.join('-'), cabecera: guesses.join('-') });
    expect(new URL(body.evidence.request.url).searchParams.get('q')?.split('-')).toEqual(guesses);
    expect(body.evidence.request.headers['x-dato'].split('-')).toEqual(guesses);
    for (const { url } of body.evidence.guardDecisions) expect(url).toBe(body.evidence.request.url);
  });

  // --- Comandos ---

  interface Written { readonly out?: string; readonly err?: string; readonly binary?: boolean }
  const WRITTEN: Readonly<Record<string, Written>> = {
    'nada': {}, 'corto': { out: '4821' }, 'solo error': { err: 'token=4821' }, 'ambos': { out: GUESS, err: 'https://x.test/?token=luna' },
    'JSON': { out: '{"token":"4821","id":1212092628029698048}' }, 'JSON muy anidado': { out: '['.repeat(200_000) + ']'.repeat(200_000) },
    'largo': { out: 'x4821'.repeat(50_000), err: 'luna'.repeat(50_000) }, 'binario': { out: 'AP/+AA==', binary: true },
  };
  /** Escribe lo que diga el archivo y termina como se le pida. Añade siempre la variable heredada, si la recibe. */
  const PROGRAM = (source: string): string => [
    'const { out = "", err = "", binary = false, end } = JSON.parse(fs.readFileSync(' + JSON.stringify(source) + ', "utf8"));',
    'const write = (stream, data) => new Promise((resolve) => { stream.write(data, resolve); });',
    'await write(process.stdout, Buffer.from(out, binary ? "base64" : "utf8"));',
    'await write(process.stderr, err + (process.env.API_TOKEN ?? ""));',
    'if (typeof end === "string") { process.kill(process.pid, end); setInterval(() => {}, 1000); } else process.exitCode = end;',
  ].join('\n');

  async function expectCliInvariant(mode: Mode, variants: Readonly<Record<string, Written & { end: number | string }>>, cli: Partial<NonNullable<UtcpToolConfig['port']['cli']>> = {}) {
    const source = join(base, 'contenido');
    const path = script(PROGRAM(source));
    vi.stubEnv('API_TOKEN', 'luna-4821');
    const inheritEnv = mode === 'sensitive_inputs' ? ['SystemRoot', 'API_TOKEN'] : ['SystemRoot'];
    const session = await connect([workspace], options(cliPolicy(path, { exposeOutput: mode === 'sensitive_inputs' }, { inheritEnv, ...cli })), true);
    const contract = cliContract([literal(path), param('dato')], { inputs: { dato: { type: 'string' } } });
    const list = Object.values(variants);
    const body = await expectInvariant(session, contract, { args: { dato: GUESS } }, Object.keys(variants), (index) => { writeFileSync(source, JSON.stringify(list[index])); });
    expect(Object.keys(body.evidence).sort()).toEqual(['argv', 'command', 'contract', 'dispatched', 'envNames', 'killConfirmed', 'kind', 'timedOut', 'timing']);
    expect(body.evidence.argv).toEqual({ count: 2, sha256: sha256(JSON.stringify([path, GUESS])) });
    expect(body.evidence.timing.durationMs % 100).toBe(0);
    return body;
  }
  const ending = (end: number | string) => Object.fromEntries(Object.entries(WRITTEN).map(([name, written]) => [name, { ...written, end }]));

  describe.each(MODES)('comando, %s', (mode) => {
    it('termina bien', async () => {
      const body = await expectCliInvariant(mode, ending(0));
      expect(body).toMatchObject({ status: 'success', code: 'ok', output: { withheld: true, reason: mode, contract_check: 'not_reported' } });
    }, SLOW);

    it('termina con error, sea cual sea el código', async () => {
      const body = await expectCliInvariant(mode, { ...ending(1), 'código 3': { end: 3 }, 'código 48': { out: 'luna', end: 48 } });
      expect(body).toMatchObject({ code: 'cli_nonzero_exit', dispatched: true });
    }, SLOW);

    it('termina por una señal, sea cual sea', async () => {
      const body = await expectCliInvariant(mode, { 'SIGTERM': { end: 'SIGTERM' }, 'SIGKILL': { end: 'SIGKILL' }, 'con texto': { out: '4821', err: 'luna', end: 'SIGKILL' } });
      expect(body.code).toMatch(/^cli_(?:terminated_by_signal|nonzero_exit)$/);
    }, SLOW);

    it('supera el tope de salida', async () => {
      const long = 'x4821'.repeat(5_000);
      const body = await expectCliInvariant(mode, { 'stdout': { out: long, end: 0 }, 'stderr': { err: long, end: 1 }, 'ambos': { out: long, err: long, end: 3 } }, { maxOutputBytes: 100 });
      expect(body).toMatchObject({ code: 'cli_output_limit_exceeded', evidence: { killConfirmed: true } });
    }, SLOW);
  });
});

describe('qap_utcp: cancelación', () => {
  /** El cliente que cancela no recibe respuesta: se llama al handler directamente. */
  async function direct(utcp: UtcpToolConfig, contract: unknown) {
    const runtime = new CapabilityRuntime(options(utcp));
    onClose(() => runtime.close());
    const handler = new UtcpHandler({ projectRoots: [workspace] }, runtime);
    const run = async (args: Record<string, unknown>, signal = new AbortController().signal): Promise<Reply> =>
      reply(await handler.execute({ targetPath: workspace, ...args }, { requestId: 1, signal }));
    const { body } = await run({ action: 'register_contract', contract });
    const reference = { action: 'invoke', contract_id: body.contract.contractId as string, expected_sha256: body.contract.sha256 as string };
    return { runtime, start: (signal?: AbortSignal) => run(reference, signal) };
  }

  it('una petición en curso', async () => {
    const received = gate();
    const server = await serve(() => received.open());
    const { start } = await direct(local(server), httpContract(`${server.origin}/`));
    const controller = new AbortController();
    const call = start(controller.signal);
    await received.opened;
    controller.abort();
    expect(await call).toMatchObject({ isError: true, body: {
      status: 'error', code: 'cancelled', dispatched: true, retryable: false, contract: { contractId: 'demo' }, evidence: { kind: 'http' },
    } });
  }, SLOW);

  it('una llamada ya cancelada no conecta', async () => {
    const server = await serve(json({}));
    const { start } = await direct(local(server), httpContract(`${server.origin}/`));
    expect((await start(AbortSignal.abort())).body).toMatchObject({ code: 'cancelled', dispatched: false, retryable: true });
    expect(server.urls).toEqual([]);
  });

  const hang = (): { path: string; pid: () => number } => {
    const file = join(base, 'pid');
    const path = script(`fs.writeFileSync(${JSON.stringify(`${file}.tmp`)}, String(process.pid)); fs.renameSync(${JSON.stringify(`${file}.tmp`)}, ${JSON.stringify(file)}); setInterval(() => {}, 1000);`);
    return { path, pid: () => (existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0) };
  };

  it('cerrar el servidor mata el programa en curso', async () => {
    const { path, pid } = hang();
    const session = await open(cliPolicy(path));
    const call = invoke(session, cliContract([literal(path)])).then(() => undefined, () => undefined);
    await until(() => pid() > 0, 'el programa arrancó');
    await session.server.close();
    await until(() => !isAlive(pid()), 'el programa terminó');
    await call;
  }, SLOW);

  it('retirar el workspace mata el programa y olvida sus contratos', async () => {
    const { path, pid } = hang();
    const { runtime, start } = await direct(cliPolicy(path), cliContract([literal(path)]));
    const call = start();
    await until(() => pid() > 0, 'el programa arrancó');
    runtime.forget(workspace);
    expect((await call).body).toMatchObject({ code: 'cancelled', dispatched: true, retryable: false });
    await until(() => !isAlive(pid()), 'el programa terminó');
    expect((await start()).body.code).toBe('contract_not_found');
  }, SLOW);
});
