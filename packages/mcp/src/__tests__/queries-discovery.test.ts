import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';

import { toolText } from './helpers/tool-result.js';

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = resolve(here, '../../dist/server.js');
type Json = Record<string, any>;

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

/** Los dos procesos de verdad: el orquestador pregunta y el explorador explora. */
async function setup(env: Record<string, string>) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'qap-consultas-dos-')));
  const [workspace, host] = [join(base, 'carpeta'), join(base, 'host')];
  mkdirSync(workspace);
  mkdirSync(join(host, 'synthetic-keychain'), { recursive: true });
  const folders = { QAP_MCP_HOST_DATA_DIR: host, QAP_MCP_APP_SERVICE_DIR: join(host, 'application'), QAP_MCP_WORKSPACE_HOST_DIR: join(host, 'workspaces') };
  execFileSync(process.execPath, [resolve(dirname(serverPath), 'assets/scripts/qap-authorize-workspace.mjs'), workspace], { env: { ...process.env, ...folders }, windowsHide: true });
  const hits: string[] = [];
  const web = createServer((request, response) => {
    if (request.url === '/app.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' }).end(`if (location.pathname === '/contratos') (async () => {
        const send = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => undefined);
        const answer = await send('/contratos/lista', { page: 1, estado: 'activo' });
        if (answer && answer.ok) document.querySelector('h1').textContent = (await answer.json()).titulo;
        await send('/contratos/borrar', { id: 1 });
      })();`);
      return;
    }
    if (request.method !== 'GET') {
      hits.push(`${request.method} ${request.url}`);
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"titulo":"Tres contratos"}');
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<h1>${request.url === '/' ? 'Inicio' : 'Sin datos'}</h1><nav><a href="/contratos">Contratos</a><a href="/clientes">Clientes</a></nav><script src="/app.js"></script>`);
  });
  await new Promise<void>(done => web.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(web.address() as { port: number }).port}/`;
  const clients: Client[] = [];
  const connect = async (role: string) => {
    const client = new Client({ name: 'consultas', version: '1' }, { capabilities: { elicitation: { form: {} } } });
    client.setRequestHandler(ElicitRequestSchema, ({ params }) => {
      const names = Object.keys((params as { requestedSchema: { properties: Json } }).requestedSchema.properties);
      return { action: 'accept', content: Object.fromEntries(names.map(name => [name, true])) };
    });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [serverPath], cwd: workspace, stderr: 'ignore',
      env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test', NODE_NO_WARNINGS: '1', QAP_DISABLE_INTERACTIVE_AUTH: '1', QAP_USE_CLIENT_ELICITATION: '1', QAP_MCP_ENABLE_KEYCHAIN: '1', QAP_ROLE: role, ...folders, ...env,
        NODE_OPTIONS: `--import=${pathToFileURL(join(here, 'fixtures/test-keychain.mjs')).href}`,
        ...(process.env.PLAYWRIGHT_BROWSERS_PATH ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH } : {}) } }));
    clients.push(client);
    return async (name: string, args: Json = {}): Promise<Json> =>
      JSON.parse(toolText(await client.callTool({ name, arguments: { targetPath: workspace, ...args } }, undefined, { timeout: 120_000 }))) as Json;
  };
  cleanup = async () => {
    for (const client of clients) await client.close();
    web.closeAllConnections();
    await new Promise<void>(done => web.close(() => done()));
    rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  };
  const [lead, explorer] = [await connect('orquestador'), await connect('explorador')];
  const start = await lead('qap_start', { base_url: url });
  expect(start.project_id, JSON.stringify(start).slice(0, 800)).toBeTruthy();
  await explorer('qap_project', { action: 'select', project_id: start.project_id });
  const docs = () => readdirSync(join(workspace, '.qa'), { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => readFileSync(join(item.parentPath, item.name), 'latin1')).join('\n');
  return { lead, hits, docs, visit: () => explorer('qap_discover', { name: 'inventario-provisional', path: url, visit: [{ path: '/contratos', reason: 'La persona pidió ver contratos' }] }) };
}

describe('volver a abrir una sección para leer sus consultas', () => {
  it('la reabre solo cuando la persona aceptó una consulta, y entonces la pantalla trae sus datos', async () => {
    const rig = await setup({ QAP_CONSULTAS_LOCAL: '1' });
    const first = await rig.visit();
    expect(first.seleccion, JSON.stringify(first).slice(0, 1500)).toMatchObject([{ estado: 'elegida' }]);
    expect(first.consultas_que_viajan_como_envio).toMatchObject({ propuestas: 1, sin_ofrecer: 1 });
    expect(rig.hits).toEqual([]);
    // Sin nada aceptado, lo ya visto no se abre otra vez.
    expect((await rig.visit()).seleccion).toMatchObject([{ estado: 'ya_revisada' }]);
    expect(rig.docs()).not.toContain('Tres contratos');

    const allowed = await rig.lead('qap_permisos', { accion: 'permitir_consultas' });
    expect(allowed, JSON.stringify([allowed, await rig.lead('qap_permisos', { accion: 'consultar' })]).slice(0, 1500)).toMatchObject({ status: 'ok', aceptadas: 1 });
    const again = await rig.visit();
    expect(again.seleccion, JSON.stringify(again).slice(0, 1500)).toMatchObject([{ estado: 'elegida' }]);
    expect(rig.hits).toEqual(['POST /contratos/lista']);

    expect(await rig.lead('qap_permisos', { accion: 'retirar_consultas' })).toMatchObject({ status: 'ok' });
    expect((await rig.visit()).seleccion).toMatchObject([{ estado: 'ya_revisada' }]);
    expect(rig.hits).toHaveLength(1);
  }, 300_000);

  it('apagado, ni propone ni reabre', async () => {
    const rig = await setup({});
    expect((await rig.visit()).consultas_que_viajan_como_envio).toBeUndefined();
    expect(await rig.lead('qap_permisos', { accion: 'permitir_consultas' })).toMatchObject({ code: 'queries_not_available' });
    expect((await rig.visit()).seleccion).toMatchObject([{ estado: 'ya_revisada' }]);
    expect(rig.hits).toEqual([]);
  }, 300_000);
});
