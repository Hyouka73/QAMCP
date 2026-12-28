import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { SqliteKnowledgeAdapter } from '@qap/knowledge';
import { SchemaValidator } from '@qap/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';

import { createAuthorizedMcpServer } from './fixtures/authorized-host.js';
import type { McpServerOptions } from '../server.js';
import { DiscoveryHandler, type DiscoveryAuthorization } from '../handlers/discovery.handler.js';
import { ToolDispatcher } from '../dispatcher.js';
import { ModuleObservationBridge, type ModuleBinding, type AssociationReceipt } from '../handlers/module-observation-bridge.js';
import { SqliteModuleClosureStore } from '../handlers/module-closure-store.js';
import type { IModuleClosureReviewGateway } from '../handlers/module-closure-gateway.js';
import type { IHumanReviewGateway } from '../handlers/canonical-interview-service.js';

const roots: string[] = [];
const stores: SqliteKnowledgeAdapter[] = [];
const closureStores: SqliteModuleClosureStore[] = [];
const servers: HttpServer[] = [];
const clients: Array<{ client: Client; server: ReturnType<typeof createAuthorizedMcpServer> }> = [];
const canary = 'PRIVATE_VNEXT013_76fb';
const time = '2026-10-30T12:00:00.000Z';
const trace = { source: 'synthetic', recorded_by: 'fixture', recorded_at: time, reason: 'Synthetic fixture', review: 'unreviewed' as const, evidence_refs: [] };

afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of clients.splice(0)) { await c.client.close(); await c.server.close(); }
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); }
  closureStores.splice(0).forEach(s => s.close());
  stores.splice(0).forEach(s => s.close());
  roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true }));
});

async function fixture(html?: string) {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url ?? '');
    expect(req.headers.cookie).toBeUndefined(); expect(req.headers.authorization).toBeUndefined();
    res.setHeader('Content-Type', 'text/html');
    if (req.url === '/redirect') { res.writeHead(302, { location: '/forbidden' }); res.end(); return; }
    res.end(html ?? `<html><body><h1>${canary}</h1><a href="/about">${canary}</a><a href="/contact">Contact</a>
      <a href="/${canary}?token=${canary}">Secret</a><form><input value="${canary}" aria-label="${canary}" required><button>${canary}</button></form></body></html>`);
  });
  servers.push(server);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const root = mkdtempSync(join(tmpdir(), 'qap-discovery-')); roots.push(root);
  mkdirSync(join(root, '.qa', 'project'), { recursive: true });
  const lifecycle = { _version: '1', phase: 'WORKING', modules: { catalog: { state: 'planned', updated_at: time } }, session: { id: 's', started_at: time, plan: [{ module: 'catalog', path: '/' }], auth: { required: false } }, history: [] };
  const lifecyclePath = join(root, '.qa', 'project', 'lifecycle.json');
  writeFileSync(lifecyclePath, JSON.stringify(lifecycle));
  const path = join(root, '.qa', 'synthetic.sqlite');
  const store = new SqliteKnowledgeAdapter(path); stores.push(store);
  const environment = { application_id: 'a', environment_id: 'local', name: 'local', base_url: origin,
    is_production: false, destructive_actions_allowed: false, safe_domains: ['127.0.0.1'] };
  await store.commit('a', [
    { kind: 'application', entity: { application_id: 'a', name: 'Synthetic', base_url: origin, created_at: time }, expected_revision: 0, trace },
    { kind: 'environment', entity: environment, expected_revision: 0, trace },
  ]);
  const authorization: DiscoveryAuthorization = { projectRoot: root, applicationId: 'a', environmentId: 'local', environmentRevision: 1,
    authorization: { read_only_acknowledged: true, navigation_urls: ['/', '/about', '/contact', '/redirect'].map(p => origin + p), allowed_ips: ['127.0.0.1'] },
    dependencies: { browser: { channel: 'chrome' } } };
  const options: McpServerOptions = { projectRoots: [root], knowledgeBindings: [{ projectRoot: root, applicationId: 'a', environmentId: 'local', store }], discoveryAuthorizations: [authorization] };
  return { root, path, store, environment, authorization, options, origin, hits, lifecycle, lifecyclePath };
}
async function connect(options: McpServerOptions = {}) {
  const server = createAuthorizedMcpServer(options); const client = new Client({ name: 'discovery-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair(); clients.push({ client, server });
  await server.connect(b); await client.connect(a); return client;
}
async function call(client: Client, root: string, args: Record<string, unknown> = {}) {
  const response = await client.request({ method: 'tools/call', params: { name: 'qap_discover', arguments: { targetPath: root, name: 'catalog', path: '/', ...args } } }, CallToolResultSchema);
  const item = response.content[0]; if (item.type !== 'text') throw new Error('Expected text');
  const data = JSON.parse(item.text) as Record<string, unknown>;
  expect(item.text).not.toContain(canary); return data;
}
async function invoke(client: Client, root: string, name: string, args: Record<string, unknown> = {}) {
  const response = await client.request({ method: 'tools/call', params: { name, arguments: { targetPath: root, ...args } } }, CallToolResultSchema);
  const item = response.content[0]; if (item.type !== 'text') throw new Error('Expected text');
  return JSON.parse(item.text) as Record<string, unknown>;
}

describe('VNEXT-013 real MCP black-box acquisition', () => {
  it('P0: explicitly authorized provisional inventory observes before modules are known', async () => {
    const f = await fixture('<html><body><h1>Inventory</h1></body></html>');
    writeFileSync(f.lifecyclePath, JSON.stringify({ ...f.lifecycle, phase: 'SCOPING', modules: {}, session: { ...f.lifecycle.session, plan: [] } }));
    const client = await connect({ ...f.options, provisionalInventory: true });
    const data = await call(client, f.root, { name: 'inventario-provisional' });
    expect(f.hits.length).toBeGreaterThan(0);
    expect(data.acquisition_persistence).toBe('committed');
    expect(data.confirmed_relations).toBe(0);
    expect((await f.store.query('a', 'module', { limit: 100 })).items).toHaveLength(0);
  });
  it('R3: unauthorized disposable root is a scoped block, not a fabricated browser outage', async () => {
    const root = mkdtempSync(join(tmpdir(), 'qap-discovery-denied-'));
    roots.push(root);
    const client = await connect({ projectRoots: [] });
    const response = await client.request({
      method: 'tools/call',
      params: { name: 'qap_discover', arguments: { targetPath: root, name: 'catalog', path: '/' } },
    }, CallToolResultSchema);
    const item = response.content[0];
    expect(response.isError).toBe(true);
    expect(item.type).toBe('text');
    if (item.type !== 'text') throw new Error('Expected text');
    const payload = JSON.parse(item.text) as Record<string, unknown>;
    expect(payload).toMatchObject({
      status: 'blocked', code: 'invalid_project_scope', persistence: 'not_attempted',
      acquisition_status: 'blocked', association_status: 'not_attempted',
    });
    expect(item.text).not.toContain(root);
    expect(existsSync(join(root, '.qa'))).toBe(false);
  });

  it('R1: onboarding to anonymous discovery preserves planned state and explicitly blocks the legacy interview', async () => {
    const f = await fixture(); rmSync(f.lifecyclePath);
    const client = await connect(f.options);
    expect(await invoke(client, f.root, 'qap_init', { baseUrl: f.origin })).toMatchObject({ status: 'success' });
    expect(await invoke(client, f.root, 'qap_status')).toMatchObject({ fase: 'ONBOARDING' });
    expect(await invoke(client, f.root, 'qap_context_set', {
      objective: 'Validar el catálogo sintético de productos', roles: [{ name: 'visitante' }],
      critical_flows: [{ name: 'Consultar catálogo' }], source_of_truth: { type: 'none', declared: true },
    })).toMatchObject({ status: 'success' });
    expect(await invoke(client, f.root, 'qap_session_plan', {
      modules: [{ module: 'catalog', path: '/', priority: 'high' }], auth: { required: false },
    })).toMatchObject({ status: 'success' });
    const before = readFileSync(f.lifecyclePath, 'utf8');
    expect(await call(client, f.root)).toMatchObject({ persistence: 'committed' });
    const rules = await invoke(client, f.root, 'qap_rules_set', {
      module: 'catalog', rules: [{ category: 'proposito', description: 'El catálogo permite consultar productos disponibles', source: 'user', status: 'confirmed' }],
    });
    expect(rules).toMatchObject({ status: 'blocked', code: 'legacy_interview_unavailable', persistence: 'not_attempted', desbloquear_con: { tool: 'qap_status' } });
    expect(await invoke(client, f.root, 'qap_module_close', { module: 'catalog', action: 'close', user_confirmed: true, accept_gaps: true, accept_gaps_reason: 'Aceptación sintética explícita de brechas' }))
      .toMatchObject({ status: 'blocked', code: 'legacy_interview_unavailable' });
    expect(await invoke(client, f.root, 'qap_session_close')).toMatchObject({ status: 'blocked' });
    expect(await invoke(client, f.root, 'qap_status')).toMatchObject({ fase: 'WORKING', integration: { discovery_advances_lifecycle: false, canonical_interview: 'qap_rules_set.canonical_interview' } });
    expect(readFileSync(f.lifecyclePath, 'utf8')).toBe(before);
    expect(existsSync(join(f.root, '.qa', 'modules', 'catalog'))).toBe(false);
    expect((await f.store.query('a', 'observation', { limit: 100 })).items).toHaveLength(6);
    expect((await f.store.query('a', 'requirement', { limit: 100 })).items).toHaveLength(0);
  }, 30000);

  it.each(['observed', 'consolidated'])('R1: stale %s state cannot manufacture rules or close a module without view context', async state => {
    const f = await fixture();
    writeFileSync(f.lifecyclePath, JSON.stringify({ ...f.lifecycle, modules: { catalog: { state, updated_at: time } } }));
    const before = readFileSync(f.lifecyclePath, 'utf8'); const client = await connect(f.options);
    expect(await invoke(client, f.root, 'qap_status')).toMatchObject({
      siguiente_accion: { tipo: 'trabajo', tool: 'qap_status' },
      integration: { canonical_interview: 'qap_rules_set.canonical_interview' },
    });
    expect(await invoke(client, f.root, 'qap_rules_set', { module: 'catalog', rules: [] }))
      .toMatchObject({ status: 'blocked', code: 'legacy_interview_unavailable' });
    expect(await invoke(client, f.root, 'qap_module_close', { module: 'catalog', action: 'close', user_confirmed: true }))
      .toMatchObject({ status: 'blocked', code: 'legacy_interview_unavailable' });
    expect(readFileSync(f.lifecyclePath, 'utf8')).toBe(before);
    expect(existsSync(join(f.root, '.qa', 'modules', 'catalog'))).toBe(false);
  });

  it('R1: existing reviewed legacy context still accepts rules without promoting agent text or canonical observations', async () => {
    const f = await fixture(); const client = await connect(f.options);
    // Explicit pre-existing legacy fixture, never a projection of crawler output.
    const view = { _version: '1', view_name: 'default', description: 'Synthetic legacy catalog', path: '/',
      current_url: f.origin, tags: [], is_auth_view: false, session_saved: false, storage_state_used: false,
      playwright_used: false, playwright_error: null, discovered_at: time, page_title: 'Synthetic', routes_found: ['/'] };
    expect(new SchemaValidator().validateModuleView(view).valid).toBe(true);
    const viewDir = join(f.root, '.qa', 'modules', 'catalog', 'views', 'default'); mkdirSync(viewDir, { recursive: true });
    writeFileSync(join(viewDir, 'context.yaml'), YAML.stringify(view));
    writeFileSync(f.lifecyclePath, JSON.stringify({ ...f.lifecycle, modules: { catalog: { state: 'observed', updated_at: time } } }));
    expect(await invoke(client, f.root, 'qap_rules_set', { module: 'catalog', rules: [{
      category: 'proposito', description: 'El catálogo muestra productos disponibles para consulta', source: 'agent', status: 'confirmed',
    }] })).toMatchObject({ status: 'success' });
    const stored = YAML.parse(readFileSync(join(f.root, '.qa', 'modules', 'catalog', 'rules.yaml'), 'utf8')) as { rules: Array<{ source: string; status: string }> };
    expect(stored.rules).toHaveLength(1); expect(stored.rules[0]).toMatchObject({ source: 'agent', status: 'inferred' });
    expect((await f.store.query('a', 'requirement', { limit: 100 })).items).toHaveLength(0);
  });

  it('R1: explicit waiver remains an honest exit without claiming discovery or test coverage', async () => {
    const f = await fixture(); const client = await connect(f.options);
    expect(await invoke(client, f.root, 'qap_module_close', { module: 'catalog', action: 'waive', user_confirmed: true,
      reason: 'Se pospone la revisión funcional por decisión explícita del usuario' })).toMatchObject({ status: 'success' });
    const lifecycle = JSON.parse(readFileSync(f.lifecyclePath, 'utf8')) as { modules: { catalog: { state: string } } };
    expect(lifecycle.modules.catalog.state).toBe('waived');
    expect(existsSync(join(f.root, '.qa', 'modules', 'catalog'))).toBe(false);
    expect((await f.store.query('a', 'observation', { limit: 100 })).items).toHaveLength(0);
  });

  it('owns exactly one route, preserves order, rejects collisions, and never falls back', async () => {
    const f = await fixture(); const spy = vi.spyOn(DiscoveryHandler.prototype, 'execute');
    const client = await connect(f.options); const tools = (await client.listTools()).tools;
    // G0-01: qap_server and qap_validate stay in the catalog but are disabled, so they are never offered to clients.
    expect(tools).toHaveLength(22); expect(tools.map(t => t.name)).not.toEqual(expect.arrayContaining(['qap_server']));
    expect(tools.map(t => t.name)).not.toEqual(expect.arrayContaining(['qap_validate'])); expect(tools.filter(t => t.name === 'qap_discover')).toHaveLength(1);
    expect(tools.findIndex(t => t.name === 'qap_discover')).toBe(9);
    expect(() => createAuthorizedMcpServer({ handlers: [new DiscoveryHandler({})] })).toThrow();
    spy.mockRejectedValueOnce(new Error(canary));
    expect(await call(client, f.root)).toMatchObject({ code: 'execution_failed' });
    expect(spy).toHaveBeenCalledTimes(1); expect(f.hits).toEqual([]);
    const other = await connect({ ...f.options, discoveryAuthorizations: [] });
    expect(await call(other, f.root)).toMatchObject({ code: 'discovery_authorization_required' });
    expect(f.hits).toEqual([]);
  });

  it('navigates a real MPA, returns actual counts, commits once and reopens physical SQLite', async () => {
    const f = await fixture(); const before = readFileSync(f.lifecyclePath, 'utf8');
    mkdirSync(join(f.root, '.qa', 'cache', 'sessions'), { recursive: true });
    writeFileSync(join(f.root, '.qa', 'cache', 'sessions', 'synthetic.json'), canary);
    const commit = vi.spyOn(f.store, 'commit'); const client = await connect(f.options);
    const data = await call(client, f.root);
    expect(data).toMatchObject({ status: 'partial', persistence: 'committed', observations: 6, evidence: 3,
      counts: { visited_routes: 3, views: 3, blocked_routes: 1, forms: 3 }, cleanup: { browser_closed: true, proxy_closed: true } });
    expect(f.hits).toEqual(['/', '/about', '/contact']); expect(commit).toHaveBeenCalledTimes(1);
    expect(readFileSync(f.lifecyclePath, 'utf8')).toBe(before); expect(existsSync(join(f.root, '.qa', 'modules'))).toBe(false);
    const observations = (await f.store.query('a', 'observation', { limit: 100 })).items;
    expect(observations).toHaveLength(6); expect((await f.store.query('a', 'evidence', { limit: 100 })).items).toHaveLength(3);
    expect((await f.store.query('b', 'observation', { limit: 100 })).items).toHaveLength(0);
    for (const o of observations) {
      expect((await f.store.history('a', 'observation', o.entity.id)).items).toHaveLength(1);
      expect(await f.store.get('a', 'evidence', o.entity.evidence.id)).toMatchObject({ revision: 1 });
    }
    f.store.close(); const reopened = new SqliteKnowledgeAdapter(f.path); stores.push(reopened);
    expect((await reopened.query('a', 'observation', { limit: 100 })).items).toHaveLength(6);
    const db = new DatabaseSync(f.path); expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]); db.close();
    for (const file of readdirSync(join(f.root, '.qa')).filter(n => n.startsWith('synthetic.sqlite'))) {
      expect(readFileSync(join(f.root, '.qa', file)).includes(Buffer.from(canary))).toBe(false);
    }
  }, 30000);

  it('keeps project bindings and physical stores isolated between server instances', async () => {
    const first = await fixture(); const second = await fixture();
    const client = await connect(first.options);

    // The host gate denies the foreign root before the tool runs, not as a browser outage.
    expect(await call(client, second.root)).toMatchObject({
      status: 'blocked', category: 'human_authorization', code: 'workspace_authorizer_not_configured',
    });
    expect(first.hits).toEqual([]); expect(second.hits).toEqual([]);
    expect((await first.store.query('a', 'observation', { limit: 100 })).items).toHaveLength(0);
    expect((await second.store.query('a', 'observation', { limit: 100 })).items).toHaveLength(0);

    // The first authorized instance must still acquire real evidence only
    // in its own store; a denied cross-project call cannot poison it.
    expect(await call(client, first.root)).toMatchObject({ persistence: 'committed' });
    expect((await first.store.query('a', 'observation', { limit: 100 })).items).toHaveLength(6);
    expect((await second.store.query('a', 'observation', { limit: 100 })).items).toHaveLength(0);
    expect(second.hits).toEqual([]);

    // Independently authorized server 2 remains functional afterwards.
    const other = await connect(second.options);
    expect(await call(other, second.root)).toMatchObject({ persistence: 'committed' });
    expect((await first.store.query('a', 'observation', { limit: 100 })).items).toHaveLength(6);
    expect((await second.store.query('a', 'observation', { limit: 100 })).items).toHaveLength(6);
    expect(first.hits).toEqual(['/', '/about', '/contact']);
    expect(second.hits).toEqual(['/', '/about', '/contact']);
  }, 30000);

  it.each([false, true])('distinguishes static completion from a script dependent shell (%s)', async scripted => {
    const f = await fixture(`<main><button>Button</button>${scripted ? '<script>document.body.dataset.loaded = true</script>' : ''}</main>`);
    const client = await connect(f.options); const data = await call(client, f.root);
    expect(data).toMatchObject({ status: scripted ? 'partial' : 'completed', persistence: 'committed',
      counts: { views: 1, visited_routes: 1, controls: 1 }, mode: 'fresh_anonymous_static' });
    expect(data.limitations).toContain('STATIC_MODE_NO_APPLICATION_JAVASCRIPT');
  }, 30000);

  it.each(['credentials', 'profile', 'profileId', 'storageState', 'cookies', 'session', 'auth'])('blocks %s without navigation or credential reflection', async key => {
    const f = await fixture(); const client = await connect(f.options);
    expect(await call(client, f.root, { [key]: { password: canary } })).toEqual({ status: 'error', code: 'invalid_auth_arguments' });
    // Without nested secrets the tool still refuses the same channel on its own.
    expect(await call(client, f.root, { [key]: { value: 'synthetic' } })).toMatchObject(['credentials', 'storageState', 'cookies'].includes(key)
      ? { status: 'error', code: 'invalid_auth_arguments' }
      : { status: 'blocked', code: 'authentication_not_supported', persistence: 'not_attempted' });
    expect(f.hits).toEqual([]);
  });

  it.each(['/unknown', '//127.0.0.1/', '/a/../', '/%2e/', '/?token=secret', '/#fragment', 'http://user:secret@127.0.0.1/', '/a\\b', ' /'])('rejects ambiguous or unauthorized target %s', async path => {
    const f = await fixture(); const client = await connect(f.options);
    // Con una credencial en la dirección, la llamada se rechaza antes de llegar a la herramienta.
    const code = /secret/.test(path) ? 'sensitive_text_rejected' : 'url_not_authorized';
    expect(await call(client, f.root, { path })).toMatchObject({ status: 'blocked', code }); expect(f.hits).toEqual([]);
  });

  it.each(['ONBOARDING', 'SCOPING', 'WRAP_UP'])('retains phase gate %s without lifecycle writes', async phase => {
    const f = await fixture(); writeFileSync(f.lifecyclePath, JSON.stringify({ ...f.lifecycle, phase }));
    const client = await connect(f.options); expect(await call(client, f.root)).toMatchObject({ status: 'blocked', code: 'phase_restricted' }); expect(f.hits).toEqual([]);
  });

  it('blocks missing binding, stale authorization and incompatible environment', async () => {
    const f = await fixture();
    expect(await call(await connect({ ...f.options, knowledgeBindings: [] }), f.root)).toMatchObject({ code: 'knowledge_unbound' });
    await f.store.commit('a', [{ kind: 'environment', entity: { ...f.environment, rate_limit_ms: 1 }, expected_revision: 1, trace }]);
    expect(await call(await connect(f.options), f.root)).toMatchObject({ code: 'authorization_context_mismatch' });
    expect(await call(await connect({ ...f.options, knowledgeBindings: [{ ...f.options.knowledgeBindings![0], environmentId: 'other' }] }), f.root)).toMatchObject({ code: 'context_incompatible' });
    expect(f.hits).toEqual([]);
  });

  it('requires explicit read-only host acknowledgement and rejects authenticated plans/terminal modules', async () => {
    const f = await fixture(); f.authorization.authorization.read_only_acknowledged = false as true;
    expect(await call(await connect(f.options), f.root)).toMatchObject({ code: 'authorization_context_mismatch' });
    f.authorization.authorization.read_only_acknowledged = true;
    writeFileSync(f.lifecyclePath, JSON.stringify({ ...f.lifecycle, session: { ...f.lifecycle.session, auth: { required: true } } }));
    expect(await call(await connect(f.options), f.root)).toMatchObject({ status: 'blocked', code: 'auth_required', downgraded_to_anonymous: false });
    writeFileSync(f.lifecyclePath, JSON.stringify({ ...f.lifecycle, modules: { catalog: { state: 'closed' } } }));
    expect(await call(await connect(f.options), f.root)).toMatchObject({ code: 'module_restricted' }); expect(f.hits).toEqual([]);
    expect(await call(await connect(f.options), f.root, { name: 'toString' })).toMatchObject({ code: 'module_restricted' });
    expect(await call(await connect(f.options), f.root, { name: '__proto__' })).toMatchObject({ code: 'module_restricted' });
    expect(f.hits).toEqual([]);
  });

  it('keeps host configuration isolated from later caller mutations', async () => {
    const f = await fixture(); const client = await connect(f.options);
    f.authorization.authorization.navigation_urls.length = 0;
    expect(await call(client, f.root, { path: '/about' })).toMatchObject({ persistence: 'committed' });
  }, 30000);

  it('rejects an already cancelled dispatcher invocation before crawler start', async () => {
    const f = await fixture(); const dispatcher = new ToolDispatcher().register(new DiscoveryHandler(f.options, [f.authorization])).seal();
    const response = await dispatcher.dispatch({ name: 'qap_discover', arguments: { targetPath: f.root, name: 'catalog', path: '/' } }, { requestId: 'c', signal: AbortSignal.abort() });
    expect(JSON.stringify(response)).toContain('cancelled'); expect(f.hits).toEqual([]);
  });

  it('propagates in-flight dispatcher cancellation to transport and waits for cleanup', async () => {
    const f = await fixture(); const abort = new AbortController();
    Object.assign(f.authorization, { dependencies: { browser: { channel: 'chrome' }, resolver: async () => {
      abort.abort(); return [{ address: '127.0.0.1', family: 4 }];
    } } });
    // Host resolver is trusted and deliberately aborts while the real crawler is running.
    const host = 'cancel.example.test', base = f.origin.replace('127.0.0.1', host);
    await f.store.commit('a', [{ kind: 'environment', entity: { ...f.environment, base_url: base, safe_domains: [host] }, expected_revision: 1, trace }]);
    Object.assign(f.authorization, { environmentRevision: 2, authorization: { ...f.authorization.authorization, navigation_urls: [base + '/'] } });
    const dispatcher = new ToolDispatcher().register(new DiscoveryHandler(f.options, [f.authorization])).seal();
    const response = await dispatcher.dispatch({ name: 'qap_discover', arguments: { targetPath: f.root, name: 'catalog', path: '/' } }, { requestId: 'active', signal: abort.signal });
    const item = response.content[0]; if (item.type !== 'text') throw new Error('Expected text');
    expect(JSON.parse(item.text)).toMatchObject({ status: 'indeterminate', persistence: 'not_attempted', cleanup: { browser_closed: true, proxy_closed: true } });
    expect(abort.signal.aborted).toBe(true); expect(f.hits).toEqual([]);
  }, 30000);

  it('sanitizes host failures and emits no secret-bearing console logs', async () => {
    const f = await fixture(); const log = vi.spyOn(console, 'log'); const warn = vi.spyOn(console, 'warn'); const error = vi.spyOn(console, 'error');
    // Fail the read owned by Discovery; the earlier host-intent probe reads 'continuity' and fails closed on its own.
    const get = f.store.get.bind(f.store);
    vi.spyOn(f.store, 'get').mockImplementation((app, kind, ...rest) => kind === 'application'
      ? Promise.reject(new Error(canary)) : get(app, kind, ...rest));
    expect(await call(await connect(f.options), f.root)).toMatchObject({ status: 'indeterminate', code: 'DISCOVERY_UNAVAILABLE', persistence: 'not_attempted' });
    expect(JSON.stringify([log.mock.calls, warn.mock.calls, error.mock.calls])).not.toContain(canary); expect(f.hits).toEqual([]);
  });

  it.each(['page', 'bytes', 'browser', 'redirect', 'private', 'dns'])('delegates %s denial and budgets to the real crawler', async mode => {
    const f = await fixture();
    if (mode === 'page') Object.assign(f.authorization, { limits: { max_pages: 1 } });
    if (mode === 'bytes') Object.assign(f.authorization, { limits: { max_bytes: 1 } });
    if (mode === 'browser') Object.assign(f.authorization, { dependencies: { browser: { executable_path: join(f.root, 'missing-browser.exe') } } });
    if (mode === 'private') f.authorization.authorization.allowed_ips = [];
    if (mode === 'dns') {
      const host = 'rebind.example.test';
      const base = f.origin.replace('127.0.0.1', host);
      f.environment.base_url = base; f.environment.safe_domains = [host];
      await f.store.commit('a', [{ kind: 'environment', entity: f.environment, expected_revision: 1, trace }]);
      f.authorization = { ...f.authorization, environmentRevision: 2, authorization: { ...f.authorization.authorization, navigation_urls: [base + '/'] }, dependencies: { browser: { channel: 'chrome' }, resolver: async () => [{ address: '127.0.0.1', family: 4 }, { address: '10.0.0.1', family: 4 }] } };
      Object.assign(f.options, { discoveryAuthorizations: [f.authorization] });
    }
    const client = await connect(f.options); const data = await call(client, f.root, { path: mode === 'redirect' ? '/redirect' : '/' });
    expect(data.status).not.toBe('completed');
    expect(f.hits).not.toContain('/forbidden');
    if (mode === 'redirect') {
      expect(data.routes).toContainEqual(expect.objectContaining({ state: 'blocked', reason: 'SCOPE_BLOCKED' }));
    }
    if (['private', 'dns', 'browser'].includes(mode)) { expect(f.hits).toEqual([]); expect(data.persistence).toBe('not_attempted'); }
    if (mode === 'page') expect(data).toMatchObject({ counts: { visited_routes: 1, candidate_routes: 2 }, persistence: 'committed' });
  }, 30000);

  it('reports atomic persistence failure without fabricated persisted findings', async () => {
    const f = await fixture(); const db = new DatabaseSync(f.path);
    db.exec(`CREATE TRIGGER synthetic_fail BEFORE INSERT ON knowledge_revisions WHEN NEW.kind='observation' BEGIN SELECT RAISE(ABORT, '${canary}'); END`);
    db.close();
    const client = await connect(f.options); expect(await call(client, f.root)).toMatchObject({ status: 'indeterminate', code: 'PERSISTENCE_FAILED', persistence: 'failed' });
    expect((await f.store.query('a', 'observation', { limit: 100 })).items).toHaveLength(0);
    expect((await f.store.query('a', 'evidence', { limit: 100 })).items).toHaveLength(0);
  }, 30000);
});

async function bridgeFixture() {
  const f = await fixture();
  await f.store.commit('a', [{ kind: 'module', expected_revision: 0, trace, entity: {
    id: 'module-catalog', application_id: 'a', key: 'catalog-key', title: 'Synthetic canonical module',
    certainty: 'pending_review', criticality: 'medium', dependencies: [], created_at: time, updated_at: time, is_active: true,
  } }]);
  const link: ModuleBinding = { plannedName: 'catalog', moduleId: 'module-catalog', moduleKey: 'catalog-key', moduleRevision: 1,
    applicationRevision: 1, environmentRevision: 1, provenance: 'host_declared' };
  const context = { projectRoot: f.root, applicationId: 'a', environmentId: 'local', moduleBindings: [link] };
  const options = { ...f.options, knowledgeBindings: [{ ...context, store: f.store }] };
  return { ...f, link, context, options, bridge: new ModuleObservationBridge(f.store, context) };
}

describe('VNEXT-013-R2 canonical execution scope bridge', () => {

  it('R4: real crawler to canonical interview, independent review, secure waiver and WRAP_UP through MCP', async () => {
    const f = await bridgeFixture();

    // This fixture deliberately provides an independent, explicit host decision.
    // An MCP caller cannot forge either approval. No unattended approval exists.
    let reviewAllowed = false;
    let closureAllowed = false;
    let reviewRequests = 0;
    let closureRequests = 0;
    const interviewApprovalId = randomUUID();
    const closureApprovalId = randomUUID();
    const interviewGateway: IHumanReviewGateway = {
      review: async request => {
        reviewRequests++;
        if (!reviewAllowed) return null;
        return {
          requestDigest: request.requestDigest,
          approvalId: interviewApprovalId,
          decision: 'confirm',
          presentedStatementDigest: request.statementDigest,
          reviewer: 'synthetic-independent-business-reviewer',
          decidedAt: new Date(Date.now() - 1000).toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        };
      },
    };
    const closureGateway: IModuleClosureReviewGateway = {
      reviewClosure: async request => {
        closureRequests++;
        if (!closureAllowed) return null;
        return {
          requestDigest: request.requestDigest,
          approvalId: closureApprovalId,
          decision: 'approve',
          reviewer: 'synthetic-independent-closure-reviewer',
          decidedAt: new Date(Date.now() - 1000).toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        };
      },
    };
    const closureStore = new SqliteModuleClosureStore({
      projectRoot: f.root, applicationId: 'a', environmentId: 'local',
      path: join(f.root, 'closure.sqlite'), key: randomBytes(32),
      protection: 'host_private_directory_and_managed_key', initialize: true,
    });
    closureStores.push(closureStore);
    const client = await connect({
      ...f.options,
      knowledgeBindings: [{
        ...f.context, store: f.store, humanReviewGateway: interviewGateway,
        moduleClosureStore: closureStore, moduleClosureReviewGateway: closureGateway,
      }],
    });

    // Real local HTTP/Chromium acquisition, real SQLite observations and
    // host-declared module relation. No legacy rules.yaml projection.
    const acquisition = await call(client, f.root);
    expect(acquisition).toMatchObject({
      acquisition_persistence: 'committed', module_identity_status: 'resolved',
      association_status: 'confirmed', associated_observations: 6,
    });
    expect((await f.store.query('a', 'observation')).items).toHaveLength(6);
    expect((await f.store.query('a', 'requirement')).items).toHaveLength(0);

    const command = (canonical_interview: unknown) => invoke(client, f.root, 'qap_rules_set', {
      module: 'catalog', canonical_interview,
    });
    const opened = await command({ action: 'next' });
    expect(opened).toMatchObject({ status: 'interviewing', association_status: 'available',
      question: { category: 'proposito' } });
    const questionId = (opened.question as { id: string }).id;
    expect(await command({ action: 'propose', question_id: questionId, version: 0, expected_revision: 0,
      proposal: { title: 'Consultar el catálogo', description: 'El catálogo debe mostrar los productos disponibles para la consulta.',
        category: 'functional' } })).toMatchObject({ status: 'pending_review' });
    const review = { action: 'review', question_id: questionId, version: 1 };
    expect(await command(review)).toMatchObject({ status: 'blocked', code: 'human_review_not_authorized' });
    expect((await f.store.query('a', 'requirement')).items).toHaveLength(0);
    expect(reviewRequests).toBe(1);
    reviewAllowed = true;
    expect(await command(review)).toMatchObject({ status: 'confirmed', revision: 1 });
    expect((await f.store.query('a', 'requirement')).items).toHaveLength(1);

    const status = await invoke(client, f.root, 'qap_status');
    expect(status).toMatchObject({ canonical_modules: [{
      interview: { confirmed_requirements: 1, coverage: 'not_certified' },
    }] });
    expect(await invoke(client, f.root, 'qap_module_close', {
      module: 'catalog', action: 'close', user_confirmed: true,
    })).toMatchObject({ status: 'blocked', code: 'canonical_closure_required' });
    expect(await invoke(client, f.root, 'qap_session_close'))
      .toMatchObject({ status: 'blocked', code: 'canonical_module_closure_required' });
    expect(await invoke(client, f.root, 'qap_module_close', {
      module: 'catalog', canonical_closure: { action: 'evaluate' },
    })).toMatchObject({ status: 'evaluated' });

    // The independent host deliberately approves a *waiver*, NOT a full
    // coverage certification. This remains honest about missing categories.
    const waive = { module: 'catalog', canonical_closure: {
      action: 'waive', reason: 'Renuncia sintética de prueba por cobertura pendiente de revisión',
    } };
    expect(await invoke(client, f.root, 'qap_module_close', waive))
      .toMatchObject({ status: 'blocked', code: 'closure_review_pending' });
    expect(closureRequests).toBe(1);
    closureAllowed = true;
    expect(await invoke(client, f.root, 'qap_module_close', waive))
      .toMatchObject({ status: 'waived' });

    const lifecycleAfterWaiver = JSON.parse(readFileSync(f.lifecyclePath, 'utf8')) as {
      modules: { catalog: { state: string; waived_reason?: string } };
      history: Array<{ to: string; reason?: string }>;
    };
    expect(lifecycleAfterWaiver.modules.catalog).toMatchObject({
      state: 'waived', waived_reason: waive.canonical_closure.reason,
    });
    expect(lifecycleAfterWaiver.history.some(entry =>
      entry.to === 'catalog:waived' && entry.reason === waive.canonical_closure.reason)).toBe(true);
    expect((await f.store.query('a', 'relation')).items
      .some(item => item.trace.source === 'canonical_module_waiver_v1')).toBe(true);

    const closed = await invoke(client, f.root, 'qap_session_close');
    expect(closed).toMatchObject({ status: 'success', fase: 'WRAP_UP' });
    expect(existsSync(closed.report_path as string)).toBe(true);
    expect((await invoke(client, f.root, 'qap_status')).fase).toBe('WRAP_UP');
    expect((await f.store.query('a', 'requirement')).items).toHaveLength(1);
    expect(existsSync(join(f.root, '.qa', 'modules', 'catalog', 'rules.yaml'))).toBe(false);
    expect(f.hits).toEqual(['/', '/about', '/contact']);
  }, 45000);

  it.each(['missing', 'wrong-id', 'wrong-key', 'inactive', 'ambiguous', 'application', 'environment', 'revision', 'unplanned', 'id-key-conflict'])('rejects unsafe identity: %s', async scenario => {
    const f = await bridgeFixture();
    let context = f.context;
    if (scenario === 'missing') context = { ...context, moduleBindings: [] };
    if (scenario === 'wrong-id') context = { ...context, moduleBindings: [{ ...f.link, moduleId: 'missing' }] };
    if (scenario === 'wrong-key') context = { ...context, moduleBindings: [{ ...f.link, moduleKey: canary }] };
    if (scenario === 'ambiguous') context = { ...context, moduleBindings: [f.link, f.link] };
    if (scenario === 'application') context = { ...context, applicationId: 'other' };
    if (scenario === 'environment') context = { ...context, environmentId: 'other' };
    if (scenario === 'revision') context = { ...context, moduleBindings: [{ ...f.link, moduleRevision: 2 }] };
    if (scenario === 'unplanned') writeFileSync(f.lifecyclePath, JSON.stringify({ ...f.lifecycle, session: { ...f.lifecycle.session, plan: [] } }));
    if (scenario === 'inactive' || scenario === 'id-key-conflict') {
      const module = await f.store.get('a', 'module', f.link.moduleId); if (!module) throw new Error('fixture');
      await f.store.commit('a', [{ kind: 'module', expected_revision: scenario === 'inactive' ? 1 : 0, trace,
        entity: { ...module.entity, ...(scenario === 'inactive' ? { is_active: false } : { id: f.link.moduleKey, key: 'different-key' }) } }]);
    }
    expect((await new ModuleObservationBridge(f.store, context).resolve('catalog')).status).not.toBe('resolved');
    expect((await f.store.query('a', 'relation')).items).toHaveLength(0);
    expect(f.hits).toEqual([]);
  });

  it('persists real MCP/Chrome/MPA associations, reopens SQLite, projects status, and preserves epistemic planes', async () => {
    const f = await bridgeFixture(); const client = await connect(f.options);
    const lifecycle = readFileSync(f.lifecyclePath, 'utf8');
    const data = await invoke(client, f.root, 'qap_discover', { name: 'catalog', path: '/', description: canary, tags: [canary] });
    // The caller's own description titles its dossier (f1ca225d); the page's canary must not surface anywhere else.
    const scope = (data.discovery_dossier as { scope: Record<string, unknown> }).scope;
    expect(scope.module_title).toBe(canary); scope.module_title = null;
    expect(JSON.stringify(data)).not.toContain(canary);
    expect(data).toMatchObject({ acquisition_status: 'partial', acquisition_persistence: 'committed', association_status: 'confirmed', module_identity_status: 'resolved', associated_observations: 6, confirmed_relations: 6, coverage: 'partial' });
    const receipt = data.association_receipt as AssociationReceipt;
    const records = (await f.store.query('a', 'relation')).items;
    expect(records).toHaveLength(6);
    for (const r of records) {
      expect(r.entity).toMatchObject({ predicate: 'related_to', source: { kind: 'module', id: f.link.moduleId, revision: 1 }, target: { kind: 'observation', revision: 1 } });
      expect(await f.store.get('a', 'observation', r.entity.target.id, r.entity.target.revision)).not.toBeNull();
      expect(r.references).toContainEqual({ kind: 'module', id: f.link.moduleId, revision: 1 });
      expect(r.trace.review).toBe('unreviewed');
    }
    const status = await invoke(client, f.root, 'qap_status');
    expect(status.canonical_modules).toMatchObject([{ module_identity_status: 'resolved', executions: [{ association_status: 'confirmed', associated_observations: 6, candidate_views: 3, forms: 3, html_required_controls: 3, human_review_required: true }] }]);
    expect(readFileSync(f.lifecyclePath, 'utf8')).toBe(lifecycle);
    expect(existsSync(join(f.root, '.qa', 'modules'))).toBe(false);
    for (const kind of ['requirement', 'assessment', 'inference', 'view'] as const) expect((await f.store.query('a', kind)).items).toHaveLength(0);
    expect((await f.store.get('a', 'module', f.link.moduleId))?.entity.certainty).toBe('pending_review');
    f.store.close();
    const reopened = new SqliteKnowledgeAdapter(f.path); stores.push(reopened);
    const bridge = new ModuleObservationBridge(reopened, f.context);
    expect(await bridge.associate('catalog', { observations: receipt.observations, execution: receipt.execution, binding: receipt.binding, version: 1 }))
      .toMatchObject({ association_status: 'confirmed', confirmed_relations: 6 });
    expect((await reopened.query('a', 'relation')).items).toEqual(records);
    for (const file of readdirSync(join(f.root, '.qa')).filter(n => n.startsWith('synthetic.sqlite'))) expect(readFileSync(join(f.root, '.qa', file)).includes(Buffer.from(canary))).toBe(false);
    expect(JSON.stringify(status.canonical_modules)).not.toContain(canary);
    const db = new DatabaseSync(f.path); expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]); db.close();
  }, 30000);

  it('recovers after physical association rollback without reacquisition or history changes; rejects shortened and mixed receipts', async () => {
    const f = await bridgeFixture();
    const commits = vi.spyOn(f.store, 'commit');
    const db = new DatabaseSync(f.path);
    db.exec(`CREATE TRIGGER bridge_fail BEFORE INSERT ON knowledge_revisions WHEN NEW.kind='relation' BEGIN SELECT RAISE(ABORT, '${canary}'); END`);
    const client = await connect(f.options); const data = await call(client, f.root);
    expect(data).toMatchObject({ acquisition_persistence: 'committed', association_status: 'persistence_failed', confirmed_relations: 0 });
    const receipt = data.association_receipt as AssociationReceipt;
    const facts = (await f.store.query('a', 'observation')).items;
    const evidence = (await f.store.query('a', 'evidence')).items;
    expect(facts).toHaveLength(6); expect(evidence).toHaveLength(3);
    expect((await f.store.query('a', 'relation')).items).toHaveLength(0);
    db.exec('DROP TRIGGER bridge_fail'); db.close();
    // Explicit synthetic prefix: the bridge itself always submits a single atomic edge batch.
    const attempted = commits.mock.calls.find(([, writes]) => writes.some(w => w.kind === 'relation'))?.[1];
    if (!attempted) throw new Error('missing attempted edges');
    await f.store.commit('a', attempted.slice(0, 1));
    expect(await f.bridge.project('catalog')).toMatchObject({ executions: [{ association_status: 'incomplete', associated_observations: 1, expected_observations: 6 }] });
    const hits = [...f.hits];
    expect(await f.bridge.associate('catalog', { ...receipt, extra: canary } as AssociationReceipt)).toMatchObject({ association_status: 'blocked', code: 'invalid_receipt' });
    expect(await f.bridge.associate('catalog', { ...receipt, observations: receipt.observations.slice(1) })).toMatchObject({ association_status: 'blocked', code: 'persisted_fact_incompatible' });
    expect(await f.bridge.associate('catalog', { ...receipt, execution: '00000000-0000-4000-8000-000000000000' })).toMatchObject({ association_status: 'blocked' });
    expect(await f.bridge.associate('catalog', receipt)).toMatchObject({ association_status: 'confirmed', confirmed_relations: 6 });
    expect(f.hits).toEqual(hits);
    expect((await f.store.query('a', 'observation')).items).toEqual(facts); expect((await f.store.query('a', 'evidence')).items).toEqual(evidence);
    for (const fact of facts) expect((await f.store.history('a', 'observation', fact.id)).items).toHaveLength(1);
    const next = await call(client, f.root);
    expect(next.execution_id).not.toBe(receipt.execution); expect((await f.store.query('a', 'relation')).items).toHaveLength(12);
    expect(await f.bridge.associate('catalog', { ...receipt, observations: (next.association_receipt as AssociationReceipt).observations })).toMatchObject({ association_status: 'blocked' });
  }, 30000);

  it('two physical connections race with CAS; retry is idempotent and context changes block recovery', async () => {
    const f = await bridgeFixture();
    // Acquisition is real; deliberately leave it unassociated by omitting the host module mapping.
    const client = await connect({ ...f.options, knowledgeBindings: [{ ...f.context, moduleBindings: [], store: f.store }] });
    const data = await call(client, f.root);
    expect(data).toMatchObject({ acquisition_persistence: 'committed', association_status: 'blocked', module_identity_status: 'unbound' });
    const ids = (await f.store.query('a', 'observation')).items.map(o => o.id);
    const receipt = await f.bridge.receipt('catalog', data.execution_id as string, ids); if (!receipt) throw new Error('fixture receipt');
    const other = new SqliteKnowledgeAdapter(f.path); stores.push(other);
    const second = new ModuleObservationBridge(other, f.context);
    const outcomes = await Promise.all([f.bridge.associate('catalog', receipt), second.associate('catalog', receipt)]);
    expect(outcomes.map(o => o.association_status)).toContain('confirmed');
    expect(outcomes.map(o => o.association_status)).toContain('conflict');
    expect(outcomes.every(o => ['confirmed', 'conflict'].includes(o.association_status))).toBe(true);
    expect(await second.associate('catalog', receipt)).toMatchObject({ association_status: 'confirmed', confirmed_relations: 6 });
    expect((await other.query('a', 'relation')).items).toHaveLength(6);
    writeFileSync(f.lifecyclePath, JSON.stringify({ ...f.lifecycle, session: { ...f.lifecycle.session, id: 'changed' } }));
    expect(await second.associate('catalog', receipt)).toMatchObject({ association_status: 'context_changed' });
    expect((await other.query('a', 'relation')).items).toHaveLength(6);
    writeFileSync(f.lifecyclePath, JSON.stringify(f.lifecycle));
    const prior = (await other.query('a', 'relation')).items[0];
    await other.commit('a', [{ kind: 'relation', entity: { ...prior.entity, predicate: 'supports' }, expected_revision: 1, trace: prior.trace }]);
    expect(await second.associate('catalog', receipt)).toMatchObject({ association_status: 'conflict', code: 'existing_relation_mismatch' });
    expect((await other.history('a', 'relation', prior.id)).items).toHaveLength(2);
  }, 30000);

  it('isolates same planned names across physical projects and rejects another project receipt', async () => {
    const first = await bridgeFixture(), second = await bridgeFixture();
    expect((await first.bridge.resolve('catalog')).status).toBe('resolved');
    const identity = await first.bridge.resolve('catalog'); if (identity.status !== 'resolved') throw new Error('fixture');
    const receipt: AssociationReceipt = { version: 1, binding: identity.fingerprint, execution: '00000000-0000-4000-8000-000000000000', observations: ['00000000-0000-4000-8000-000000000001'] };
    expect(await second.bridge.associate('catalog', receipt)).toMatchObject({ association_status: 'context_changed', code: 'binding_changed' });
    expect(await second.bridge.project('catalog')).toMatchObject({ association_status: 'absent', absence_does_not_imply_no_observations: true });
    expect((await second.store.query('a', 'relation')).items).toHaveLength(0);
  });

  it('detects context changed at the edge commit boundary without deleting already acquired facts', async () => {
    const f = await bridgeFixture();
    const original = f.store.commit.bind(f.store);
    vi.spyOn(f.store, 'commit').mockImplementation(async (app, writes) => {
      if (writes.some(w => w.kind === 'relation')) {
        const env = await f.store.get('a', 'environment', 'local'); if (!env) throw new Error('fixture');
        await original('a', [{ kind: 'environment', expected_revision: env.revision, entity: { ...env.entity, rate_limit_ms: 1 }, trace }]);
      }
      return original(app, writes);
    });
    const client = await connect(f.options);
    expect(await call(client, f.root)).toMatchObject({ acquisition_persistence: 'committed', association_status: 'context_changed', confirmed_relations: 0 });
    expect((await f.store.query('a', 'observation')).items).toHaveLength(6);
    expect((await f.store.query('a', 'evidence')).items).toHaveLength(3);
    expect(await f.bridge.project('catalog')).toMatchObject({ module_identity_status: 'context_changed', association_status: 'unknown' });
    const db = new DatabaseSync(f.path); expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]); db.close();
  }, 30000);
});
