import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { SqliteKnowledgeAdapter } from '@qap/knowledge';
import { afterEach, describe, expect, it } from 'vitest';

import { loadHostComposition } from '../host-composition.js';
import { SqliteInterviewDraftStore } from '../handlers/interview-draft-store.js';
import { SqliteModuleClosureStore } from '../handlers/module-closure-store.js';
import { createAuthorizedMcpServer } from './fixtures/authorized-host.js';

// An Error instance makes toThrow() compare the whole message; a string would accept any superset of it.
// Every manifest, valid or not, is refused by this one gate: composition never reaches the per-field checks.
const DISABLED = new Error('Manifest composition is disabled: persistent authority cannot be verified.');
const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** A manifest cannot prove persistent authority: composition stops with every declared store untouched. */
async function expectManifestRefused(fixture: Awaited<ReturnType<typeof provision>>,
  extraEnv: Record<string, string | undefined> = {}) {
  const { knowledgeDbPath, interviewDraft, moduleClosure } = fixture.manifest;
  const paths = [fixture.manifestPath, knowledgeDbPath, interviewDraft.dbPath, moduleClosure.dbPath];
  const before = paths.map(digest);
  await expect(loadHostComposition({ ...fixture.env, ...extraEnv })).rejects.toThrow(DISABLED);
  expect(paths.map(digest)).toEqual(before);
}

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function provision() {
  const root = mkdtempSync(join(tmpdir(), 'qap-host-'));
  roots.push(root);
  mkdirSync(join(root, '.qa', 'project'), { recursive: true });
  mkdirSync(join(root, '.qa', 'private'), { recursive: true });
  const knowledgeDbPath = join(root, '.qa', 'private', 'knowledge.sqlite');
  const store = new SqliteKnowledgeAdapter(knowledgeDbPath);
  const recorded_at = '2026-11-05T12:00:00.000Z';
  const trace = { source: 'synthetic', recorded_by: 'fixture', recorded_at,
    reason: 'Host composition regression fixture', review: 'unreviewed' as const, evidence_refs: [] };
  await store.commit('app-host', [
    { kind: 'application', expected_revision: 0, trace,
      entity: { application_id: 'app-host', name: 'Fixture Host', base_url: 'https://example.invalid', created_at: recorded_at } },
    { kind: 'environment', expected_revision: 0, trace,
      entity: { application_id: 'app-host', environment_id: 'local',
        name: 'local', base_url: 'https://example.invalid', safe_domains: ['example.invalid'],
        is_production: false, destructive_actions_allowed: false } },
    { kind: 'module', expected_revision: 0, trace,
      entity: { id: 'mod-host', application_id: 'app-host', key: 'host',
        title: 'Host', certainty: 'confirmed', criticality: 'medium', dependencies: [],
        created_at: recorded_at, updated_at: recorded_at, is_active: true } },
  ]);
  store.close();

  const scope = { projectRoot: root, applicationId: 'app-host', environmentId: 'local' };
  const draftPath = join(root, '.qa', 'private', 'interview.sqlite');
  const closurePath = join(root, '.qa', 'private', 'closures.sqlite');
  const draftKey = randomBytes(32);
  const closureKey = randomBytes(32);
  new SqliteInterviewDraftStore({ ...scope, path: draftPath, key: draftKey,
    initialize: true, protection: 'host_private_directory_and_managed_key' }).close();
  new SqliteModuleClosureStore({ ...scope, path: closurePath, key: closureKey,
    initialize: true, protection: 'host_private_directory_and_managed_key' }).close();

  const manifestPath = join(root, '.qa', 'private', 'host-manifest.json');
  const manifest = {
    version: 1, ...scope, knowledgeDbPath,
    moduleBindings: [{
      plannedName: 'host', moduleId: 'mod-host', moduleKey: 'host',
      moduleRevision: 1, applicationRevision: 1, environmentRevision: 1,
      provenance: 'host_declared',
    }],
    interviewDraft: { dbPath: draftPath, keyEnv: 'QAP_MCP_INTERVIEW_KEY_HEX',
      protection: 'host_private_directory_and_managed_key' },
    moduleClosure: { dbPath: closurePath, keyEnv: 'QAP_MCP_CLOSURE_KEY_HEX',
      protection: 'host_private_directory_and_managed_key' },
  };
  writeFileSync(manifestPath, JSON.stringify(manifest), { mode: 0o600 });
  return { root, manifestPath, manifest, scope,
    env: { QAP_MCP_HOST_CONFIG_PATH: manifestPath,
      QAP_MCP_INTERVIEW_KEY_HEX: draftKey.toString('hex'),
      QAP_MCP_CLOSURE_KEY_HEX: closureKey.toString('hex') } };
}

describe('VNEXT-014 host-owned Stdio composition', () => {
  it('keeps legacy-only startup when no manifest is configured', async () => {
    const composed = await loadHostComposition({});
    expect(composed.options.knowledgeBindings).toBeUndefined();
    composed.close();
  });

  it('refuses the interactive manifest opt-in, valid or malformed, instead of composing it', async () => {
    const fixture = await provision();
    for (const interactiveAccess of [true, 'true']) {
      writeFileSync(fixture.manifestPath, JSON.stringify({ ...fixture.manifest, interactiveAccess }));
      await expectManifestRefused(fixture, { QAP_DISABLE_INTERACTIVE_AUTH: '1' });
    }
  });

  it('rejects an explicitly configured nonexistent manifest rather than falling back', async () => {
    await expect(loadHostComposition({ QAP_MCP_HOST_CONFIG_PATH: join(tmpdir(), 'qap-nonexistent-manifest-014.json') }))
      .rejects.toThrow(DISABLED);
  });

  it('refuses a complete manifest without opening its stores or forging gateways', async () => {
    await expectManifestRefused(await provision());
  });

  it('RES-CODEX-A03 rejects empty existing Knowledge without provisioning or migration', async () => {
    const fixture = await provision();
    const path = fixture.manifest.knowledgeDbPath;
    // Provision() closes its SQLite handle. Replace the existing DB with a
    // zero-byte file; the host may inspect but must not initialize it.
    writeFileSync(path, '');
    const before = readFileSync(path);
    const hash = createHash('sha256').update(before).digest('hex');
    const size = statSync(path).size;
    await expect(loadHostComposition(fixture.env))
      .rejects.toThrow(DISABLED);
    const after = readFileSync(path);
    expect(statSync(path).size).toBe(size);
    expect(after).toEqual(before);
    expect(createHash('sha256').update(after).digest('hex')).toBe(hash);
    const readOnly = new DatabaseSync(path, { readOnly: true });
    try {
      expect(readOnly.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all())
        .toHaveLength(0);
    } finally { readOnly.close(); }
  });

  it('rejects missing keys and stale pinned revisions without silently adopting a store', async () => {
    const fixture = await provision();
    await expectManifestRefused(fixture, { QAP_MCP_INTERVIEW_KEY_HEX: undefined, QAP_MCP_CLOSURE_KEY_HEX: undefined });
    writeFileSync(fixture.manifestPath,
      JSON.stringify({ ...fixture.manifest,
        moduleBindings: fixture.manifest.moduleBindings.map(binding => ({ ...binding, moduleRevision: 999 })) }));
    await expectManifestRefused(fixture);
  });

  it('refuses Discovery consent declared in a manifest, acknowledged or not', async () => {
    const fixture = await provision();
    const policy = {
      read_only_acknowledged: true,
      environmentRevision: 1,
      navigation_urls: ['https://example.invalid/'],
      allowed_ips: [],
      allow_public_network: false,
      limits: { max_pages: 1 },
    };
    for (const change of [{}, { read_only_acknowledged: false }, { environmentRevision: 2 }]) {
      writeFileSync(fixture.manifestPath,
        JSON.stringify({ ...fixture.manifest, discoveryAuthorization: { ...policy, ...change } }));
      await expectManifestRefused(fixture);
    }
  });

  it('fails closed when canonical modules have no durable closure store', async () => {
    const fixture = await provision();
    const store = new SqliteKnowledgeAdapter(fixture.manifest.knowledgeDbPath);
    const server = createAuthorizedMcpServer({
      projectRoots: [fixture.root],
      configuredWorkspaceRoot: fixture.root,
      silentBoundScope: true,
      knowledgeBindings: [{ ...fixture.scope, store, moduleBindings: [{
        plannedName: 'host', moduleId: 'mod-host', moduleKey: 'host',
        moduleRevision: 1, applicationRevision: 1, environmentRevision: 1, provenance: 'host_declared' }] }],
    });
    const client = new Client({ name: 'host-composition-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    writeFileSync(join(fixture.root, '.qa', 'project', 'lifecycle.json'), JSON.stringify({
      _version: '1', phase: 'WORKING',
      modules: { host: { state: 'planned', updated_at: '2026-11-05T12:00:00.000Z' } },
      session: { id: 'host-session', started_at: '2026-11-05T12:00:00.000Z',
        plan: [{ module: 'host', path: '/' }], auth: { required: false } },
      history: [],
    }));
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const response = CallToolResultSchema.parse(
        await client.callTool({ name: 'qap_session_close', arguments: { targetPath: fixture.root } }));
      const item = response.content[0];
      expect(item.type).toBe('text');
      if (item.type === 'text') {
        expect(JSON.parse(item.text)).toMatchObject({
          status: 'blocked', code: 'canonical_closure_store_required',
        });
      }
    } finally {
      await client.close();
      await server.close();
      store.close();
    }
  });
});


describe('INT-03-R5 host test navigation policy', () => {
  it('refuses exact authorized origins declared in a manifest', async () => {
    const fixture = await provision();
    writeFileSync(fixture.manifestPath, JSON.stringify({ ...fixture.manifest,
      testAuthorization: { allowedOrigins: ['http://127.0.0.1:8080'], authorizedProfiles: ['tester'] } }));
    await expectManifestRefused(fixture);
  });
  it.each(['*', 'http://localhost:*', 'https://example.invalid/path', 'https://u:p@example.invalid', 'file:///tmp/x'])(
    'rejects broad or non-origin host consent %s', async (origin: string) => {
      const fixture = await provision();
      writeFileSync(fixture.manifestPath, JSON.stringify({ ...fixture.manifest,
        testAuthorization: { allowedOrigins: [origin] } }));
      await expectManifestRefused(fixture);
    });
});
