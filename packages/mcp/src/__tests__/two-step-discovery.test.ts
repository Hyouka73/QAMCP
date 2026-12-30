import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';

import { acceptOnly } from './helpers/accept-only.js';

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

async function setup(pages: Record<string, string> = PAGES) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'qap-dos-pasos-')));
  const workspace = join(base, 'carpeta-nueva');
  const host = join(base, 'host');
  mkdirSync(workspace);
  execFileSync(process.execPath, [resolve(dirname(serverPath), 'assets/scripts/qap-authorize-workspace.mjs'), workspace],
    { env: { ...process.env, QAP_MCP_APP_SERVICE_DIR: join(host, 'application'), QAP_MCP_WORKSPACE_HOST_DIR: join(host, 'workspaces') }, windowsHide: true });
  const hits: string[] = [];
  const site = createServer((request, response) => {
    const url = request.url ?? '';
    if (url !== '/favicon.ico') hits.push((request.method === 'GET' ? '' : request.method + ' ') + url + (request.headers['x-prueba'] ? ' ' + String(request.headers['x-prueba']) : '') +
      (request.headers['x-http-method-override'] ? ' override' : ''));
    if (url === '/viejo') { response.writeHead(302, { location: '/reportes' }).end(); return; }
    const page = pages[url];
    if (url === '/api/prohibido') { response.writeHead(403).end(); return; }
    if (url === '/api/mudado') { response.writeHead(302, { location: '/api/otra' }).end(); return; }
    response.writeHead(page ? 200 : 404, { 'content-type': /\.js(?:\?|$)/.test(url) ? 'text/javascript' : url.startsWith('/api/') ? 'application/json' : 'text/html; charset=utf-8' }).end(page ?? 'no');
  });
  await new Promise<void>(done => site.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(site.address() as { port: number }).port}/`;
  let client: Client | undefined;
  const connect = async () => {
    await client?.close();
    client = new Client({ name: 'two-step-test', version: '1' }, { capabilities: { elicitation: { form: {} } } });
    const answer = acceptOnly('explorar');
    client.setRequestHandler(ElicitRequestSchema, ({ params }) => answer(params));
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
  return { base, workspace, url, hits, connect, call,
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
    expect(excluded).toEqual([expect.objectContaining({ direccion: '/reversa', motivo: 'ACTION_LINK_NOT_VISITED' }),
      expect.objectContaining({ direccion: '/pagos/enviar', motivo: 'ACTION_LINK_NOT_VISITED' })]);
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
    expect(chosen.onboarding_inventory).toMatchObject({ choice_pending: true, inspected_routes: 2 });
    expect(chosen.onboarding_inventory.enlaces_anotados).toEqual(expect.arrayContaining([
      { nombre: 'Simulador', direccion: '/creditos/simulador', lugar: 'menu' }, { direccion: '/reportes', lugar: 'redireccion' }]));

    // A link found inside a section is noted first and opened when it is chosen.
    rig.hits.length = 0;
    // It is offered once: after this answer the choice is closed.
    expect((await rig.visit([{ path: '/creditos/simulador', reason: 'Paso siguiente del crédito' }])).onboarding_inventory).toMatchObject({ choice_pending: false, can_scope: true });
    expect(rig.hits).toEqual(['/creditos/simulador']);
    const docs = join(rig.workspace, '.qa/discovery/modules');
    const text = readdirSync(docs).map(name => readFileSync(join(docs, name), 'utf8')).join('\n');
    expect(text).toContain('| Créditos | `/creditos` | menu | `visited` | Elegida: La persona pidió probar créditos |');
    expect(text).toMatch(/Reversa pago \| `\/reversa` \| menu \| `blocked` \| Sin visitar: su dirección o su nombre sugiere una acción/);
  }, 240_000);

  it('puede terminar sin elegir ninguna sección', async () => {
    const rig = await setup();
    await rig.call('qap_start', { base_url: rig.url });
    rig.hits.length = 0;
    expect((await rig.visit([])).onboarding_inventory).toMatchObject({ choice_pending: false, can_scope: true, inspected_routes: 1 });
    expect(new Set(rig.hits)).toEqual(new Set(['/']));
  }, 120_000);

  it('anota los menús que solo funcionan con JavaScript y dice cuántos no pudo abrir', async () => {
    const rig = await setup({
      '/': `<div id="app"></div><main><button>Exportar</button><div>Texto</div></main><script src="/menu.js"></script>`,
      '/menu.js': `document.getElementById('app').innerHTML = '<div class="main-sidebar"><ul>' +
        '<li style="cursor:pointer"><i></i><span>Créditos</span></li>' +
        '<li style="cursor:pointer"><span>Cobranza</span><ul style="display:none"><li style="cursor:pointer">Enviar pagos</li></ul></li>' +
        '<li><a href="javascript:void(0)">Tesorería</a></li><li><a href="#">Reportes</a></li><li><a href="#/clientes">Clientes</a></li>' +
        '<li><a href="/lista?tipo=1">Listados</a></li><li><a href="https://otro.example/">Portal</a></li>' +
        '<li><a href="/clientes/17">Persona Inventada</a></li><li><a href="/catalogos">Catálogos</a></li>' +
        '<li><button>Cuenta 12345678</button></li></ul></div>';
        document.querySelectorAll('li').forEach(item => item.addEventListener('click', () => fetch('/pulsado')));`,
      '/catalogos': '<h1>Catálogos</h1>',
    });
    const start = await rig.call('qap_start', { base_url: rig.url });
    const coverage = start.onboarding_inventory as Answer;
    expect(coverage.enlaces_anotados).toEqual([{ nombre: 'Catálogos', direccion: '/catalogos', lugar: 'pagina' }]);
    expect(coverage.menu_sin_abrir).toEqual(expect.arrayContaining([
      { nombre: 'Créditos', motivo: 'sin_direccion' }, { nombre: 'Cobranza', motivo: 'desplegable' },
      { nombre: 'Enviar pagos', motivo: 'sin_direccion', parece_accion: true }, { nombre: 'Tesorería', motivo: 'sin_direccion' },
      { nombre: 'Reportes', motivo: 'sin_direccion' }, { nombre: 'Clientes', motivo: 'direccion_interna' },
      { nombre: 'Listados', motivo: 'con_parametros' }, { nombre: 'Portal', motivo: 'otro_sitio' }]));
    expect(coverage.menu_sin_abrir).toHaveLength(8);
    expect(coverage).toMatchObject({ state: 'PARTIAL_READY', menu_sin_abrir_total: 10 });
    expect(coverage.aviso_cobertura).toContain('hay 10 elementos del menú que QAP no pudo abrir');
    expect(JSON.stringify(start)).not.toMatch(/Persona Inventada|12345678/);

    // The same menu on another page is not counted twice, and nothing was pressed.
    expect((await rig.visit([{ path: '/catalogos', reason: 'Ver catálogos' }])).onboarding_inventory).toMatchObject({ menu_sin_abrir_total: 10, can_scope: true });
    expect(new Set(rig.hits)).toEqual(new Set(['/', '/menu.js', '/catalogos']));
    const docs = join(rig.workspace, '.qa/discovery/modules');
    const text = readdirSync(docs).map(name => readFileSync(join(docs, name), 'utf8')).join('\n');
    expect(text).toContain('## Lo que no se pudo abrir');
    expect(text).toContain('| Enviar pagos | Solo funciona con JavaScript. Parece una acción |');
  }, 240_000);

  it('ofrece las secciones de un submenú plegado también cuando solo la clase dice que es un menú', async () => {
    const rig = await setup({
      '/': `<div class="main-sidebar"><ul><li><a href="#">Créditos</a><ul style="display:none"><li><a href="/contratos">Préstamos</a></li>
        <li><a href="/creditos/desembolsar">Desembolso</a></li><li><a href="/clientes/17">Persona Inventada</a></li>
        <li><a href="/avisos" onclick="return false">Avisos</a></li></ul></li></ul></div>
        <div style="display:none"><a href="/oculta">Fuera del menú</a></div><h1>Inicio</h1>`,
      '/contratos': '<h1>Préstamos</h1><table><tr><th>Número</th></tr></table>',
    });
    const start = await rig.call('qap_start', { base_url: rig.url });
    expect(start.onboarding_inventory).toMatchObject({ choice_pending: true,
      enlaces_anotados: [{ nombre: 'Préstamos', direccion: '/contratos', lugar: 'menu_plegado' }] });
    expect(JSON.stringify(start)).not.toContain('Persona Inventada');
    rig.hits.length = 0;
    const visit = await rig.visit(['/contratos', '/creditos/desembolsar', '/oculta', '/avisos'].map(path => ({ path, reason: 'Lo pidió' })));
    expect((visit.seleccion as Answer[]).map(item => item.estado)).toEqual(['elegida', 'descartada', 'no_se_puede_abrir', 'descartada']);
    expect(new Set(rig.hits)).toEqual(new Set(['/contratos']));
  }, 240_000);

  it('no anota el nombre de la cuenta ni el de una persona enlazada en un submenú corriente', async () => {
    const rig = await setup({
      '/': `<nav><ul><li><a href="#">Rosalba Zepeda</a><ul><li><a href="/perfil">Rosalba Zepeda</a></li><li><a href="/logout">Salir</a></li></ul></li>
        <li><button>Rosalba Zepeda</button><div><a href="/logout">Cerrar sesión</a></div></li><li class="user-panel"><a href="/inicio">Rosalba Zepeda</a></li>
        <li><a href="#">Clientes</a><ul><li><a href="/clientes/activos">Activos</a></li><li><a href="/clientes/rosalba-zepeda">Rosalba Zepeda</a></li><li><a href="/clientes/rosalba">Expediente Rosalba</a></li></ul></li>
        <li><a href="/finanzas/buro-de-credito">Buró de crédito</a></li><li><a href="/tesoreria">Tesorería</a></li></ul></nav><h1>Inicio</h1>`,
      '/tesoreria': '<h1>Tesorería</h1>',
    });
    const start = await rig.call('qap_start', { base_url: rig.url });
    const noted = (start.onboarding_inventory as Answer).enlaces_anotados as Answer[];
    expect(noted.map(item => [item.nombre, item.direccion])).toEqual(expect.arrayContaining([['Activos', '/clientes/activos'], ['Buró de crédito', '/finanzas/buro-de-credito'], ['Tesorería', '/tesoreria']]));
    await rig.visit([{ path: '/tesoreria', reason: 'Lo pidió' }]);
    const files = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(item => item.isDirectory() ? files(join(folder, item.name)) : [join(folder, item.name)]);
    const stored = files(join(rig.workspace, '.qa')).filter(file => !file.endsWith('.png')).map(file => readFileSync(file, 'utf8')).join('\n');
    expect(JSON.stringify(start) + stored).not.toMatch(/rosalba|zepeda/i);
  }, 240_000);

  it('no cuenta como vista una pantalla sin permiso, ni una cuyo código prohíbe el propio sistema', async () => {
    const rig = await setup({
      '/': '<nav><a href="/clientes">Clientes</a><a href="/bitacora">Bitácora</a><a href="/creditos">Créditos</a><a href="/prestamos">Préstamos</a></nav><h1>Inicio</h1>',
      '/prestamos': '<meta http-equiv="Content-Security-Policy" content="script-src \'self\'"><h1>{{titulo}}</h1><script src="/plantilla.js?1.3.8.9"></script>',
      '/clientes': '<h1>Permisos insuficientes</h1><p>¡No tienes permisos suficientes para acceder a esta sección!</p>',
      '/bitacora': '<h1>Accesos denegados por usuario</h1><div style="display:none"><h4>Permisos insuficientes</h4></div>',
      '/creditos': '<h1>{{titulo}}</h1><script src="/plantilla.js?1.3.8.9"></script><script src="/otra.js?accion=borrar"></script>',
      '/plantilla.js?1.3.8.9': `document.querySelector('h1').textContent = new Function('return "Créditos"')(); fetch('/lista', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pagina: 1, texto: 'Valor Inventado' }) });`,
    });
    await rig.call('qap_start', { base_url: rig.url });
    const first = await rig.visit(['/clientes', '/bitacora'].map(path => ({ path, reason: 'Lo pidió' })));
    expect(first.onboarding_inventory).toMatchObject({ inspected_routes: 2 });
    expect((first.routes as Answer[]).filter(route => route.reason === 'ACCESS_DENIED')).toHaveLength(1);
    expect(String((first.onboarding_inventory as Answer).aviso_cobertura)).not.toContain('no llegó a mostrarse');
    rig.hits.length = 0;
    const second = await rig.visit([{ path: '/creditos', reason: 'Lo pidió' }]);
    expect(second.onboarding_inventory).toMatchObject({ inspected_routes: 3, peticiones_sin_datos: [
      { tipo: 'GET', direccion: '/otra.js', motivo: 'parece_accion', veces: 1, seccion: '/creditos' },
      { tipo: 'POST', direccion: '/lista', motivo: 'puede_cambiar_datos', veces: 1, seccion: '/creditos', forma: '{ pagina: número, texto: texto }' }] });
    // The code of the page runs, and what it sends still does not go out.
    expect(new Set(rig.hits)).toEqual(new Set(['/creditos', '/plantilla.js?1.3.8.9']));
    const third = await rig.visit([{ path: '/prestamos', reason: 'Lo pidió' }]);
    expect(third.onboarding_inventory).toMatchObject({ inspected_routes: 3 });
    expect((third.onboarding_inventory as Answer).aviso_cobertura).toContain('el propio sistema no lo permite');
    const docs = join(rig.workspace, '.qa/discovery/modules');
    const text = readdirSync(docs).map(name => readFileSync(join(docs, name), 'utf8')).join('\n');
    expect(text).toContain('| `/creditos` | POST | `/lista` | `{ pagina: número, texto: texto }` | Puede cambiar datos | 1 |');
    expect(text).toMatch(/- El sistema no dice nada: .*`\/creditos`/);
    expect(text).toContain('- El sistema lo prohíbe: `/prestamos`');
    expect(text + JSON.stringify([first, second, third])).not.toContain('Valor Inventado');
    expect(text).toMatch(/\| Clientes \| `\/clientes` \| menu \| `blocked` \|/);
  }, 240_000);

  it('una sección con demasiados archivos no deja sin código a la siguiente, y lee los nombres de un formulario por partes', async () => {
    const rig = await setup({
      '/': '<nav><a href="/bitacora">Bitácora</a><a href="/creditos">Créditos</a></nav><h1>Inicio</h1>',
      '/bitacora': '<h1>Bitácora</h1>' + Array.from({ length: 303 }, (_, i) => `<script src="/parte.js?v=${i + 1}"></script>`).join(''),
      ...Object.fromEntries(Array.from({ length: 303 }, (_, i) => [`/parte.js?v=${i + 1}`, ';'])),
      '/creditos': '<h1>Créditos</h1><script src="/lista.js"></script>',
      '/lista.js': "const f = new FormData(); f.append('pagina', '1'); f.append('texto', 'Valor Inventado'); f.append('adjunto', new File(['Contenido Inventado'], 'Nombre Inventado.txt')); fetch('/lista', { method: 'POST', body: f });",
    });
    await rig.call('qap_start', { base_url: rig.url });
    const seen = await rig.visit(['/bitacora', '/creditos'].map(path => ({ path, reason: 'Lo pidió' })));
    expect(seen.onboarding_inventory).toMatchObject({ inspected_routes: 3, peticiones_sin_datos: [
      { tipo: 'GET', direccion: '/parte.js', motivo: 'limite', veces: 3, seccion: '/bitacora' },
      { tipo: 'POST', direccion: '/lista', motivo: 'puede_cambiar_datos', veces: 1, seccion: '/creditos', forma: 'formulario por partes { pagina: texto, texto: texto, adjunto: archivo }' }] });
    const docs = join(rig.workspace, '.qa/discovery/modules');
    expect(readdirSync(docs).map(name => readFileSync(join(docs, name), 'utf8')).join('\n') + JSON.stringify(seen)).not.toContain('Inventado');
  }, 240_000);

  it('deja leer a la página los datos de su mismo sistema y bloquea lo demás', async () => {
    const other = createServer((_request, response) => { otherHits++; response.end('{}'); });
    let otherHits = 0;
    await new Promise<void>(done => other.listen(0, '127.0.0.1', done));
    const otherUrl = `http://127.0.0.1:${(other.address() as { port: number }).port}`;
    try {
      const people = Array.from({ length: 40 }, (_, i) => ({ id: i, nombre: 'Persona Inventada ' + i, clave: 'CURP-FALSO-' + i, saldo: 'SALDO-' + i }));
      const rig = await setup({
        '/': '<div id="menu"></div><main><div id="tabla"></div></main><script src="/grande.js"></script><script src="/app.js"></script>',
        // Bigger than the limit of the documents, like the code of a modern page.
        '/grande.js': '/*' + 'x'.repeat(3_000_000) + '*/',
        '/api/menu?rol=qa&pagina=1': JSON.stringify([{ nombre: 'Créditos', ruta: '/creditos' }, { nombre: 'Clientes', ruta: '/clientes' }]),
        '/api/personas': JSON.stringify(people),
        '/app.js': `(async () => {
          const menu = await (await fetch('/api/menu?rol=qa&pagina=1', { headers: { 'x-prueba': 'propia', 'X-HTTP-Method-Override': 'DELETE' } })).json();
          document.getElementById('menu').innerHTML = '<nav>' + menu.map(item => '<a href="' + item.ruta + '">' + item.nombre + '</a>').join('') + '</nav>';
          const people = await (await fetch('/api/personas')).json();
          document.getElementById('tabla').innerHTML = '<table><tr><th>Nombre</th></tr>' + people.map(item =>
            '<tr><td><a href="/clientes/persona-inventada">' + item.nombre + '</a></td><td>' + item.saldo + '</td></tr>').join('') + '</table>';
          const quiet = promise => promise.catch(() => undefined);
          await Promise.all([
            quiet(fetch('/api/personas', { method: 'HEAD' })), quiet(fetch('/api/prohibido')), quiet(fetch('/api/mudado')),
            quiet(fetch('/api/visita?correo=ana@example.test', { method: 'POST', body: '{}' })), quiet(fetch('/api/persona/JUAN-9988/nota', { method: 'PUT' })),
            quiet(fetch('/api/x', { method: 'PATCH' })), quiet(fetch('/api/x', { method: 'DELETE' })),
            quiet(fetch('/api/pagos/enviar')), quiet(fetch('/api/x?accion=eliminar')), quiet(fetch('/api/x?_method=put')), quiet(fetch('/api/graphql?query=mutation%7Ba%7D')),
            quiet(fetch('${otherUrl}/api/menu'))]);
          navigator.sendBeacon('/api/rastro', 'x');
          try { new WebSocket('ws://' + location.host + '/vivo'); } catch {}
          new EventSource('/api/eventos');
        })();`,
        '/creditos': '<h1>Créditos</h1>',
      });
      const start = await rig.call('qap_start', { base_url: rig.url });
      const coverage = start.onboarding_inventory as Answer;
      expect(coverage.enlaces_anotados, JSON.stringify(coverage)).toEqual([{ nombre: 'Créditos', direccion: '/creditos', lugar: 'menu' }, { nombre: 'Clientes', direccion: '/clientes', lugar: 'menu' }]);
      expect(new Set(rig.hits)).toEqual(new Set(['/', '/grande.js', '/app.js', '/api/menu?rol=qa&pagina=1 propia', '/api/personas', 'HEAD /api/personas', '/api/prohibido', '/api/mudado']));
      expect(otherHits).toBe(0);
      const blocked = (coverage.peticiones_sin_datos as Answer[]).map(item => [item.tipo, item.direccion, item.motivo].join(' '));
      expect(blocked.sort()).toEqual([
        'POST /api/visita puede_cambiar_datos', 'PUT /api/persona/{…}/nota puede_cambiar_datos', 'PATCH /api/x puede_cambiar_datos', 'DELETE /api/x puede_cambiar_datos',
        'GET /api/pagos/enviar parece_accion', 'GET /api/x parece_accion', 'GET /api/graphql parece_accion', `? ${new URL(otherUrl).host}/api/menu otro_dominio`,
        'POST /api/rastro puede_cambiar_datos', `GET ${new URL(rig.url).host}/vivo conexion_permanente`, 'GET /api/eventos conexion_permanente',
        'GET /api/prohibido sin_permiso', 'GET /api/mudado redireccion'].sort());
      expect(coverage.aviso_cobertura).toContain('Las páginas pidieron datos que no llegaron');
      // What the page received is used to look at it, never kept: not the answer, nor the rows of its table.
      await rig.visit([{ path: '/creditos', reason: 'Probar créditos' }]);
      const files = (dir: string): string[] => readdirSync(dir).flatMap(name => statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)]);
      const stored = files(rig.base).map(file => readFileSync(file).toString('latin1')).join('\n') + JSON.stringify(start);
      expect(stored).not.toMatch(/Persona Inventada|persona-inventada|CURP-FALSO|SALDO-|example\.test|JUAN-9988/);
      expect(stored).toContain('## Datos que QAP no dej');
    } finally { other.closeAllConnections(); other.close(); }
  }, 240_000);

  it('arma el plan con una sola petición, sin preguntar, y deja las dudas para el final', async () => {
    const rig = await setup({
      '/': '<nav><a href="/pedidos">Pedidos</a><a href="/clientes">Clientes</a><a href="/informes">Informes</a></nav><h1>Inicio</h1>',
      '/pedidos': '<h1>Pedidos</h1><button>Nuevo</button>', '/clientes': '<h1>Clientes</h1><button>Alta</button>', '/informes': '<h1>Informes</h1>',
    });
    const plan = (extra: Answer = {}) => rig.call('qap_session_plan', { desde_inventario: { peticion: 'Prueba los pedidos', ...extra } });
    const next = async () => (await rig.call('qap_status')) as { fase: string; siguiente_accion: Answer; por_confirmar?: Answer[] };
    await rig.call('qap_start', { base_url: rig.url });
    // The sections are not chosen yet.
    expect(await plan()).toMatchObject({ status: 'blocked', code: 'initial_inventory_required' });
    await rig.visit([{ path: '/pedidos', reason: 'Lo pidió' }, { path: '/clientes', reason: 'Hacen falta para un pedido' }]);
    expect((await next()).siguiente_accion).toMatchObject({ tipo: 'trabajo', tool: 'qap_session_plan', parametros: { desde_inventario: {} } });
    expect(await plan({ modulos: ['informes'] })).toMatchObject({ status: 'blocked', code: 'sections_not_explored', sin_explorar: 1 });
    // A blank request, or the example of the suggested step, is not something the person asked.
    for (const peticion of ['   ', '...', '<lo que pidió la persona, sin cuentas ni contraseñas>']) {
      expect(await plan({ peticion })).toMatchObject({ status: 'blocked', code: 'request_required' });
    }
    const contextFile = join(rig.workspace, '.qa/project/context.yaml');
    const intact = readFileSync(contextFile);
    for (const broken of ['objective: [sin cerrar', '- una lista']) {
      writeFileSync(contextFile, broken);
      expect(await plan()).toMatchObject({ status: 'blocked', code: 'project_file_corrupt', archivo: '.qa/project/context.yaml' });
      expect(readFileSync(contextFile, 'utf8')).toBe(broken);
    }
    writeFileSync(contextFile, intact);
    expect((await next()).fase).toBe('ONBOARDING');
    const done = await plan({ modulos: ['pedidos'] });
    expect(done, JSON.stringify(done)).toMatchObject({ status: 'success', fase: 'WORKING', auth: { required: false, source: 'inferred' }, siguiente_accion: { tipo: 'trabajo' } });
    expect((done.plan as Answer[]).map(item => item.path)).toEqual(['/pedidos']);
    // Nothing that the person did not say counts as confirmed.
    const themes = (done.por_confirmar as Answer[]).map(item => item.tema);
    expect(themes).toEqual(['objetivo', 'roles', 'flujos importantes', 'reglas del negocio', 'acceso']);
    const context = readFileSync(join(rig.workspace, '.qa/project/context.yaml'), 'utf8');
    expect(context).toContain('Probar estas secciones, en este orden: pedidos');
    expect(context).not.toContain('Prueba los pedidos');
    expect(context).not.toMatch(/source: (?:user|prd)|declared: true/);
    const after = await next();
    expect(after).toMatchObject({ fase: 'WORKING', siguiente_accion: { tipo: 'trabajo' } });
    expect(after.por_confirmar).toHaveLength(5);
    expect(await plan()).toMatchObject({ status: 'blocked', code: 'plan_already_defined' });
    // Every suggested step can be followed as it comes.
    const action = (await next()).siguiente_accion as { tool: string; parametros?: Answer };
    const proposed = await rig.call(action.tool, action.parametros ?? {});
    const follow = proposed.siguiente_accion as { tool: string; parametros?: Answer };
    expect((await rig.call(follow.tool, follow.parametros ?? {})).status, JSON.stringify(follow)).not.toBe('error');
  }, 240_000);

  it('mira los casos sin regla de negocio antes de preguntar, pregunta una sola vez y nunca los da por aprobados', async () => {
    const pages: Record<string, string> = {
      '/': '<nav><a href="/pedidos">Pedidos</a><a href="/clientes">Clientes</a><a href="/informes">Informes</a></nav><h1>Inicio</h1>',
      '/pedidos': '<h1>Pedidos</h1><button>Nuevo</button>', '/clientes': '<h1>Clientes</h1><button>Alta</button>', '/informes': '<h1>Informes</h1><button>Exportar</button>',
    };
    const rig = await setup(pages);
    await rig.call('qap_start', { base_url: rig.url });
    await rig.visit(['/pedidos', '/clientes', '/informes'].map(path => ({ path, reason: 'Lo pidió' })));
    await rig.call('qap_session_plan', { desde_inventario: { peticion: 'Prueba pedidos, clientes e informes' } });
    // Since it was explored one section lost its button and another one stopped answering.
    pages['/clientes'] = '<h1>Clientes</h1>';
    delete pages['/informes'];
    const seen: Answer[] = [];
    let asked = 0;
    let action: { tipo: string; tool: string; parametros?: Answer } | undefined;
    for (let step = 0; step < 14; step++) {
      action = (await rig.call('qap_status')).siguiente_accion as typeof action;
      if (action!.tipo !== 'trabajo') break;
      const answer = await rig.call(action!.tool, action!.parametros ?? {});
      if (action!.tool === 'qap_test') { expect(asked).toBe(0); seen.push(answer); }
      if (answer.code === 'rule_question_unanswered') asked++;
    }
    expect(action, JSON.stringify(action)).toMatchObject({ tipo: 'decision', tool: 'qap_status' });
    expect(asked).toBe(1);
    const cases = seen.flatMap(answer => answer.casos as Answer[]);
    expect(Object.fromEntries(cases.map(item => [item.direccion, item.estado])), JSON.stringify(seen))
      .toEqual({ '/pedidos': 'sigue_igual', '/clientes': 'cambio', '/informes': 'no_se_pudo_ver' });
    expect(cases.find(item => item.direccion === '/clientes')!.ya_no_hay).toEqual(['botón']);
    for (const answer of seen) expect(answer).toMatchObject({ code: 'observed_to_confirm', functional_verdict: 'indeterminate' });
    const status = await rig.call('qap_status');
    expect(status.service_cases_summary).toMatchObject({ total: 3, pending_oracle: 3, approved_or_executed: 0 });
    // What was known of the section that did not open is not lost.
    const again = async () => ((await rig.call('qap_test', { module: 'informes', observar: true })).casos as Answer[])[0];
    expect(await again()).toMatchObject({ estado: 'no_se_pudo_ver', motivo: expect.stringContaining('no abrió') });
    pages['/informes'] = '<h1>Informes</h1><button>Exportar</button>';
    expect(await again()).toMatchObject({ estado: 'sigue_igual' });
    expect(await rig.call('qap_test', { module: 'pedidos', observar: true, case_ids: ['x'] })).toMatchObject({ code: 'invalid_arguments' });
  }, 240_000);

  it('la petición no llega al disco, a los registros ni a la respuesta, tampoco cuando falla', async () => {
    const rig = await setup({ '/': '<nav><a href="/pedidos">Pedidos</a><a href="/clientes">Clientes</a></nav><h1>Inicio</h1>', '/pedidos': '<h1>Pedidos</h1>', '/clientes': '<h1>Clientes</h1>' });
    const answers: Answer[] = [];
    const plan = async (extra: Answer = {}) => {
      answers.push(await rig.call('qap_session_plan', { desde_inventario: { peticion: 'Prueba pedidos, métete con anabel girasolina', ...extra } }));
      return answers.at(-1)!;
    };
    await rig.call('qap_start', { base_url: rig.url });
    expect(await plan()).toMatchObject({ code: 'initial_inventory_required' });
    answers.push(await rig.visit([{ path: '/pedidos', reason: 'La persona pidió pedidos y su contraseña es girasolina' }, { path: '/clientes', reason: 'Hacen falta para un pedido' }]));
    const docs = join(rig.workspace, '.qa/discovery/modules');
    const noted = readdirSync(docs).map(name => readFileSync(join(docs, name), 'utf8')).join('\n');
    expect(noted).toMatch(/\| Pedidos \| `\/pedidos` \| menu \| `visited` \| Elegida: Pedidos \|/);
    expect(noted).toContain('Hacen falta para un pedido');
    expect(await plan({ modulos: ['girasolina'] })).toMatchObject({ code: 'sections_not_explored', sin_explorar: 1 });
    await plan({ peticion: ['girasolina'] });
    await plan({ peticion: 'girasolina '.repeat(200), modulos: 'girasolina' , nota: 'girasolina' });
    const contextFile = join(rig.workspace, '.qa/project/context.yaml');
    const made = answers.find(answer => answer.fase === 'WORKING') ?? await plan({ modulos: ['clientes', 'pedidos'] });
    expect(made, JSON.stringify(made)).toMatchObject({ fase: 'WORKING' });
    expect((made.por_confirmar as Answer[])[0].supuse).toContain('Hay una parte de la petición que no entendí');
    expect(await plan()).toMatchObject({ code: 'plan_already_defined' });
    answers.push(await rig.call('qap_status'));
    expect(readFileSync(contextFile, 'utf8')).toContain('Probar estas secciones');
    const files = (dir: string): string[] => readdirSync(dir).flatMap(name => statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)]);
    expect(files(rig.base).map(file => readFileSync(file).toString('latin1')).join('\n') + JSON.stringify(answers)).not.toMatch(/girasolina|anabel/i);
  }, 240_000);

  it('guarda cómo es cada sección, con los registros tapados, y cambia la imagen al volver', async () => {
    const pages: Record<string, string> = {
      '/': '<nav><a href="/clientes">Clientes</a></nav><h1>Inicio</h1>',
      '/clientes': '<h1>Clientes activos</h1><h2 id="t"></h2><table><thead><tr><th>Nombre</th></tr></thead><tbody id="f"></tbody></table><button>Nuevo cliente</button><script src="/lista.js"></script>',
      '/lista.js': "fetch('/api/clientes').then(r => r.json()).then(([c]) => { t.textContent = c.nombre; f.innerHTML = '<tr><td>' + c.nombre + '</td></tr>'; });",
      '/api/clientes': '[{"nombre":"Persona Inventada"}]',
    };
    const rig = await setup(pages);
    const first = await rig.call('qap_start', { base_url: rig.url });
    const second = await rig.visit([{ path: '/clientes', reason: 'Lo pidió' }]);
    expect((second.onboarding_inventory as Answer).secciones_vistas).toEqual([{ direccion: '/', imagen: true }, { direccion: '/clientes', imagen: true }]);
    const docs = join(rig.workspace, '.qa/discovery');
    const text = readdirSync(join(docs, 'modules')).map(name => readFileSync(join(docs, 'modules', name), 'utf8')).join('\n');
    expect(text).toContain('- **Títulos:** Clientes activos\n- **Columnas:** Nombre\n- **Botones:** Nuevo cliente');
    expect(text + JSON.stringify([first, second])).not.toContain('Persona Inventada');
    const links = [...text.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map(match => join(docs, 'modules', match[1]));
    expect(links).toHaveLength(2);
    for (const link of links) expect(readFileSync(link).subarray(1, 4).toString()).toBe('PNG');
  });
});
