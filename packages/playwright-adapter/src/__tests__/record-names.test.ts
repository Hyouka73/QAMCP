import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { SqliteKnowledgeAdapter } from '../../../knowledge/dist/index.js';
import { PageData } from '../crawler/page-data.js';
import { ScreenTexts } from '../crawler/screen-words.js';
import { BlackBoxCrawler } from '../crawler/service.js';

let server: Server | undefined;
let folder: string | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>(done => (server ? server.close(() => done()) : done()));
  if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  [server, folder] = [undefined, undefined];
});

/** The page asks for `body` and then runs `code`, where `name` is what the answer brought. */
async function explore(method: 'GET' | 'POST', code: string, body = '{"filas":[{"titular":"Rosalba Inventada"}]}', type = 'application/json') {
  server = createServer((request, response) => {
    if (request.url === '/datos/lista') { response.writeHead(200, { 'content-type': type }).end(body); return; }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<nav id="menu"><a href="/clientes">Clientes</a><a href="/girasoles">Girasoles</a></nav><main id="main"></main>
      <script>(async () => { await fetch('/datos/lista', { method: '${method}', ${method === 'POST' ? "headers: { 'content-type': 'application/json' }, body: '{}'" : ''} }).then(r => r.text());
        const name = 'Rosalba Inventada', menu = document.getElementById('menu'), main = document.getElementById('main'); ${code} })()</script>`);
  });
  await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  folder = mkdtempSync(join(tmpdir(), 'qap-nombres-'));
  const store = new SqliteKnowledgeAdapter(join(folder, 'datos.sqlite'));
  const at = '2026-12-29T00:00:00.000Z';
  const trace = { source: 'synthetic', recorded_by: 'test', recorded_at: at, reason: 'fixture', review: 'unreviewed' as const, evidence_refs: [] };
  const environment = { application_id: 'app', environment_id: 'local', name: 'synthetic', base_url: url, is_production: false, destructive_actions_allowed: false, safe_domains: ['127.0.0.1'] };
  try {
    await store.commit('app', [{ kind: 'application', entity: { application_id: 'app', name: 'App', base_url: url, created_at: at }, expected_revision: 0, trace },
      { kind: 'environment', entity: environment, expected_revision: 0, trace }]);
    const result = await new BlackBoxCrawler(store, { followEntryRedirects: true, writes: { pass: async (_write, _page, send) => send() },
      inventory: { followObservedNavigation: true, noteLinksOnly: true, inspectedPathnames: [], actionPathnames: [] } }).run({ application_id: 'app', environment, target_url: url,
      isolation: 'fresh_anonymous_spa_readonly', authorization: { read_only_acknowledged: true, navigation_urls: [url], allowed_ips: ['127.0.0.1'] } });
    expect(result.routes[0].state, JSON.stringify(result.warnings)).toBe('visited');
    return result;
  } finally { store.close(); }
}
const kept = () => readdirSync(folder!).map(name => readFileSync(join(folder!, name), 'latin1')).join('\n');

describe('a name that an answer brought', () => {
  it.each<[string, string]>([
    ['a link that opens nothing', "menu.insertAdjacentHTML('beforeend', `<a href=\"#\">${name}</a>`)"],
    ['a link inside the page', "menu.insertAdjacentHTML('beforeend', `<a href=\"#ficha\">Ver a Rosalba</a>`)"],
    ['a menu that unfolds', "menu.insertAdjacentHTML('beforeend', `<ul><li><button aria-expanded=\"false\">${name}</button></li></ul>`)"],
    ['a link to a known section', "main.insertAdjacentHTML('beforeend', `<a href=\"/clientes\">${name}</a>`); menu.querySelector('a').remove()"],
    ['a menu link to a section', "menu.insertAdjacentHTML('beforeend', `<a href=\"/cobranza\">R. Inventada</a>`)"],
    ['a link with parameters', "menu.insertAdjacentHTML('beforeend', `<a href=\"/clientes?ver=si\">${name}</a>`)"],
    ['a link to another site', "menu.insertAdjacentHTML('beforeend', `<a href=\"https://otro.invalid/\">${name}</a>`)"],
    ['its own address', "main.insertAdjacentHTML('beforeend', `<a href=\"/clientes/rosalba-inventada\">Ver</a>`)"],
    ['its own address in the menu', "menu.insertAdjacentHTML('beforeend', `<a href=\"/clientes/Rosalba%20Inventada\">${name}</a>`)"],
    ['an address without separators', "menu.insertAdjacentHTML('beforeend', `<a href=\"/clientes/rosalbainventada\">Ver</a><a href=\"/clientes/rinventada\">Ver</a><a href=\"/clientes/RosalbaInventada/ficha\">Ver</a>`)"],
    ['an address with parameters', "main.insertAdjacentHTML('beforeend', `<a href=\"/clientes/ver?nombre=rosalba-inventada\">${name}</a>`)"],
    ['a row with a link that opens nothing', "main.insertAdjacentHTML('beforeend', `<table class=\"menu\"><tr><th>N</th></tr><tr><td><a href=\"#\">${name}</a></td></tr></table>`)"],
    ['a row inside a block that looks like a menu', "main.insertAdjacentHTML('beforeend', `<div class=\"navbar\"><table><tr><th>N</th></tr><tr><td><a href=\"#\">${name}</a><a href=\"/clientes?id=9\">${name}</a></td></tr></table></div>`)"],
    ['a grid and a list of cards', "main.insertAdjacentHTML('beforeend', `<div role=\"grid\" class=\"menu\"><div role=\"row\"><a href=\"/clientes\">${name}</a></div></div><section class=\"drawer\"><div onclick=\"1\">${name}</div></section>`)"],
    ['a block of the menu with code', "menu.insertAdjacentHTML('beforeend', `<div role=\"menuitem\" title=\"${name}\"></div><span role=\"button\">${name}</span><a href=\"javascript:void(0)\">${name}</a>`)"],
    ['a name without room or with unseen marks', "menu.insertAdjacentHTML('beforeend', `<a href=\"#\">Rosal…</a><a href=\"#\">Rosal\u00ADba In\u200Bventada</a><a href=\"#\">ROSALBÁ</a>`)"],
    ['a picture', "menu.insertAdjacentHTML('beforeend', `<a href=\"/cobranza\"><img alt=\"${name}\"></a>`)"],
    ['a request that QAP blocks', "await fetch('/clientes/rosalba-inventada/borrar', { method: 'DELETE' }).catch(() => 0); await fetch('/rosalba/pagar').catch(() => 0)"],
    ['a name that is only a label', "menu.insertAdjacentHTML('beforeend', `<a href=\"/cobranza\" aria-label=\"${name}\"><i></i></a>`)"],
  ])('is not written down from %s, with a read or with an accepted query', async (_case, code) => {
    for (const method of ['GET', 'POST'] as const) {
      const result = await explore(method, code);
      expect(JSON.stringify(result) + kept()).not.toMatch(/Rosalba|Inventada/i);
      // What the system says about itself stays, and the place is still noted.
      expect(result.routes.map(route => route.link_name)).toContain('Girasoles');
      expect(result.routes.map(route => route.observed_public_pathname)).toContain('/clientes');
      server!.closeAllConnections();
      await new Promise<void>(done => server!.close(() => done()));
      rmSync(folder!, { recursive: true, force: true, maxRetries: 5 });
      [server, folder] = [undefined, undefined];
    }
  }, 120_000);

  it.each<[string, string]>([
    ['its rows', '<table><tr><td>Rosalba Inventada</td></tr></table>'],
    ['a text for its code', '<script type="application/json">{"titular":"Rosalba Inventada"}</script>'],
    ['a value of its code', '<script>window.__estado = {"titular":"Rosalba Inventada"};</script>'],
    ['an attribute', `<div data-page='{"props":{"titular":"Rosalba Inventada"}}'></div>`],
  ])('is recognized when the page already held it in %s', async (_case, held) => {
    const result = await explore('GET', `main.innerHTML = ${JSON.stringify(held).replaceAll('</', '<\\/')};
      menu.insertAdjacentHTML('beforeend', '<a href="#">Ver a Rosalba</a><a href="/clientes/rosalba-inventada">Ver</a>')`, '[]');
    expect(JSON.stringify(result) + kept()).not.toMatch(/Rosalba|Inventada/i);
  }, 60_000);

  it('leaves the addresses that the system wrote in its code', () => {
    const [data, system] = [new PageData(), new ScreenTexts()];
    data.add('{"menu":[{"ruta":"/tablero-judicial"}],"cliente":{"id":17,"nombre":"Rosalba"}}');
    expect(data.coverAddress('/tablero-judicial', system)).toBe('/{…}');
    system.learn(`const rutas = ['/tablero-judicial', '/judicial/'], ciudad = 'Rosalba'`);
    expect(['/tablero-judicial', '/judicial/rosalba', '/rosalba', '/clientes/17', '/clientes/18'].map(path => data.coverAddress(path, system)))
      .toEqual(['/tablero-judicial', '/judicial/{…}', '/{…}', '/clientes/{…}', '/clientes/18']);
  });

  it('keeps only the fixed words of a screen when the answer cannot be read', async () => {
    const result = await explore('GET', "menu.insertAdjacentHTML('beforeend', `<a href=\"#\">${name}</a>`)", 'Um9zYWxiYSBJbnZlbnRhZGE', 'text/plain');
    expect(JSON.stringify(result) + kept()).not.toMatch(/Rosalba|Inventada/i);
    expect(result.routes.map(route => route.link_name).filter(Boolean)).toEqual(['Clientes']);
    // The other section is counted, without its address.
    expect(result.routes.map(route => route.observed_public_pathname)).toEqual(['/', '/clientes', undefined]);
  }, 60_000);

  it('reads the words of a piece of page', async () => {
    const result = await explore('GET', "menu.insertAdjacentHTML('beforeend', `<a href=\"#\">${name}</a>`)", '<b title="Rosalba">Inventada</b>', 'text/html');
    expect(JSON.stringify(result) + kept()).not.toMatch(/Rosalba|Inventada/i);
    expect(result.routes.map(route => route.link_name)).toContain('Girasoles');
  }, 60_000);

  it('is recognized however the answer carries it', () => {
    const mayName = (answer: unknown, text: string) => { const data = new PageData(); data.add(typeof answer === 'string' ? answer : JSON.stringify(answer)); return data.mayName(text); };
    for (const answer of [{ a: 'ROSALBA' }, { a: [{ b: 'Lic. Rosalba Inventada Tercera' }] }, { 'Rosalba Inventada': 3 }, { a: 'Rosalb&aacute;' }, { a: 'Rosalb&#225;' }, { a: 'Rosalb%C3%A1%20I' }, { a: '{"b":"Rosalba"}' }, 'mostrar({"a":"Rosalb\\u00e1"})', '<td>Rosalba</td>', { html: `<a href="#">Rosalbá</a>${' '.repeat(300)}` }, '\uFEFF{"a":"rosalba"}'])
      expect(mayName(answer, 'Ver a Rosalbá'), JSON.stringify(answer)).toBe(true);
    expect(mayName({ folio: 781 }, 'Contrato 781')).toBe(true);
    // A menu that travels as data keeps the names that cannot be of a person.
    for (const text of ['Clientes', 'Solicitudes de crédito', 'Girasoles']) expect(mayName({ menu: ['Clientes', 'Solicitudes de crédito'], titular: 'Rosalba' }, text)).toBe(false);
    const data = new PageData();
    data.add('OK');
    expect(data.mayName('Girasoles')).toBe(false);
    data.add('\uFFFD\u0001');
    expect([data.mayName('Girasoles'), data.mayName('Clientes')]).toEqual([true, false]);
    data.startSection();
    expect(data.mayName('Girasoles')).toBe(false);
  });
});
