import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadHostComposition } from '../host-composition.js';
import { createMcpServer } from '../server.js';

import { acceptOnly } from './helpers/accept-only.js';
import { LocalProject } from './helpers/local-project.js';
import { toolText } from './helpers/tool-result.js';

type Answer = Record<string, unknown>;
const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); vi.unstubAllEnvs(); });

/** El servidor de verdad, en este mismo proceso, contra un sistema de ejemplo de este equipo. */
async function setup(pages: Record<string, string>) {
  const project = new LocalProject();
  closers.push(() => { project.dispose(); });
  const { root, base } = project;
  const site = createServer((request, response) => {
    const page = pages[request.url ?? ''];
    response.writeHead(page === undefined ? 404 : 200, { 'content-type': request.url?.startsWith('/api/') ? 'application/json' : 'text/html; charset=utf-8' }).end(page ?? 'no');
  });
  await new Promise<void>(done => site.listen(0, '127.0.0.1', done));
  closers.push(async () => { site.closeAllConnections(); await new Promise<void>(done => site.close(() => done())); });
  const url = `http://127.0.0.1:${(site.address() as { port: number }).port}/`;
  const composition = await loadHostComposition();
  const server = createMcpServer(composition.options);
  const client = new Client({ name: 'nombres', version: '1' }, { capabilities: { roots: {}, elicitation: { form: {} } } });
  client.setRequestHandler(ListRootsRequestSchema, () => ({ roots: [{ uri: pathToFileURL(root).href }] }));
  const answer = acceptOnly('explorar');
  client.setRequestHandler(ElicitRequestSchema, ({ params }) => answer(params));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  closers.push(async () => { await client.close(); await server.close(); composition.close(); });
  const said: string[] = [];
  const call = async (name: string, args: Answer = {}): Promise<Answer> => {
    said.push(toolText(await client.callTool({ name, arguments: { targetPath: root, ...args } }, undefined, { timeout: 120_000 })));
    return JSON.parse(said.at(-1)!) as Answer;
  };
  const onDisk = () => readdirSync(base, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => readFileSync(join(item.parentPath, item.name), 'latin1')).join('\n');
  return { root, url, call, said, onDisk, visit: (visit: Answer[]) => call('qap_discover', { name: 'inventario-provisional', path: url, visit }) };
}

describe('lo que llega de los datos del sistema', { timeout: 240_000 }, () => {
  it('no queda en el chat, ni en .qa/discovery, ni en la base local', async () => {
    const rig = await setup({
      '/': '<h1>Inicio</h1><nav><a href="/clientes">Clientes</a><a href="/girasoles">Girasoles</a></nav>',
      '/clientes': `<h1>Clientes</h1><nav id="m"><a href="/clientes">Clientes</a><a href="/girasoles">Girasoles</a></nav><main id="p"></main><script>
        fetch('/api/clientes').then(r => r.json()).then(([c]) => {
          const n = c.nombre, s = n.toLowerCase().replace(' ', '-');
          m.insertAdjacentHTML('beforeend', '<a href="#">' + n + '</a><a href="/girasoles">' + n + '</a><a href="/clientes/' + s + '">' + n + '</a><button>' + n + '</button><a href="/clientes?ver=' + s + '">' + n + '</a>');
          p.innerHTML = '<h2>' + n + '</h2><a href="/clientes/' + s + '">Ver</a><div class="navbar"><table><tr><th>N</th></tr><tr><td><a href="#">' + n + '</a></td></tr></table></div>';
          fetch('/clientes/' + s, { method: 'DELETE' }).catch(() => 0);
        });</script>`,
      '/api/clientes': '[{"nombre":"Rosalba Zepeda"}]',
    });
    await rig.call('qap_start', { base_url: rig.url });
    const seen = await rig.visit([{ path: '/clientes', reason: 'Lo pidió' }]);
    expect(JSON.stringify(seen.onboarding_inventory)).toContain('Girasoles');
    await rig.call('qap_status');
    const docs = join(rig.root, '.qa/discovery/modules');
    const noted = readdirSync(docs).map(name => readFileSync(join(docs, name), 'utf8')).join('\n');
    expect(noted).toMatch(/\| Clientes \| `\/clientes` \| menu \| `visited` \|/);
    expect(noted + rig.said.join('\n') + rig.onDisk()).not.toMatch(/rosalba|zepeda/i);
  });

  it('tampoco el motivo de una visita que lleva una contraseña, y la sección se visita', async () => {
    const rig = await setup({ '/': '<h1>Inicio</h1><nav><a href="/pedidos">Pedidos</a></nav>', '/pedidos': '<h1>Pedidos</h1>' });
    await rig.call('qap_start', { base_url: rig.url });
    expect(await rig.visit([{ path: '/pedidos', reason: 'Pidió pedidos y su contraseña es girasolina' }])).toMatchObject({ omitido: { motivos: [0] } });
    const docs = join(rig.root, '.qa/discovery/modules');
    expect(readdirSync(docs).map(name => readFileSync(join(docs, name), 'utf8')).join('\n')).toMatch(/`\/pedidos` \| menu \| `visited` \| Elegida: Pedidos \|/);
    expect(await rig.visit([{ path: '/pedidos?clave=girasolina', reason: 'Otra vez' }])).toMatchObject({ code: 'sensitive_text_rejected' });
    expect(rig.said.join('\n') + rig.onDisk()).not.toMatch(/girasolina/i);
  });
});
