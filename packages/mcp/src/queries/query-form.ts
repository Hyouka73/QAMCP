import type { Server } from '@modelcontextprotocol/sdk/server/index.js';

import { OperationLog } from '../effects/operation-log.js';
import { oneLine } from '../form-text.js';
import { ANSWER_TIMEOUT_MS } from '../roles/chat-test-authorizer.js';
import { elicitationHookWarning } from '../roles/elicitation-hooks.js';
import type { PermissionScope, PermissionStore } from '../roles/permission-store.js';

import { queriesEnabled, queriesProblem } from './query-gate.js';
import { isShownState, isStatus } from './names.js';
import type { QueryGrant } from './query-grant.js';

type Answer = Record<string, unknown> & { readonly status: 'ok' | 'blocked' };
const blocked = (code: string, mensaje: string): Answer => ({ status: 'blocked', code, mensaje });
const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** Todo lo que la persona necesita para decidir. Solo se enseña el valor que elige la operación y el de un estado cuando algo puede señalar un registro. */
function describe(item: QueryGrant): string {
  const details = [
    item.fields.length ? `campos: ${item.fields.join(', ')}` : 'sin campos',
    ...item.operations.map(({ field, value }) => (isShownState(value) || isStatus(field.split('.')) ? `«${field}» vale «${value}»` : `«${field}» pide «${value}»`)),
    ...(item.graphql.length ? [`pide: ${item.graphql.join(', ')}`] : []),
    ...(item.dates.length ? [`la fecha de ${item.dates.join(', ')} podrá cambiar`] : []),
    ...(item.variants > 1 ? [`${item.variants} combinaciones de filtros`] : []),
  ];
  return `${item.address} (${details.join('; ')})`;
}

/** Cada envío que salió, con su respuesta y sin valores. Sigue a la vista después de retirar el permiso. */
function sentQueries(store: PermissionStore, scope: PermissionScope): Array<Record<string, unknown>> {
  const log = new OperationLog(store.location);
  try { return log.notes(scope).filter(item => item.que === 'consulta' && item.cuenta === scope.account).slice(-50); } finally { log.close(); }
}

export async function listQueries(store: PermissionStore, scope: PermissionScope, env: NodeJS.ProcessEnv = process.env): Promise<Record<string, unknown>> {
  const all = await store.queries(scope);
  const enabled = queriesEnabled(scope.origin, env);
  if (!all.length && !enabled) return {};
  let sent: Record<string, unknown> = {};
  if (enabled) try { sent = { registro_de_envios: sentQueries(store, scope) }; } catch { sent = { aviso: 'No se pudo leer el registro de envíos.' }; }
  return { consultas_que_viajan_como_envio: {
    aceptadas: all.filter(item => item.accepted).map(item => ({ consulta: item.queryId, que: describe(item), hasta: new Date(item.expiresAt).toISOString(), enviadas: item.sent,
      ...(item.fingerprints.length ? {} : { aviso: 'Empezará a valer en la próxima exploración. Si QAP se reinició desde que se propuso, hay que explorar y preguntar otra vez.' }) })),
    por_preguntar: all.filter(item => !item.accepted).length, ...sent } };
}

interface Question {
  readonly store: PermissionStore;
  readonly server: Server;
  readonly scope: PermissionScope;
  readonly folder: string;
  readonly production: boolean;
  readonly signal: AbortSignal;
  /** ¿Sigue registrado lo mismo que cuando se preguntó? */
  readonly unchanged: () => boolean;
  readonly env?: NodeJS.ProcessEnv;
}

/** Una sola lista cerrada. Solo contesta la persona, en el formulario; cualquier otra cosa cuenta como «no». */
export async function askQueries({ store, server, scope, folder, production, signal, unchanged, env = process.env }: Question): Promise<Answer> {
  const problem = await queriesProblem(scope, production, store, env);
  if (problem) return blocked(problem.code, problem.message);
  const hooked = elicitationHookWarning(folder);
  if (hooked) return blocked('forms_not_trusted', `${hooked} Así no se pide este permiso.`);
  if (!await store.canPersist()) return blocked('permission_storage_unavailable', 'QAP no puede guardar permisos en este equipo, así que no concede ninguno.');
  // Primero la marca: una retirada mientras se lee la lista también cuenta.
  const mark = await store.withdrawalMark();
  const items = (await store.queries(scope)).filter(item => !item.accepted);
  const left = await store.unoffered(scope);
  const others = left ? `No ofrezco ${plural(left, 'otra', `otras ${left}`)}, porque no me queda claro qué ${plural(left, 'hace', 'hacen')}.` : '';
  if (!items.length) return blocked('no_queries_to_ask', `No hay consultas por preguntar. ${others || 'Salen al explorar una sección que las necesita.'}`.trim());
  let answer;
  try {
    answer = await server.elicitInput({
      mode: 'form',
      message: `Estas peticiones parecen consultas. No puedo asegurar que no cambien nada. ¿Las dejo pasar al explorar este sistema?\nSistema: ${scope.origin}\nCuenta: ${scope.account ?? 'sin iniciar sesión'}\nCarpeta: ${oneLine(folder)}\n\n` +
        `${items.map((item, at) => `${at + 1}. ${describe(item)}`).join('\n')}\n\n${others ? others + '\n' : ''}` +
        'Marca solo las que aceptas. Pueden cambiar la página y las fechas indicadas; cualquier otro cambio se bloquea. Valen 7 días y puedes retirarlas cuando quieras.',
      requestedSchema: { type: 'object', properties: Object.fromEntries(items.map((item, at) => [`consulta_${at + 1}`, { type: 'boolean' as const, title: `${at + 1}. ${item.address}`, default: false }])) },
    }, { signal, timeout: ANSWER_TIMEOUT_MS });
  } catch { return blocked('permission_not_answered', 'La pregunta se cerró sin respuesta. No se ha aceptado nada.'); }
  if (signal.aborted || answer.action !== 'accept') return blocked('permission_declined', 'La persona no aceptó. No se ha aceptado nada.');
  const chosen = items.filter((_item, at) => answer.content?.[`consulta_${at + 1}`] === true).map(item => item.queryId);
  if (!unchanged()) return blocked('permission_context_changed', 'El proyecto cambió mientras se preguntaba. No se ha aceptado nada.');
  try { await store.acceptQueries(scope, items.map(item => item.queryId), chosen, mark); }
  catch (error) {
    if (error instanceof Error && error.message === 'permission_withdrawn_meanwhile') return blocked(error.message, 'Los permisos se retiraron mientras se preguntaba. No se ha aceptado nada.');
    if (error instanceof Error && error.message === 'queries_changed_meanwhile') return blocked(error.message, 'Otra exploración cambió la lista mientras se preguntaba. No se ha aceptado nada: vuelve a preguntar.');
    throw error;
  }
  if (!chosen.length) return blocked('permission_declined', 'La persona no marcó ninguna. No se ha aceptado nada.');
  return { status: 'ok', aceptadas: chosen.length, ...await listQueries(store, scope), siguiente: 'Pide al explorador que abra otra vez las secciones que las necesitan, con visit. Solo saldrán las aceptadas.' };
}
