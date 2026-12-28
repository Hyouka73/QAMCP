import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { QAP_CAPABILITIES } from '@qap/shared';
import { afterEach, describe, expect, it } from 'vitest';

import { QapApplicationService } from '../application/application-service.js';
import { atomicRecordAuthAuthorization, loadAuthAuthorizationsFromDisk } from '../auth-authorizer.js';
import { atomicRecordDiscoveryAuthorization, loadDiscoveryAuthorizationsFromDisk } from '../discovery-authorizer.js';
import { loadHostComposition } from '../host-composition.js';
import { InteractiveAccess, type InteractiveScope } from '../interactive-access.js';
import { decodeGrants, encodeGrants, workspaceStorageKey } from '../project-reset.js';
import { createMcpServer } from '../server.js';
import { atomicRecordTestAuthorization, loadTestAuthorizationsFromDisk } from '../test-authorizer.js';
import { authorizeRoot } from './fixtures/authorized-host.js';
import { toolText } from './helpers/tool-result.js';
import { answersDeletion } from './helpers/deletion-answer.js';

const ORIGIN = 'https://revival.example';
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/** The standard host composition over disposable directories; only the operator's answers are simulated. */
async function openHost(base: string, key: string) {
  const composition = await loadHostComposition({ VITEST: '1', NODE_ENV: 'test', QAP_MCP_HOST_DATA_DIR: join(base, 'host') });
  const service = composition.options.applicationService!;
  const server = createMcpServer({ ...composition.options, sessionPersistenceKey: key,
    projectResetAuthorizer: () => Promise.resolve('approved') });
  const client = new Client({ name: 'root-deletion-revival', version: '1' }, { capabilities: {} });
  answersDeletion(client);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    await client.close(); await server.close(); composition.close();
  };
  cleanups.push(close);
  return { composition, service, close, call: async (name: string, args: Record<string, unknown>) =>
    JSON.parse(toolText(await client.callTool({ name, arguments: args }))) as Record<string, unknown> };
}

async function fixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'qap-revival-')));
  cleanups.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
  const root = join(base, 'target'), neighbor = join(base, 'neighbor');
  mkdirSync(root); mkdirSync(neighbor);
  const key = randomBytes(32).toString('hex');
  const directory = join(base, 'host', 'workspaces');
  const paths = {
    roots: join(directory, 'authorized-roots.json'),
    discovery: join(directory, 'discovery-authorizations.json'),
    auth: join(directory, 'auth-authorizations.json'),
    test: join(directory, 'test-authorizations.json'),
    grants: join(directory, 'qa-session-authorizations.enc'),
  };
  const host = await openHost(base, key);
  const scopeOf = (projectRoot: string): InteractiveScope => ({ projectRoot, environmentId: 'local', environmentRevision: 1,
    applicationId: 'workspace-' + workspaceStorageKey(projectRoot).slice(0, 32), baseUrl: ORIGIN + '/', origin: ORIGIN, isProduction: false });
  const grants = [];
  for (const workspace of [root, neighbor]) {
    authorizeRoot(host.service, paths.roots, workspace);
    await host.composition.options.workspaceBootstrap!.prepare(workspace, ORIGIN + '/');
    const project = host.service.findActiveProjectByRoot(workspace)!;
    for (const capability of ['login', 'observe', 'execute'] as const) {
      host.service.authority.grant({ project_id: project.project_id, capability, granted_by: 'synthetic_host_operator' });
    }
    const scope = scopeOf(workspace);
    atomicRecordDiscoveryAuthorization(paths.discovery, { projectRoot: workspace, applicationId: scope.applicationId,
      environmentId: 'local', environmentRevision: 1,
      authorization: { read_only_acknowledged: true, navigation_urls: [ORIGIN + '/'] } });
    atomicRecordAuthAuthorization(paths.auth, { projectRoot: workspace, origin: ORIGIN, profileLabel: 'qa', loginMode: 'auto',
      authorizedAt: new Date().toISOString() });
    atomicRecordTestAuthorization(paths.test, { projectRoot: workspace, allowedOrigins: [ORIGIN], allowRedirectsToAllowedOnly: true });
    grants.push({ ...scope, profile: 'qa', profileFingerprint: 'fixture', operations: ['login', 'discovery_profile'],
      expiresAt: Date.now() + 3_600_000 });
  }
  writeFileSync(paths.grants, JSON.stringify(encodeGrants(grants, key)));

  /** Roots that still hold a persisted authorization, read back through the production loaders. */
  const persisted = () => ({
    discovery: loadDiscoveryAuthorizationsFromDisk(paths.discovery).map(item => item.projectRoot),
    auth: loadAuthAuthorizationsFromDisk(paths.auth).map(item => item.projectRoot),
    test: loadTestAuthorizationsFromDisk(paths.test).map(item => item.projectRoot),
    session: (decodeGrants(readFileSync(paths.grants), key) as Array<{ projectRoot: string }>).map(item => item.projectRoot),
  });
  /** What a freshly started host would accept for a workspace without asking the operator again. */
  const sessionAccepted = (workspace: string) => {
    const access = new InteractiveAccess({}, undefined, undefined, undefined,
      { sessionPersistenceKey: key, authorizationPersistencePath: paths.grants });
    try {
      return (['login', 'discovery_profile'] as const).map(operation =>
        access.hasValidSessionAuthorization(scopeOf(workspace), 'qa', operation));
    } finally { access.close(); }
  };
  const sql = (statement: string) => {
    const db = new DatabaseSync(join(base, 'host', 'application', 'app-service.sqlite'));
    try { db.exec(statement); } finally { db.close(); }
  };
  return { base, root, neighbor, key, paths, host, persisted, sessionAccepted, sql,
    project: host.service.findActiveProjectByRoot(root)!, neighborProject: host.service.findActiveProjectByRoot(neighbor)! };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const both = (f: Fixture) => ({ discovery: [f.root, f.neighbor], auth: [f.root, f.neighbor], test: [f.root, f.neighbor], session: [f.root, f.neighbor] });
const onlyNeighbor = (f: Fixture) => ({ discovery: [f.neighbor], auth: [f.neighbor], test: [f.neighbor], session: [f.neighbor] });
const allowed = (service: QapApplicationService, projectId: string) =>
  QAP_CAPABILITIES.filter(capability => service.authority.check(projectId, capability).allowed);
const generationOf = (service: QapApplicationService, root: string) => {
  const state = service.getRootDeletionState(root);
  if (state?.version !== 1) throw new Error('Expected a deletion generation');
  return state;
};
const select = async (f: Fixture) =>
  expect(await f.host.call('qap_project', { action: 'select', project_id: f.project.project_id })).toMatchObject({ status: 'success' });
async function remove(f: Fixture) {
  await select(f);
  const preview = await f.host.call('qap_project', { action: 'delete_preview', targetPath: f.root, project_id: f.project.project_id });
  expect(preview.status, JSON.stringify(preview)).toBe('confirmation_required');
  const args = { action: 'delete_confirm', targetPath: f.root, project_id: f.project.project_id, decision: 'confirm_delete',
    confirmation_token: (preview.preview as { confirmation_token: string }).confirmation_token };
  return { args, result: await f.host.call('qap_project', args) };
}
async function reset(f: Fixture) {
  await select(f);
  const preview = await f.host.call('qap_project_reset', { targetPath: f.root, phase: 'preview' });
  expect(preview.status, JSON.stringify(preview)).toBe('preview');
  return f.host.call('qap_project_reset', { targetPath: f.root, phase: 'confirm', reset_id: preview.reset_id });
}
/** Recovers as scripts/qap-recover-project.mjs does, authorizes the root again and restarts the host. */
async function recoverAuthorizeAndRestart(f: Fixture) {
  f.host.service.recoverDeletedProject(f.project.project_id, { expectedDeletionGeneration: generationOf(f.host.service, f.root).generation });
  authorizeRoot(f.host.service, f.paths.roots, f.root);
  await f.host.close();
  return openHost(f.base, f.key);
}

describe('permisos persistidos tras borrar una raíz', () => {
  it('borrar, recuperar y reautorizar no revive permisos de discovery, auth ni ejecución', async () => {
    const f = await fixture();
    expect(f.persisted()).toEqual(both(f));
    expect(f.sessionAccepted(f.root)).toEqual([true, true]); // Positive control: the grant works before deleting.
    expect(allowed(f.host.service, f.project.project_id)).toEqual(['access', 'login', 'observe', 'execute']);

    expect((await remove(f)).result).toMatchObject({ status: 'deleted' });
    const restarted = await recoverAuthorizeAndRestart(f);

    expect(JSON.parse(readFileSync(f.paths.roots, 'utf8'))).toContain(f.root); // The root itself is authorized again.
    expect(restarted.service.findActiveProjectByRoot(f.root)?.project_id).toBe(f.project.project_id);
    expect(f.persisted()).toEqual(onlyNeighbor(f));
    expect(f.sessionAccepted(f.root)).toEqual([false, false]);
    expect(allowed(restarted.service, f.project.project_id)).toEqual([]);
    expect(f.sessionAccepted(f.neighbor)).toEqual([true, true]);
    expect(allowed(restarted.service, f.neighborProject.project_id)).toEqual(['access', 'login', 'observe', 'execute']);
  }, 60_000);

  it.each(['discovery', 'auth', 'test', 'grants'] as const)(
    'un registro %s ilegible deja la limpieza pendiente y la raíz bloqueada hasta que el reintento la termina', async name => {
      const f = await fixture();
      const original = readFileSync(f.paths[name]);
      const { args, result } = await (async () => {
        writeFileSync(f.paths[name], '{ truncated');
        return remove(f);
      })();
      expect(result).toMatchObject({ status: 'blocked', code: 'project_delete_registry_cleanup_failed' });
      expect(generationOf(f.host.service, f.root).cleanup_status).toBe('pending');
      expect(() => authorizeRoot(f.host.service, f.paths.roots, f.root))
        .toThrowError(expect.objectContaining({ code: 'root_authorization_generation_unavailable' }));

      writeFileSync(f.paths[name], original); // The operator restores the file, with the old grant still inside.
      expect(await f.host.call('qap_project', args)).toMatchObject({ status: 'deleted' });
      expect(generationOf(f.host.service, f.root).cleanup_status).toBe('completed');
      const restarted = await recoverAuthorizeAndRestart(f);
      expect(f.persisted()).toEqual(onlyNeighbor(f));
      expect(allowed(restarted.service, f.project.project_id)).toEqual([]);
    }, 60_000);
});

describe('cierre atómico del borrado de un reset', () => {
  const faults = {
    'al retirar la lápida': "BEFORE DELETE ON deletion_tombstones",
    'entre la lápida y la limpieza': "BEFORE UPDATE OF value ON host_session_state WHEN NEW.value LIKE '%\"cleanup_status\":\"completed\"%'",
  };
  const inject = (f: Fixture, when: string) => f.sql(`CREATE TRIGGER injected ${when} BEGIN SELECT RAISE(ABORT, 'injected failure'); END`);

  it.each(Object.entries(faults))('un fallo %s no aplica ninguna mitad y el reintento converge', async (_name, when) => {
    const f = await fixture();
    inject(f, when);
    expect(await reset(f)).toMatchObject({ status: 'blocked', code: 'project_delete_registry_cleanup_failed',
      deleted_project_id: f.project.project_id });
    expect(f.host.service.getTombstoneByRoot(f.root)?.project_id).toBe(f.project.project_id);
    expect(generationOf(f.host.service, f.root).cleanup_status).toBe('pending');
    expect(() => authorizeRoot(f.host.service, f.paths.roots, f.root))
      .toThrowError(expect.objectContaining({ code: 'root_authorization_generation_unavailable' }));

    // A restarted host, without the failure, finishes the cleanup through the path that the response names.
    f.sql('DROP TRIGGER injected');
    await f.host.close();
    f.host = await openHost(f.base, f.key);
    expect(await f.host.call('qap_project', { action: 'delete_confirm', targetPath: f.root, project_id: f.project.project_id,
      decision: 'confirm_delete', confirmation_token: 'spent' })).toMatchObject({ status: 'deleted', cleanup_resumed: true });
    expect(generationOf(f.host.service, f.root).cleanup_status).toBe('completed');
    const restarted = await recoverAuthorizeAndRestart(f);
    expect(f.persisted()).toEqual(onlyNeighbor(f));
    expect(f.sessionAccepted(f.root)).toEqual([false, false]);
    expect(allowed(restarted.service, f.project.project_id)).toEqual([]);
  }, 60_000);

  it('sin fallos retira la lápida, completa la limpieza y exige una autorización nueva', async () => {
    const f = await fixture();
    expect(await reset(f)).toMatchObject({ status: 'success' });
    expect(f.host.service.getTombstoneByRoot(f.root)).toBeNull();
    expect(generationOf(f.host.service, f.root).cleanup_status).toBe('completed');
    expect(f.persisted()).toEqual(onlyNeighbor(f));
    expect(f.host.service.getRootAuthorizationSnapshot(f.root)).toMatchObject({ published_active_grant: false });
  }, 60_000);

  it('es todo o nada, idempotente y no cierra otra generación ni un proyecto recuperado', async () => {
    const f = await fixture();
    const { service } = f.host;
    const erase = async () => {
      await service.confirmDelete(f.project.project_id, service.previewDelete(f.project.project_id).confirmation_token, 'confirm_delete');
      const state = generationOf(service, f.root);
      return { projectId: state.project_id, deletedAt: state.deleted_at, generation: state.generation };
    };
    const changed = expect.objectContaining({ code: 'project_deletion_state_changed' });

    const recovered = await erase();
    service.recoverDeletedProject(f.project.project_id);
    expect(() => service.completeResetDeletion(f.root, recovered)).toThrowError(changed);
    expect(generationOf(service, f.root).cleanup_status).toBe('pending');

    const expected = await erase();
    expect(() => service.completeResetDeletion(f.root, recovered)).toThrowError(changed);
    expect(() => service.completeResetDeletion(f.root, { ...expected, generation: randomUUID() })).toThrowError(changed);
    const before = { tombstone: service.getTombstoneByRoot(f.root), state: generationOf(service, f.root) };
    inject(f, faults['entre la lápida y la limpieza']);
    expect(() => service.completeResetDeletion(f.root, expected)).toThrow('injected failure');
    expect({ tombstone: service.getTombstoneByRoot(f.root), state: generationOf(service, f.root) }).toEqual(before);
    f.sql('DROP TRIGGER injected');

    expect(service.completeResetDeletion(f.root, expected)).toBe(true);
    const closed = generationOf(service, f.root);
    expect(closed).toEqual({ ...before.state, cleanup_status: 'completed' });
    expect(service.getTombstoneByRoot(f.root)).toBeNull();
    expect(service.completeResetDeletion(f.root, expected)).toBe(false);
    expect(generationOf(service, f.root)).toEqual(closed);
  }, 60_000);
});
