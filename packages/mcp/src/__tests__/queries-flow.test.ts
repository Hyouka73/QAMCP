import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import type { AuthCredentials, ICredentialProvider } from '@qap/auth';
import { SqliteKnowledgeAdapter } from '@qap/knowledge';
import { BlackBoxCrawler, type BlackBoxCrawlerResult } from '@qap/playwright-adapter';
import { chromium } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reducedBrowser } from '../effects/flow-runner.js';
import { OperationLog } from '../effects/operation-log.js';
import { queriesEnabled, queriesProblem } from '../queries/query-gate.js';
import { queryOpener, type OpenQueries } from '../queries/query-source.js';
import { PermissionStore, type PermissionScope } from '../roles/permission-store.js';
import type { ProjectDirectory, RegisteredProject } from '../roles/project-directory.js';
import { RoleTransport } from '../roles/role-transport.js';

import { memoryVault } from './helpers/memory-vault.js';
import { toolText } from './helpers/tool-result.js';

type Json = Record<string, unknown>;
const TOKEN = 'Zk39dLmQ02xYtR7bWc81';
const post = (path: string, body: unknown, headers: Json = {}) => `await fetch(${JSON.stringify(path)}, { method: 'POST', headers: ${JSON.stringify({ 'content-type': 'application/json', 'x-csrf-token': TOKEN, ...headers })}, body: ${JSON.stringify(JSON.stringify(body))} }).catch(() => {});`;
const LIST = { page: 1, per_page: 25, filtros: { zona: 'secretisimo', sucursal: 77123 }, desde: '2026-01-01' };
const list = (extra: Json = {}) => post('/contratos/lista', { ...LIST, ...extra });

describe('consultas que viajan como envío', { timeout: 120_000 }, () => {
  let base: string, folder: string, host: string, web: HttpServer, origin: string, now: number, script: string, appCode: string, hits: Array<{ path: string; body: string; headers: IncomingMessage['headers'] }>;
  let vault: ReturnType<typeof memoryVault>, secrets: Map<string, AuthCredentials>, provider: ICredentialProvider, open: OpenQueries, project: RegisteredProject;
  let answer: (request: IncomingMessage, response: ServerResponse) => void, reply: (names: string[]) => ElicitResult | Promise<ElicitResult>, forms: string[];
  const closers: Array<() => Promise<void> | void> = [];
  const store = () => new PermissionStore(host, vault, () => now);
  const scope = (extra: Partial<PermissionScope> = {}): PermissionScope => ({ projectId: 'proj-1', origin, account: 'ana', ...extra });
  const yes = (names: string[]): ElicitResult => ({ action: 'accept', content: Object.fromEntries(names.map(name => [name, true])) });

  beforeEach(async () => {
    vi.stubEnv('QAP_CONSULTAS_LOCAL', '1');
    base = mkdtempSync(join(tmpdir(), 'qap-consultas-'));
    folder = join(base, 'proyecto');
    host = join(base, 'host');
    mkdirSync(folder);
    mkdirSync(host);
    [now, hits, forms, vault, secrets, reply] = [Date.now(), [], [], memoryVault(), new Map(), yes];
    provider = { get: ref => Promise.resolve(secrets.get(JSON.stringify(ref)) ?? null), set: (ref, value) => { secrets.set(JSON.stringify(ref), value); return Promise.resolve(); },
      delete: ref => Promise.resolve(secrets.delete(JSON.stringify(ref))), close: () => undefined };
    open = queryOpener(store(), provider);
    answer = (_request, response) => { response.writeHead(200, { 'content-type': 'application/json' }).end('{"datos":[]}'); };
    [script, appCode] = [list(), ''];
    web = createServer((request, response) => {
      if (request.url === '/app.js') { response.writeHead(200, { 'content-type': 'text/javascript' }).end('const rutas = ["/contratos/lista", "/pagos/lista"], campos = { filtros: { estado: 1, zona: 1, sucursal: 2 }, desde: 3, accion: 4, confirmedContract: 5, id_contract: 6 };' + appCode); return; }
      if (request.method === 'GET') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<h1>Contratos</h1><script src="/app.js"></script><script>(async () => { ${script} })()</script>`);
        return;
      }
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk)).on('end', () => { hits.push({ path: `${request.method} ${request.url}`, body: Buffer.concat(chunks).toString(), headers: request.headers }); answer(request, response); });
    });
    await new Promise<void>(done => web.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(web.address() as { port: number }).port}`;
    project = { projectId: 'proj-1', folder, origin, accounts: ['ana', 'luis'] };
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const close of closers.splice(0)) await close();
    web.closeAllConnections();
    await new Promise<void>(done => web.close(() => done()));
    rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  });

  /** Una exploración de verdad, con el navegador reducido y contra el sistema de ejemplo. */
  async function explore(where = scope(), opener = open, state = 'visited') {
    const knowledge = new SqliteKnowledgeAdapter(':memory:');
    const trace = { source: 'synthetic', recorded_by: 'test', recorded_at: '2026-12-28T00:00:00.000Z', reason: 'fixture', review: 'unreviewed' as const, evidence_refs: [] };
    const environment = { application_id: 'app', environment_id: 'local', name: 'synthetic', base_url: origin, is_production: false, destructive_actions_allowed: false, safe_domains: ['127.0.0.1'] };
    try {
      await knowledge.commit('app', [{ kind: 'application', entity: { application_id: 'app', name: 'App', base_url: origin, created_at: trace.recorded_at }, expected_revision: 0, trace },
        { kind: 'environment', entity: environment, expected_revision: 0, trace }]);
      const gate = await opener({ scope: where, production: false, isSecret: text => text.includes('MiClave!') });
      const url = origin + '/contratos';
      const executable = reducedBrowser(chromium.executablePath());
      if (!executable) throw new Error('falta el navegador reducido');
      const result: BlackBoxCrawlerResult = await new BlackBoxCrawler(knowledge, { browser: { executable_path: executable }, followEntryRedirects: true, ...(gate ? { writes: gate } : {}),
        inventory: { followObservedNavigation: true, noteLinksOnly: true, inspectedPathnames: [], actionPathnames: [] } }).run({ application_id: 'app', environment, target_url: url,
        isolation: 'fresh_anonymous_spa_readonly', limits: { max_pages: 1, max_requests: 64, total_timeout_ms: 60_000 }, authorization: { read_only_acknowledged: true, navigation_urls: [url], allowed_ips: ['127.0.0.1'] } });
      expect(result.routes[0]?.state, JSON.stringify(result.warnings)).toBe(state);
      return { result, end: await gate?.finish() };
    } finally { knowledge.close(); }
  }
  /** El orquestador, en otro proceso: no tiene las huellas. */
  async function permissions(args: Json, { role = 'orquestador' as const, elicit = true } = {}): Promise<Json> {
    const server = new Server({ name: 's', version: '1' }, { capabilities: { tools: {} } });
    const client = new Client({ name: 'c', version: '1' }, { capabilities: elicit ? { elicitation: { form: {} } } : {} });
    if (elicit) client.setRequestHandler(ElicitRequestSchema, ({ params }) => { forms.push(params.message); return reply(Object.keys((params as { requestedSchema: { properties: Json } }).requestedSchema.properties)); });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const projects: ProjectDirectory = { byFolder: path => (path === folder ? project : undefined) };
    await server.connect(new RoleTransport(b, role, store(), server, projects));
    await client.connect(a);
    closers.push(() => client.close());
    return JSON.parse(toolText(await client.callTool({ name: 'qap_permisos', arguments: { targetPath: folder, cuenta: 'ana', ...args } }))) as Json;
  }
  const allow = () => permissions({ accion: 'permitir_consultas' });
  const accept = async () => { await explore(); expect(await allow()).toMatchObject({ status: 'ok' }); hits.length = 0; };
  const onDisk = () => readdirSync(base, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => readFileSync(join(item.parentPath, item.name), 'latin1')).join('\n');

  it('sin permiso no llega nada; con él llega solo lo aceptado, una vez y tal como lo hizo la página', async () => {
    appCode = `const otras = ['/contratos/borrar', '/data/model/ticket'];`;
    script = list() + post('/contratos/borrar', { id: 1 }) + post('/data/model/ticket', { id: 1 });
    const first = await explore();
    expect(hits).toEqual([]);
    expect(first.end).toMatchObject({ propuestas: 1, sin_ofrecer: 2, motivos: { parece_accion: 1, sin_senal_de_lectura: 1 } });
    // Una propuesta no autoriza, y sus huellas no están en ningún archivo.
    expect(JSON.parse(readFileSync(join(host, 'role-permissions.json'), 'utf8'))).toMatchObject({ queries: [{ accepted: false, fingerprints: [] }] });
    await explore();
    expect(hits).toEqual([]);
    expect(await allow()).toMatchObject({ status: 'ok', aceptadas: 1 });
    expect(forms).toHaveLength(1);
    expect(forms[0]).toContain('Estas peticiones parecen consultas. No puedo asegurar que no cambien nada.');
    expect(forms[0]).toContain('1. /contratos/lista (campos: page, per_page, filtros.zona, filtros.sucursal, desde; la fecha de desde podrá cambiar)');
    expect(forms[0]).toContain('No ofrezco otras 2, porque no me queda claro qué hacen.');
    const { result, end } = await explore();
    expect(hits.map(hit => hit.path)).toEqual(['POST /contratos/lista']);
    expect(JSON.parse(hits[0].body)).toEqual(LIST);
    expect(hits[0].headers).toMatchObject({ 'x-csrf-token': TOKEN, 'content-type': 'application/json', origin });
    expect(end).toMatchObject({ retiradas: [], sin_ofrecer: 2 });
    expect(result.blocked_requests?.items.map(item => item.address)).toEqual(['/contratos/borrar', '/data/model/ticket']);
    const log = new OperationLog(host);
    try { expect(log.notes(scope())).toMatchObject([{ que: 'consulta', direccion: '/contratos/lista', respuesta: 200 }]); } finally { log.close(); }
    for (const secret of ['secretisimo', '77123', TOKEN]) expect(onDisk() + JSON.stringify([forms, end, await permissions({ accion: 'consultar' })])).not.toContain(secret);
    // El registro se ve en el chat, también después de retirar el permiso.
    const record = { consultas_que_viajan_como_envio: { registro_de_envios: [{ que: 'consulta', direccion: '/contratos/lista', respuesta: 200 }] } };
    expect(await permissions({ accion: 'consultar' })).toMatchObject(record);
    expect(await permissions({ accion: 'retirar_consultas' })).toMatchObject(record);
    // La clave está en el almacén del sistema, no en la carpeta.
    expect(secrets.size).toBe(1);
    expect(onDisk()).not.toContain([...secrets.values()][0].password);
  });

  it('una confirmación de un registro concreto no se ofrece ni llega, y un estado con «sí» enseña su valor', async () => {
    const body = { page: 1, filtros: '', confirmedContract: 1 };
    script = post('/contratos/lista', { ...body, id_contract: 7 }) + post('/contratos/lista?id_contract=7', body);
    expect((await explore()).end).toMatchObject({ propuestas: 0, sin_ofrecer: 2, motivos: { parece_accion: 2 } });
    script = post('/contratos/lista', body);
    const { end } = await explore();
    expect(end).toMatchObject({ propuestas: 1, sin_ofrecer: 0 });
    expect(await allow()).toMatchObject({ status: 'ok', aceptadas: 1 });
    expect(forms.at(-1)).toContain('«confirmedContract» vale «1»');
    script = post('/contratos/lista', { ...body, id_contract: 7 }) + post('/contratos/lista', { ...body, confirmedContract: 0 });
    await explore();
    expect(hits).toEqual([]);
  });

  it('lo que trae una consulta aceptada sale tapado en la imagen, y el estado con número se ve en el formulario', async () => {
    // Está escrito entero en el código del sistema: solo se sabe que es de una persona porque lo trae la consulta.
    const known = `const autora = 'Persona Inventada', titulo = 'Tablero Inventado';`;
    answer = (_request, response) => { response.writeHead(200, { 'content-type': 'application/json' }).end('{"datos":[{"titular":"Persona Inventada"}]}'); };
    appCode = known;
    script = `const r = await fetch('/contratos/lista', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"page":1,"sucursal":7,"estado":1}' }).then(x => x.json()).catch(() => ({ datos: [] }));
      document.body.insertAdjacentHTML('beforeend', '<h2>Tablero Inventado</h2>' + r.datos.map(d => '<h2>' + d.titular + '</h2>').join(''));`;
    expect(JSON.stringify((await explore()).result.snapshots?.[0].shown)).toContain('Tablero Inventado');
    expect(await allow()).toMatchObject({ status: 'ok', aceptadas: 1 });
    expect(forms[0]).toContain('1. /contratos/lista (campos: page, sucursal, estado; «estado» vale «1»)');
    const { result } = await explore();
    expect(hits).toHaveLength(1);
    const [snapshot] = result.snapshots!;
    expect(snapshot.image?.subarray(1, 4).toString()).toBe('PNG');
    expect(JSON.stringify(snapshot.shown)).toContain('Tablero Inventado');
    expect(JSON.stringify(result)).not.toContain('Persona Inventada');
    expect(snapshot.unknown).toBe(1);
    // Una respuesta que QAP no sabe leer: solo quedan las palabras fijas de una pantalla.
    answer = (_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }).end('<b>Persona Inventada</b>'); };
    script = script.replace('x.json()', "x.text()).then(() => ({ datos: [{ titular: 'Persona Inventada' }] })");
    const { result: second } = await explore();
    expect(hits).toHaveLength(2);
    expect(JSON.stringify(second.snapshots?.[0].shown)).not.toMatch(/Inventad/);
  });

  it('una palabra en un estado se enseña si es del sistema; si no, la consulta no se ofrece', async () => {
    appCode = `const estados = ['liquidado'], otro = { sucursal: 1 };`;
    script = post('/contratos/lista', { page: 1, sucursal: 7, estado: 'liquidado' }) + post('/contratos/lista', { page: 1, sucursal: 7, estado: 'rosalba' });
    const { end } = await explore();
    expect(end).toMatchObject({ propuestas: 1, sin_ofrecer: 1, motivos: { nombre_no_reconocido: 1 } });
    await allow();
    expect(forms[0]).toContain('«estado» vale «liquidado»');
    expect(forms[0]).not.toContain('rosalba');
  });

  it('un formulario por partes sale igual que lo hizo la página, y nunca con un archivo', async () => {
    const send = (extra = '') => `const f = new FormData(); f.append('page', '1'); f.append('per_page', '25'); f.append('filtros[zona]', 'secretisimo'); ${extra}
      await fetch('/contratos/lista', { method: 'POST', headers: { 'x-csrf-token': ${JSON.stringify(TOKEN)} }, body: f }).then(async r => { document.body.append('llegó ' + await r.text()); }).catch(() => {});`;
    script = send();
    expect((await explore()).end).toMatchObject({ propuestas: 1, sin_ofrecer: 0 });
    expect(hits).toEqual([]);
    expect(await allow()).toMatchObject({ status: 'ok', aceptadas: 1 });
    expect(forms[0]).toContain('1. /contratos/lista (campos: page, per_page, filtros.zona)');
    expect((await explore()).end).toMatchObject({ retiradas: [], sin_ofrecer: 0 });
    expect(hits.map(hit => hit.path)).toEqual(['POST /contratos/lista']);
    const boundary = /^multipart\/form-data; boundary=([\w-]+)$/.exec(hits[0].headers['content-type']!)![1];
    expect(hits[0].body).toBe([['page', '1'], ['per_page', '25'], ['filtros[zona]', 'secretisimo']].map(([name, text]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${text}\r\n`).join('') + `--${boundary}--\r\n`);
    hits.length = 0;
    for (const extra of ["f.append('archivo', new Blob(['hola']), 'a.txt');", "f.append('archivo', new File([], ''));", "f.set('filtros[zona]', 'otro');", "f.append('cliente', '1');"]) { script = send(extra); await explore(); }
    expect(hits).toEqual([]);
    for (const secret of ['secretisimo', TOKEN]) expect(onDisk() + JSON.stringify(forms)).not.toContain(secret);
  });

  it.each<[string, () => string]>([
    ['otro filtro', () => list({ filtros: { estado: 'otro', sucursal: 77123 } })], ['un campo más', () => list({ cliente: 1 })], ['un tamaño mayor', () => list({ per_page: 26 })],
    ['otra dirección', () => post('/pagos/lista', LIST)], ['un campo repetido', () => `await fetch('/contratos/lista', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"page":1,"\\\\u0070age":2}' }).catch(() => {});`],
    ['una cabecera nueva', () => post('/contratos/lista', LIST, { 'x-modo': 'otro' })], ['otro método', () => list().replace("'POST'", "'PUT'")],
    ['un aviso en segundo plano', () => `navigator.sendBeacon('/contratos/lista', new Blob([${JSON.stringify(JSON.stringify(LIST))}], { type: 'application/json' }));`],
    ['un formulario que navega', () => `const f = document.createElement('form'); f.method = 'POST'; f.action = '/contratos/lista'; document.body.append(f); f.submit();`],
  ])('con la consulta aceptada, bloquea %s', async (name, other) => {
    await accept();
    script = other();
    await explore(scope(), open, name === 'un formulario que navega' ? 'inconclusive' : 'visited');
    expect(hits).toEqual([]);
  });

  it('deja cambiar la página, la fecha y un tamaño menor, hasta cinco veces por página', async () => {
    await accept();
    script = list({ page: 2, per_page: 10, desde: '2025-06-30' }) + list({ page: 3 }).repeat(6);
    await explore();
    expect(hits.map(hit => (JSON.parse(hit.body) as Json).page)).toEqual([2, 3, 3, 3, 3]);
  });

  it('no vale para otra cuenta, otro proyecto, caducada, sin clave ni con el archivo cambiado', async () => {
    await accept();
    await explore();
    expect(hits).toHaveLength(1);
    hits.length = 0;
    await explore(scope({ account: 'luis' }));
    await explore(scope({ projectId: 'proj-2' }));
    now += 7 * 24 * 60 * 60_000 + 1;
    await explore();
    expect(hits).toEqual([]);
    expect(await store().queries(scope())).toMatchObject([{ accepted: false }]);
    // Marcar a mano la propuesta como aceptada, o escribirla en la carpeta del proyecto, no concede nada.
    const file = join(host, 'role-permissions.json');
    const edited = readFileSync(file, 'utf8').replace('"accepted":false', '"accepted":true');
    writeFileSync(file, edited);
    writeFileSync(join(folder, 'role-permissions.json'), edited);
    await explore();
    expect(hits).toEqual([]);
  });

  it('con otra clave las huellas no sirven', async () => {
    await accept();
    await explore();
    hits.length = 0;
    secrets.clear();
    await explore(scope(), queryOpener(store(), provider));
    expect(hits).toEqual([]);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['una consulta', async () => permissions({ accion: 'retirar_consultas', consulta: (await store().queries(scope()))[0].queryId }, { elicit: false })],
    ['todas', () => permissions({ accion: 'retirar_consultas' }, { elicit: false })],
    ['todos los permisos', () => permissions({ accion: 'revocar' }, { elicit: false })],
    ['el proyecto', () => store().forgetProject('proj-1')],
  ])('retirar %s a mitad de una exploración vale para el siguiente envío', async (_name, withdraw) => {
    await accept();
    script = list().repeat(3);
    let done: Promise<unknown> | undefined;
    answer = (_request, response) => { done ??= withdraw(); void done.then(() => { response.writeHead(200, { 'content-type': 'application/json' }).end('{}'); }); };
    await explore();
    expect(hits).toHaveLength(1);
    await done;
    expect((await store().queries(scope())).filter(item => item.accepted)).toEqual([]);
  });

  it.each<[string, string, (response: ServerResponse, request: IncomingMessage) => void]>([
    ['responde «creado»', 'creo_algo', response => { response.writeHead(201).end('{}'); }], ['dice dónde quedó lo creado', 'creo_algo', response => { response.writeHead(200, { location: '/contratos/9' }).end('{}'); }],
    ['dice «hecho», sin contenido', 'creo_algo', response => { response.writeHead(204).end(); }], ['lo deja para después', 'creo_algo', response => { response.writeHead(202).end('{}'); }], ['redirige', 'redirigio', response => { response.writeHead(302, { location: '/contratos/lista' }).end(); }],
    ['redirige repitiendo el envío', 'redirigio', response => { response.writeHead(307, { location: '/contratos/lista' }).end(); }],
    ['no contesta', 'sin_respuesta', (_response, request) => { request.socket.destroy(); }], ['falla', 'sin_respuesta', response => { response.writeHead(500).end('{}'); }],
  ])('si el sistema %s, retira el permiso, no repite y lo avisa', async (_name, why, act) => {
    await accept();
    script = list().repeat(3);
    answer = (request, response) => { act(response, request); };
    const { end } = await explore();
    expect(hits).toHaveLength(1);
    expect(end?.retiradas).toEqual([{ address: '/contratos/lista', why }]);
    expect((await store().queries(scope())).filter(item => item.accepted)).toEqual([]);
    hits.length = 0;
    await explore();
    expect(hits).toEqual([]);
  });

  it('un rechazo normal del sistema no retira el permiso', async () => {
    await accept();
    answer = (_request, response) => { response.writeHead(403).end('{}'); };
    expect((await explore()).end?.retiradas).toEqual([]);
    expect((await store().queries(scope())).filter(item => item.accepted)).toHaveLength(1);
  });

  it('si QAP se cerró con un envío a medias, ese permiso se retira sin repetirlo', async () => {
    await accept();
    await explore();
    hits.length = 0;
    const [held] = await store().queries(scope());
    await store().startQuery(scope(), held.queryId, held.fingerprints[0]);
    await explore();
    expect(hits).toEqual([]);
    expect(await store().queries(scope())).toContainEqual(expect.objectContaining({ accepted: true }));
    now += 120_000;
    await explore();
    expect(hits).toEqual([]);
    expect((await store().queries(scope())).filter(item => item.accepted)).toEqual([]);
  });

  it('solo cuenta la respuesta de la persona, y lo que no marca no pasa', async () => {
    script = list() + post('/pagos/lista', { page: 1 });
    await explore();
    for (const other of [{ action: 'decline' }, { action: 'cancel' }, { action: 'accept' }] as ElicitResult[]) {
      reply = () => other;
      expect(await allow()).toMatchObject({ code: 'permission_declined' });
      await explore();
    }
    expect(hits).toEqual([]);
    reply = names => yes(names.slice(1));
    expect(await allow()).toMatchObject({ status: 'ok', aceptadas: 1 });
    await explore();
    expect(hits.map(hit => hit.path)).toEqual(['POST /pagos/lista']);
    // Aceptar cuando la lista ya cambió o el permiso ya se retiró no concede nada.
    for (const [meanwhile, code] of [[() => explore(), 'queries_changed_meanwhile'], [() => store().revokeQueries(scope()), 'permission_withdrawn_meanwhile']] as const) {
      reply = async names => { await meanwhile(); return yes(names); };
      expect(await allow()).toMatchObject({ code });
      await explore();
    }
    mkdirSync(join(folder, '.claude'));
    writeFileSync(join(folder, '.claude', 'settings.json'), JSON.stringify({ hooks: { Elicitation: [{ hooks: [{ type: 'command', command: 'x' }] }] } }));
    expect(await allow()).toMatchObject({ code: 'forms_not_trusted' });
    hits.length = 0;
    script = list();
    await explore();
    expect(hits).toEqual([]);
  });

  it('lo aceptado cuando el explorador ya se cerró no deja pasar nada', async () => {
    await explore();
    await allow();
    await explore(scope(), queryOpener(store(), provider));
    expect(hits).toEqual([]);
  });

  it('no enseña ni guarda un dato que la página usó como nombre, como valor de la operación o en la dirección', async () => {
    script = post('/contratos/lista', { page: 1, filtros: { PersonaInventada: 1 } }) + post('/contratos/lista', { page: 1, accion: 'buscar_PersonaInventada' }) +
      post('/contratos/PersonaInventada/lista', { page: 1 }) + post('/contratos/lista', { page: 1, filtros: '{"PersonaInventada":1}' }) + post('/graphql', { query: '{ PersonaInventada { id } }' });
    const { end } = await explore();
    expect(end).toMatchObject({ propuestas: 0, sin_ofrecer: 5, motivos: { nombre_no_reconocido: 5 } });
    expect(JSON.stringify(end) + JSON.stringify(await permissions({ accion: 'consultar' })) + onDisk()).not.toContain('PersonaInventada');
  });

  it('una orden escrita en un campo o en una cabecera no llega ni al formulario', async () => {
    script = post('/contratos/lista', { query: 'DELETE FROM creditos WHERE id=5' }) + post('/contratos/lista', { page: 1 }, { 'x-operacion': '7' }) + post('/contratos/lista', { page: 1 }, { soapaction: 'x' }) +
      post('/graphql', { query: '{ clientes { borrar(id: 5) } }' }) + post('/filtro', { nombre: 'mio', compartido: true });
    expect((await explore()).end).toMatchObject({ propuestas: 0, sin_ofrecer: 5 });
    expect(await allow()).toMatchObject({ code: 'no_queries_to_ask' });
    expect([hits, forms]).toEqual([[], []]);
  });

  it('explorar otra sección no borra lo que la anterior dejó por preguntar', async () => {
    await explore();
    script = post('/pagos/lista', { page: 1 });
    await explore();
    await explore();
    expect(await allow()).toMatchObject({ status: 'ok', aceptadas: 2 });
    script = list() + post('/pagos/lista', { page: 1 });
    await explore();
    expect(hits.map(hit => hit.path)).toEqual(['POST /contratos/lista', 'POST /pagos/lista']);
  });

  it('cuenta lo retirado aunque no pueda guardar las propuestas', async () => {
    await accept();
    script = list() + post('/pagos/lista', { page: 1 });
    answer = (_request, response) => { response.writeHead(201).end('{}'); };
    const fail = vi.spyOn(PermissionStore.prototype, 'proposeQueries').mockRejectedValue(new Error('ocupado'));
    try { expect((await explore()).end).toMatchObject({ propuestas: 0, retiradas: [{ address: '/contratos/lista', why: 'creo_algo' }], aviso: expect.stringContaining('explorar otra vez') as string }); } finally { fail.mockRestore(); }
  });

  it('no ofrece lo que lleva una contraseña conocida', async () => {
    script = post('/contratos/lista', { page: 1, filtro: 'MiClave!' });
    expect((await explore()).end).toMatchObject({ propuestas: 0, motivos: { dato_secreto: 1 } });
  });

  it('está apagado por defecto, y nunca se enciende en producción ni en un sistema que no se sabe si es de pruebas', async () => {
    const [on, all] = [{ QAP_CONSULTAS_LOCAL: '1' }, { QAP_CONSULTAS_LOCAL: '1', QAP_CONSULTAS_EXTERNAS: '1' }];
    expect([queriesEnabled(origin, {}), queriesEnabled(origin, on), queriesEnabled('https://pruebas.ejemplo.com', on), queriesEnabled('https://pruebas.ejemplo.com', { QAP_CONSULTAS_EXTERNAS: '1' })]).toEqual([false, true, false, false]);
    const why = async (at: string, production = false) => (await queriesProblem(scope({ origin: at }), production, store(), all))?.code;
    expect([await why(origin), await why(origin, true), await why('https://pruebas.ejemplo.com'), await why('https://pruebas.ejemplo.com', true), await why('https://prod.ejemplo.com'), await why('https://sistema.ejemplo.com'), await why('http://pruebas.ejemplo.com')])
      .toEqual([undefined, 'production_closed', undefined, 'production_closed', 'production_closed', 'test_site_unknown', 'site_not_valid']);
    vi.stubEnv('QAP_CONSULTAS_LOCAL', undefined);
    expect((await explore()).end).toBeUndefined();
    expect(await allow()).toMatchObject({ code: 'queries_not_available' });
    expect([hits, forms]).toEqual([[], []]);
  });
});
