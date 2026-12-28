import { createHash } from 'node:crypto';

import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { AuthManager, TieredCredentialVault, isValidUsernameIdentifier, readProfiles } from '@qap/auth';
import { isAuthPath, normalizeSlug, type AuthProfile, type EnvironmentRecord } from '@qap/shared';

import type { QapApplicationService } from './application/application-service.js';
import { atomicWritePrivateFile, resolveContainedPath } from './application/safe-storage.js';
import { CONSENT_TIMEOUT_MS } from './client-elicitation-authorizers.js';
import { authorizationDiagnostic } from './authorization-diagnostics.js';
import { findLoginRoute } from './verified-handoff.js';

const MAX_PASSWORD_LENGTH = 1024;

export interface ChatCredential { readonly username: string; readonly password: string }
export type ChatConsent = 'approved' | 'rejected' | 'cancelled' | 'unavailable';

/**
 * Takes the account and password out of a call before anything can log, store or repeat its arguments.
 * Returns 'invalid' when only part of the pair is usable.
 */
export function takeChatCredential(params: { arguments?: Record<string, unknown> }): ChatCredential | 'invalid' | undefined {
  const { username, password, ...rest } = params.arguments ?? {};
  if (username === undefined && password === undefined) return undefined;
  params.arguments = rest;
  return isValidUsernameIdentifier(username) && typeof password === 'string' && password.length > 0 && password.length <= MAX_PASSWORD_LENGTH
    ? { username, password } : 'invalid';
}

/**
 * Last barrier: whatever a tool answers, the password it was given does not come back.
 * A short one is hidden only as a whole word, or it would break names such as "qap_test".
 */
export function withoutPassword(text: string, password: string): string {
  const forms = [...new Set([password, JSON.stringify(password).slice(1, -1), encodeURIComponent(password)])]
    .sort((a, b) => b.length - a.length);
  return forms.reduce((safe, form) => {
    const literal = form.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
    const pattern = form.length >= 8 ? literal : `(?<![\\p{L}\\p{N}_-])${literal}(?![\\p{L}\\p{N}_-])`;
    return form.length < 4 ? safe : safe.replace(new RegExp(pattern, 'gu'), '[contraseña oculta]');
  }, text);
}

/** One question in the chat for folder, system and account. Only the person's client can answer it. */
export async function requestChatConsent(server: Server | undefined, request: { root: string; origin: string; username: string },
  signal: AbortSignal): Promise<ChatConsent> {
  if (server?.getClientCapabilities()?.elicitation?.form === undefined) return 'unavailable';
  let outcome: ChatConsent;
  try {
    const answer = await server.elicitInput({
      mode: 'form',
      message: [
        '¿Permites que QAP entre en este sistema?',
        '',
        'Sistema: ' + request.origin,
        'Cuenta: ' + request.username,
        'Carpeta: ' + request.root,
        '',
        'La contraseña se guarda cifrada en este equipo y QAP vuelve a entrar solo cuando caduca la sesión.',
        'Este permiso sirve para entrar y mirar. No permite crear, modificar, borrar ni enviar.',
        'Vale solo para esta carpeta, este sistema y esta cuenta, hasta que lo quites.',
      ].join('\n'),
      requestedSchema: {
        type: 'object',
        properties: { authorize: { type: 'boolean', title: 'Permitir' } },
        required: ['authorize'],
      },
    }, { signal, timeout: CONSENT_TIMEOUT_MS });
    outcome = answer.action === 'accept' && answer.content?.authorize === true ? 'approved'
      : answer.action === 'cancel' ? 'cancelled' : 'rejected';
  } catch { outcome = signal.aborted ? 'cancelled' : 'unavailable'; }
  authorizationDiagnostic('chat_access_consent', { outcome });
  return outcome;
}

const accountKey = (origin: string, username: string) => createHash('sha256').update(JSON.stringify([origin, username])).digest('hex');

export type ChatAccessResult =
  | { readonly ok: true; readonly profile: string; readonly passwordChanged: boolean }
  | { readonly ok: false; readonly code: string };

/**
 * Saves the access that the person gave in the chat: permission, account data and encrypted password.
 * The permission comes from the form, never from the arguments of the call.
 */
export async function saveChatAccess(input: {
  service: QapApplicationService; projectId: string; environment: EnvironmentRecord; root: string;
  credential: ChatCredential; entryUrl: string; signal: AbortSignal; authority: () => boolean;
  /** The same question already answered while the folder was being authorized. */
  approved: boolean;
  consent: (request: { root: string; origin: string; username: string }) => Promise<ChatConsent>;
}): Promise<ChatAccessResult> {
  const { service, projectId, environment, root, credential: { username, password }, signal, authority } = input;
  const refuse = (code: string): ChatAccessResult => ({ ok: false, code });
  if (environment.is_production) return refuse('login_outside_configured_qa_environment');
  const origin = new URL(environment.base_url).origin;
  const account = accountKey(origin, username);

  // A revoked profile stays revoked. Granting access again creates another one.
  const base = `${normalizeSlug(username.split('@')[0]).slice(0, 40) || 'cuenta'}-${account.slice(0, 6)}`;
  let id = base;
  let match = service.resolveProfileAlias(projectId, id, environment.env_id);
  for (let n = 2; match.status === 'matched' && (match.profile.status === 'revoked' || match.profile.revoked_at); n++) {
    id = `${base}-${n}`;
    match = service.resolveProfileAlias(projectId, id, environment.env_id);
  }
  if (match.status === 'ambiguous') return refuse('ambiguous_auth_profile');
  const tenant = service.validateTenantScope(projectId, undefined, match.status === 'matched' ? id : undefined, environment.env_id);
  if (!tenant.ok) return refuse(tenant.code);
  const scope = { origin, profile_id: id, ...(tenant.tenant_id ? { tenant_id: tenant.tenant_id } : {}) };

  if (!service.authority.check(projectId, 'login', scope).allowed) {
    const answer = input.approved ? 'approved' : await input.consent({ root, origin, username });
    if (answer !== 'approved') return refuse('chat_access_' + answer);
    const granted = service.withProjectOperation(() => {
      if (signal.aborted || !authority()) return false;
      service.authority.grant({ project_id: projectId, capability: 'login', scope, granted_by: 'mcp_client_elicitation' });
      return true;
    });
    if (!granted) return refuse('capability_access_revoked');
  }

  const previous = readProfiles(root).find(item => item.id === id && item.env === environment.name);
  const loginRoute = previous?.login_route ?? await findLoginRoute(input.entryUrl, origin, signal) ??
    (isAuthPath(new URL(input.entryUrl).pathname) ? new URL(input.entryUrl).pathname : '/login');
  const profile: AuthProfile = previous ?? {
    id, username, env: environment.name, login_origin: origin, login_route: loginRoute, credential_source: 'keychain',
    login_mode: 'auto', verified: false, session_cache: { enabled: true },
  };
  if (profile.username !== username || profile.login_origin !== origin || profile.credential_source !== 'keychain') return refuse('auth_profile_changed');

  // The host owns this provider: closing it here would forget what was just saved.
  const manager = new AuthManager(root, { vault: new TieredCredentialVault({ keychain: service.credentialProvider }) });
  try {
    const passwordChanged = (await manager.getProfileCredentials(profile, true))?.password !== password;
    if (passwordChanged) await manager.setProfileSecret(profile, password);
    const published = service.withProjectOperation(() => {
      if (!authority()) return false;
      if (!previous) {
        const profiles = readProfiles(root).filter(item => item.id !== id || item.env !== environment.name);
        atomicWritePrivateFile(resolveContainedPath(root, '.qa/project/auth/profiles.json'),
          JSON.stringify({ _version: '1', profiles: [...profiles, profile] }, null, 2));
      }
      if (match.status !== 'matched') {
        service.upsertProfile({ projectId, envId: environment.env_id, label: id, tenantId: tenant.tenant_id,
          loginMode: 'auto', credentialAccount: account, status: 'pending' });
      }
      return true;
    });
    if (published) return { ok: true, profile: id, passwordChanged };
    if (passwordChanged) await manager.deleteProfileSecret(profile).catch(() => false);
    return refuse('capability_access_revoked');
  } catch { return refuse('keychain_unavailable'); }
}

export const CHAT_HISTORY_NOTICE = 'La contraseña quedó cifrada en este equipo y no hace falta repetirla. ' +
  'También queda en el historial de este chat: si te preocupa, cámbiala en el sistema cuando termines las pruebas.';

const CHAT_ACCESS_MESSAGES: Readonly<Record<string, string>> = {
  chat_access_rejected: 'No diste permiso para entrar, así que no se guardó nada.',
  chat_access_cancelled: 'La pregunta del permiso se cerró sin respuesta. No se guardó nada.',
  chat_access_url_required: 'Falta la dirección del sistema. Envíala junto con la cuenta y la contraseña.',
  chat_access_unavailable: 'Este programa no puede mostrar la pregunta del permiso en el chat. No se guardó nada.',
  credentials_rejected: 'El sistema rechazó la cuenta o la contraseña. QAP la borró y no la volverá a probar, para no bloquear la cuenta. Escribe la correcta cuando quieras.',
  login_outside_configured_qa_environment: 'El sistema está marcado como producción y QAP no inicia sesión ahí.',
  keychain_unavailable: 'No se pudo usar el almacén de contraseñas de este equipo.',
};

export const chatAccessMessage = (code: string): string | undefined => CHAT_ACCESS_MESSAGES[code];
