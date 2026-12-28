import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import type { ICredentialProvider } from '@qap/auth';

import { atomicWritePrivateFile } from '../application/safe-storage.js';
import { acquireProjectOperation } from '../project-reset.js';

import { credentialAnchorVault, type Anchor, type AnchorVault } from './permission-anchor.js';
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
  /** Flujo que lo pidió. Al retirar ese flujo se va con él. */
  readonly flowId?: string;
}

/** Permiso para una lista exacta de acciones. Cada acción se gasta una vez, salga como salga. */
export interface FlowGrant extends PermissionScope {
  readonly flowId: string;
  /** Huella de los casos y pasos que aceptó la persona. */
  readonly digest: string;
  readonly expiresAt: number;
  readonly actions: readonly { readonly effect: Effect; readonly used: boolean }[];
}

export type PermissionDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly code: 'role_forbids_effect' | 'person_permission_required' | 'person_confirmation_required' };

export type ReserveCode = 'role_forbids_effect' | 'person_permission_required' | 'flow_not_authorized' | 'flow_changed' | 'action_already_used';

/** Además del permiso, la persona confirma cada una (`authorizeEffect`), salvo que esté en la lista de un flujo que ya aceptó. */
export const CONFIRM_EACH: readonly (Effect | 'unknown')[] = ['borrar', 'enviar', 'pagar', 'revertir', 'dispersar', 'unknown'];

interface State {
  readonly grants: readonly Grant[];
  readonly flows: readonly FlowGrant[];
}

const EMPTY: State = { grants: [], flows: [] };
const LOCK_WAIT_MS = 2000;
const REREAD_WAIT_MS = 25;
/** Cada cuánto se guarda la hora vista al consultar. */
const CLOCK_STEP_MS = 60_000;
const digestOf = (text: string) => createHash('sha256').update(text).digest('hex');
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';
const isEffect = (value: unknown): value is Effect => EFFECTS.some(effect => effect === value);
const isScope = (value: Record<string, unknown>) =>
  typeof value.projectId === 'string' && typeof value.origin === 'string' && (value.account === null || typeof value.account === 'string');

const isGrant = (value: unknown): value is Grant => record(value) && isScope(value) && isEffect(value.effect) &&
  Number.isFinite(value.grantedAt) && (value.flowId === undefined || typeof value.flowId === 'string') && (value.expiresAt === null || Number.isFinite(value.expiresAt));

const isFlow = (value: unknown): value is FlowGrant => record(value) && isScope(value) && typeof value.flowId === 'string' &&
  typeof value.digest === 'string' && Number.isFinite(value.expiresAt) && Array.isArray(value.actions) &&
  value.actions.every(item => record(item) && isEffect(item.effect) && typeof item.used === 'boolean');

const sameScope = (one: PermissionScope, other: PermissionScope) =>
  one.projectId === other.projectId && one.origin === other.origin && one.account === other.account;

/** Dentro de un proceso los cambios van de uno en uno; entre procesos los ordena el cerrojo. */
const queues = new Map<string, Promise<unknown>>();

/**
 * Permisos que dio la persona. Se leen en cada consulta para que una retirada valga al instante en todos los
 * procesos. Solo vale el archivo cuya huella está en el almacén de credenciales del sistema operativo: uno
 * alterado, ilegible o antiguo equivale a no tener permisos. La huella se escribe antes que el archivo, así
 * que un corte a medias deja sin permisos, nunca con los de antes. Sin ese almacén no se concede nada.
 */
export class PermissionStore {
  private readonly file: string;

  constructor(private readonly directory: string, private readonly vault: AnchorVault, private readonly clock: () => number = Date.now) {
    this.file = join(directory, 'role-permissions.json');
  }

  static fromEnv(env: NodeJS.ProcessEnv, provider: ICredentialProvider): PermissionStore {
    const directory = resolve(env.QAP_MCP_WORKSPACE_HOST_DIR ?? join(resolve(env.QAP_MCP_HOST_DATA_DIR ?? join(homedir(), '.qap')), 'workspaces'));
    return new PermissionStore(directory, credentialAnchorVault(provider, directory));
  }

  /** Carpeta privada de QAP donde viven los permisos. */
  get location(): string { return this.directory; }

  async canPersist(): Promise<boolean> {
    try { await this.vault.read(); return true; } catch { return false; }
  }

  private parse(anchor: Anchor | undefined): State | undefined {
    if (!anchor) return EMPTY;
    try {
      const text = readFileSync(this.file, 'utf8');
      if (digestOf(text) !== anchor.digest) return undefined;
      const { grants, flows } = JSON.parse(text) as Record<string, unknown>;
      return Array.isArray(grants) && grants.every(isGrant) && Array.isArray(flows) && flows.every(isFlow) ? { grants, flows } : undefined;
    } catch { return undefined; }
  }

  /** Lo vigente ahora mismo. Si algo no es de fiar, nada. */
  private async read(): Promise<State & { readonly withdrawn: string }> {
    for (let attempt = 0; ; attempt += 1) {
      let anchor: Anchor | undefined;
      try { anchor = await this.vault.read(); } catch { return { ...EMPTY, withdrawn: randomUUID() }; }
      const state = this.parse(anchor);
      // Otro proceso puede estar entre sus dos escrituras: se mira de nuevo antes de negar.
      if (state || attempt === 3) {
        const alive = this.alive(state ?? EMPTY, this.now(anchor));
        const { grants, flows } = state ?? EMPTY;
        // Consultar también gasta tiempo: sin guardar la hora, atrasar el reloj devolvería lo caducado.
        if (anchor && grants.length + flows.length > 0 &&
            (this.now(anchor) - anchor.clock >= CLOCK_STEP_MS || alive.grants.length < grants.length || alive.flows.length < flows.length)) {
          await this.update(current => ({ state: current })).catch(() => undefined);
        }
        return { ...alive, withdrawn: anchor?.withdrawn ?? '' };
      }
      await new Promise(done => setTimeout(done, REREAD_WAIT_MS));
    }
  }

  private now(anchor: Anchor | undefined): number { return Math.max(this.clock(), anchor?.clock ?? 0); }

  private alive({ grants, flows }: State, now: number): State {
    return { grants: grants.filter(item => item.expiresAt === null || item.expiresAt > now), flows: flows.filter(item => item.expiresAt > now) };
  }

  private update(change: (state: State, withdrawn: string, now: number) => { readonly state: State; readonly withdrawn?: string }): Promise<void> {
    const work = async () => {
      const release = acquireProjectOperation(join(this.directory, 'role-permissions-lock'), LOCK_WAIT_MS);
      try {
        const anchor = await this.vault.read();
        const now = this.now(anchor);
        const current = anchor?.withdrawn ?? '';
        const next = change(this.alive(this.parse(anchor) ?? EMPTY, now), current, now);
        const text = JSON.stringify(next.state);
        await this.vault.write({ digest: digestOf(text), withdrawn: next.withdrawn ?? current, clock: now });
        atomicWritePrivateFile(this.file, text);
      } finally { release(); }
    };
    const result = (queues.get(this.file) ?? Promise.resolve()).then(work, work);
    queues.set(this.file, result.catch(() => undefined));
    return result;
  }

  /** Marca que se toma al abrir un formulario; si cambia antes de la respuesta, hubo una retirada. */
  async withdrawalMark(): Promise<string> { return (await this.read()).withdrawn; }

  private granting(state: State, scope: PermissionScope, effects: readonly Effect[], now: number, expiresAt: number | null, flowId?: string): readonly Grant[] {
    return [...state.grants.filter(item => !(sameScope(item, scope) && effects.includes(item.effect))),
      ...effects.map(effect => ({ projectId: scope.projectId, origin: scope.origin, account: scope.account, effect, grantedAt: now, expiresAt, ...(flowId ? { flowId } : {}) }))];
  }

  /** Solo debe llamarse con una respuesta de la persona. `mark` es la de cuando se abrió el formulario. */
  grant(scope: PermissionScope, effects: readonly Effect[], ttlMs: number | null, mark: string): Promise<void> {
    return this.update((state, withdrawn, now) => {
      if (withdrawn !== mark) throw new Error('permission_withdrawn_meanwhile');
      return { state: { ...state, grants: this.granting(state, scope, effects, now, ttlMs === null ? null : now + ttlMs) } };
    });
  }

  /** Igual que `grant`, para una lista exacta. Los tipos de acción que falten se conceden solo mientras dure el flujo. */
  grantFlow(scope: PermissionScope, flow: { readonly flowId: string; readonly digest: string; readonly effects: readonly Effect[] }, ttlMs: number, mark: string): Promise<void> {
    return this.update((state, withdrawn, now) => {
      if (withdrawn !== mark) throw new Error('permission_withdrawn_meanwhile');
      const expiresAt = now + ttlMs;
      const missing = EFFECTS.filter(effect => flow.effects.includes(effect) &&
        !state.grants.some(item => sameScope(item, scope) && item.effect === effect && (item.expiresAt === null || item.expiresAt >= expiresAt)));
      return { state: {
        grants: this.granting(state, scope, missing, now, expiresAt, flow.flowId),
        flows: [...state.flows, { projectId: scope.projectId, origin: scope.origin, account: scope.account, flowId: flow.flowId, digest: flow.digest, expiresAt,
          actions: flow.effects.map(effect => ({ effect, used: false })) }],
      } };
    });
  }

  /** La acción de un flujo, si sigue permitida. Si no, lanza un `ReserveCode`. */
  private permitted(state: State, role: QapRole, scope: PermissionScope, flow: { readonly flowId: string; readonly digest: string }, index: number) {
    const fail = (code: ReserveCode): never => { throw new Error(code); };
    const found = state.flows.find(item => item.flowId === flow.flowId && sameScope(item, scope));
    const action = found?.actions[index];
    if (!found || !action) return fail('flow_not_authorized');
    if (!roleEffects(role).includes(action.effect)) fail('role_forbids_effect');
    if (found.digest !== flow.digest) fail('flow_changed');
    if (!state.grants.some(item => sameScope(item, scope) && item.effect === action.effect)) fail('person_permission_required');
    return { found, action };
  }

  /** Gasta una acción de la lista. Lanza un `ReserveCode` si ya no está permitida; si no lanza, solo puede hacerse una vez. */
  reserve(role: QapRole, scope: PermissionScope, flow: { readonly flowId: string; readonly digest: string }, index: number): Promise<void> {
    return this.update(state => {
      const { found, action } = this.permitted(state, role, scope, flow, index);
      if (action.used) throw new Error('action_already_used' satisfies ReserveCode);
      return { state: { ...state, flows: state.flows.map(item => item !== found ? item
        : { ...item, actions: item.actions.map((entry, at) => at === index ? { ...entry, used: true } : entry) }) } };
    });
  }

  /** Lo mismo, pegado al clic: entre gastar la acción y pulsar, la persona pudo retirar el permiso. */
  async stillPermitted(role: QapRole, scope: PermissionScope, flow: { readonly flowId: string; readonly digest: string }, index: number): Promise<void> {
    this.permitted(await this.read(), role, scope, flow, index);
  }

  async flow(flowId: string): Promise<FlowGrant | undefined> { return (await this.read()).flows.find(item => item.flowId === flowId); }

  /** Retira tipos de acción. Los flujos de esa cuenta que los usan se retiran enteros. */
  revoke(scope: PermissionScope, effects: readonly Effect[] = EFFECTS): Promise<void> {
    return this.update(({ grants, flows }) => ({ withdrawn: randomUUID(), state: {
      grants: grants.filter(item => !(sameScope(item, scope) && effects.includes(item.effect))),
      flows: flows.filter(item => !(sameScope(item, scope) && item.actions.some(action => effects.includes(action.effect)))),
    } }));
  }

  /** Con el flujo se van los tipos de acción que se dieron para él. */
  revokeFlow(flowId: string): Promise<void> {
    return this.update(({ grants, flows }) => ({ withdrawn: randomUUID(), state: { grants: grants.filter(item => item.flowId !== flowId), flows: flows.filter(item => item.flowId !== flowId) } }));
  }

  /** Al borrar un proyecto, sus permisos se van con él. */
  async forgetProject(projectId: string): Promise<void> {
    if (!existsSync(this.file)) return;
    await this.update(({ grants, flows }) => ({ withdrawn: randomUUID(), state: {
      grants: grants.filter(item => item.projectId !== projectId), flows: flows.filter(item => item.projectId !== projectId),
    } }));
  }

  async list(scope: PermissionScope): Promise<Array<{ effect: Effect; grantedAt: number; expiresAt: number | null }>> {
    return (await this.read()).grants.filter(item => sameScope(item, scope)).map(({ effect, grantedAt, expiresAt }) => ({ effect, grantedAt, expiresAt }));
  }

  /** Lo que ya permiten el rol y la persona. `unknown` es un efecto que no se reconoce: exige todos los permisos. */
  async granted(role: QapRole, scope: PermissionScope, effect: Effect | 'unknown'): Promise<PermissionDecision> {
    const needed = effect === 'unknown' ? EFFECTS : [effect];
    const byRole = roleEffects(role);
    if (!needed.every(item => byRole.includes(item))) return { allowed: false, code: 'role_forbids_effect' };
    const granted = (await this.list(scope)).map(item => item.effect);
    return needed.every(item => granted.includes(item)) ? { allowed: true } : { allowed: false, code: 'person_permission_required' };
  }

  /** Lo que se puede hacer sin preguntar otra vez. Para lo de `CONFIRM_EACH` nunca basta. */
  async decide(role: QapRole, scope: PermissionScope, effect: Effect | 'unknown'): Promise<PermissionDecision> {
    const decision = await this.granted(role, scope, effect);
    return decision.allowed && CONFIRM_EACH.includes(effect) ? { allowed: false, code: 'person_confirmation_required' } : decision;
  }
}
