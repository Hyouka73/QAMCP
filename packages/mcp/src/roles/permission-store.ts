import { createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

import { atomicWritePrivateFile, normalizePathKey } from '../application/safe-storage.js';
import { resolveOrProvisionHostSessionKey } from '../host-session-key.js';
import { withProjectOperation } from '../project-reset.js';

import { EFFECTS, roleEffects, type Effect, type QapRole } from './policy.js';

/** Un permiso vale para una carpeta, un sistema y una cuenta. Sin cuenta, solo vale sin sesión iniciada. */
export interface PermissionScope {
  readonly folder: string;
  readonly origin: string;
  readonly account: string | null;
}

interface Grant extends PermissionScope {
  readonly effect: Effect;
  readonly grantedAt: number;
  /** null: hasta que la persona lo quite. */
  readonly expiresAt: number | null;
}

export type PermissionDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly code: 'role_forbids_effect' | 'person_permission_required' };

const LOCK_WAIT_MS = 2000;

export function permissionScope(folder: unknown, system: unknown, account: unknown): PermissionScope | undefined {
  if (typeof folder !== 'string' || !isAbsolute(folder) || typeof system !== 'string') return undefined;
  if (account !== undefined && account !== null &&
      (typeof account !== 'string' || !account.trim() || account.length > 160 || /[\p{C}\p{Zl}\p{Zp}]/u.test(account))) return undefined;
  try {
    const url = new URL(system);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return undefined;
    return { folder: normalizePathKey(folder), origin: url.origin, account: typeof account === 'string' ? account.trim() : null };
  } catch { return undefined; }
}

function isGrant(value: unknown): value is Grant {
  if (!value || typeof value !== 'object') return false;
  const grant = value as Record<string, unknown>;
  return typeof grant.folder === 'string' && typeof grant.origin === 'string' &&
    (grant.account === null || typeof grant.account === 'string') && EFFECTS.some(effect => effect === grant.effect) &&
    Number.isFinite(grant.grantedAt) && (grant.expiresAt === null || Number.isFinite(grant.expiresAt));
}

/**
 * Permisos que dio la persona, firmados con la clave del host. Se leen del disco en cada consulta para que
 * una revocación valga al instante en todos los procesos. Un archivo alterado o ilegible equivale a no tener permisos.
 */
export class PermissionStore {
  private readonly file: string;

  constructor(private readonly directory: string, private readonly key: string | undefined, private readonly now: () => number = Date.now) {
    this.file = join(directory, 'role-permissions.json');
  }

  static fromEnv(env: NodeJS.ProcessEnv): PermissionStore {
    const directory = resolve(env.QAP_MCP_WORKSPACE_HOST_DIR ?? join(resolve(env.QAP_MCP_HOST_DATA_DIR ?? join(homedir(), '.qap')), 'workspaces'));
    return new PermissionStore(directory, resolveOrProvisionHostSessionKey(directory, env));
  }

  get canPersist(): boolean { return this.key !== undefined; }

  private sign(payload: string): Buffer {
    return createHmac('sha256', Buffer.from(this.key!, 'hex')).update('qap-role-permissions-v1\0').update(payload).digest();
  }

  private read(): Grant[] {
    if (!this.key || !existsSync(this.file)) return [];
    try {
      const { payload, signature } = JSON.parse(readFileSync(this.file, 'utf8')) as { payload?: unknown; signature?: unknown };
      if (typeof payload !== 'string' || typeof signature !== 'string') return [];
      const given = Buffer.from(signature, 'hex');
      const expected = this.sign(payload);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return [];
      const grants: unknown = JSON.parse(payload);
      return Array.isArray(grants) && grants.every(isGrant) ? grants.filter(grant => grant.expiresAt === null || grant.expiresAt > this.now()) : [];
    } catch { return []; }
  }

  private update(change: (grants: Grant[]) => Grant[]): void {
    if (!this.key) throw new Error('permission_storage_unavailable');
    withProjectOperation(this.directory, () => {
      const payload = JSON.stringify(change(this.read()));
      atomicWritePrivateFile(this.file, JSON.stringify({ payload, signature: this.sign(payload).toString('hex') }) + '\n');
    }, undefined, LOCK_WAIT_MS);
  }

  private matches(grant: Grant, scope: PermissionScope): boolean {
    return grant.folder === scope.folder && grant.origin === scope.origin && grant.account === scope.account;
  }

  /** Solo debe llamarse con una respuesta de la persona. */
  grant(scope: PermissionScope, effects: readonly Effect[], ttlMs: number | null): void {
    const grantedAt = this.now();
    this.update(grants => [
      ...grants.filter(grant => !(this.matches(grant, scope) && effects.includes(grant.effect))),
      ...effects.map(effect => ({ ...scope, effect, grantedAt, expiresAt: ttlMs === null ? null : grantedAt + ttlMs })),
    ]);
  }

  revoke(scope: PermissionScope, effects: readonly Effect[] = EFFECTS): void {
    this.update(grants => grants.filter(grant => !(this.matches(grant, scope) && effects.includes(grant.effect))));
  }

  list(scope: PermissionScope): Array<{ effect: Effect; expiresAt: number | null }> {
    return this.read().filter(grant => this.matches(grant, scope)).map(({ effect, expiresAt }) => ({ effect, expiresAt }));
  }

  /**
   * Punto único de decisión antes de actuar sobre el sistema probado: hace falta que lo permitan el rol y la
   * persona. `unknown` es una acción cuyo efecto no se reconoce: exige los cuatro permisos.
   */
  decide(role: QapRole, scope: PermissionScope, effect: Effect | 'unknown'): PermissionDecision {
    const needed = effect === 'unknown' ? EFFECTS : [effect];
    const byRole = roleEffects(role);
    if (!needed.every(item => byRole.includes(item))) return { allowed: false, code: 'role_forbids_effect' };
    const granted = this.list(scope).map(item => item.effect);
    return needed.every(item => granted.includes(item)) ? { allowed: true } : { allowed: false, code: 'person_permission_required' };
  }
}
