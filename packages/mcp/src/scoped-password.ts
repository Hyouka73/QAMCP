import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { AuthManager, TieredCredentialVault, isValidUsernameIdentifier, readProfiles, type StorageState } from '@qap/auth';
import { isAuthPath, type AuthProfile, type EnvironmentRecord } from '@qap/shared';

import type { QapApplicationService } from './application/application-service.js';
import { atomicWritePrivateFile, resolveContainedPath } from './application/safe-storage.js';
import { captureVerifiedPassword } from './verified-handoff.js';

export function scopedRoute(route: unknown, origin: string): string | undefined {
  if (typeof route !== 'string' || !route.startsWith('/') || /[\\?#;\u0000-\u0020]/.test(route) ||
      route.startsWith('//') || route.length > 2048) return;
  const url = new URL(route, origin);
  return url.origin === origin ? url.pathname : undefined;
}

/** Tells two passwords apart without storing either. The key stays in the private folder of the host. */
function passwordMac(hostDir: string, account: string, password: string): string {
  const file = join(hostDir, 'login-attempts.key');
  try { writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  const key = readFileSync(file, 'utf8');
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('login_attempt_key_invalid');
  return createHmac('sha256', key).update(JSON.stringify([account, password])).digest('hex');
}

export async function authenticateScopedPassword(
  service: QapApplicationService, projectId: string, environment: EnvironmentRecord, root: string,
  args: Record<string, unknown>, signal: AbortSignal, authority: () => boolean,
  /** Asks the person, never the assistant, if a password whose result is unknown may be sent again. */
  confirmRetry?: (request: { origin: string; account: string }) => Promise<boolean>,
): Promise<Record<string, unknown>> {
  const blocked = (code: string, extra?: Record<string, unknown>) => ({ status: 'blocked', code, ...extra });
  if (!service.withProjectOperation(authority)) return blocked('capability_access_revoked');
  const id = args.profile;
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(id)) return blocked('invalid_auth_arguments');
  const origin = new URL(environment.base_url).origin;
  if (environment.is_production || (args.env !== undefined && args.env !== environment.name) ||
      (args.login_origin !== undefined && args.login_origin !== origin)) return blocked('login_outside_configured_qa_environment');

  const profilesPath = resolveContainedPath(root, '.qa/project/auth/profiles.json');
  const profiles = readProfiles(root);
  const previous = profiles.find(profile => profile.id === id && profile.env === environment.name);
  const match = service.resolveProfileAlias(projectId, id, environment.env_id);
  if (match.status === 'ambiguous' || (match.status === 'matched' && match.profile.label !== id)) return blocked('ambiguous_auth_profile');
  const existing = match.status === 'matched' ? match.profile : undefined;
  if (existing?.status === 'revoked' || existing?.revoked_at) return blocked('auth_session_revoked');
  const tenant = service.validateTenantScope(projectId, typeof args.tenant_id === 'string' ? args.tenant_id : undefined,
    id, environment.env_id);
  if (!tenant.ok) return blocked(tenant.code);
  const scope = { origin, profile_id: id, ...(tenant.tenant_id ? { tenant_id: tenant.tenant_id } : {}) };
  const access = service.authority.check(projectId, 'access', { root_path: root });
  const login = service.authority.check(projectId, 'login', scope);
  if (!access.allowed || !login.allowed) return blocked('login_permission_unavailable');
  const accessGrantId = access.grant?.grant_id;
  const authorized = () => {
    const current = service.authority.check(projectId, 'access', { root_path: root });
    const currentLogin = service.authority.check(projectId, 'login', scope);
    return authority() && current.allowed && !!accessGrantId && current.grant?.grant_id === accessGrantId &&
      currentLogin.allowed && currentLogin.grant?.grant_id === login.grant?.grant_id;
  };

  if (previous?.login_mode === 'handoff') return blocked('handoff_required');
  if (!previous || previous.login_origin !== origin) return blocked('credentials_not_saved');
  const username = previous.username;
  if (!isValidUsernameIdentifier(username) || (args.username !== undefined && args.username !== username)) return blocked('invalid_auth_arguments');
  const loginPath = scopedRoute(previous.login_route ?? '/login', origin);
  const requestedVerification = previous.verification_route;
  const verificationPath = scopedRoute(requestedVerification, origin);
  if (!loginPath || (requestedVerification !== undefined && (!verificationPath || verificationPath === loginPath ||
      isAuthPath(verificationPath)))) return blocked('login_outside_configured_qa_environment');

  const condition = previous.post_login_condition;
  const selectors = previous.form_selectors;
  // The host provisions the password. Tool arguments select an existing profile.
  const account = createHash('sha256').update(JSON.stringify([origin, username])).digest('hex');
  let password: string | undefined;
  let loginName = username;
  try {
    if (previous.credential_source === 'keychain') {
      // The host owns the provider and its lifecycle, including isolated fixture vaults.
      const vault = new TieredCredentialVault({ keychain: service.credentialProvider });
      const saved = await new AuthManager(root, { vault }).getProfileCredentials(previous, true);
      password = saved?.password;
      if (previous.username_in_vault && saved?.username) loginName = saved.username;
    }
    // An explicitly provisioned host secret supersedes the last verified version.
    // Never retry an unsuccessful login with an older password.
    if (!password && previous.verified && (existing?.credential_ref_key === account ||
        existing?.credential_ref_key?.startsWith(account + ':'))) {
      const saved = await service.readProfileSecret(projectId, existing.profile_id);
      password = saved?.password;
      if (previous.username_in_vault && saved?.username) loginName = saved.username;
    }
  } catch { return blocked('keychain_unavailable'); }
  if (!password || (previous.username_in_vault && loginName === username)) return blocked('credentials_not_saved');
  let mac: string;
  try { mac = passwordMac(service.artifacts.rootDir, account, password); } catch { return blocked('login_attempt_not_recorded'); }
  const sameUnconfirmed = previous.login_unconfirmed_at !== undefined && (previous.login_unconfirmed_mac ?? mac) === mac;
  if (sameUnconfirmed && !(await confirmRetry?.({ origin, account: username }))) {
    return blocked('login_unconfirmed', { perfil: id, secretSaved: true, downgraded_to_anonymous: false });
  }

  const profile: AuthProfile = {
    ...previous, id, env: environment.name, username, login_mode: 'auto', login_origin: origin,
    login_route: loginPath, ...(verificationPath ? { verification_route: verificationPath } : {}),
    ...(selectors ? { form_selectors: selectors } : {}),
    // The old default /dashboard was a guess. The actual landing page can be probed independently.
    post_login_condition: condition?.type === 'selector_present' ? condition : undefined,
    role: typeof args.role === 'string' ? args.role : previous?.role,
    credential_source: 'keychain', session_cache: { enabled: true }, verified: false,
    verified_at: undefined, verified_route: undefined, login_unconfirmed_at: undefined, login_unconfirmed_mac: undefined,
  };
  const persist = (stored: AuthProfile = profile) => {
    const currentProfiles = readProfiles(root);
    atomicWritePrivateFile(profilesPath, JSON.stringify({
      _version: '1', profiles: [...currentProfiles.filter(item => item.id !== id || item.env !== environment.name), stored],
    }, null, 2));
  };
  const admitted = service.withProjectOperation(() => {
    if (!authorized()) return { ok: false as const, code: 'capability_access_revoked' };
    const latest = service.resolveProfileAlias(projectId, id, environment.env_id);
    if (latest.status === 'ambiguous') return { ok: false as const, code: 'ambiguous_auth_profile' };
    if (latest.status === 'matched') {
      if (latest.profile.status === 'revoked' || latest.profile.revoked_at) return { ok: false as const, code: 'auth_session_revoked' };
      if (existing
        ? (latest.profile.profile_id !== existing.profile_id || latest.profile.credential_ref_key !== existing.credential_ref_key)
        : (latest.profile.status !== 'pending' || latest.profile.credential_ref_key !== account)) {
        return { ok: false as const, code: 'auth_profile_changed' };
      }
      return { ok: true as const, row: latest.profile };
    }
    if (existing) return { ok: false as const, code: 'auth_profile_changed' };
    return {
      ok: true as const,
      row: service.upsertProfile({
        projectId, envId: environment.env_id, label: id, roleName: profile.role,
        tenantId: tenant.tenant_id, loginMode: 'auto', credentialAccount: account, status: 'pending',
      }),
    };
  });
  if (!admitted.ok) return blocked(admitted.code);
  const { row } = admitted;
  const project = service.resumeProject(projectId).project;
  const temporaryAccount = account + ':' + randomUUID();
  const ref = { projectId, applicationId: project.application_id, environment: environment.env_id, auth_profile_id: row.profile_id, account: temporaryAccount };
  let secretWritten = false;
  const cleanup = async () => {
    try {
      await service.credentialProvider.delete(ref);
      return true;
    } catch {
      if (secretWritten) {
        try { service.withProjectOperation(() => service.stageReplacedCredential(ref)); } catch { /* best-effort */ }
      }
      return false;
    }
  };
  try {
    await service.credentialProvider.set(ref, { password, ...(previous.username_in_vault ? { username: loginName } : {}) });
    secretWritten = true;
  } catch {
    return blocked(await cleanup() ? 'keychain_unavailable' : 'credential_cleanup_failed');
  }
  let committed = false;
  try {
  if (!service.withProjectOperation(authorized)) return blocked(await cleanup() ? 'capability_access_revoked' : 'credential_cleanup_failed');
  const timeout = typeof args.timeout_ms === 'number' && Number.isFinite(args.timeout_ms) ? args.timeout_ms : 30_000;
  let captured: Awaited<ReturnType<typeof captureVerifiedPassword>>;
  let submitted = false;
  // Written before the password leaves, so that a crash or a cut connection also counts as an unknown result.
  const onSubmit = () => {
    if (!service.withProjectOperation(() => {
      if (!authorized()) return false;
      persist({ ...previous, login_unconfirmed_at: new Date().toISOString(), login_unconfirmed_mac: mac });
      return true;
    })) throw new Error('capability_access_revoked');
    submitted = true;
  };
  try { captured = await captureVerifiedPassword({
    origin, loginUrl: new URL(loginPath, origin).href, timeoutMs: Math.min(45_000, Math.max(5_000, timeout)),
    ...(verificationPath ? { verificationUrl: new URL(verificationPath, origin).href } : {}),
    selector: profile.post_login_condition?.value,
  }, profile, { username: loginName, password }, signal, onSubmit); }
  catch { return blocked(await cleanup() ? 'authentication_required' : 'credential_cleanup_failed', submitted ? { login_unconfirmed: true } : {}); }
  // A rejected password is forgotten, together with the older verified one: trying again could lock the account.
  if (captured.failureReason === 'credentials_rejected') {
    const vault = new TieredCredentialVault({ keychain: service.credentialProvider });
    await new AuthManager(root, { vault }).deleteProfileSecret(previous).catch(() => false);
    service.withProjectOperation(() => { if (authorized()) persist(); });
  }
  const outcome = service.withProjectOperation(() => {
    if (!authorized()) return blocked('capability_access_revoked');
    const current = service.resolveProfileAlias(projectId, id, environment.env_id);
    if (current.status !== 'matched' || current.profile.profile_id !== row.profile_id ||
        current.profile.credential_ref_key !== row.credential_ref_key || current.profile.status === 'revoked') return blocked('auth_profile_changed');
    if (!captured.state || !captured.verificationPath) {
      return blocked(captured.code ?? 'authentication_required', {
      ...(captured.failureReason ? { login_result: captured.failureReason } : {}),
      ...(submitted && captured.failureReason !== 'credentials_rejected' ? { login_unconfirmed: true } : {}),
      perfil: id, secretSaved: false, downgraded_to_anonymous: false,
      });
    }
    profile.verified = true;
  profile.verified_at = new Date().toISOString();
  profile.verified_route = captured.verificationPath;
  service.saveProfileSession(projectId, row.profile_id, captured.state, { verifiedAt: profile.verified_at });
  persist();
    if (row.credential_ref_key && row.credential_ref_key !== temporaryAccount &&
        (row.credential_ref_key !== account || row.status !== 'pending')) {
      service.stageReplacedCredential({ ...ref, account: row.credential_ref_key });
    }
    service.upsertProfile({ projectId, envId: environment.env_id, label: id, roleName: profile.role,
      tenantId: tenant.tenant_id, loginMode: 'auto', credentialAccount: temporaryAccount, status: 'verified' });
    committed = true;
    return { status: 'success', code: 'authentication_verified', secretSaved: true, profile: {
    id, env: environment.name, role: profile.role, verified: true, verified_at: profile.verified_at, verified_route: profile.verified_route,
    } };
  });
  if (outcome.status !== 'success' && !(await cleanup())) return blocked('credential_cleanup_failed');
  if (outcome.status === 'success') await service.reconcileReplacedCredentials();
  return outcome;
  } catch {
    if (!committed && !(await cleanup())) return blocked('credential_cleanup_failed');
    return blocked('authentication_publication_failed');
  }
}

export function usableScopedSession(
  service: QapApplicationService, projectId: string, profileId: string, profile: AuthProfile | undefined, origin: string,
): boolean {
  if (!profile || (profile.login_origin && profile.login_origin !== origin)) return false;
  const data = service.readProfileSession<StorageState>(projectId, profileId);
  return Boolean(data?.profile.status === 'verified' && data.session && !data.revoked && !data.expired);
}
