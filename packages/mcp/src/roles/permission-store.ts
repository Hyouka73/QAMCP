import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import type { ICredentialProvider } from '@qap/auth';

import { atomicWritePrivateFile } from '../application/safe-storage.js';
import { acquireProjectOperation } from '../project-reset.js';
import { faceOf, isQueryGrant, LOST_MS, MAX_PROPOSALS, PROPOSAL_MS, QUERY_MS, type QueryFace, type QueryGrant } from '../queries/query-grant.js';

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
  readonly actions: readonly { readonly effect: Effect; readonly used: boolean;
    /** En céntimos, lo que cuenta para los topes del sitio. */
    readonly amount?: string }[];
  /** Permiso del sitio con el que se preparó. Si ese deja de valer, este también. */
  readonly siteId?: string;
}

/** Cómo se sabe que un sistema es de pruebas: por su nombre o por un aviso en pantalla. */
export type TestSign = { readonly kind: 'nombre'; readonly text: string } | { readonly kind: 'aviso'; readonly text: string; readonly page: string; readonly selector: string };
/** La persona admite pruebas en un sistema que no está en este equipo, y hasta cuánto. No autoriza ninguna acción. */
export interface SiteGrant extends PermissionScope {
  readonly siteId: string;
  readonly grantedAt: number;
  readonly expiresAt: number;
  readonly currency: string;
  /** En céntimos. */
  readonly perOperation: string;
  readonly perTest: string;
  /** Entre todas las pruebas, mientras dure este permiso. */
  readonly total: string;
  readonly spent: string;
  /** La dirección real que dijo la persona, o `null` si no existe. */
  readonly production: string | null;
  readonly sign: TestSign;
}

export type PermissionDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly code: 'role_forbids_effect' | 'person_permission_required' | 'person_confirmation_required' };

export type ReserveCode = 'role_forbids_effect' | 'person_permission_required' | 'flow_not_authorized' | 'flow_changed' | 'action_already_used' | 'over_limit';

/** Además del permiso, la persona confirma cada una (`authorizeEffect`), salvo que esté en la lista de un flujo que ya aceptó. */
export const CONFIRM_EACH: readonly (Effect | 'unknown')[] = ['borrar', 'enviar', 'pagar', 'revertir', 'dispersar', 'unknown'];

interface State {
  readonly grants: readonly Grant[];
  readonly flows: readonly FlowGrant[];
  readonly sites: readonly SiteGrant[];
  /** Consultas que viajan como envío: propuestas y aceptadas. */
  readonly queries: readonly QueryGrant[];
  /** Envíos que no se ofrecieron la última vez, por sistema y cuenta. */
  readonly unoffered: readonly (PermissionScope & { readonly count: number })[];
}

const EMPTY: State = { grants: [], flows: [], sites: [], queries: [], unoffered: [] };
const LOCK_WAIT_MS = 2000;
const REREAD_WAIT_MS = 25;
const BUSY_TRIES = 5;
/** Cada cuánto se guarda la hora vista al consultar. */
const CLOCK_STEP_MS = 60_000;
const digestOf = (text: string) => createHash('sha256').update(text).digest('hex');
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';
const isEffect = (value: unknown): value is Effect => EFFECTS.some(effect => effect === value);
const spentOn = (sites: readonly SiteGrant[], origin: string) => sites.filter(item => item.origin === origin).reduce((sum, item) => sum + BigInt(item.spent), 0n);
const isCents = (value: unknown): value is string => typeof value === 'string' && /^\d{1,17}$/.test(value);
const isScope = (value: Record<string, unknown>) =>
  typeof value.projectId === 'string' && typeof value.origin === 'string' && (value.account === null || typeof value.account === 'string');

const isGrant = (value: unknown): value is Grant => record(value) && isScope(value) && isEffect(value.effect) &&
  Number.isFinite(value.grantedAt) && (value.flowId === undefined || typeof value.flowId === 'string') && (value.expiresAt === null || Number.isFinite(value.expiresAt));

const isFlow = (value: unknown): value is FlowGrant => record(value) && isScope(value) && typeof value.flowId === 'string' &&
  typeof value.digest === 'string' && Number.isFinite(value.expiresAt) && Array.isArray(value.actions) &&
  value.actions.every(item => record(item) && isEffect(item.effect) && typeof item.used === 'boolean' && (item.amount === undefined || isCents(item.amount))) &&
  (value.siteId === undefined || (typeof value.siteId === 'string' && value.actions.every(item => isCents((item as Record<string, unknown>).amount))));

const isSign = (value: unknown): value is TestSign => record(value) && typeof value.text === 'string' &&
  (value.kind === 'nombre' || (value.kind === 'aviso' && typeof value.page === 'string' && typeof value.selector === 'string'));
const isSite = (value: unknown): value is SiteGrant => record(value) && isScope(value) && typeof value.siteId === 'string' && Number.isFinite(value.grantedAt) &&
  Number.isFinite(value.expiresAt) && typeof value.currency === 'string' && isCents(value.perOperation) && isCents(value.perTest) && isCents(value.total) && isCents(value.spent) &&
  (value.production === null || typeof value.production === 'string') && isSign(value.sign);

const isUnoffered = (value: unknown): value is State['unoffered'][number] => record(value) && isScope(value) && Number.isSafeInteger(value.count);

const sameScope = (one: PermissionScope, other: PermissionScope) =>
  one.projectId === other.projectId && one.origin === other.origin && one.account === other.account;

/** Dentro de un proceso los cambios van de uno en uno; entre procesos los ordena el cerrojo. */
const queues = new Map<string, Promise<unknown>>();

type Change = (state: State, withdrawn: string, now: number) => { readonly state: State; readonly withdrawn?: string };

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

  /** En Windows, un antivirus o un indexador puede tener el archivo abierto un instante. Eso no es que falte ni que lo cambiaran. */
  private async patiently<T>(work: () => T): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try { return work(); }
      catch (error) {
        if (attempt === BUSY_TRIES || !['EPERM', 'EACCES', 'EBUSY'].includes(String((error as NodeJS.ErrnoException).code))) throw error;
        await new Promise(done => setTimeout(done, REREAD_WAIT_MS * 2 ** attempt));
      }
    }
  }
  private async text(): Promise<string | undefined> {
    try { return await this.patiently(() => readFileSync(this.file, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  }

  private parse(anchor: Anchor | undefined, text: string | undefined): State | undefined {
    if (!anchor) return EMPTY;
    if (text === undefined) return undefined;
    try {
      if (digestOf(text) !== anchor.digest) return undefined;
      const { grants, flows, sites = [], queries = [], unoffered = [] } = JSON.parse(text) as Record<string, unknown>;
      return Array.isArray(grants) && grants.every(isGrant) && Array.isArray(flows) && flows.every(isFlow) &&
        Array.isArray(sites) && sites.every(isSite) && Array.isArray(queries) && queries.every(isQueryGrant) &&
        Array.isArray(unoffered) && unoffered.every(isUnoffered) ? { grants, flows, sites, queries, unoffered } : undefined;
    } catch { return undefined; }
  }

  /** Lo vigente ahora mismo. Si algo no es de fiar, nada. */
  private async read(): Promise<State & { readonly withdrawn: string }> {
    if (await this.stillWithdrawn()) return { ...EMPTY, withdrawn: randomUUID() };
    for (let attempt = 0; ; attempt += 1) {
      let anchor: Anchor | undefined;
      try { anchor = await this.vault.read(); } catch { return { ...EMPTY, withdrawn: randomUUID() }; }
      const state = this.parse(anchor, await this.text().catch(() => undefined));
      // Otro proceso puede estar entre sus dos escrituras: se mira de nuevo antes de negar.
      if (state || attempt === 3) {
        const alive = this.alive(state ?? EMPTY, this.now(anchor));
        const { grants, flows, sites, queries } = state ?? EMPTY;
        // Consultar también gasta tiempo: sin guardar la hora, atrasar el reloj devolvería lo caducado.
        if (anchor && grants.length + flows.length + sites.length + queries.length > 0 &&
            (this.now(anchor) - anchor.clock >= CLOCK_STEP_MS || alive.grants.length < grants.length || alive.flows.length < flows.length || alive.sites.length < sites.length || alive.queries.length < queries.length)) {
          await this.update(current => ({ state: current })).catch(() => undefined);
        }
        return { ...alive, withdrawn: anchor?.withdrawn ?? '' };
      }
      await new Promise(done => setTimeout(done, REREAD_WAIT_MS));
    }
  }

  private now(anchor: Anchor | undefined): number { return Math.max(this.clock(), anchor?.clock ?? 0); }

  private alive({ grants, flows, sites, queries, unoffered }: State, now: number): State {
    const open = sites.filter(item => item.expiresAt > now);
    return { grants: grants.filter(item => item.expiresAt === null || item.expiresAt > now), sites: open, queries: queries.filter(item => item.expiresAt > now), unoffered,
      flows: flows.filter(item => item.expiresAt > now && (item.siteId === undefined || open.some(site => site.siteId === item.siteId && sameScope(site, item)))) };
  }

  private update(change: Change, closing = false): Promise<void> {
    const work = async () => {
      const release = acquireProjectOperation(join(this.directory, 'role-permissions-lock'), LOCK_WAIT_MS);
      try {
        const marks = this.pendingWithdrawals();
        const anchor = await this.vault.read();
        const now = this.now(anchor);
        const current = marks.length ? randomUUID() : anchor?.withdrawn ?? '';
        // Si no se puede leer, falla: seguir como si no hubiera permisos los borraría todos. Al retirar, eso es lo que se quiere.
        const text = anchor && !marks.length ? await this.text().catch((error: unknown) => { if (closing) return undefined; throw error; }) : undefined;
        const next = change(marks.length ? EMPTY : this.alive(this.parse(anchor, text) ?? EMPTY, now), current, now);
        const written = JSON.stringify(next.state);
        await this.vault.write({ digest: digestOf(written), withdrawn: next.withdrawn ?? current, clock: now });
        // Desde aquí el archivo anterior ya no vale, se pueda cambiar o no.
        for (const mark of marks) rmSync(join(this.marks, mark), { force: true });
        await this.patiently(() => { atomicWritePrivateFile(this.file, written); }).catch((error: unknown) => { if (!closing) throw error; });
      } finally { release(); }
    };
    const result = (queues.get(this.file) ?? Promise.resolve()).then(work, work);
    queues.set(this.file, result.catch(() => undefined));
    return result;
  }

  /**
   * Retirar no puede quedarse en un error: el permiso volvería a valer al liberarse el archivo. Si no se puede hacer con cuidado,
   * se deja una marca aparte que retira todo, y que se mira antes de gastar y justo antes de pulsar.
   */
  private async withdraw(change: Change): Promise<void> {
    try { await this.update(change, true); }
    catch { await this.patiently(() => { atomicWritePrivateFile(join(this.marks, randomUUID()), ''); }); }
  }
  private get marks(): string { return join(this.directory, 'role-permissions-withdrawn'); }
  /** Si la carpeta de marcas no se puede leer, falla, y quien llama no concede ni gasta. */
  private pendingWithdrawals(): string[] {
    try { return readdirSync(this.marks); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  }
  /** ¿Queda alguna retirada por aplicar? Primero intenta aplicarla. */
  private async stillWithdrawn(): Promise<boolean> {
    try {
      if (!this.pendingWithdrawals().length) return false;
      await this.update(state => ({ state, withdrawn: randomUUID() }), true);
      return this.pendingWithdrawals().length > 0;
    } catch { return true; }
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
  grantFlow(scope: PermissionScope, flow: { readonly flowId: string; readonly digest: string; readonly effects: readonly Effect[];
    readonly site?: { readonly siteId: string; readonly amounts: readonly bigint[] } }, ttlMs: number, mark: string): Promise<void> {
    return this.update((state, withdrawn, now) => {
      if (withdrawn !== mark) throw new Error('permission_withdrawn_meanwhile');
      const { site } = flow;
      if (site && !state.sites.some(item => item.siteId === site.siteId && sameScope(item, scope))) throw new Error('permission_withdrawn_meanwhile');
      const expiresAt = now + ttlMs;
      const missing = EFFECTS.filter(effect => flow.effects.includes(effect) &&
        !state.grants.some(item => sameScope(item, scope) && item.effect === effect && (item.expiresAt === null || item.expiresAt >= expiresAt)));
      return { state: {
        ...state,
        grants: this.granting(state, scope, missing, now, expiresAt, flow.flowId),
        flows: [...state.flows, { projectId: scope.projectId, origin: scope.origin, account: scope.account, flowId: flow.flowId, digest: flow.digest, expiresAt,
          ...(site ? { siteId: site.siteId } : {}),
          actions: flow.effects.map((effect, at) => ({ effect, used: false, ...(site ? { amount: String(site.amounts[at]) } : {}) })) }],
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
    // Lo ya gastado cuenta, saliera como saliera.
    const site = found.siteId === undefined ? undefined : state.sites.find(item => item.siteId === found.siteId);
    if (site) {
      const spent = found.actions.reduce((sum, item, at) => (item.used && at !== index ? sum + BigInt(item.amount ?? 0) : sum), 0n);
      const amount = BigInt(action.amount ?? 0);
      if (amount > BigInt(site.perOperation) || spent + amount > BigInt(site.perTest)) fail('over_limit');
      if (spentOn(state.sites, site.origin) + (action.used ? 0n : amount) > BigInt(site.total)) fail('over_limit');
    }
    return { found, action };
  }

  /** Sustituye al que hubiera; las pruebas preparadas con el anterior dejan de valer. */
  grantSite(scope: PermissionScope, site: Omit<SiteGrant, keyof PermissionScope | 'grantedAt' | 'expiresAt' | 'spent'>, ttlMs: number, mark: string): Promise<void> {
    return this.update((state, withdrawn, now) => {
      if (withdrawn !== mark) throw new Error('permission_withdrawn_meanwhile');
      return { state: { ...state, ...this.withoutSite(state, scope), sites: [...state.sites.filter(item => !sameScope(item, scope)),
        { projectId: scope.projectId, origin: scope.origin, account: scope.account, ...site, spent: '0', grantedAt: now, expiresAt: now + ttlMs }] } };
    });
  }

  async site(scope: PermissionScope): Promise<SiteGrant | undefined> { return (await this.read()).sites.find(item => sameScope(item, scope)); }
  /** Lo gastado en un sistema con los permisos que siguen vigentes, desde cualquier carpeta o cuenta. */
  async spentOn(origin: string): Promise<bigint> { return spentOn((await this.read()).sites, origin); }

  /** Se van el sitio, sus pruebas y los tipos de acción que se dieron para ellas. Los formularios abiertos ya no conceden. */
  revokeSite(scope: PermissionScope): Promise<void> {
    return this.withdraw(state => ({ withdrawn: randomUUID(), state: { ...state, ...this.withoutSite(state, scope) } }));
  }

  private withoutSite({ grants, flows, sites }: State, scope: PermissionScope): Pick<State, 'grants' | 'flows' | 'sites'> {
    const gone = new Set(flows.filter(item => item.siteId !== undefined && sameScope(item, scope)).map(item => item.flowId));
    return { sites: sites.filter(item => !sameScope(item, scope)), flows: flows.filter(item => !gone.has(item.flowId)),
      grants: grants.filter(item => item.flowId === undefined || !gone.has(item.flowId)) };
  }

  /** Gasta una acción de la lista. Lanza un `ReserveCode` si ya no está permitida; si no lanza, solo puede hacerse una vez. */
  reserve(role: QapRole, scope: PermissionScope, flow: { readonly flowId: string; readonly digest: string }, index: number): Promise<void> {
    return this.update(state => {
      const { found, action } = this.permitted(state, role, scope, flow, index);
      if (action.used) throw new Error('action_already_used' satisfies ReserveCode);
      return { state: { ...state,
        // En la misma escritura que la gasta, y salga como salga.
        sites: state.sites.map(item => item.siteId !== found.siteId ? item : { ...item, spent: String(BigInt(item.spent) + BigInt(action.amount ?? 0)) }),
        flows: state.flows.map(item => item !== found ? item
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
    return this.withdraw(({ grants, flows, sites, queries, unoffered }) => ({ withdrawn: randomUUID(), state: {
      sites: sites.filter(item => !sameScope(item, scope) || effects.length < EFFECTS.length),
      queries: queries.filter(item => !sameScope(item, scope) || effects.length < EFFECTS.length), unoffered,
      grants: grants.filter(item => !(sameScope(item, scope) && effects.includes(item.effect))),
      flows: flows.filter(item => !(sameScope(item, scope) && item.actions.some(action => effects.includes(action.effect)))),
    } }));
  }

  /** Con el flujo se van los tipos de acción que se dieron para él. */
  revokeFlow(flowId: string): Promise<void> {
    return this.withdraw(({ grants, flows, ...rest }) => ({ withdrawn: randomUUID(), state: { ...rest, grants: grants.filter(item => item.flowId !== flowId), flows: flows.filter(item => item.flowId !== flowId) } }));
  }

  /** Al borrar un proyecto, sus permisos se van con él. */
  async forgetProject(projectId: string): Promise<void> {
    // `existsSync` también dice que no cuando el archivo está ocupado.
    try { lstatSync(this.file); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; }
    await this.withdraw(({ grants, flows, sites, queries, unoffered }) => ({ withdrawn: randomUUID(), state: {
      sites: sites.filter(item => item.projectId !== projectId),
      queries: queries.filter(item => item.projectId !== projectId), unoffered: unoffered.filter(item => item.projectId !== projectId),
      grants: grants.filter(item => item.projectId !== projectId), flows: flows.filter(item => item.projectId !== projectId),
    } }));
  }

  /** Lo propuesto y lo aceptado para esa cuenta. Solo deja pasar algo lo que tiene huellas. */
  async queries(scope: PermissionScope): Promise<readonly QueryGrant[]> { return (await this.read()).queries.filter(item => sameScope(item, scope)); }
  async unoffered(scope: PermissionScope): Promise<number> { return (await this.read()).unoffered.find(item => sameScope(item, scope))?.count ?? 0; }

  /** Las propuestas de otras secciones siguen esperando respuesta; la misma se sustituye. No autoriza nada. */
  async proposeQueries(scope: PermissionScope, faces: readonly QueryFace[], unoffered: number): Promise<string[]> {
    const own = { projectId: scope.projectId, origin: scope.origin, account: scope.account };
    const ids = faces.map(() => randomUUID());
    const again = new Set(faces.map(faceOf));
    const room = Math.max(0, MAX_PROPOSALS - faces.length);
    const waiting = (item: QueryGrant) => sameScope(item, scope) && !item.accepted;
    await this.update((state, _withdrawn, now) => ({ state: { ...state,
      unoffered: [...state.unoffered.filter(item => !sameScope(item, scope)), ...(unoffered ? [{ ...own, count: unoffered }] : [])],
      queries: [...state.queries.filter(item => !waiting(item)),
        ...(room ? state.queries.filter(item => waiting(item) && !again.has(faceOf(item))).slice(-room) : []), ...faces.map((face, at): QueryGrant => ({ ...own, ...face, queryId: ids[at], accepted: false,
        fingerprints: [], since: now, expiresAt: now + PROPOSAL_MS, sent: 0, openSince: null }))] } }));
    return ids;
  }

  /** Solo debe llamarse con una respuesta de la persona. Lo que no marcó deja de estar propuesto. */
  acceptQueries(scope: PermissionScope, shown: readonly string[], chosen: readonly string[], mark: string): Promise<void> {
    return this.update((state, withdrawn, now) => {
      if (withdrawn !== mark) throw new Error('permission_withdrawn_meanwhile');
      const own = (item: QueryGrant) => sameScope(item, scope) && !item.accepted;
      // Otra exploración pudo cambiar la lista mientras la persona la leía.
      if (!shown.every(id => state.queries.some(item => own(item) && item.queryId === id))) throw new Error('queries_changed_meanwhile');
      return { state: { ...state, queries: state.queries.filter(item => !own(item) || !shown.includes(item.queryId) || chosen.includes(item.queryId))
        .map(item => (own(item) && chosen.includes(item.queryId) ? { ...item, accepted: true, since: now, expiresAt: now + QUERY_MS } : item)) } };
    });
  }

  /** Las huellas llegan de la memoria de quien exploró, una sola vez y solo para lo ya aceptado. */
  bindQueries(scope: PermissionScope, fingerprints: ReadonlyMap<string, readonly string[]>): Promise<void> {
    return this.update(state => ({ state: { ...state, queries: state.queries.map(item => {
      const found = sameScope(item, scope) && item.accepted && !item.fingerprints.length ? fingerprints.get(item.queryId) : undefined;
      return found?.length === item.variants ? { ...item, fingerprints: found } : item;
    }) } }));
  }

  /** Justo antes de que salga. Lanza si ya no está permitida, o si de la anterior nunca se supo. */
  async startQuery(scope: PermissionScope, queryId: string, fingerprint: string): Promise<void> {
    let lost = false;
    await this.update((state, _withdrawn, now) => {
      const found = state.queries.find(item => item.queryId === queryId && sameScope(item, scope));
      if (!found?.accepted || !found.fingerprints.includes(fingerprint)) throw new Error('query_not_accepted');
      if (found.openSince !== null) {
        lost = now - found.openSince >= LOST_MS;
        throw new Error('query_without_answer');
      }
      return { state: { ...state, queries: state.queries.map(item => (item === found ? { ...item, sent: item.sent + 1, openSince: now } : item)) } };
    }).catch(async (error: unknown) => {
      if (lost) await this.revokeQueries(scope, [queryId]);
      throw error;
    });
  }
  endQuery(scope: PermissionScope, queryId: string): Promise<void> {
    return this.update(state => ({ state: { ...state, queries: state.queries.map(item => (item.queryId === queryId && sameScope(item, scope) ? { ...item, openSince: null } : item)) } }));
  }

  /** Vale al instante, también con una exploración en marcha. Sin lista, todas. */
  revokeQueries(scope: PermissionScope, ids?: readonly string[]): Promise<void> {
    return this.withdraw(state => ({ withdrawn: randomUUID(), state: { ...state, queries: state.queries.filter(item => !sameScope(item, scope) || (ids !== undefined && !ids.includes(item.queryId))) } }));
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
