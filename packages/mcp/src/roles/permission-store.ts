import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { atomicWritePrivateFile } from '../application/safe-storage.js';
import { resolveOrProvisionHostSessionKey } from '../host-session-key.js';
import { withProjectOperation } from '../project-reset.js';

import { EFFECTS, roleEffects, type Effect, type QapRole } from './policy.js';

/** Un permiso vale para un proyecto, su sistema y una cuenta registrada. Sin cuenta, solo vale sin sesión iniciada. */
export interface PermissionScope {
  readonly projectId: string;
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
  | { readonly allowed: false; readonly code: 'role_forbids_effect' | 'person_permission_required' | 'person_confirmation_required' };

/** Además del permiso, la persona confirma cada una con el objeto exacto y la cantidad (`authorizeEffect`). */
export const CONFIRM_EACH: readonly (Effect | 'unknown')[] = ['borrar', 'enviar', 'unknown'];

interface State {
  readonly revision: number;
  /** Última retirada de cada proyecto: un formulario abierto antes ya no puede conceder. */
  readonly withdrawals: Readonly<Record<string, number>>;
  readonly grants: readonly Grant[];
}

const EMPTY: State = { revision: 0, withdrawals: {}, grants: [] };
const LOCK_WAIT_MS = 2000;
const REREAD_WAIT_MS = 25;

function isGrant(value: unknown): value is Grant {
  if (!value || typeof value !== 'object') return false;
  const grant = value as Record<string, unknown>;
  return typeof grant.projectId === 'string' && typeof grant.origin === 'string' &&
    (grant.account === null || typeof grant.account === 'string') && EFFECTS.some(effect => effect === grant.effect) &&
    Number.isFinite(grant.grantedAt) && (grant.expiresAt === null || Number.isFinite(grant.expiresAt));
}

function isState(value: unknown): value is State {
  if (!value || typeof value !== 'object') return false;
  const { revision, withdrawals, grants } = value as Record<string, unknown>;
  return Number.isSafeInteger(revision) && withdrawals !== null && typeof withdrawals === 'object' &&
    Object.values(withdrawals).every(Number.isSafeInteger) && Array.isArray(grants) && grants.every(isGrant);
}

/**
 * Permisos que dio la persona, firmados con la clave del host. Se leen del disco en cada consulta para que
 * una retirada valga al instante en todos los procesos. Un archivo alterado, ilegible o antiguo equivale a no
 * tener permisos: un segundo archivo firmado anota cuál es la última versión, y cada proceso recuerda la que vio.
 * Quien pueda escribir con el usuario de la persona aún podría reponer los dos con QAP parado.
 */
export class PermissionStore {
  private readonly file: string;
  private readonly head: string;
  private seen = 0;

  constructor(private readonly directory: string, private readonly key: string | undefined, private readonly now: () => number = Date.now) {
    this.file = join(directory, 'role-permissions.json');
    this.head = join(directory, 'role-permissions.head.json');
  }

  static fromEnv(env: NodeJS.ProcessEnv): PermissionStore {
    const directory = resolve(env.QAP_MCP_WORKSPACE_HOST_DIR ?? join(resolve(env.QAP_MCP_HOST_DATA_DIR ?? join(homedir(), '.qap')), 'workspaces'));
    return new PermissionStore(directory, resolveOrProvisionHostSessionKey(directory, env));
  }

  get canPersist(): boolean { return this.key !== undefined; }

  private sign(label: string, payload: string): Buffer {
    return createHmac('sha256', Buffer.from(this.key!, 'hex')).update(`qap-role-${label}-v2\0`).update(payload).digest();
  }

  private write(file: string, label: string, payload: string): void {
    atomicWritePrivateFile(file, JSON.stringify({ payload, signature: this.sign(label, payload).toString('hex') }) + '\n');
  }

  /** `null`: el archivo existe pero no es de fiar. */
  private verified(file: string, label: string): string | null | undefined {
    if (!existsSync(file)) return undefined;
    try {
      const { payload, signature } = JSON.parse(readFileSync(file, 'utf8')) as { payload?: unknown; signature?: unknown };
      if (typeof payload !== 'string' || typeof signature !== 'string') return null;
      const given = Buffer.from(signature, 'hex');
      const expected = this.sign(label, payload);
      return given.length === expected.length && timingSafeEqual(given, expected) ? payload : null;
    } catch { return null; }
  }

  private load(): { state: State; trusted: boolean; latest: number } {
    const payload = this.verified(this.file, 'permissions');
    const head = this.verified(this.head, 'permissions-head');
    if (payload === undefined && head === undefined && this.seen === 0) return { state: EMPTY, trusted: true, latest: 0 };
    let latest = this.seen;
    try {
      const last = head ? JSON.parse(head) as { revision: number; digest: string } : undefined;
      if (last && Number.isSafeInteger(last.revision)) latest = Math.max(latest, last.revision);
      const state: unknown = payload ? JSON.parse(payload) : undefined;
      if (last && payload && isState(state) && state.revision === latest && last.digest === createHash('sha256').update(payload).digest('hex')) {
        this.seen = latest;
        return { state, trusted: true, latest };
      }
    } catch { /* Se trata como no fiable. */ }
    return { state: EMPTY, trusted: false, latest };
  }

  private read(): State {
    if (!this.key) return EMPTY;
    let loaded = this.load();
    // Otro proceso puede estar entre sus dos escrituras: se mira de nuevo antes de negar.
    for (let attempt = 0; !loaded.trusted && attempt < 3; attempt += 1) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, REREAD_WAIT_MS);
      loaded = this.load();
    }
    return loaded.state;
  }

  private update(change: (state: State, revision: number) => Omit<State, 'revision'>): void {
    if (!this.key) throw new Error('permission_storage_unavailable');
    withProjectOperation(this.directory, () => {
      const { state, latest } = this.load();
      const revision = latest + 1;
      const next = change(state, revision);
      const payload = JSON.stringify({ revision, withdrawals: next.withdrawals, grants: next.grants.filter(grant => this.alive(grant)) });
      this.write(this.file, 'permissions', payload);
      this.write(this.head, 'permissions-head', JSON.stringify({ revision, digest: createHash('sha256').update(payload).digest('hex') }));
      this.seen = revision;
    }, undefined, LOCK_WAIT_MS);
  }

  private alive(grant: Grant): boolean { return grant.expiresAt === null || grant.expiresAt > this.now(); }

  private matches(grant: Grant, scope: PermissionScope): boolean {
    return grant.projectId === scope.projectId && grant.origin === scope.origin && grant.account === scope.account;
  }

  /** Marca que se toma al abrir un formulario; si cambia antes de la respuesta, hubo una retirada. */
  withdrawalMark(projectId: string): number {
    const { withdrawals } = this.read();
    return Object.hasOwn(withdrawals, projectId) ? withdrawals[projectId] : 0;
  }

  /** Solo debe llamarse con una respuesta de la persona. `mark` es la de cuando se abrió el formulario. */
  grant(scope: PermissionScope, effects: readonly Effect[], ttlMs: number | null, mark: number): void {
    const grantedAt = this.now();
    this.update(({ withdrawals, grants }) => {
      if ((Object.hasOwn(withdrawals, scope.projectId) ? withdrawals[scope.projectId] : 0) !== mark) throw new Error('permission_withdrawn_meanwhile');
      return { withdrawals, grants: [
        ...grants.filter(grant => !(this.matches(grant, scope) && effects.includes(grant.effect))),
        ...effects.map(effect => ({ projectId: scope.projectId, origin: scope.origin, account: scope.account, effect, grantedAt,
          expiresAt: ttlMs === null ? null : grantedAt + ttlMs })),
      ] };
    });
  }

  revoke(scope: PermissionScope, effects: readonly Effect[] = EFFECTS): void {
    this.withdraw(scope.projectId, grant => this.matches(grant, scope) && effects.includes(grant.effect));
  }

  /** Al borrar un proyecto, sus permisos se van con él. */
  forgetProject(projectId: string): void {
    if (existsSync(this.file) || existsSync(this.head)) this.withdraw(projectId, grant => grant.projectId === projectId);
  }

  private withdraw(projectId: string, gone: (grant: Grant) => boolean): void {
    this.update(({ withdrawals, grants }, revision) => ({ withdrawals: { ...withdrawals, [projectId]: revision }, grants: grants.filter(grant => !gone(grant)) }));
  }

  list(scope: PermissionScope): Array<{ effect: Effect; grantedAt: number; expiresAt: number | null }> {
    return this.read().grants.filter(grant => this.matches(grant, scope) && this.alive(grant))
      .map(({ effect, grantedAt, expiresAt }) => ({ effect, grantedAt, expiresAt }));
  }

  /** Lo que ya permiten el rol y la persona. `unknown` es un efecto que no se reconoce: exige los cuatro permisos. */
  granted(role: QapRole, scope: PermissionScope, effect: Effect | 'unknown'): PermissionDecision {
    const needed = effect === 'unknown' ? EFFECTS : [effect];
    const byRole = roleEffects(role);
    if (!needed.every(item => byRole.includes(item))) return { allowed: false, code: 'role_forbids_effect' };
    const granted = this.list(scope).map(item => item.effect);
    return needed.every(item => granted.includes(item)) ? { allowed: true } : { allowed: false, code: 'person_permission_required' };
  }

  /**
   * Punto único de decisión antes de cada acción sobre el sistema probado. Para borrar, enviar o un efecto
   * desconocido nunca basta: hay que pasar por `authorizeEffect`, que pregunta a la persona esa vez.
   */
  decide(role: QapRole, scope: PermissionScope, effect: Effect | 'unknown'): PermissionDecision {
    const decision = this.granted(role, scope, effect);
    return decision.allowed && CONFIRM_EACH.includes(effect) ? { allowed: false, code: 'person_confirmation_required' } : decision;
  }
}
