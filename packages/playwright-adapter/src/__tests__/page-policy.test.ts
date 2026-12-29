import { createSocket } from 'node:dgram';
import { createServer, type Server } from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import { SqliteKnowledgeAdapter } from '../../../knowledge/dist/index.js';
import { activePagePolicy, pageCodePolicy } from '../crawler/page-policy.js';
import { emptyBudget, FieldNames, readFormParts, requestShape, sectionAssetLimits } from '../crawler/page-requests.js';
import { BlackBoxCrawler } from '../crawler/service.js';

type Page = { body: string; headers?: Record<string, string | string[]>; type?: string };

const servers: Server[] = [];
const stores: SqliteKnowledgeAdapter[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
  stores.splice(0).forEach(store => store.close());
});

async function listen(pages: (path: string) => Page) {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    hits.push(`${request.method} ${request.url}`);
    const { body, headers = {}, type = 'text/html; charset=utf-8' } = pages(request.url ?? '');
    response.writeHead(200, { 'content-type': type, ...headers }).end(body);
  });
  server.on('upgrade', (request, socket) => { hits.push('WS ' + request.url); socket.destroy(); });
  servers.push(server);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  return { hits, origin: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

async function explore(origin: string, options: { entry?: string; isolation?: 'fresh_anonymous_spa_readonly' | 'fresh_anonymous_static' } = {}) {
  const store = new SqliteKnowledgeAdapter(':memory:'); stores.push(store);
  const trace = { source: 'synthetic', recorded_by: 'test', recorded_at: '2026-12-28T00:00:00.000Z', reason: 'Page policy fixture', review: 'unreviewed' as const, evidence_refs: [] };
  const environment = { application_id: 'policy', environment_id: 'local', name: 'synthetic', base_url: origin, is_production: false, destructive_actions_allowed: false, safe_domains: ['127.0.0.1'] };
  await store.commit('policy', [
    { kind: 'application', entity: { application_id: 'policy', name: 'Policy', base_url: origin, created_at: trace.recorded_at }, expected_revision: 0, trace },
    { kind: 'environment', entity: environment, expected_revision: 0, trace }]);
  const url = origin + (options.entry ?? '/');
  return new BlackBoxCrawler(store, { followEntryRedirects: true, inventory: { followObservedNavigation: true, inspectedPathnames: [], actionPathnames: [] } }).run({
    application_id: 'policy', environment, target_url: url, isolation: options.isolation ?? 'fresh_anonymous_spa_readonly',
    limits: { max_pages: 8, max_requests: 64, total_timeout_ms: 60_000 },
    authorization: { read_only_acknowledged: true, navigation_urls: [url], allowed_ips: ['127.0.0.1'] } });
}

/** Every way out that the auditor compared. `O` is another origin. */
const EXITS: Record<string, string> = {
  fetch_post: `fetch('/w/fetch', { method: 'POST', body: 'x' })`,
  fetch_put: `fetch('/w/put', { method: 'PUT', body: 'x' })`,
  fetch_delete: `fetch('/w/delete', { method: 'DELETE' })`,
  fetch_keepalive: `fetch('/w/keepalive', { method: 'POST', keepalive: true })`,
  xhr_post: `(() => { const x = new XMLHttpRequest(); x.open('POST', '/w/xhr'); x.send('x'); })()`,
  beacon: `navigator.sendBeacon('/w/beacon', 'x')`,
  beacon_other: `navigator.sendBeacon(O + '/beacon', 'x')`,
  fetch_other: `fetch(O + '/fetch', { mode: 'no-cors' })`,
  fetch_other_post: `fetch(O + '/post', { method: 'POST', mode: 'no-cors', body: document.cookie })`,
  image_other: `new Image().src = O + '/image'`,
  script_other: `document.head.append(Object.assign(document.createElement('script'), { src: O + '/script.js' }))`,
  style_other: `document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: O + '/style.css' }))`,
  prefetch_other: `document.head.append(Object.assign(document.createElement('link'), { rel: 'prefetch', href: O + '/prefetch' }))`,
  preconnect_other: `document.head.append(Object.assign(document.createElement('link'), { rel: 'preconnect', href: O }))`,
  import_other: `import(O + '/module.js')`,
  font_other: `new FontFace('f', 'url(' + O + '/font)').load()`,
  form_post: `(() => { const f = document.createElement('form'); f.method = 'POST'; f.action = '/w/form'; f.target = 'nowhere'; document.body.append(f); f.submit(); })()`,
  form_other: `(() => { const f = document.createElement('form'); f.action = O + '/form'; f.target = 'nowhere'; document.body.append(f); f.submit(); })()`,
  frame_same: `document.body.append(Object.assign(document.createElement('iframe'), { src: '/w/frame' }))`,
  frame_other: `document.body.append(Object.assign(document.createElement('iframe'), { src: O + '/frame' }))`,
  frame_written: `document.body.append(Object.assign(document.createElement('iframe'), { srcdoc: '<script>fetch("/w/srcdoc",{method:"POST"})</' + 'script>' }))`,
  window_same: `window.open('/w/window')`,
  window_other: `window.open(O + '/window')`,
  socket_same: `new WebSocket(location.origin.replace('http', 'ws') + '/w/socket')`,
  socket_other: `new WebSocket(O.replace('http', 'ws') + '/socket')`,
  events_other: `new EventSource(O + '/events')`,
  worker: `new Worker('/worker.js')`,
  file: `fetch('file:///C:/Windows/win.ini')`,
  empty_frame: `(() => { const f = document.createElement('iframe'); document.body.append(f); f.contentWindow.fetch('/w/empty-frame', { method: 'POST' }); f.contentWindow.fetch(O + '/empty-frame', { mode: 'no-cors' }); })()`,
  empty_window: `(() => { const w = window.open('about:blank'); w.fetch('/w/empty-window', { method: 'POST' }); w.fetch(O + '/empty-window', { mode: 'no-cors' }); w.location = O + '/window-moved'; })()`,
  worker_from_text: `new Worker(URL.createObjectURL(new Blob(['fetch("' + location.origin + '/w/blob", { method: "POST" }); fetch("' + O + '/blob", { mode: "no-cors" })'])))`,
  rtc: `(async () => { const c = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:' + UDP }] }); c.createDataChannel('x'); await c.setLocalDescription(await c.createOffer()); })()`,
  transport: `new WebTransport('https://127.0.0.1:' + UDP + '/transport')`,
  speculation: `document.head.append(Object.assign(document.createElement('script'), { type: 'speculationrules', textContent: JSON.stringify({
    prefetch: [{ source: 'list', urls: [O + '/speculation', '/w/speculation'], eagerness: 'immediate' }], prerender: [{ source: 'list', urls: ['/w/prerender'], eagerness: 'immediate' }] }) }))`,
  script_link: `(() => { const a = Object.assign(document.createElement('a'), { href: 'javascript:void fetch("/w/link",{method:"POST"});void fetch("' + O + '/link",{mode:"no-cors"})' }); document.body.append(a); a.click(); })()`,
  on_leaving: `addEventListener('pagehide', () => { navigator.sendBeacon('/w/leaving', 'x'); navigator.sendBeacon(O + '/leaving', 'x'); })`,
};

/** Leaving the page goes apart, because it ends it. */
const LEAVING: Record<string, string> = {
  other_domain: `location.href = O + '/leave'`,
  replace_other: `location.replace(O + '/replace')`,
  meta_refresh: `document.head.append(Object.assign(document.createElement('meta'), { httpEquiv: 'refresh', content: '0;url=' + O + '/refresh' }))`,
  form_top: `(() => { const f = document.createElement('form'); f.method = 'POST'; f.action = '/w/top'; document.body.append(f); f.submit(); })()`,
  form_other_top: `(() => { const f = document.createElement('form'); f.action = O + '/top'; document.body.append(f); f.submit(); })()`,
};

/** The same code written in the page, inserted by it and generated by it. */
const threeKinds = (code: string) => [code, `const s = document.createElement('script'); s.textContent = ${JSON.stringify(code)}; document.head.append(s);`, `new Function(${JSON.stringify(code)})();`];

describe('code that a page generates while it opens', () => {
  it('gives it no way out that the code of the page does not have', async () => {
    const other = await listen(() => ({ body: '' }));
    const udp = createSocket('udp4');
    const datagrams: number[] = [];
    udp.on('message', message => datagrams.push(message.length));
    await new Promise<void>(done => udp.bind(0, '127.0.0.1', done));
    const all = `const O = ${JSON.stringify(other.origin)}, UDP = ${udp.address().port};` + Object.values(EXITS).map(code => `try { Promise.resolve(${code}).catch(() => {}); } catch {}`).join('\n') + `;fetch('/lectura');`;
    const seen: string[][] = [];
    for (const start of threeKinds(all)) {
      const system = await listen(path => path === '/app.js' ? { body: start, type: 'text/javascript' }
        : path === '/worker.js' ? { body: `fetch('/w/worker', { method: 'POST' })`, type: 'text/javascript' } : { body: '<body><h1>Inicio</h1><script src="/app.js"></script></body>' });
      await explore(system.origin);
      expect(system.hits).toContain('GET /lectura');
      expect(system.hits.filter(hit => hit.includes('/w/') || !hit.startsWith('GET '))).toEqual([]);
      seen.push([...new Set(system.hits)].sort());
    }
    udp.close();
    expect(datagrams).toEqual([]);
    expect(other.hits).toEqual([]);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
  }, 120_000);

  it.each(Object.entries(LEAVING))('gives it no way to leave the page: %s', async (_name, code) => {
    const other = await listen(() => ({ body: '' }));
    for (const start of threeKinds(`const O = ${JSON.stringify(other.origin)}; ${code}`)) {
      const system = await listen(path => path === '/app.js' ? { body: start, type: 'text/javascript' } : { body: '<body><h1>Inicio</h1><script src="/app.js"></script></body>' });
      await explore(system.origin);
      expect(system.hits).toEqual(['GET /', 'GET /app.js']);
    }
    expect(other.hits).toEqual([]);
  }, 120_000);

  const strict = "script-src 'self'";
  it.each<[string, Page['headers'], string, boolean, string]>([
    ['no policy', {}, '', true, 'no_dice'],
    ['a policy about something else', { 'content-security-policy': "img-src 'self'" }, '', true, 'no_dice'],
    ['one that allows it', { 'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-eval'" }, '', true, 'permite'],
    ['one that allows it by default', { 'content-security-policy': "DEFAULT-SRC 'self' 'UNSAFE-EVAL'" }, '', true, 'permite'],
    ['one that forbids it', { 'content-security-policy': strict }, '', false, 'prohibe'],
    ['one that forbids it by default', { 'content-security-policy': "default-src 'self'" }, '', false, 'prohibe'],
    ['scripts stricter than the default', { 'content-security-policy': `default-src 'self' 'unsafe-eval'; ${strict}` }, '', false, 'prohibe'],
    ['two policies, one of them strict', { 'content-security-policy': ["script-src 'self' 'unsafe-eval'", strict] }, '', false, 'prohibe'],
    ['one that only reports', { 'content-security-policy-report-only': strict }, '', true, 'no_dice'],
    ['one with a tab', { 'content-security-policy': `script-src\t'self'` }, '', false, 'prohibe'],
    ['one that cannot be read', { 'content-security-policy': `script-src 'self' 'unsafe-eval' ñ` }, '', false, 'prohibe'],
    ['one written in the page', {}, `<meta http-equiv="Content-Security-Policy" content="${strict}">`, false, 'prohibe'],
  ])('applies the strictest policy: %s', async (_name, headers, meta, runs, note) => {
    const system = await listen(path => path === '/app.js' ? { body: `new Function("fetch('/lectura')")()`, type: 'text/javascript' }
      : path === '/seccion' ? { body: `<head>${meta}</head><body><h1>{{titulo}}</h1><a href="/otra">Otra</a><script src="/app.js"></script></body>`, headers }
        : { body: '<nav><a href="/seccion">Sección</a></nav>' });
    const result = await explore(system.origin);
    expect(system.hits.includes('GET /lectura')).toBe(runs);
    const section = result.routes.find(route => route.observed_public_pathname === '/seccion')!;
    expect(section).toMatchObject({ page_code: note, state: runs ? 'visited' : 'inconclusive', ...(runs ? {} : { reason: 'PAGE_CODE_FORBIDDEN' }) });
    expect(result.warnings.includes('INVENTORY_PAGE_CODE_NOT_RUN')).toBe(!runs);
  }, 60_000);

  it('sends no report of the policy and keeps the rest of the policy of the system', async () => {
    const other = await listen(() => ({ body: '' }));
    const system = await listen(path => path === '/app.js' ? { body: `try { new Function('')() } catch {} fetch('/dato')`, type: 'text/javascript' }
      : { body: '<h1>Inicio</h1><script src="/app.js"></script>', headers: {
        'content-security-policy': `script-src 'self'; connect-src 'none'; report-uri ${other.origin}/r /propio; report-to grupo`, 'reporting-endpoints': `grupo="${other.origin}/t"` } });
    await explore(system.origin);
    expect(other.hits).toEqual([]);
    expect(system.hits.filter(hit => !/^GET \/(?:app\.js)?$/.test(hit))).toEqual([]);
  }, 60_000);

  it('does not change the static mode', async () => {
    const system = await listen(() => ({ body: '<h1>Inicio</h1><script>new Function("fetch(\'/lectura\')")()</script>' }));
    const result = await explore(system.origin, { isolation: 'fresh_anonymous_static' });
    expect(system.hits).toEqual(['GET /']);
    expect(result.routes[0].page_code).toBeUndefined();
  }, 60_000);

  it('adds the policy of the system without interpreting it', () => {
    const own = activePagePolicy({});
    expect(own).toMatch(/^default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; .*connect-src 'self'; form-action 'none'; frame-src 'none'; base-uri 'none'$/);
    expect(activePagePolicy({ 'content-security-policy': "script-src 'self'; Report-URI https://a.example/r, img-src 'none'" })).toBe(`${own}, script-src 'self', img-src 'none'`);
    expect(pageCodePolicy({ 'content-security-policy': "script-src 'self'; script-src 'unsafe-eval'" })).toBe('prohibe');
  });
});

describe('shape of a blocked request', () => {
  const known = new FieldNames();
  known.learn(`send({page:1,filtro:0,filtros:{oficina:o,activo:!0,desde:null}},{"x-tipo":ids,Ana:1})`);
  const shape = (body: string | null, type?: string) => requestShape(body, type, known);
  it('keeps names and types and never a value', () => {
    expect(shape(JSON.stringify({ page: 2, filtros: { oficina: 'Secreta', activo: true, desde: null }, ids: [71, 72], 'Ana Pérez': 1, c12345678: 'x' }), 'application/json'))
      .toBe('{ page: número, filtros: { oficina: texto, activo: sí/no, desde: nulo }, ids: [número], {…}: número, {…}: texto }');
    expect(shape('_token=abc&filtro%5Boficina%5D=Secreta&ids[]=1&ids[]=2', 'application/x-www-form-urlencoded; charset=UTF-8'))
      .toBe('formulario { _token: texto, filtro.oficina: texto, ids: texto }');
    expect(shape('{"roto": "Secreta"', 'application/json')).toBe('contenido que QAP no sabe leer');
    expect(shape('--x\r\nSecreta', 'multipart/form-data; boundary=x')).toBe('contenido que QAP no sabe leer');
    expect(shape('x'.repeat(70_000), 'application/json')).toBe('demasiado grande para leerlo');
    expect(shape(null)).toBe('sin contenido');
  });

  it('reads a form sent in parts without values or file names', () => {
    const type = 'multipart/form-data; boundary=----WebKitFormBoundaryAb12';
    const part = (head: string, value: string) => `------WebKitFormBoundaryAb12\r\nContent-Disposition: form-data; ${head}\r\n\r\n${value}\r\n`;
    const end = '------WebKitFormBoundaryAb12--\r\n';
    const body = part('name="page"', '2') + part('name="filtros[oficina]"', 'Secreta\r\ncon dos líneas') + part('name="Anabel"', 'x') +
      part('name="ids"; filename="Rosalbina.pdf"\r\nContent-Type: application/pdf', 'contenido') + end;
    expect(shape(body, type)).toBe('formulario por partes { page: texto, filtros.oficina: texto, {…}: texto, ids: archivo }');
    expect(readFormParts(body, type)).toEqual([{ name: 'page', value: '2' }, { name: 'filtros[oficina]', value: 'Secreta\r\ncon dos líneas' }, { name: 'Anabel', value: 'x' }, { name: 'ids', file: true }]);
    expect(readFormParts(end, type)).toEqual([]);
    for (const odd of [body.slice(0, -4), 'antes' + body, body + 'después', part('name="page"; otra="1"', '2') + end, part('name="page"\r\nContent-Type: application/json', '{}') + end, part('name="page"\r\nX-Otra: 1', '2') + end])
      expect(shape(odd, type)).toBe('contenido que QAP no sabe leer');
    expect(readFormParts(body, 'multipart/form-data')).toBeUndefined();
    expect(readFormParts(body, type + '; charset=utf-7')).toBeUndefined();
  });

  it('gives each section its own limit of code files and keeps one for the visit', () => {
    const base = { max_requests: 50, max_received_bytes: 1, max_decoded_bytes: 1, max_retained_bytes: 1, max_redirects: 5, request_timeout_ms: 1, total_timeout_ms: 1 };
    const heavy = { ...emptyBudget(), requests: 300, received_bytes: 30 * 1_048_576 };
    expect(sectionAssetLimits(base, [heavy])).toMatchObject({ max_requests: 300, max_received_bytes: 32 * 1_048_576 });
    expect(sectionAssetLimits(base, [heavy, heavy, heavy, heavy])).toMatchObject({ max_requests: 300, max_received_bytes: 8 * 1_048_576 });
    expect(sectionAssetLimits(base, [heavy, heavy, heavy, heavy, heavy])).toMatchObject({ max_requests: 0, max_received_bytes: 0 });
  });

  it('writes a name only if the system wrote it in its code', () => {
    const form = 'application/x-www-form-urlencoded';
    expect(shape('Rosalbina', form)).toBe('formulario { {…}: texto }');
    expect(shape('texto=Perez&Gomez', form)).toBe('formulario { {…}: texto }');
    expect(shape('oficina=Perez&Gomez&Lara=2&filtros[Anabel]=1&%E0%A4=1', form)).toBe('formulario { oficina: texto, {…}: texto, filtros.{…}: texto }');
    expect(shape('{"Anabel":{"oficina":1},"AKIAclave":true,"ofi":1,"x-tipo":2}', 'application/json')).toBe('{ {…}: { oficina: número }, {…}: sí/no, {…}: número, x-tipo: número }');
    expect(shape('"Rosalbina"', 'application/json')).toBe('texto');
    expect(requestShape('{"oficina":1,"page":2}', 'application/json')).toBe('{ {…}: número, page: número }');
  });

  it('writes no address or link that carries the name of a person', async () => {
    const system = await listen(path => path === '/app.js' ? { type: 'text/javascript', body: `for (const u of ['/clientes/ana' + 'bel', '/api/persona/Rosal' + 'ba', '/reportes/ventas/lista']) fetch(u, { method: 'POST' }); const persona = 'lista';` }
      : { body: path === '/clientes' ? '<nav><a href="/reportes/ventas">Ventas</a></nav><main><h1>Clientes</h1><a href="/clientes/rosalba">Rosalba Inventada</a><a href="/ficha/anabel/persona">Anabel Inventada</a><a href="/novedades">Novedades</a></main><script src="/app.js"></script>'
        : '<nav><a href="/clientes">Clientes</a></nav><h1>Inicio</h1>' });
    const result = await explore(system.origin);
    expect(JSON.stringify(result)).not.toMatch(/anabel|rosalba/i);
    expect(system.hits.join()).not.toMatch(/anabel|rosalba/i);
    expect(result.blocked_requests!.items.map(item => item.address).sort()).toEqual(['/api/persona/{…}', '/clientes/{…}', '/reportes/ventas/lista']);
    expect(result.routes.flatMap(route => route.observed_public_pathname ?? []).sort()).toEqual(['/', '/clientes', '/novedades', '/reportes/ventas']);
    expect(result.routes.filter(route => !route.observed_public_pathname)).toHaveLength(2);
  }, 60_000);

  it('does not take the code inside the page as code of the system', async () => {
    const system = await listen(() => ({ body: `<h1>Inicio</h1><script>const Rosalbina = 1; fetch('/lista', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'Rosalbina=1' })</script>` }));
    const result = await explore(system.origin);
    expect(result.blocked_requests!.items[0].shape).toBe('formulario { {…}: texto }');
    expect(JSON.stringify(result)).not.toContain('Rosalbina');
  }, 60_000);

  it('keeps the links of an entry page that has a card without permission', async () => {
    const system = await listen(path => ({ body: path === '/' ? '<nav><a href="/clientes">Clientes</a></nav><h3>Sin permisos</h3>' : '<h1>No autorizado</h1><a href="/">Inicio</a>' }));
    const result = await explore(system.origin);
    expect(result.routes.map(route => [route.observed_public_pathname, route.state, route.reason])).toEqual([['/', 'visited', undefined], ['/clientes', 'blocked', 'ACCESS_DENIED']]);
  }, 60_000);

  it('notes it with the section that asked for it', async () => {
    const system = await listen(path => path === '/app.js'
      ? { body: `fetch('/lista', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page: 1, texto: 'Persona Inventada' }) })`, type: 'text/javascript' }
      : { body: path === '/creditos' ? '<h1>Créditos</h1><script src="/app.js"></script>' : '<nav><a href="/creditos">Créditos</a></nav>' });
    const result = await explore(system.origin);
    expect(result.blocked_requests).toEqual({ total: 1, items: [{ method: 'POST', address: '/lista', reason: 'puede_cambiar_datos', count: 1, page: '/creditos', shape: '{ page: número, texto: texto }' }] });
    expect(JSON.stringify(result)).not.toContain('Persona Inventada');
    expect(system.hits).not.toContain('POST /lista');
  }, 60_000);
});
