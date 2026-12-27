import { execFileSync, fork, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createProfile, readProfile, SessionStore } from '@qap/auth';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { QapApplicationService } from '../application/application-service.js';
import { decodeGrants } from '../project-reset.js';
import { WorkspaceBootstrap } from '../workspace-bootstrap.js';

// Servidores reales en procesos distintos que comparten el directorio del host, y Chromium para verificar la sesión.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const WORKER = fileURLToPath(new URL('./fixtures/session-authorization-worker.mjs', import.meta.url));
type Answer = { status: string; code: string; dialogs: number };

let base: string, root: string, host: string, app: string, key: string, origin: string;
let site: Server;
let workers: ChildProcess[];
let projectId: string;
let bound: { applicationId: string; environmentId: string };

beforeEach(async () => {
  workers = [];
  base = realpathSync(mkdtempSync(join(tmpdir(), 'qap-session-revocation-')));
  root = join(base, 'project'); host = join(base, 'host'); app = join(base, 'app');
  mkdirSync(root);
  key = randomBytes(32).toString('hex');
  site = createServer((request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(request.headers.cookie?.includes('session=fixture') ? '<p id="signed-in">ok</p>' : '<p>login</p>');
  }).listen(0, '127.0.0.1');
  await once(site, 'listening');
  origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  execFileSync(process.execPath, [resolve('../../scripts/qap-authorize-workspace.mjs'), root], {
    env: { ...process.env, QAP_MCP_APP_SERVICE_DIR: app, QAP_MCP_WORKSPACE_HOST_DIR: host }, windowsHide: true, stdio: 'pipe' });
  const service = new QapApplicationService({ hostRootDir: app, projectOperationDirectory: host });
  const bootstrap = new WorkspaceBootstrap(host, service);
  try {
    bound = (await bootstrap.prepare(root, origin))!;
    projectId = service.findActiveProjectByRoot(root)!.project_id;
  } finally { bootstrap.close(); service.close(); }
  for (const id of ['viewer', 'other']) {
    createProfile({ id, application_id: bound.applicationId, env: bound.environmentId, username: id,
      credential_source: 'keychain', login_mode: 'auto', login_origin: origin, login_route: '/login', verification_route: '/private',
      post_login_condition: { type: 'selector_present', value: '#signed-in' } }, { basePath: root });
  }
});
afterEach(async () => {
  await Promise.all(workers.map(async worker => {
    if (worker.exitCode !== null) return;
    const exited = once(worker, 'exit');
    if (worker.connected) worker.disconnect(); else worker.kill();
    await exited;
  }));
  site.closeAllConnections();
  await new Promise(done => site.close(done));
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function openServer() {
  const worker = fork(WORKER, [resolve('dist/index.js'), host, app, projectId],
    { env: { ...process.env, QAP_TEST_GRANTS_KEY: key }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  workers.push(worker);
  let stderr = '';
  worker.stderr!.on('data', chunk => { stderr += String(chunk); });
  const next = async () => {
    const [message] = await Promise.race([once(worker, 'message'),
      once(worker, 'exit').then(() => { throw new Error('El servidor terminó: ' + stderr.replaceAll(key, '***')); })]) as [unknown];
    return message;
  };
  await next();
  const call = async (args: Record<string, unknown>, approve = false) => {
    const answer = next();
    worker.send({ approve, arguments: { targetPath: root, env: bound.environmentId, ...args } });
    return await answer as Answer;
  };
  return {
    reuse: (profile: string, approve = false) => call({ profile, method: 'reuse' }, approve),
    revoke: (profile: string) => call({ profile, action: 'revoke' }),
  };
}

/** Una sesión ya verificada del perfil, como la que deja un inicio de sesión anterior. */
async function saveSession(id: string) {
  const profile = (await readProfile(id, root))!;
  const scope = JSON.stringify([root, bound.applicationId, bound.environmentId, 1, origin + '/', origin, id]);
  const configuration = createHash('sha256').update(JSON.stringify(profile)).digest('hex');
  const store = new SessionStore(join(root, '.qa', 'cache', 'verified-sessions'), root, key);
  try {
    store.saveSession(createHash('sha256').update(scope).update(configuration).digest('hex'), {
      origins: [], expires: Date.now() + 600_000, cookies: [{ name: 'session', value: 'fixture', domain: '127.0.0.1', path: '/',
        expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }] } as never);
  } finally { store.close(); }
}
const authorized = () => (decodeGrants(readFileSync(join(host, 'qa-session-authorizations.enc')), key) as Array<{ profile: string }>)
  .map(grant => grant.profile).sort();
const accepted = { status: 'success', code: 'session_valid' };

it('un servidor abierto deja de aceptar lo que otro revocó y no lo restaura al escribir', async () => {
  await saveSession('viewer');
  const [a, b] = await Promise.all([openServer(), openServer()]);
  expect(await a.reuse('viewer', true)).toEqual({ ...accepted, dialogs: 1 });
  expect(await b.reuse('viewer')).toEqual({ ...accepted, dialogs: 0 }); // Control: la autorización compartida sirve en B.

  expect(await a.revoke('viewer')).toMatchObject({ code: 'authorization_revoked' });
  expect(authorized()).toEqual([]);
  const afterRevocation = await b.reuse('viewer');
  await b.revoke('other');
  const onDisk = authorized();
  await saveSession('viewer');
  const fresh = await (await openServer()).reuse('viewer');

  const denied = { status: 'blocked', code: 'authentication_authorization_rejected', dialogs: 1 };
  expect({ afterRevocation, onDisk, fresh }).toEqual({
    afterRevocation: { status: 'blocked', code: 'session_expired', dialogs: 0 }, onDisk: [], fresh: denied });
});

it('dos servidores que autorizan perfiles distintos conservan ambas autorizaciones', async () => {
  await Promise.all([saveSession('viewer'), saveSession('other')]);
  const [a, b] = await Promise.all([openServer(), openServer()]);
  await Promise.all([a.revoke('viewer'), b.revoke('viewer')]); // Ambos cargan el archivo antes de que exista ninguna.
  await Promise.all([saveSession('viewer'), saveSession('other')]);
  expect(await a.reuse('viewer', true)).toEqual({ ...accepted, dialogs: 1 });
  expect(await b.reuse('other', true)).toEqual({ ...accepted, dialogs: 1 });
  expect(authorized()).toEqual(['other', 'viewer']);
});
