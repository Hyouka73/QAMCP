import { createServer, type Server } from 'node:http';

import { chromium, type Browser } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { PageData, takeSnapshot } from '../crawler/page-snapshot.js';
import { ScreenTexts } from '../crawler/screen-words.js';

const servers: Server[] = [];
let browser: Browser;
beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
afterAll(async () => { await browser.close(); });
afterEach(async () => { for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); } });

async function look(html: string, answers: unknown[] = [], headers: Record<string, string> = {}) {
  const server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }).end('<!doctype html>' + html); });
  servers.push(server);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
  const data = new PageData();
  for (const answer of answers) data.add(typeof answer === 'string' ? answer : JSON.stringify(answer));
  const snapshot = await takeSnapshot(page, data, text => text, 5000);
  // `innerText` is what the image shows: hidden parts are not in it.
  return { snapshot, page, left: await page.locator('body').innerText(), shown: JSON.stringify(snapshot.shown) };
}

const SCREEN = `<nav><a href="/clientes">Clientes</a><ul><li class="dropdown"><a href="#">Persona Inventada</a><a href="/logout">Salir</a></li></ul></nav>
  <main><h1>Clientes activos</h1><p>Saldo de Persona Inventada: $1,200.00</p>
  <label>Oficina <select><option>Sucursal Reservada</option></select></label><input placeholder="Buscar cliente" value="Persona Inventada"><button>Nuevo cliente</button>
  <table><thead><tr><th>Nombre</th><th>Saldo</th></tr></thead><tbody><tr><td>Persona Inventada</td><td><button>Ver a Persona Inventada</button></td></tr></tbody></table></main>`;

describe('snapshot of a section', () => {
  it('keeps what the screen says about itself and covers the records', async () => {
    const { snapshot, left, shown } = await look(SCREEN);
    expect(snapshot.shown).toEqual({ encabezados: [{ text: 'Clientes activos' }], etiquetas: [{ text: 'Oficina' }], campos: [{ text: 'Buscar cliente' }],
      botones: [{ text: 'Nuevo cliente' }], columnas: [{ text: 'Nombre' }, { text: 'Saldo' }] });
    expect(snapshot.image?.subarray(1, 4).toString()).toBe('PNG');
    for (const text of ['Clientes', 'Nuevo cliente', 'Nombre']) expect(left).toContain(text);
    expect(left).toContain('█');
    expect(left.replace(/Sucursal Reservada/, '') + shown).not.toMatch(/Persona|1,200|Reservada/);
  });

  it.each<[string, string, unknown[]]>([
    ['a title that an answer brought', '<h2>Persona Inventada</h2>', [{ filas: [{ titular: 'PERSONA INVENTADA' }] }]],
    ['a name whose parts travel apart', '<h2>Persona Inventada</h2>', [[{ nombre: 'Persona', apellido: 'Inventada' }]]],
    ['a title that contains a record', '<h2>Expediente de Persona Inventada</h2>', [{ cliente: 'Persona Inventada' }]],
    ['any title when an answer cannot be read', '<h2>Persona Inventada</h2>', ['<b>fragmento</b>']],
    ['a title that also is in a row', '<h2>Persona Inventada</h2><table><tr><td>Persona Inventada</td></tr></table>', []],
    ['part of a name that travels longer', '<h2>Persona Inventada</h2>', [{ cliente: 'Persona Inventada Completa' }]],
    ['a title that no answer brought', '<h2>Persona Inventada</h2>', []],
    ['a button and a field', '<button>Ver a Persona Inventada</button><input placeholder="Persona Inventada">', []],
    ['the menu', '<nav><a href="/x">Persona Inventada</a></nav>', []],
    ['a greeting', '<h1>Bienvenida, Persona Inventada</h1>', []],
    ['a title with a value', '<h3>Cliente: Persona Inventada</h3>', []],
    ['cards that repeat', '<div><div class="card"><h3>Persona Inventada</h3></div><div class="card"><h3>Otra Persona</h3></div></div>', []],
    ['the block of the person', '<div class="user-panel"><h4>Persona Inventada</h4></div>', []],
    ['an open component', '<x-ficha></x-ficha><script>document.querySelector("x-ficha").attachShadow({mode:"open"}).innerHTML="<p>Persona Inventada</p>"</script>', []],
  ])('covers %s', async (_name, html, answers) => {
    const { snapshot, page, shown } = await look('<h1>Pantalla</h1>' + html, answers);
    expect(shown).not.toMatch(/Persona/);
    expect(await page.evaluate(() => document.body.innerText + (document.querySelector('x-ficha')?.shadowRoot?.textContent ?? ''))).not.toMatch(/Persona/);
    expect(snapshot.image).toBeDefined();
  });

  it('covers pictures and values when the system forbids inserted styles, and what arrives late', async () => {
    const { snapshot, page } = await look(`<h1>Pantalla</h1><canvas></canvas><input value="Persona Inventada"><p id="tarde"></p>`, [], { 'content-security-policy': "style-src 'none'" });
    expect(snapshot.image).toBeDefined();
    expect(await page.evaluate(async () => {
      document.querySelector('#tarde')!.textContent = 'Persona Inventada';
      await Promise.resolve();
      return [getComputedStyle(document.querySelector('canvas')!).visibility, getComputedStyle(document.querySelector('input')!).webkitTextFillColor, document.querySelector('#tarde')!.textContent];
    })).toEqual(['hidden', 'rgba(0, 0, 0, 0)', '██████']);
  });

  it.each([
    ['a closed component', '<div id="x"></div><script>document.querySelector("#x").attachShadow({mode:"closed"}).innerHTML="<p>Persona Inventada</p>"</script>'],
    ['a page that writes its text back', '<p id="x">Persona Inventada</p><script>const x=document.querySelector("#x");new MutationObserver(()=>{if(x.textContent!=="Persona Inventada")x.textContent="Persona Inventada"}).observe(x,{childList:true,characterData:true,subtree:true})</script>'],
    ['a style that cannot be covered', '<canvas style="visibility:visible!important"></canvas>'],
  ])('keeps no image with %s', async (_name, html) => {
    const { snapshot, shown } = await look('<h1>Pantalla</h1>' + html);
    expect(snapshot.image).toBeUndefined();
    expect(shown).toBe('{"encabezados":[{"text":"Pantalla"}]}');
  });

  it('covers amounts and accounts in a title, always with the same length', async () => {
    const { left, snapshot } = await look('<h1>Pantalla</h1><h2>Saldo 12.50</h2><h2>Cartera 1.2 millones</h2><h3>Cuenta 12-34-56-78-90</h3><p>Uno</p>');
    expect(left.split(/\n+/)).toEqual(['Pantalla', '██████', '██████', '██████', '██████']);
    expect(snapshot.unknown).toBe(3);
  });

  it('shows small icons and no other drawing', async () => {
    const { page, snapshot } = await look('<h1>Pantalla</h1><svg id="icono" width="16" height="16"><path d="M0 0h9v9z"/></svg><svg id="firma" width="200" height="80"><path style="visibility:visible" d="M0 0h99v9z"/></svg>');
    expect(snapshot.image).toBeDefined();
    expect(await page.evaluate(() => ['#icono path', '#firma', '#firma path'].map(item => getComputedStyle(document.querySelector(item)!).visibility))).toEqual(['visible', 'hidden', 'hidden']);
  });

  it('shows a text that the system wrote in its own code', async () => {
    const texts = new ScreenTexts();
    texts.learn('x="Tablero de Zafra"');
    const { page } = await look('');
    await page.setContent('<h1>Tablero de Zafra</h1>');
    expect((await takeSnapshot(page, new PageData(), text => text, 5000, texts)).shown.encabezados).toEqual([{ text: 'Tablero de Zafra' }]);
  });

  it('says which texts belong to a window that nobody opened', async () => {
    const { snapshot } = await look('<h1>Pagos</h1><div class="modal" style="display:none"><h4>Aplicar pago</h4><button>Confirmar</button></div>');
    expect(snapshot.shown).toEqual({ encabezados: [{ text: 'Pagos' }, { text: 'Aplicar pago', hidden: true }], botones: [{ text: 'Confirmar', hidden: true }] });
  });
});
