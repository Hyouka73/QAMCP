import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';

const serverPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../dist/server.js');
type Answer = Record<string, any>;

const PAGES: Record<string, string> = {
  '/': `<h1>Inicio</h1><nav><a href="/creditos">Créditos</a><a href="/clientes">Clientes</a><a href="/reversa">Reversa pago</a>
    <a href="/pagos/enviar">Enviar pagos</a><a href="/viejo">Reportes</a><div style="display:none"><a href="/catalogos">Catálogos</a></div></nav>
    <main><a href="/novedades">Novedades</a><a href='/clientes/17'>Persona Inventada</a></main>`,
  '/creditos': '<h1>Créditos</h1><nav><a href="/creditos/simulador">Simulador</a></nav><button>Nuevo</button>',
  '/creditos/simulador': '<h1>Simulador</h1>',
  '/clientes': '<h1>Clientes</h1>',
  '/catalogos': '<h1>Catálogos</h1>',
};

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

async function setup() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'qap-dos-pasos-')));
  const workspace = join(base, 'carpeta-nueva');
  const host = join(base, 'host');
  mkdirSync(workspace);
  execFileSync(process.execPath, [resolve(dirname(serverPath), 'assets/scripts/qap-authorize-workspace.mjs'), workspace],
    { env: { ...process.env, QAP_MCP_APP_SERVICE_DIR: join(host, 'application'), QAP_MCP_WORKSPACE_HOST_DIR: join(host, 'workspaces') }, windowsHide: true });
  const hits: string[] = [];
  const site = createServer((request, response) => {
    const url = request.url ?? '';
    if (url !== '/favicon.ico') hits.push(url);
    if (url === '/viejo') { response.writeHead(302, { location: '/reportes' }).end(); return; }
    const page = PAGES[url];
    response.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(page ?? 'no');
  });
  await new Promise<void>(done => site.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(site.address() as { port: number }).port}/`;
  let client: Client | undefined;
  const connect = async () => {
    await client?.close();
    client = new Client({ name: 'two-step-test', version: '1' }, { capabilities: { elicitation: { form: {} } } });
    client.setRequestHandler(ElicitRequestSchema, () => ({ action: 'accept', content: { authorize: true } }));
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [serverPath], cwd: workspace, stderr: 'ignore',
      env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test', QAP_DISABLE_INTERACTIVE_AUTH: '1', QAP_MCP_HOST_DATA_DIR: host,
        QAP_MCP_APP_SERVICE_DIR: join(host, 'application'), QAP_MCP_WORKSPACE_HOST_DIR: join(host, 'workspaces'),
        ...(process.env.PLAYWRIGHT_BROWSERS_PATH ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH } : {}) } }));
  };
  const call = async (name: string, args: Answer = {}): Promise<Answer> => {
    const result = await client!.callTool({ name, arguments: { targetPath: workspace, ...args } }, undefined, { timeout: 120_000 });
    return JSON.parse((result.content as Array<{ text: string }>)[0].text) as Answer;
  };
  await connect();
  cleanup = async () => {
    await client?.close();
    await new Promise<void>(done => { site.close(() => done()); site.closeAllConnections(); });
    rmSync(base, { recursive: true, force: true });
  };
  return { workspace, url, hits, connect, call,
    visit: (visit: Array<{ path: string; reason: string }>) => call('qap_discover', { name: 'inventario-provisional', path: url, visit }) };
}

describe('exploración en dos pasos', () => {
  it('lee solo la entrada, anota los enlaces y abre solo las secciones elegidas', async () => {
    const rig = await setup();
    const start = await rig.call('qap_start', { base_url: rig.url });
    expect(new Set(rig.hits)).toEqual(new Set(['/']));
    const { enlaces_anotados: noted, enlaces_descartados: excluded, ...coverage } = start.onboarding_inventory as Answer;
    expect(coverage).toMatchObject({ choice_pending: true, can_scope: false, inspected_routes: 1 });
    expect(noted).toEqual(expect.arrayContaining([
      { nombre: 'Créditos', direccion: '/creditos', lugar: 'menu' }, { nombre: 'Catálogos', direccion: '/catalogos', lugar: 'menu_plegado' },
      { nombre: 'Novedades', direccion: '/novedades', lugar: 'contenido' }]));
    // An address that opens one record is not published, nor the name of the person in it.
    expect(JSON.stringify(noted)).not.toContain('/clientes/17');
    expect(excluded).toEqual([expect.objectContaining({ direccion: '/pagos/enviar', motivo: 'ACTION_LINK_NOT_VISITED' })]);
    expect(JSON.stringify(start)).not.toContain('Persona Inventada');
    expect(start.siguiente_accion, JSON.stringify(start.siguiente_accion)).toMatchObject({ tool: 'qap_discover', tipo: 'trabajo' });
    expect(start.siguiente_accion).not.toHaveProperty('pregunta');

    // Another conversation keeps the list and opens nothing on its own.
    rig.hits.length = 0;
    await rig.connect();
    expect((await rig.call('qap_start')).onboarding_inventory).toMatchObject({ choice_pending: true, enlaces_anotados: noted });
    expect(rig.hits).toEqual([]);

    // The filter stays as a second barrier, and what was never noted cannot be opened.
    expect(await rig.visit([{ path: '/pagos/enviar', reason: 'probar pagos' }, { path: '/secreta', reason: 'probar otra' }])).toMatchObject({
      code: 'sections_not_available', seleccion: [{ path: '/pagos/enviar', estado: 'descartada' }, { path: '/secreta', estado: 'no_anotada' }] });
    expect(rig.hits).toEqual([]);

    const chosen = await rig.visit([{ path: '/creditos', reason: 'La persona pidió probar créditos' }, { path: '/viejo', reason: 'Reportes de créditos' },
      { path: '/pagos/enviar', reason: 'probar pagos' }]);
    expect(rig.hits.sort()).toEqual(['/creditos', '/viejo']);
    expect(chosen.seleccion.map((item: Answer) => item.estado)).toEqual(['elegida', 'elegida', 'descartada']);
    expect(chosen.onboarding_inventory).toMatchObject({ choice_pending: false, can_scope: true, inspected_routes: 2 });
    expect(chosen.onboarding_inventory.enlaces_anotados).toEqual(expect.arrayContaining([
      { nombre: 'Simulador', direccion: '/creditos/simulador', lugar: 'menu' }, { direccion: '/reportes', lugar: 'redireccion' },
      { nombre: 'Reversa pago', direccion: '/reversa', lugar: 'menu' }]));

    // A link found inside a section is noted first and opened when it is chosen.
    rig.hits.length = 0;
    await rig.visit([{ path: '/creditos/simulador', reason: 'Paso siguiente del crédito' }]);
    expect(rig.hits).toEqual(['/creditos/simulador']);
    const docs = join(rig.workspace, '.qa/discovery/modules');
    const text = readdirSync(docs).map(name => readFileSync(join(docs, name), 'utf8')).join('\n');
    expect(text).toContain('| Créditos | `/creditos` | menu | `visited` | Elegida: La persona pidió probar créditos |');
    expect(text).toMatch(/Reversa pago \| `\/reversa` \| menu \| `candidate` \| Anotado sin visitar/);
  }, 240_000);

  it('puede terminar sin elegir ninguna sección', async () => {
    const rig = await setup();
    await rig.call('qap_start', { base_url: rig.url });
    rig.hits.length = 0;
    expect((await rig.visit([])).onboarding_inventory).toMatchObject({ choice_pending: false, can_scope: true, inspected_routes: 1 });
    expect(new Set(rig.hits)).toEqual(new Set(['/']));
  }, 120_000);
});
