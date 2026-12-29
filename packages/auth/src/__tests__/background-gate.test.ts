import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { restrictChromiumPage } from '../scoped-browser.js';

let server: Server;
let other: Server;
let browser: Browser;
let origin: string;
let outside: string;
let page = '';
let silent = '';
let headers: Record<string, string> = {};
const received: string[] = [];
/** What a process in the background tries. */
const attempt = (name: string) => `const o='ORIGEN',f='FUERA',w=o.replace('http','ws');
  try{fetch(o+'/sale-${name}',{method:'POST',body:'x'}).catch(()=>{})}catch{} try{fetch(f+'/sale-${name}',{mode:'no-cors'}).catch(()=>{})}catch{}
  try{new WebSocket(w+'/sale-ws-${name}')}catch{} try{new WebSocketStream(w+'/sale-wss-${name}')}catch{}
  try{new Worker(URL.createObjectURL(new Blob(['new WebSocket("'+w+'/sale-anidado-${name}")'])))}catch{}`;
const fill = (text: string) => text.replaceAll('ORIGEN', origin).replaceAll('FUERA', outside);

beforeAll(async () => {
  other = createServer((request, response) => { received.push(`fuera ${request.url}`); response.end(); });
  await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve));
  outside = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
  server = createServer((request, response) => {
    const url = request.url ?? '';
    received.push(`${request.method} ${url}`);
    if (url.endsWith('.js')) {
      response.setHeader('content-type', 'text/javascript');
      const work = `${fill(attempt(url.slice(1)))};globalThis.postMessage?.({url:self.location.pathname,texto:'ñ'});`;
      response.end(url.startsWith('/calla') ? silent : url.includes('dato') ? 'export const dato = 7' : url.includes('modulo') ? `import { dato } from './dato.js';${work}postMessage(dato)` : work);
    } else if (url === '/reglas.json') {
      response.setHeader('content-type', 'application/speculationrules+json');
      response.end('{"prefetch":[{"source":"list","urls":["/sale-por-cabecera"],"eagerness":"immediate"}]}');
    } else {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(url === '/' ? headers : {}) });
      response.end(url === '/' ? fill(page) : 'ok');
    }
  });
  server.on('upgrade', (request, socket) => { received.push(`ws ${request.url}`); socket.destroy(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ headless: true });
}, 60_000);
afterAll(async () => { await browser?.close(); server?.closeAllConnections(); server?.close(); other?.close(); });

async function visit(html: string, extra: Record<string, string> = {}, ready?: string) {
  page = `<!doctype html><title>x</title><body><h1>Panel</h1>${html}</body>`;
  headers = extra;
  received.length = 0;
  const context = await browser.newContext({ serviceWorkers: 'block', storageState: { origins: [],
    cookies: [{ name: 'sid', value: '1', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }] } });
  try {
    const tab = await context.newPage();
    await restrictChromiumPage(tab, origin, true, undefined, undefined, false, () => false);
    await tab.goto(origin + '/');
    await (ready ? tab.waitForFunction(ready) : tab.waitForTimeout(1200));
    expect(await tab.locator('h1').innerText()).toBe('Panel');
    return { said: await tab.evaluate<unknown>('globalThis.dicho'), out: received.filter(line => /sale|fuera/.test(line)) };
  } finally { await context.close(); }
}
const blob = (name: string) => `URL.createObjectURL(new Blob([${JSON.stringify(attempt(name))}]))`;
const RULES = '{"prefetch":[{"source":"list","urls":["/sale-prefetch"],"eagerness":"immediate"}],"prerender":[{"source":"list","urls":["/sale-prerender"],"eagerness":"immediate"}]}';
const ADD = `const s=document.createElement('script');s.type='speculationrules';s.textContent=${JSON.stringify(RULES)};`;

it.each([
  ['un proceso compartido, desde un archivo', '<script>try{new SharedWorker("/sale-compartido.js").port.start()}catch{}</script>'],
  ['un proceso compartido a una dirección que borra', '<script>try{new SharedWorker("/sale-eliminar/1")}catch{}</script>'],
  ['un proceso compartido escrito por la página', `<script>try{new SharedWorker(${blob('compartido')}).port.start()}catch{}</script>`],
  ['un proceso compartido desde un marco recién creado', `<script>const i=document.createElement('iframe');document.body.append(i);try{new i.contentWindow.SharedWorker(${blob('marco')}).port.start()}catch{}</script>`],
  ['un proceso compartido desde un marco con su propio contenido', '<iframe srcdoc="<script>new SharedWorker(\'/sale-srcdoc.js\').port.start()</script>"></iframe>'],
  ['un proceso propio, desde un archivo', '<script>new Worker("/dedicado.js")</script>'],
  ['un proceso propio con módulos', '<script>new Worker("/modulo.js",{type:"module"})</script>'],
  ['un proceso propio escrito por la página', `<script>new Worker(${blob('propio')});new Worker(${blob('propio-modulo')},{type:'module'});new Worker('data:text/javascript,'+encodeURIComponent(${JSON.stringify(attempt('data'))}))</script>`],
  ['un proceso propio desde un marco', `<script>const i=document.createElement('iframe');document.body.append(i);new i.contentWindow.Worker(${blob('marco-propio')});new (Object.getPrototypeOf(new Worker(${blob('proto')})).constructor)(${blob('proto-2')})</script>`],
  ['páginas cargadas por adelantado', `<script type="speculationrules">${RULES}</script>`],
  ['páginas cargadas por adelantado que añade el código', `<script>${ADD}document.body.append(s)</script>`],
  ['páginas cargadas por adelantado desde una parte aislada', `<div id=a></div><script>${ADD}document.querySelector('#a').attachShadow({mode:'closed'}).append(s)</script>`],
  ['otra ventana', '<script>open("/sale-ventana");const f=document.createElement("form");f.target="x";f.method="post";f.action="/sale-formulario";document.body.append(f);f.submit()</script>'],
  ['avisos al salir y en segundo plano', '<a ping="/sale-ping" href="#x">x</a><script>navigator.sendBeacon("/sale-aviso","x");fetch("/sale-viva",{method:"POST",keepalive:true}).catch(()=>{});document.querySelector("a").click();addEventListener("pagehide",()=>navigator.sendBeacon("/sale-final","x"))</script>'],
])('no sale nada por %s', async (_, html) => {
  expect((await visit(html)).out).toEqual([]);
}, 30_000);

it('no sale nada por la cabecera que pide cargar páginas por adelantado', async () => {
  expect((await visit('', { 'speculation-rules': '"/reglas.json"' })).out).toEqual([]);
}, 30_000);

it.each([['/calla.js', undefined], ['/calla-modulo.js', { type: 'module' }], ['propio', undefined]])('mientras se entra, un proceso de la página calcula pero no pide nada: %s', async (file, options) => {
  const work = `const o='${origin}';for(const f of [()=>fetch(o+'/sale-post',{method:'POST',body:'x'}),()=>fetch(o+'/sale-eliminar/1'),()=>{const x=new XMLHttpRequest();x.open('POST',o+'/sale-xhr');x.send()},()=>new EventSource(o+'/sale-es'),
    ()=>importScripts(o+'/sale-eliminar/2'),()=>import(o+'/sale/eliminar/3')])try{Promise.resolve(f()).catch(()=>{})}catch{};postMessage(6*7)`;
  silent = work;
  page = `<!doctype html><h1>Acceso</h1><script>new Worker(${file === 'propio' ? `URL.createObjectURL(new Blob([${JSON.stringify(work)}]))` : JSON.stringify(file)},${JSON.stringify(options)}).onmessage=e=>globalThis.dicho=e.data</script>`;
  headers = {};
  received.length = 0;
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const tab = await context.newPage();
    await restrictChromiumPage(tab, origin, false, undefined, undefined, true, () => false);
    await tab.goto(origin + '/');
    await tab.waitForFunction('globalThis.dicho');
    await tab.waitForTimeout(800);
    expect(received.filter(line => /sale|ws/.test(line))).toEqual([]);
    // The form of the page still works.
    expect(await tab.evaluate<number>("fetch('/entrar',{method:'POST',body:'x'}).then(r=>r.status)")).toBe(200);
  } finally { await context.close(); }
}, 30_000);

it('los procesos propios de la página siguen trabajando', async () => {
  const { said } = await visit(`<script>globalThis.dicho=[];for(const [u,o] of [['/dedicado.js'],['/modulo.js',{type:'module'}],[URL.createObjectURL(new Blob(['postMessage("propio")']))]])new Worker(u,o).onmessage=e=>dicho.push(e.data)</script>`, {}, 'dicho.length === 4');
  expect(said).toHaveLength(4);
  expect(said).toEqual(expect.arrayContaining([{ url: '/dedicado.js', texto: 'ñ' }, { url: '/modulo.js', texto: 'ñ' }, 7, 'propio']));
}, 30_000);

it('dos páginas vigiladas a la vez en el mismo navegador no se estorban, y al cerrarlas el navegador queda libre', async () => {
  page = '<h1>Panel</h1>';
  headers = {};
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  const tabs = await Promise.all(contexts.map(async context => { const tab = await context.newPage(); await restrictChromiumPage(tab, origin, true); return tab; }));
  await Promise.all(tabs.map(tab => tab.goto(origin + '/')));
  await contexts[0].close();
  await tabs[1].goto(origin + '/otra');
  await contexts[1].close();
  const free = await browser.newContext();
  expect((await (await free.newPage()).goto(outside + '/libre'))?.status()).toBe(200);
  await free.close();
}, 30_000);
