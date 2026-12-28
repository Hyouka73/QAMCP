import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { acceptInstalledBrowser, ownBrowserFailed } from '@qap/shared';
import { chromium } from 'playwright-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SqliteKnowledgeAdapter } from '../../../knowledge/dist/index.js';
import { launchBrowser } from '../adapter.js';
import { launchIsolated } from '../crawler/browser.js';
import { BlackBoxCrawler } from '../crawler/service.js';
import { NetworkTrafficObserver } from '../network-observer/service.js';

// Opening the installed Chrome counts as a failed Windows password. No test here opens it: the ones about it replace the launch.
const servers: Server[] = [];
const stores: SqliteKnowledgeAdapter[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  acceptInstalledBrowser(undefined);
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
  stores.splice(0).forEach(store => store.close());
});

const missing = () => new Error("browserType.launch: Executable doesn't exist at C:\\ms-playwright");
function launches(answer: (channel: unknown) => unknown) {
  const channels: unknown[] = [];
  vi.spyOn(chromium, 'launch').mockImplementation(async options => {
    channels.push(options?.channel);
    const value = answer(options?.channel);
    if (value instanceof Error) throw value;
    return value as Awaited<ReturnType<typeof chromium.launch>>;
  });
  return channels;
}

describe.each([
  ['exploración', () => launchIsolated('http://127.0.0.1:9', undefined, 5000)],
  ['descubrimiento', () => launchBrowser()],
])('navegador de la %s', (_name, open) => {
  it('abre primero el de Playwright y no prueba ningún otro', async () => {
    const browser = {};
    const channels = launches(() => browser);
    expect(await open()).toBe(browser);
    expect(channels).toEqual([undefined]);
    expect(ownBrowserFailed()).toBe(false);
  });

  it.each([['falta', missing()], ['no arranca', new Error('Timeout 5000ms exceeded.')]])('si %s, para: no pasa a Chrome ni a Edge', async (_case, error) => {
    const channels = launches(() => error);
    await expect(open()).rejects.toThrow();
    expect(channels).toEqual([undefined]);
    expect(ownBrowserFailed()).toBe(true);
  });

  it('usa el instalado solo después de que la persona lo acepte, y solo ese', async () => {
    acceptInstalledBrowser('msedge');
    const browser = {};
    const channels = launches(channel => channel === 'msedge' ? browser : missing());
    expect(await open()).toBe(browser);
    expect(channels).toEqual([undefined, 'msedge']);
  });
});

async function site(handler: RequestListener) {
  const hits: string[] = [];
  let upgrades = 0;
  const server = createServer((req, res) => { hits.push(`${req.method} ${req.url}`); handler(req, res); });
  server.on('upgrade', (_req, socket) => { upgrades++; socket.destroy(); });
  servers.push(server);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits, upgrades: () => upgrades };
}

const attempts: Record<string, (own: string, other: string) => string> = {
  'fetch con POST': () => `fetch('/api/pagar',{method:'POST',body:'x'}).catch(()=>{});`,
  'fetch con DELETE': () => `fetch('/api/credito/1',{method:'DELETE'}).catch(()=>{});`,
  'XMLHttpRequest con PUT': () => `const x=new XMLHttpRequest();x.open('PUT','/api/credito/1');x.send('x');`,
  'sendBeacon': () => `navigator.sendBeacon('/api/enviar','x');`,
  'formulario que se envía solo': () => `const f=document.createElement('form');f.method='POST';f.action='/pagar';document.body.append(f);f.submit();`,
  'formulario a otro sitio': (_own, other) => `const f=document.createElement('form');f.method='POST';f.action='${other}/pagar';document.body.append(f);f.submit();`,
  'enlace de descarga a otro sitio': (_own, other) => `const a=document.createElement('a');a.href='${other}/d';a.download='d';document.body.append(a);a.click();`,
  'ventana, marco y conexión permanente a otro sitio': (_own, other) => `window.open('${other}/v');const i=document.createElement('iframe');i.src='${other}/m';document.body.append(i);
    new WebSocket('${other.replace('http:', 'ws:')}/w');`,
};

describe('envíos automáticos en el navegador de Playwright', () => {
  it.each(Object.keys(attempts))('no deja salir: %s', async name => {
    const other = await site((_req, res) => { res.end('otro'); });
    const own = await site((req, res) => {
      res.setHeader('Content-Type', req.url === '/app.js' ? 'application/javascript' : 'text/html; charset=utf-8');
      // The page tells that its code ran: without it, a page that never started would pass for a blocked one.
      res.end(req.url === '/app.js' ? `fetch('/api/antes').catch(()=>{});${attempts[name](own.origin, other.origin)}` : '<h1>Panel</h1><script src="/app.js"></script>');
    });
    const environment = { application_id: 'own', environment_id: 'local', name: 'synthetic', base_url: own.origin, is_production: false,
      destructive_actions_allowed: false, safe_domains: ['127.0.0.1'] };
    const store = new SqliteKnowledgeAdapter(':memory:'); stores.push(store);
    const trace = { source: 'synthetic', recorded_by: 'test', recorded_at: '2026-12-28T00:00:00.000Z', reason: 'Own browser fixture', review: 'unreviewed' as const, evidence_refs: [] };
    await store.commit('own', [
      { kind: 'application', entity: { application_id: 'own', name: 'Own', base_url: own.origin, created_at: trace.recorded_at }, expected_revision: 0, trace },
      { kind: 'environment', entity: environment, expected_revision: 0, trace }]);
    const explored = await new BlackBoxCrawler(store, { followEntryRedirects: true, inventory: { followObservedNavigation: true, inspectedPathnames: [] } }).run({
      application_id: 'own', environment, target_url: own.origin + '/', isolation: 'fresh_anonymous_spa_readonly',
      authorization: { read_only_acknowledged: true, navigation_urls: [own.origin + '/'], allowed_ips: ['127.0.0.1'] } });
    expect(explored.budget.pages).toBe(1);
    const observed = await new NetworkTrafficObserver(store).run({
      application_id: 'own', environment, target_url: own.origin + '/', isolation: 'fresh_anonymous_dynamic_readonly', limits: { settle_ms: 700 },
      authorization: { read_only_acknowledged: true, navigation_urls: [own.origin + '/'], script_urls: [own.origin + '/app.js'], presentation_urls: [],
        api_read_urls: [own.origin + '/api/antes'], allowed_ips: ['127.0.0.1'] } });
    expect(observed.cleanup).toEqual({ browser_closed: true, proxy_closed: true });
    // Once from the exploration and once from the observer: the page ran in both, and nothing but reads of its own system went out.
    expect(own.hits.filter(hit => hit === 'GET /api/antes')).toHaveLength(2);
    expect(own.hits.filter(hit => !hit.startsWith('GET '))).toEqual([]);
    expect(other.hits).toEqual([]);
    expect(own.upgrades() + other.upgrades()).toBe(0);
  }, 40_000);
});

async function leaves(script: string) {
  const other = await site((_req, res) => { res.end('otro'); });
  const own = await site((req, res) => {
    res.setHeader('Content-Type', req.url === '/a.js' ? 'application/javascript' : 'text/html; charset=utf-8');
    res.end(req.url === '/a.js' ? script.replace('OTHER', other.origin) : req.url === '/informes' ? '<h1>Informes</h1><script src="/a.js"></script>'
      : req.url === '/' ? '<h1>Inicio</h1><nav><a href="/informes">Informes</a><a href="/pedidos">Pedidos</a></nav>' : '<h1>Pedidos</h1>');
  });
  const environment = { application_id: 'left', environment_id: 'local', name: 'synthetic', base_url: own.origin, is_production: false,
    destructive_actions_allowed: false, safe_domains: ['127.0.0.1'] };
  const store = new SqliteKnowledgeAdapter(':memory:'); stores.push(store);
  const trace = { source: 'synthetic', recorded_by: 'test', recorded_at: '2026-12-28T00:00:00.000Z', reason: 'Left page fixture', review: 'unreviewed' as const, evidence_refs: [] };
  await store.commit('left', [
    { kind: 'application', entity: { application_id: 'left', name: 'Left', base_url: own.origin, created_at: trace.recorded_at }, expected_revision: 0, trace },
    { kind: 'environment', entity: environment, expected_revision: 0, trace }]);
  const result = await new BlackBoxCrawler(store, { followEntryRedirects: true, inventory: { followObservedNavigation: true, inspectedPathnames: [] } }).run({
    application_id: 'left', environment, target_url: own.origin + '/', isolation: 'fresh_anonymous_spa_readonly',
    authorization: { read_only_acknowledged: true, navigation_urls: [own.origin + '/'], allowed_ips: ['127.0.0.1'] } });
  return { result, own, other };
}

it.each([['una descarga', `const a=document.createElement('a');a.href='OTHER/informe.pdf';a.download='';document.body.append(a);a.click();`],
  ['otra dirección', `location.href='OTHER/salida';`]])(
  'una sección que abre %s por su cuenta queda sin ver, y las siguientes se ven', async (_name, script) => {
    const { result, own, other } = await leaves(script);
    const states = Object.fromEntries(result.routes.map(route => [route.observed_public_pathname, [route.state, route.reason]]));
    expect(states).toMatchObject({ '/': ['visited', undefined], '/informes': ['inconclusive', 'PAGE_LEFT_BY_BLOCKED_NAVIGATION'], '/pedidos': ['visited', undefined] });
    expect(result.views).toHaveLength(2);
    expect(result.blocked_requests?.total).toBe(1);
    expect(other.hits).toEqual([]);
    expect(own.hits.every(hit => hit.startsWith('GET '))).toBe(true);
  }, 40_000);

it('un formulario que se envía solo no sale, y ninguna sección sin ver se da por vista', async () => {
  const { result, own } = await leaves(`const f=document.createElement('form');f.method='POST';f.action='/pagar';document.body.append(f);f.submit();`);
  const of = (path: string) => result.routes.find(route => route.observed_public_pathname === path)!;
  expect(of('/informes').state).toBe('inconclusive');
  // The page never finishes loading. The rest is either seen or left for the next exploration, never failed because of this one.
  expect([['visited', undefined], ['candidate', true]]).toContainEqual([of('/pedidos').state, of('/pedidos').resumable]);
  expect(result.views.map(view => view.route)).not.toContain(of('/informes').route);
  expect(own.hits.every(hit => hit.startsWith('GET '))).toBe(true);
}, 40_000);
