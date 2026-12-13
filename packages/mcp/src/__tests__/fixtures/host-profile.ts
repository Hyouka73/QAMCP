import { QapApplicationService } from '../../application/application-service.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { AuthManager, KeychainCredentialProvider, TieredCredentialVault, readProfiles } from '@qap/auth';

/** Test host only. The profile contains metadata, never the password. */
export function stageProfile(root: string, id: string, username: string, origin: string, route: string, env = 'local') {
  const dir = join(root, '.qa/project/auth');
  mkdirSync(dir, { recursive: true });
  const profiles = readProfiles(root).filter(p => p.id !== id || p.env !== env);
  const profile = { id, username, env, login_origin: new URL(origin).origin, login_route: '/login',
    verification_route: route, credential_source: 'keychain', login_mode: 'auto', verified: false,
    session_cache: { enabled: true } };
  writeFileSync(join(dir, 'profiles.json'), JSON.stringify({ _version: '1', profiles: [...profiles, profile] }));
}

// Node's test-only module hook substitutes the native keychain in spawned Stdio servers.
export async function stageTestSecret(host: string, root: string, profile: string, password: string) {
  const dir = join(host, 'synthetic-keychain');
  mkdirSync(dir, { recursive: true });
  const keychain = new KeychainCredentialProvider(async () => ({
    async setPassword(service, account, value) {
      const key = createHash('sha256').update(JSON.stringify([service, account])).digest('hex');
      writeFileSync(join(dir, key), value, { mode: 0o600 });
    },
    async getPassword() { throw new Error('write-only fixture provisioning'); },
    async deletePassword() { throw new Error('write-only fixture provisioning'); },
  }));
  const manager = new AuthManager(root, { vault: new TieredCredentialVault({ keychain }) });
  try { await manager.setSecret(profile, password); }
  finally { manager.close(); }
}

export function grantFixtureLogin(host: string | QapApplicationService, root: string, origin: string, profile: string, tenant?: string) {
  const service = typeof host === 'string' ? new QapApplicationService({
    hostRootDir: join(host, 'application'), projectOperationDirectory: join(host, 'workspaces'),
  }) : host;
  try {
    const project = service.findActiveProjectByRoot(root)!;
    service.authority.grant({ project_id: project.project_id, capability: 'login',
      scope: { origin, profile_id: profile, ...(tenant ? { tenant_id: tenant } : {}) }, granted_by: 'synthetic_host_operator' });
  } finally { if (typeof host === 'string') service.close(); }
}

export async function provisionSpa(service: QapApplicationService, root: string, profile: string,
  username: string, password: string, tenant?: string) {
  const project = service.findActiveProjectByRoot(root);
  if (!project) throw Error('Synthetic profile requires an active project bound to the test workspace');
  const environment = service.resumeProject(project.project_id).environment;
  if (!environment) throw Error('Synthetic profile requires a configured test environment');
  const origin = new URL(environment.base_url).origin;
  if (new URL(origin).hostname !== '127.0.0.1' || environment.is_production) throw Error('Synthetic SPA required');
  grantFixtureLogin(service, root, origin, profile, tenant);
  stageProfile(root, profile, username, origin, '/app', environment.name);
  const vault = new TieredCredentialVault({ keychain: service.credentialProvider });
  await new AuthManager(root, { vault }).setSecret(profile, password);
}
