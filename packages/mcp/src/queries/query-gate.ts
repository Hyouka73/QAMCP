import { maskNumbers, safeText } from '../effects/flow-plan.js';
import { addressProblem, isLocal, nameSigns } from '../effects/site.js';
import type { PermissionScope, PermissionStore } from '../roles/permission-store.js';

import { isShownState } from './names.js';
import { faceOf, MAX_PROPOSALS, MAX_VARIANTS, type QueryFace } from './query-grant.js';
import { reviewQuery, sameQuery, type PageWrite, type QueryOffer, type QueryProblem } from './review.js';

/** Veces que puede salir la misma consulta en una página. */
const PER_PAGE = 5;
/** Más nombres no se leen en un formulario. */
const MAX_SHOWN = 40;

/** Apagado mientras no se active a propósito, y aparte para los sistemas que no están en este equipo. */
export const queriesEnabled = (origin: string, env: NodeJS.ProcessEnv): boolean =>
  env.QAP_CONSULTAS_LOCAL === '1' && (isLocal(origin) || env.QAP_CONSULTAS_EXTERNAS === '1');

/** Solo en sistemas de pruebas. Ante la duda es producción, y ahí nunca. */
export async function queriesProblem(scope: PermissionScope, production: boolean, store: PermissionStore, env: NodeJS.ProcessEnv): Promise<{ code: string; message: string } | undefined> {
  const { origin } = scope;
  if (!queriesEnabled(origin, env)) return { code: 'queries_not_available', message: 'Dejar pasar consultas que viajan como envío aún no está disponible para este sistema.' };
  const { real, test } = nameSigns(origin);
  if (production || real) return { code: 'production_closed', message: `${origin} parece un sistema real. Ahí QAP no deja salir ningún envío.` };
  if (isLocal(origin)) return undefined;
  const wrong = addressProblem(origin, env);
  if (wrong) return { code: 'site_not_valid', message: wrong };
  // El permiso del sitio también guarda cómo se reconoció que es de pruebas.
  return test || await store.site(scope) ? undefined : { code: 'test_site_unknown', message: `No puedo comprobar que ${origin} sea de pruebas. No dejo salir ningún envío.` };
}

/** Huellas de lo propuesto y aún no aceptado. No salen de la memoria de este proceso. */
export class ProposedQueries {
  private readonly held = new Map<string, readonly string[]>();
  keep(queryId: string, fingerprints: readonly string[]): void { this.held.set(queryId, fingerprints); }
  of(queryId: string): readonly string[] { return this.held.get(queryId) ?? []; }
  /** Lo que la persona aceptó desde la última vez ya puede guardar sus huellas. */
  async settle(store: PermissionStore, scope: PermissionScope): Promise<void> {
    if (!this.held.size) return;
    const waiting = (await store.queries(scope)).filter(item => item.accepted && !item.fingerprints.length && this.held.has(item.queryId));
    if (waiting.length) await store.bindQueries(scope, new Map(waiting.map(item => [item.queryId, this.held.get(item.queryId)!])));
    for (const item of waiting) this.held.delete(item.queryId);
  }
}

export interface WriteAnswer { readonly status: number; readonly location?: boolean }
export interface QueryNotice { readonly address: string; readonly why: 'creo_algo' | 'redirigio' | 'sin_respuesta' }

export interface QueryResult {
  readonly propuestas: number;
  readonly sin_ofrecer: number;
  readonly motivos: Readonly<Record<string, number>>;
  readonly retiradas: readonly QueryNotice[];
  readonly aviso?: string;
}

interface GateOptions {
  readonly store: PermissionStore;
  readonly scope: PermissionScope;
  readonly key: Uint8Array;
  readonly proposed: ProposedQueries;
  /** Contraseñas y accesos que QAP conoce o reconoce. */
  readonly isSecret?: (text: string) => boolean;
  /** Se llama con cada envío, sin valores. */
  readonly note?: (detail: Readonly<Record<string, unknown>>) => void;
}

/** Una exploración. Todo envío pasa por aquí: sale si la persona lo aceptó antes, y si no, se recuerda para preguntar. */
export class QueryGate {
  private readonly seen = new Map<string, QueryOffer>();
  private readonly refused = new Map<QueryProblem, number>();
  private readonly times = new Map<string, number>();
  private known: (name: string, inAddress?: boolean) => boolean = () => false;
  private queue: Promise<unknown> = Promise.resolve();
  readonly notices: QueryNotice[] = [];

  private constructor(private readonly options: GateOptions, usable: boolean) { this.usable = usable; }

  /** Hay algo aceptado que ya puede salir. */
  readonly usable: boolean;

  static async open(options: GateOptions): Promise<QueryGate> {
    await options.proposed.settle(options.store, options.scope);
    return new QueryGate(options, (await options.store.queries(options.scope)).some(item => item.fingerprints.length > 0));
  }

  /**
   * `send` hace la petición de la página una sola vez, sin reintentos ni redirecciones. Solo se llama si está aceptada.
   * `known` dice si una palabra está escrita en el código del sistema: una página puede usar un dato como nombre de campo.
   * `undefined`: no salió, o salió y no hay respuesta que dar a la página.
   */
  pass<T extends WriteAnswer>(write: PageWrite, page: string, send: () => Promise<T>, known: (name: string, inAddress?: boolean) => boolean): Promise<T | undefined> {
    // De uno en uno: así se sabe a cuál corresponde cada respuesta y una retirada vale para el siguiente.
    this.known = known;
    const result = this.queue.then(() => this.one(write, page, send));
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async one<T extends WriteAnswer>(write: PageWrite, page: string, send: () => Promise<T>): Promise<T | undefined> {
    const { store, scope, key, isSecret, note } = this.options;
    const review = reviewQuery(write, { project: scope.projectId, origin: scope.origin, account: scope.account ?? '' }, key, isSecret);
    if (!('offer' in review)) { this.refused.set(review.problem, (this.refused.get(review.problem) ?? 0) + 1); return undefined; }
    const { offer } = review;
    let queryId: string | undefined;
    try {
      queryId = (await store.queries(scope)).find(item => item.fingerprints.some(fingerprint => sameQuery({ fingerprint, sizes: item.sizes }, review)))?.queryId;
      if (queryId === undefined) { this.seen.set(offer.fingerprint, offer); return undefined; }
      const turn = `${queryId} ${page}`;
      const count = this.times.get(turn) ?? 0;
      if (count >= PER_PAGE) return undefined;
      this.times.set(turn, count + 1);
      // Mira el permiso otra vez y anota el envío en la misma escritura, justo antes de que salga.
      await store.startQuery(scope, queryId, offer.fingerprint);
    } catch { return undefined; }
    let answer: T | undefined;
    try { answer = await send(); } catch { /* Sin respuesta: no se sabe qué hizo. */ }
    const why = !answer || answer.status >= 500 || answer.status < 200 ? 'sin_respuesta' : answer.status >= 300 && answer.status < 400 ? 'redirigio'
      : (answer.status > 200 && answer.status < 300) || answer.location ? 'creo_algo' : undefined;
    // Si no se puede anotar que contestó, el envío queda abierto y el siguiente lo retira.
    if (why) { this.notices.push({ address: offer.address, why }); await store.revokeQueries(scope, [queryId]); }
    else await store.endQuery(scope, queryId).catch(() => undefined);
    try { note?.({ consulta: queryId, direccion: offer.address, respuesta: answer?.status ?? null, ...(why ? { retirada_por: why } : {}) }); } catch { /* El permiso ya está al día. */ }
    return why ? undefined : answer;
  }

  /** Al acabar, deja las propuestas para que el orquestador pregunte. Nada de esto autoriza nada. */
  async finish(): Promise<QueryResult> {
    await this.queue;
    // Lo que se retiró se cuenta siempre, también si no se pueden guardar las propuestas.
    try { return await this.propose(); } catch {
      return { propuestas: 0, sin_ofrecer: 0, motivos: {}, retiradas: this.notices, aviso: 'No se pudieron guardar las consultas propuestas. Hay que explorar otra vez para preguntarlas.' };
    }
  }

  private async propose(): Promise<QueryResult> {
    const { store, scope, proposed } = this.options;
    const groups = new Map<string, { face: QueryFace; fingerprints: string[] }>();
    let left = [...this.refused.values()].reduce((sum, count) => sum + count, 0);
    const motives: Record<string, number> = Object.fromEntries(this.refused);
    const skip = (motive: string) => { left += 1; motives[motive] = (motives[motive] ?? 0) + 1; };
    const waiting = this.seen.size ? (await store.queries(scope)).filter(item => !item.accepted) : [];
    for (const { fingerprint, ...shown } of this.seen.values()) {
      // La persona no puede aceptar lo que no ve.
      // Ni un dato que la página usó como nombre: ni se enseña ni se guarda. Al acabar ya se conoce todo el código cargado.
      const names = [shown.fields.flatMap(field => field.split('.')), shown.graphql.flatMap(name => name.split(/[.(), ]+/)), shown.operations.flatMap(item => [...item.field.split('.'), ...item.value.split(/, ?/).filter(value => !isShownState(value))])].flat();
      if (!names.every(name => name === '' || this.known(name)) || !shown.address.split('/').every(part => part === '' || this.known(part, true))) { skip('nombre_no_reconocido'); continue; }
      const visible = [shown.address, ...shown.fields, ...shown.graphql, ...shown.operations.flatMap(item => [item.field, item.value])].every(text => safeText(text, 400) === text && maskNumbers(text) === text);
      if (!visible) { skip('texto_tapado'); continue; }
      if (shown.fields.length + shown.graphql.length > MAX_SHOWN) { skip('demasiados_campos'); continue; }
      const id = faceOf({ ...shown, fingerprint });
      const group = groups.get(id) ?? { face: { ...shown, variants: 0 }, fingerprints: waiting.filter(item => faceOf(item) === id).flatMap(item => proposed.of(item.queryId)).slice(0, MAX_VARIANTS) };
      if (group.fingerprints.includes(fingerprint)) { groups.set(id, group); continue; }
      if (group.fingerprints.length >= MAX_VARIANTS || (!groups.has(id) && groups.size >= MAX_PROPOSALS)) { skip('demasiadas'); continue; }
      group.fingerprints.push(fingerprint);
      groups.set(id, group);
    }
    const all = [...groups.values()].map(({ face, fingerprints }) => ({ face: { ...face, variants: fingerprints.length }, fingerprints }));
    const ids = await store.proposeQueries(scope, all.map(({ face }) => face), left);
    ids.forEach((queryId, at) => { proposed.keep(queryId, all[at].fingerprints); });
    return { propuestas: ids.length, sin_ofrecer: left, motivos: motives, retiradas: this.notices };
  }
}
