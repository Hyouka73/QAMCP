import { createServer, type Server } from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';
import { addressKey, isActionAddress, linkRisk, textRisk } from '@qap/shared';

import { SqliteKnowledgeAdapter } from '../../../knowledge/dist/index.js';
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

  it.each(['Actividades del mes', 'Estado del pedido', 'Órdenes de trabajo', 'Préstamos', 'Fuerza de ventas', 'Notas de crédito', 'Tipos de cambio', 'Pagos recibidos',
    'Release notes', 'Call center', 'Payment methods', 'Mapa del sitio', 'Adjuntos', 'Multas', 'Reclamos', 'Leer más', 'Terminales', 'Solicitudes pendientes'])(
    'does not mistake the section "%s" for an action', name => {
      expect(textRisk(name)).toBeUndefined();
    });

  // One line per family of actions: base form, order, subjunctive, gerund, glued and disguised.
  it.each([
    'mandar-correo suprimir purgar depurar timbrar-factura dispersar correr-proceso truncar formatear cleanup flush notify shutdown',
    'elimina borre suprime purgue depura vacien limpie destruye descarte quite anule excluye tritura',
    'envia reenvie manda mandalo notifique avise emite expide despacha publique difunda invite',
    'paga pague cobre reembolse devuelve compre vende liquide disperse transfiere transfiera deposite',
    'aprueba apruebe autorice rechace deniega otorgue confirme valide firme active desactive bloquee desbloquee suspenda cancele revoque revierte',
    'restaura restablezca renueve archive asigne libere finalice concluye cierra-caja suscribase vota',
    'ejecute corre procese lance dispare inicie reinicie arranque detiene deten apague enciende sincronice actualice guarde registre genere',
    'recalcule migre instale desinstale sube-archivo mueve fusione desconecte despliega sal-ahora',
    'forzar convierte congelar pide encarga despide perdone castigue embargar abortar imprimir verifica encolar inscribe reabrir cortar poweroff turn-off abrir-caja leer-todo',
    'closecase payinvoice clearcache cacheclear restartserver dropdb emptytrash reopen reprocess enqueue halt abort exec sudo recalc',
    'eliminando borrando enviando purgando transfiriendo ejecutando deleting sending purging flushing notifying wiping resetting',
    'pedidoeliminar clienteelimina usuariosborrar facturatimbrar correoenviar datospurgar purgardatos flushall sendmail cerrarsesion',
    'erase wipe drop dispatch broadcast forward resend refund withdraw settle void suspend terminate kill reboot restart rollback overwrite import publish',
  ].flatMap(line => line.split(' ')))('recognizes the action word %s', word => {
    expect(textRisk(`/${word}`)).toBe('ACTION_LINK_NOT_VISITED');
    expect(linkRisk('/a', named(word))).toBe('ACTION_LINK_NOT_VISITED');
  });

  // General rules: none of these verbs is in the lists of the filter.
  it.each([
    'auditar clasificar endosar foliar gestionar homologar priorizar recaudar regularizar trasladar corregir interrumpir proteger recibir usuariohomologar',
    'foliarlo endosarla auditarse foliando corrigiendo escalate finalize certify reissue unassign',
    'reintentar desembolsar remitir reestructurar pausar correo-masivo remind retry resolve complete promote',
  ].flatMap(line => line.split(' ')))('recognizes the unlisted action word %s', word => {
    expect(textRisk(`/${word}`)).toBe('ACTION_LINK_NOT_VISITED');
    expect(linkRisk('/a', named(word))).toBe('ACTION_LINK_NOT_VISITED');
  });

  it.each(['Realizar pago', 'Hacer pago', 'Envío masivo', 'Envío de recordatorios', 'Dispersión masiva', 'Pagos automáticos', 'Regularízalo', 'Fólialos', 'Avísale',
    'Regístrate', 'Volver a enviar', 'Dar seguimiento', 'Leer', 'Write off'])('never opens a neutral address named %j', name => {
    expect(linkRisk('/a', named(name))).toBe('ACTION_LINK_NOT_VISITED');
  });

  it.each(['Hogar', 'Lugar de entrega', 'Consultar saldo', 'Buscar', 'Filtrar', 'Ver todos', 'Calendar', 'Customer', 'Order', 'User', 'Newsletter', 'Taller', 'Titular',
    'Debe y haber', 'Libro auxiliar', 'Template', 'Certificate', 'Enterprise', 'Comandos', 'Dividendo', 'Escándalo', 'Ángela', 'Carlos', 'Universe', 'Vista completa'])(
    'does not mistake %j for a verb', name => {
      expect(textRisk(name)).toBeUndefined();
    });

  it('blocks the sections that move money, in singular and plural', () => {
    for (const name of ['Traspaso', 'Traspasos', 'Traspaso de cartera', 'Condonación', 'Condonaciones', 'Dispersión', 'Dispersiones', 'Reversa', 'Reversas', 'Reverso', 'Reversos',
      'Reversión', 'Reversiones', 'Desembolso', 'Desembolsos', 'Castigo', 'Castigos', 'Bonificación', 'Bonificaciones', 'Refinanciamiento', 'Refinanciamientos',
      'Corte de caja', 'Cortes de caja', 'Cierre de caja', 'Cierres de caja', 'Apertura de caja', 'Aperturas / cierres']) {
      expect(linkRisk('/seccion', named(name)), name).toBe('ACTION_LINK_NOT_VISITED');
      expect(isActionAddress('/' + name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z]+/g, '-')), name).toBe(true);
    }
    for (const name of ['Pagos', 'Caja', 'Cobranza', 'Estado de cuenta', 'Fecha de corte', 'Universo', 'Conversiones', 'Versiones']) expect(linkRisk('/seccion', named(name)), name).toBeUndefined();
  });

  it('blocks moving money in English, the state of one invoice and endless addresses', () => {
    for (const name of ['Fund', 'Wire funds', 'Drain', 'SMS blast', 'Post payment']) expect(linkRisk('/a', named(name)), name).toBe('ACTION_LINK_NOT_VISITED');
    for (const path of ['/post-payment', '/wire', '/factura/7/por-pagar', '/' + 'á'.repeat(32_000)]) expect(isActionAddress(path), path.slice(0, 30)).toBe(true);
    expect(linkRisk('/factura/7/por-pagar', named('Por pagar'))).toBe('ACTION_LINK_NOT_VISITED');
    const started = performance.now();
    linkRisk('/' + 'á'.repeat(32_000), named('Pagos'));
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('opens accounts "por cobrar" and "por pagar" only when the whole name and the address are that section', () => {
    const at = (path: string, ...names: string[]) => linkRisk(path, { names, icons: '', unclear: false });
    for (const [path, name] of [['/cuentas-por-pagar', 'Cuentas por pagar'], ['/finanzas/cuentas_por_cobrar/', 'Cuentas por cobrar (12)'], ['/porPagar', 'Por pagar']]) {
      expect(at(path, name)).toBeUndefined();
      expect(isActionAddress(`http://localhost${path}`)).toBe(false);
    }
    expect(at('/cuentas-por-pagar', 'Cuentas por pagar', 'Pagar todas')).toBe('ACTION_LINK_NOT_VISITED');
    expect(linkRisk('/cuentas-por-pagar', { ...named('Cuentas por pagar'), behavior: 'delete' })).toBeUndefined(); // Same rule as any other agreed section.
    for (const [path, name] of [['/a', 'Cuentas por pagar'], ['/cuentas-por-pagar', 'Ver'], ['/cuentas-por-pagar', 'Pagar cuentas por pagar'], ['/cuentas-por-pagar', 'Pagar'],
      ['/cuentas-por-pagar/pagar', 'Cuentas por pagar'], ['/cuentas-por-pagar/7', 'Cuentas por pagar'], ['/marcar-por-pagar', 'Por pagar'], ['/marcar/por-pagar', 'Por pagar'],
      ['/%6darcar/por-pagar', 'Por pagar'], ['/pagar-cuentas-por-pagar', 'Cuentas por pagar'], ['/cuentas-por-pagar', 'Cuentas por pagar todas']]) {
      expect(at(path, name), `${path} ${name}`).toBe('ACTION_LINK_NOT_VISITED');
    }
    for (const url of ['/cuentas-por-pagar/pagar', '/marcar/por-pagar', '/marcar-por-pagar', '/cuentas-por-pagar?accion=pagar', '/cuentas-por-pagar#pagar']) expect(isActionAddress(url)).toBe(true);
  });

  it.each(['Suprimir registro', 'Purgar datos', 'Mandar correo', 'Timbrar factura', 'Bor\u00adrar', 'Bor\u200brar todo', 'E\u2060liminar', 'Ｂｏｒｒａｒ', 'B\u043errar'])(
    'does not open a neutral address named %j', name => {
      expect(linkRisk('/a', named(name))).toBeDefined();
    });

  it('keeps icons and data-action as hints: they never outweigh a clear name and address', () => {
    const menu = (path: string, name: string, extra: object) => linkRisk(path, { ...named(name), ...extra });
    expect(menu('/clientes', 'Clientes', { behavior: 'click->nav#open' })).toBeUndefined();
    expect(menu('/clientes', 'Clientes', { icons: 'icon-save' })).toBeUndefined();
    expect(menu('/papelera', 'Papelera', { icons: 'fa fa-trash' })).toBeUndefined();
    expect(menu('/a', 'Ver', { behavior: 'open' })).toBe('UNCLEAR_LINK_NOT_VISITED');
    expect(menu('/a', 'Ver', { icons: 'icon-save' })).toBe('ACTION_LINK_NOT_VISITED');
    expect(menu('/clientes/ana', 'Ana López', { behavior: 'delete' })).toBe('ACTION_LINK_NOT_VISITED');
    expect(menu('/clientes', 'Borrar clientes', { behavior: 'nav' })).toBe('ACTION_LINK_NOT_VISITED');
    for (const icons of ['bi bi-x-lg', 'trash', 'borrar.png']) expect(menu('/a', 'Ver', { icons })).toBe('ACTION_LINK_NOT_VISITED');
    expect(menu('/a', 'Ver 🗑️', {})).toBe('ACTION_LINK_NOT_VISITED');
  });

  it('compares addresses by what they open, not by how they are written', () => {
    expect(new Set(['/eta', '/ETA/', '/%65ta', '/%2565ta', '//eta//'].map(addressKey)).size).toBe(1);
    expect(isActionAddress('http://localhost/%62orrar-todo')).toBe(true);
    expect(isActionAddress('http://localhost/pedidos?accion=borrar')).toBe(true);
    expect(isActionAddress('http://localhost/pedidos')).toBe(false);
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

async function explore(pages: (path: string) => string | { redirect: string }, entry = '/', actionPathnames: string[] = []) {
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
  const result = await new BlackBoxCrawler(store, { followEntryRedirects: true, inventory: { followObservedNavigation: true, inspectedPathnames: [], actionPathnames } }).run({
    application_id: 'links', environment, target_url: origin + entry, isolation: 'fresh_anonymous_spa_readonly',
    limits: { max_pages: 32, max_requests: 128, total_timeout_ms: 60000 },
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
    expect(hits.sort()).toEqual(['GET /', 'GET /api/neutro', 'GET /reportes']);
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

  it('never opens an address that an earlier exploration noted as an action, in any spelling', async () => {
    const { hits } = await explore(() => '<nav><a href="/A/">Panel</a><a href="/%61">Resumen</a><a href="/pedidos">Pedidos</a></nav>', '/', ['/a']);
    expect(hits).toEqual(['GET /', 'GET /pedidos']);
    expect((await explore(() => 'Hecho', '/a', ['/a'])).hits).toEqual([]);
  }, 60000);

  it('matches two spellings of one address on the same page', async () => {
    const { hits } = await explore(() => '<nav><a href="/eta">Panel</a><a href="/%65ta">Borrar</a></nav>');
    expect(hits).toEqual(['GET /']);
  }, 60000);

  it('reads icons from classes, sprites, image files and emoji', async () => {
    const { hits } = await explore(() => `<nav><a href="/a">Ver 🗑️</a><a href="/b">Ver<i class="bi bi-x-lg"></i></a>
      <a href="/c">Ver<svg><use href="#trash"></use></svg></a><a href="/d">Ver<img src="/img/borrar.png"></a></nav>`);
    expect(hits.filter(hit => /^GET \/[a-d]$/.test(hit))).toEqual([]);
  }, 60000);

  const sections = ('Inicio|Tablero|Clientes|Proveedores|Productos|Inventario|Almacenes|Sucursales|Pedidos|Cotizaciones|Ventas|Compras|Facturas|Notas de crédito|' +
    'Pagos|Cobranza|Bancos|Cuentas|Movimientos|Pólizas|Contabilidad|Impuestos|Nómina|Empleados|Departamentos|Asistencia|Vacaciones|Préstamos|Contratos|Documentos|' +
    'Archivos|Reportes|Estadísticas|Auditoría|Bitácora|Usuarios|Roles|Permisos|Configuración|Notificaciones|Mensajes|Correo|Calendario|Tareas|Proyectos|Rutas|' +
    'Vehículos|Envíos|Devoluciones|Garantías|Ayuda|Nuevo pedido|Importar datos|Cerrar caja|Sincronizar|Salir').split('|');
  const slug = (name: string) => name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replaceAll(' ', '-');

  it.each(('Liquidación|Liquidaciones|Reestructuración|Reestructuras|Transferencias|SPEI|Domiciliación|Retiros|Devoluciones|Reembolsos|Capitalización|Autorizaciones|Timbrado|Ajustes|' +
    'Cobros|Abonos|Cargos|Conciliación|Conciliaciones|Venta de cartera|Cesión de cartera|Reactivación|Bloqueos|Asignación|Quitas|Prórrogas|Renovaciones|Disposiciones|Traspaso|Condonación|Dispersión|Reversa|Desembolsos|Castigos|Corte de caja|Withdrawals|Settlements').split('|'))(
    'does not let anyone choose "%s"', name => {
      expect(linkRisk('/a', named(name))).toBe('ACTION_LINK_NOT_VISITED');
      expect(linkRisk('/' + slug(name), named('Ver'))).toBe('ACTION_LINK_NOT_VISITED');
    });

  it('knows accounts receivable as a section, and only when the address is harmless as well', () => {
    for (const path of ['/a', '/cxc', '/cuentas-por-cobrar', '/cuentasporcobrar', '/cartera/lista', '/accounts-receivable']) expect(linkRisk(path, named('Cuentas por cobrar'))).toBeUndefined();
    for (const [path, name] of [['/cobrar', 'Cuentas por cobrar'], ['/a', 'Cobrar cuentas'], ['/a', 'Por cobrar'], ['/a/7', 'Cuentas por cobrar'], ['/a', 'Cobrar'], ['/a', 'Pagar cuentas por pagar']]) {
      expect(linkRisk(path, named(name))).toBe('ACTION_LINK_NOT_VISITED');
    }
  });

  it('opens 35 of the 40 sections of a financial menu', async () => {
    const menu = ('Inicio|Cuentas por cobrar|Cuentas por pagar|Pagos|Cobranza|Dispersiones|Estados de cuenta|Solicitudes|Cancelaciones|Clientes|Créditos|Préstamos|Cartera|' +
      'Cartera vencida|Amortizaciones|Tablas de amortización|Intereses|Comisiones|Tasas|Productos|Garantías|Avales|Buró de crédito|Expedientes|Contratos|Firmas|Facturas|' +
      'Pólizas|Bancos|Conciliaciones|Movimientos|Depósitos|Retiros|Transferencias|Fondeo|Inversionistas|Reportes|Auditoría|Usuarios|Configuración').split('|');
    const opened = new Set<string>();
    for (const half of [menu.slice(0, 20), menu.slice(20)]) {
      (await explore(() => `<nav>${half.map(name => `<a href="/${slug(name)}">${name}</a>`).join('')}</nav>`)).hits.forEach(hit => opened.add(hit.slice(5)));
    }
    expect(menu.filter(name => !opened.has(slug(name)))).toEqual(['Dispersiones', 'Cancelaciones', 'Conciliaciones', 'Retiros', 'Transferencias']);
  }, 120000);

  it.each([['plain', ''], ['data-action', ' data-action="click->menu#select"'], ['icons', '']])(
    'opens at least 50 of the 56 sections of an ordinary menu: %s', async (kind, attribute) => {
      expect(sections).toHaveLength(56);
      const icon = kind === 'icons' ? '<i class="icon-save"></i>' : '';
      const opened = new Set<string>();
      // Two halves, because one run visits at most 32 pages.
      for (const half of [sections.slice(0, 28), sections.slice(28)]) {
        const { hits } = await explore(() => `<nav>${half.map(name => `<a href="/${slug(name)}"${attribute}>${icon}${name}</a>`).join('')}</nav>`);
        hits.forEach(hit => opened.add(hit.slice(5)));
      }
      opened.delete('');
      expect(opened.size).toBeGreaterThanOrEqual(50);
      for (const action of ['devoluciones', 'importar-datos', 'cerrar-caja', 'sincronizar', 'salir', 'nuevo-pedido']) expect(opened).not.toContain(action);
    }, 120000);
});
