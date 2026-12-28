import { createServer, type Server } from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import { SqliteKnowledgeAdapter } from '../../../knowledge/dist/index.js';
import { linkRisk, textRisk } from '../crawler/link-safety.js';
import { BlackBoxCrawler } from '../crawler/service.js';

const named = (name: string) => ({ names: [name], icons: '', unclear: false });

describe('link classification', () => {
  it.each(['/borrar-todo', '/borrarTodo', '/borrartodo', '/BorrarTodo.php', '/pedidos/eliminar', '/eliminarlo', '/correo/enviar', '/salir', '/cerrar-sesion',
    '/cerrarSesion', '/aprobar', '/aprueba', '/pagar', '/vaciar_carrito', '/dar-de-baja', '/anulación', '/guardar', '/deleteAll', '/log-out', '/sign_out',
    '/send', '/pay-now', '/users/ban', '/XMLSend', '/desconectarse'])('never opens the address %s', path => {
    expect(linkRisk(path, named('Ver'))).toBe('ACTION_LINK_NOT_VISITED');
  });

  it.each(['Borrar todo', 'Cerrar sesión', 'CERRAR SESIÓN', 'Envíalo', 'Log out', 'Sign out', 'Delete', 'Aprobar pedido', 'Dar de baja'])(
    'never opens a neutral address named "%s"', name => {
      expect(linkRisk('/a', named(name))).toBe('ACTION_LINK_NOT_VISITED');
    });

  it.each(['/pedidos', '/borradores', '/preliminares', '/correo/enviados', '/pagos', '/salidas', '/aprobaciones', '/compras', '/reservas', '/facturas',
    '/bajas', '/registros', '/guardias', '/activos', '/payments', '/senders', '/runs', '/news', '/address', '/marketing', '/blocks', '/addendum'])(
    'keeps exploring the innocent address %s', path => {
      expect(textRisk(path)).toBeUndefined();
    });

  it('treats creation forms, unnamed links and links with behavior attributes as doubtful', () => {
    expect(linkRisk('/pedidos/nuevo', named('Pedido'))).toBe('FORM_LINK_NOT_VISITED');
    expect(linkRisk('/a', { names: [], icons: '', unclear: false })).toBe('UNCLEAR_LINK_NOT_VISITED');
    expect(linkRisk('/a', { ...named('Ver'), unclear: true })).toBe('UNCLEAR_LINK_NOT_VISITED');
    expect(linkRisk('/a', named('x'.repeat(501)))).toBe('UNCLEAR_LINK_NOT_VISITED');
    expect(linkRisk('/a', { ...named('Ver'), icons: 'fa fa-trash' })).toBe('ACTION_LINK_NOT_VISITED');
  });
});

const servers: Server[] = [];
const stores: SqliteKnowledgeAdapter[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
  stores.splice(0).forEach(store => store.close());
});

async function explore(pages: (path: string) => string | { redirect: string }, entry = '/') {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    const page = pages(req.url ?? '');
    if (typeof page !== 'string') { res.writeHead(302, { location: page.redirect }); res.end(); return; }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><html lang="es"><body>${page}</body></html>`);
  });
  servers.push(server);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const store = new SqliteKnowledgeAdapter(':memory:'); stores.push(store);
  const trace = { source: 'synthetic', recorded_by: 'test', recorded_at: '2026-12-28T00:00:00.000Z', reason: 'Link safety fixture',
    review: 'unreviewed' as const, evidence_refs: [] };
  const environment = { application_id: 'links', environment_id: 'local', name: 'synthetic', base_url: origin, is_production: false,
    destructive_actions_allowed: false, safe_domains: ['127.0.0.1'] };
  await store.commit('links', [
    { kind: 'application', entity: { application_id: 'links', name: 'Links', base_url: origin, created_at: trace.recorded_at }, expected_revision: 0, trace },
    { kind: 'environment', entity: environment, expected_revision: 0, trace }]);
  const result = await new BlackBoxCrawler(store, { followEntryRedirects: true, inventory: { followObservedNavigation: true, inspectedPathnames: [] } }).run({
    application_id: 'links', environment, target_url: origin + entry, isolation: 'fresh_anonymous_spa_readonly',
    limits: { max_pages: 32, max_requests: 64, total_timeout_ms: 60000 },
    authorization: { read_only_acknowledged: true, navigation_urls: [origin + entry], allowed_ips: ['127.0.0.1'] } });
  const reasons = Object.fromEntries(result.routes.flatMap(route => route.observed_public_pathname ? [[route.observed_public_pathname, route.reason]] : []));
  return { hits, reasons, result };
}

describe('initial inventory over an application whose links act on GET', () => {
  it('visits no action link and records each one with its reason', async () => {
    const actions = ['borrar-todo', 'salir', 'pedidos/eliminar', 'correo/enviar', 'delete-all', 'logout', 'aprobar', 'vaciar-carrito'];
    const innocent = ['pedidos', 'borradores', 'preliminares', 'correo/enviados', 'pagos', 'salidas'];
    const { hits, reasons } = await explore(() => `<nav>${[...actions, ...innocent].map(path => `<a href="/${path}">Ver</a>`).join(' ')}
      <a href="/a">Cerrar sesión</a> <a href="/b" title="Eliminar cuenta">Cuenta</a> <a href="/c" aria-label="Enviar aviso">Aviso</a>
      <a href="/d"><i class="fa fa-trash"></i></a> <a href="/e"><img alt="Borrar"></a> <a href="/f" data-method="delete">Ficha</a>
      <a href="/g">Ver</a> <a href="/g">Borrar</a> <a href="/h"></a> <a href="/pedidos/nuevo">Pedido</a>
      <a href="/i#x">Borrar</a> <a href="/pedidos?accion=borrar">Borrar</a> <a href="#">Eliminar</a></nav>`);
    expect(hits.sort()).toEqual(['/', ...innocent.map(path => `/${path}`)].map(path => `GET ${path}`).sort());
    for (const path of actions) expect(reasons[`/${path}`]).toBe('ACTION_LINK_NOT_VISITED');
    for (const path of ['/a', '/b', '/c', '/d', '/e', '/g', '/i']) expect(reasons[path]).toBe('ACTION_LINK_NOT_VISITED');
    expect(reasons).toMatchObject({ '/f': 'UNCLEAR_LINK_NOT_VISITED', '/h': 'UNCLEAR_LINK_NOT_VISITED', '/pedidos/nuevo': 'FORM_LINK_NOT_VISITED' });
  }, 60000);

  it('keeps redirects, popups, page scripts and background requests behind the same filter', async () => {
    const { hits } = await explore(path => path === '/reportes' ? { redirect: '/salir' } : `<nav><a href="/reportes">Reportes</a></nav>
      <iframe src="/borrar-marco"></iframe><img src="/enviar-pixel"><script>
        fetch('/api/eliminar'); fetch('/api/neutro'); fetch('/api/x', { method: 'POST' }); navigator.sendBeacon('/api/aviso', 'x');
        window.open('/borrar-ventana');
      </script>`);
    expect(hits.sort()).toEqual(['GET /', 'GET /reportes']);
  }, 60000);

  it.each(["<script>location.href = '/salir'</script>", '<meta http-equiv="refresh" content="0;url=/salir">'])(
    'does not follow a page that sends itself to an action: %s', async jump => {
      const { hits } = await explore(() => `<nav><a href="/pedidos">Pedidos</a></nav>${jump}`);
      expect(hits.filter(hit => !['GET /', 'GET /pedidos'].includes(hit))).toEqual([]);
    }, 60000);

  it('refuses an action address even when it is requested as the entry point', async () => {
    expect((await explore(() => 'Hecho', '/borrar-todo')).hits).toEqual([]);
  }, 60000);

  it('does not open a queued address once another page names it as an action', async () => {
    const { hits, reasons } = await explore(path => path === '/' ? '<nav><a href="/aaa">Inicio</a><a href="/zzz">Panel</a></nav>'
      : '<nav><a href="/zzz">Borrar panel</a></nav>');
    expect(hits).toEqual(['GET /', 'GET /aaa']);
    expect(reasons['/zzz']).toBe('ACTION_LINK_NOT_VISITED');
  }, 60000);
});
