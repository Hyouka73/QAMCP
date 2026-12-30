import { createServer, type Server } from 'node:http';

import { chromium, type Browser } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { PageData } from '../crawler/page-data.js';
import { takeSnapshot } from '../crawler/page-snapshot.js';
import { ScreenTexts } from '../crawler/screen-words.js';

const servers: Server[] = [];
let browser: Browser;
beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
afterAll(async () => { await browser.close(); });
afterEach(async () => { for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); } });

async function look(html: string, answers: unknown[] = [], headers: Record<string, string> = {}, code = '') {
  const server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }).end('<!doctype html>' + html); });
  servers.push(server);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
  const data = new PageData();
  for (const answer of answers) data.add(typeof answer === 'string' ? answer : JSON.stringify(answer));
  const system = new ScreenTexts();
  system.learn(code);
  const snapshot = await takeSnapshot(page, data, text => text, 5000, system);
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

  const WHO = 'Rosalba Zepeda $ 48,250.00';
  const shadow = (host: string, inner = `<p>${WHO}</p>`) => `<script>document.querySelector('${host}').attachShadow({mode:'open'}).innerHTML=${JSON.stringify(inner)}</script>`;
  it.each([
    ['loose text in a submenu', `<nav><ul><li>Clientes<ul>${WHO}</ul></li></ul></nav>`],
    ['a block in a submenu', `<nav><ul><li>Clientes<ul><div>${WHO}</div></ul></li></ul></nav>`],
    ['a group in an item of the menu', `<nav><div role="menuitem">Clientes<div role="group"><span>${WHO}</span></div></div></nav>`],
    ['a menu inside a button of the menu', `<nav><button>Clientes<span role="menu">${WHO}</span></button></nav>`],
    ['an open list in a label', `<label>Oficina<select size="3"><option>${WHO}</option></select></label>`],
    ['a list of several in a label', `<label>Oficina<select multiple><optgroup label="${WHO}"><option label="${WHO}">x</option></optgroup></select></label>`],
    ['an open list whose options have their own color', `<style>option{color:red!important;-webkit-text-fill-color:red!important}</style><label>Oficina<select size="3"><option>${WHO}</option></select></label>`],
    ['a long field in a label', `<label>Nota<textarea>${WHO}</textarea></label>`],
    ['a component in a button', `<button>Guardar<x-uno></x-uno></button>${shadow('x-uno')}`],
    ['a component in a title', `<h2>Clientes<x-uno></x-uno></h2>${shadow('x-uno')}`],
    ['a component in the menu', `<nav><a href="/c">Clientes<x-uno></x-uno></a></nav>${shadow('x-uno')}`],
    ['a component in a column', `<table><tr><th>Nombre<x-uno></x-uno></th></tr></table>${shadow('x-uno')}`],
    ['a component inside another', `<h2>Clientes<x-uno></x-uno></h2>${shadow('x-uno', '<h3>Saldo<x-dos></x-dos></h3>')}<script>document.querySelector('x-uno').shadowRoot.querySelector('x-dos').attachShadow({mode:'open'}).innerHTML='<b>${WHO}</b>'</script>`],
    ['a title that is itself a component', `<h2 id="t">Clientes</h2>${shadow('#t', `<slot></slot><i>${WHO}</i>`)}`],
    ['a style that is shown as text', `<h2>Clientes<style style="display:block">/* ${WHO} */</style></h2>`],
  ])('covers %s and keeps the name around it', async (_name, html) => {
    const { snapshot, page, shown } = await look('<h1>Pantalla</h1>' + html);
    expect(snapshot.image).toBeDefined();
    expect(shown).not.toMatch(/Rosalba|48,250/);
    const inSight = await page.evaluate(() => {
      const found: string[] = [];
      const visit = (root: Document | ShadowRoot) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const parent = walker.currentNode.parentElement;
          if (!parent || (parent.tagName !== 'SCRIPT' && parent.getClientRects().length > 0 && getComputedStyle(parent).visibility === 'visible')) found.push(walker.currentNode.textContent ?? '');
        }
        for (const el of Array.from(root.querySelectorAll('*'))) {
          if (el.shadowRoot) visit(el.shadowRoot);
          if (el.matches('option,optgroup') && getComputedStyle(el).webkitTextFillColor !== 'rgba(0, 0, 0, 0)') found.push(el.getAttribute('label') ?? '');
        }
      };
      visit(document);
      return found.join(' ');
    });
    expect(inSight).not.toMatch(/Rosalba|48,250/);
    expect(inSight).toMatch(/Clientes|Oficina|Nota|Guardar|Nombre/);
  });

  it.each([
    ['a text painted by the style sheet', `<style>#x::before{content:"${WHO}"!important}</style><p id="x"></p>`, true],
    ['a photo painted by the style sheet', '<style>#x{background-image:url(/foto.png)!important;width:200px;height:200px}</style><div id="x"></div>', true],
    ['a photo in the place of a block', '<style>#x{content:url(/foto.png)!important}</style><div id="x"></div>', true],
    ['a photo in the place of a block that nothing can cover', '<div style="content:url(/foto.png)!important">x</div>', false],
    ['the shadow of a field', '<style>#x{text-shadow:0 0 1px red!important;-webkit-text-stroke:1px red!important}</style><input id="x" value="Persona">', true],
    ['a photo that nothing can cover', '<div style="background-image:url(/foto.png)!important;width:200px;height:200px"></div>', false],
    ['the shadow of a field that nothing can cover', '<input style="text-shadow:0 0 1px red!important" value="Persona">', false],
    ['a text painted above everything', `<style>@layer a{#x::before{content:"${WHO}"!important}}</style><p id="x"></p>`, false],
    ['the marks of a list', `<style>@counter-style z{system:cyclic;symbols:"${WHO}"}li{list-style:z}</style><ul><li></li></ul>`, true],
  ])('is not fooled by important styles: %s', async (_name, html, covered) => {
    const { snapshot, page } = await look('<h1>Pantalla</h1>' + html);
    expect(snapshot.image !== undefined).toBe(covered);
    if (covered) expect(await page.evaluate(() => { const el = document.querySelector('#x,li')!; const style = getComputedStyle(el);
      return [getComputedStyle(el, '::before').content.replace(/^none$/, '""'), style.backgroundImage, style.textShadow, getComputedStyle(el, '::marker').color.replace(/^rgb\(.*/, el.matches('li') ? 'a la vista' : 'rgba(0, 0, 0, 0)')]; }))
      .toEqual(['""', 'none', 'none', 'rgba(0, 0, 0, 0)']);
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
    const { snapshot } = await look('<h1>Tablero de Zafra</h1><h2>Zafra de Tablero</h2>', [], {}, 'x="Tablero de Zafra"');
    expect(snapshot.shown.encabezados).toEqual([{ text: 'Tablero de Zafra' }]);
  });

  it('says which texts belong to a window that nobody opened', async () => {
    const { snapshot } = await look('<h1>Pagos</h1><div class="modal" style="display:none"><h4>Aplicar pago</h4><button>Confirmar</button></div>');
    expect(snapshot.shown).toEqual({ encabezados: [{ text: 'Pagos' }, { text: 'Aplicar pago', hidden: true }], botones: [{ text: 'Confirmar', hidden: true }] });
  });
});
