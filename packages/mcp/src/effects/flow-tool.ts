import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';

import type { StorageState } from '@qap/auth';
import type { ServiceTestCaseRecord } from '@qap/shared';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';

import { oneLine } from '../form-text.js';
import { acquireProjectOperation, ProjectOperationError } from '../project-reset.js';
import { ANSWER_TIMEOUT_MS } from '../roles/chat-test-authorizer.js';
import { elicitationHookWarning } from '../roles/elicitation-hooks.js';
import type { PermissionScope, PermissionStore, SiteGrant, TestSign } from '../roles/permission-store.js';
import { EFFECTS, FLOW_TOOL, type QapRole } from '../roles/policy.js';

import { arrivesHidden, canonicalAmount, cents, chargesWithin, describeActions, FlowPlanError, planFlow, safeText, sameAction, type EffectStep, type FlowPlan } from './flow-plan.js';
import { casesFromLog, countOperations, operationStatus, type RecordedCase } from './flow-record.js';
import { checkUncertain, readNotice, runFlow, stepDigest } from './flow-runner.js';
import { clarified, mayHaveHappened, openDoubt, OperationLog, type Operation } from './operation-log.js';
import { addressProblem, isLocal, nameSigns, saysNone, saysTest, typedOrigin } from './site.js';

const HOUR = 60 * 60_000;
const FLOW_MS = 2 * HOUR;
const SITE_TIMES: Readonly<Record<string, number>> = { '8 horas': 8 * HOUR, '7 días': 7 * 24 * HOUR };
/** Una operación puede tardar en salir en la lista de movimientos: al momento, a los 30 segundos y a los 2 minutos. */
const SEARCHES = [0, 30_000, 90_000];

/** Lo que las acciones con efecto necesitan de QAP. */
export interface FlowSource {
  caseById(projectId: string, caseId: string): ServiceTestCaseRecord | null;
  /** `undefined`: la cuenta no tiene una sesión comprobada y vigente. */
  session(projectId: string, account: string): StorageState | undefined;
  /** Guarda lo ocurrido como una ejecución más, para `qap_report`. Devuelve sus identificadores. */
  record(projectId: string, folder: string, cases: readonly RecordedCase[], operations: readonly Operation[]): Promise<string[]>;
}

export const flowTool: Tool = {
  name: FLOW_TOOL,
  description: 'Pruebas que cambian datos del sistema: crear, modificar, borrar, enviar, pagar, revertir y dispersar. "preparar" enseña a la persona la ' +
    'lista exacta de acciones de unos casos aprobados y pide un solo permiso. "ejecutar" hace esa lista y nada más. "comprobar" busca, sin cambiar nada, ' +
    'las operaciones en duda. "consultar" enseña el registro. "retirar" anula un permiso. En un sistema que no está en este equipo, antes hace falta ' +
    '"permitir_sitio": la persona escribe la dirección y los topes. "aclarar" le pregunta qué vio de una operación en duda.',
  inputSchema: {
    type: 'object',
    properties: {
      accion: { type: 'string', enum: ['permitir_sitio', 'preparar', 'ejecutar', 'comprobar', 'aclarar', 'consultar', 'retirar'] },
      targetPath: { type: 'string', description: 'Ruta absoluta de la carpeta del proyecto.' },
      cuenta: { type: 'string', description: 'Cuenta ya registrada en QAP. Omítela si no se inicia sesión.' },
      casos: { type: 'array', minItems: 1, maxItems: 10, uniqueItems: true, items: { type: 'string' }, description: 'Casos aprobados, en orden. Obligatorio al preparar.' },
      flujo: { type: 'string', description: 'Identificador que devolvió "preparar".' },
      sitio: { type: 'boolean', description: 'Con "retirar": anula el permiso del sitio y todas sus pruebas.' },
      operacion: { type: 'string', description: 'Con "aclarar": la operación en duda.' },
      aviso: { type: 'object', additionalProperties: false, required: ['pagina', 'selector'], description: 'Con "permitir_sitio", si el nombre no dice que es de pruebas: dónde se ve el aviso que lo dice.',
        properties: { pagina: { type: 'string', description: 'Ruta, como /inicio.' }, selector: { type: 'string' } } },
    },
    required: ['accion', 'targetPath'],
  },
};

/** Mientras este bloque no tenga el visto bueno de su auditoría, solo funciona contra este mismo equipo. */
export function effectsEnabled(env: NodeJS.ProcessEnv): boolean { return env.QAP_EFECTOS_LOCAL === '1'; }

interface Context {
  readonly role: QapRole;
  readonly store: PermissionStore;
  readonly server: Server;
  readonly source: FlowSource;
  readonly scope: PermissionScope;
  readonly folder: string;
  readonly signal: AbortSignal;
  readonly answerMs?: number;
  /** La instalación admite sistemas que no están en este equipo. */
  readonly external?: boolean;
  /** QAP tiene este sistema registrado como producción. */
  readonly production?: boolean;
  /** Solo para las pruebas de QAP. */
  readonly browserArgs?: readonly string[];
  readonly searches?: readonly number[];
}
const reply = (payload: Record<string, unknown>, isError = false): CallToolResult =>
  ({ content: [{ type: 'text', text: JSON.stringify(payload) }], ...(isError ? { isError } : {}) });
const blocked = (code: string, mensaje: string) => reply({ status: 'blocked', code, mensaje }, true);

const publicOperation = (item: Operation) => ({
  operacion: item.operationId, flujo: item.flowId, caso: item.caseId, paso: item.stepIndex + 1, accion: item.effect, boton: item.label, sistema: item.origin,
  pantalla: item.page, cuenta: item.account, ...(item.amount ? { importe: `${item.amount} ${item.currency}` } : {}), datos: item.data, referencia: item.reference,
  estado: item.state, historial: item.events.map(({ at, state, detail }) => ({ cuando: at, estado: state, ...detail })),
  ...(item.reverts ? { revierte: item.reverts } : {}),
});

/** El plan de unos casos, leído otra vez del registro de QAP. */
function planOf(source: FlowSource, scope: PermissionScope, ids: readonly string[]): FlowPlan {
  return planFlow(ids.map(id => source.caseById(scope.projectId, id) ?? (() => { throw new FlowPlanError('case_not_found', 'Uno de los casos no existe.'); })()), scope.origin, EFFECTS);
}

/** Las inciertas que siguen sin aclarar; volver a hacerlas podría repetir un pago. */
const uncertain = (operations: readonly Operation[]) => operations.filter(item => item.state === 'incierta' || item.state === 'parcial');

/** Va antes de la lista, para que nadie lea «sin comprobar» como «no pasó nada». */
function recount(items: readonly Operation[]) {
  const { done, reversed, doubtful, not_done } = countOperations(items, items);
  return { hechas: done, revertidas_despues: reversed, dudosas: doubtful, no_hechas: not_done };
}

/** Un informe que no se pudo guardar no borra lo que ya se hizo: se avisa y el registro de operaciones sigue. */
async function report({ source, scope, folder }: Context, cases: readonly RecordedCase[], operations: readonly Operation[]): Promise<Record<string, unknown>> {
  if (cases.length === 0) return {};
  try {
    const informes = await source.record(scope.projectId, folder, cases, operations);
    return { informes, siguiente: 'Enseña lo ocurrido con qap_report y cada "executionId" de "informes".' };
  } catch { return { aviso_informe: 'El resultado no se pudo guardar para el informe. Las operaciones sí están anotadas: usa "consultar".' }; }
}

export async function handleFlow(context: Context, args: Record<string, unknown>): Promise<CallToolResult> {
  const { store, scope, source, signal, role } = context;
  const external = !isLocal(scope.origin);
  if (args.flujo !== undefined && (typeof args.flujo !== 'string' || !/^[0-9a-f-]{1,80}$/.test(args.flujo))) return reply({ status: 'error', code: 'invalid_arguments' }, true);
  const flowId = args.flujo;
  // Retirar vale siempre, también con los sistemas externos ya apagados.
  if (args.accion === 'retirar' && args.sitio === true) {
    const held = await store.site(scope);
    await store.revokeSite(scope);
    withLog(store, log => log.note(scope, 'retirado', { permiso: held?.siteId ?? null }));
    return reply({ status: 'ok', sistema: scope.origin, retirado: true, mensaje: 'El permiso del sitio está retirado. Una petición que ya hubiera salido no se puede detener: su resultado queda en el registro.' });
  }
  if (args.accion === 'retirar') {
    if (!flowId) return reply({ status: 'error', code: 'invalid_arguments' }, true);
    await store.revokeFlow(flowId);
    return reply({ status: 'ok', flujo: flowId, retirado: true });
  }

  if (external && !context.external) return blocked('effects_not_available', 'Las acciones que cambian datos aún no están disponibles para este sistema.');
  const changes = ['permitir_sitio', 'preparar', 'ejecutar'].includes(String(args.accion));
  const wrong = external ? addressProblem(scope.origin) : undefined;
  if (wrong) return blocked('site_not_valid', `${wrong} No se hará nada en ${scope.origin}.`);
  if (external && changes) {
    const { real } = nameSigns(scope.origin);
    if (context.production || real) return blocked('production_closed', `${scope.origin} ${context.production ? 'está registrado en QAP como producción' : `lleva «${real}» en el nombre`}. QAP no cambia nada en producción.`);
  }

  const log = new OperationLog(store.location);
  let release: (() => void) | undefined;
  let releaseSite: (() => void) | undefined;
  let recovered: Record<string, unknown> = {};
  try {
    try {
      // Una sola ejecución por proyecto; el sistema operativo suelta el cerrojo si el proceso muere.
      release = acquireProjectOperation(join(store.location, 'effect-runs', scope.projectId));
      // Dos carpetas pueden apuntar al mismo sistema.
      if (external && (args.accion === 'ejecutar' || args.accion === 'comprobar')) releaseSite = acquireProjectOperation(join(store.location, 'effect-runs', `sitio-${createHash('sha256').update(scope.origin).digest('hex').slice(0, 32)}`));
      for (const cut of log.recover(scope.projectId)) {
        const operations = log.list(scope.projectId, cut);
        recovered = { ...recovered, ...await report(context, casesFromLog(operations, 'interrumpida'), operations) };
      }
    } catch (error) {
      if (!(error instanceof ProjectOperationError)) throw error;
      if (args.accion !== 'consultar') return blocked('flow_running', `Ya hay una prueba con cambios en marcha en este ${release ? 'sistema, desde otra carpeta' : 'proyecto'}. Espera a que termine.`);
    }
    if (args.accion === 'consultar') return reply({ status: 'ok', operaciones: log.list(scope.projectId, flowId).map(publicOperation), ...recovered,
      ...(external ? { permiso_del_sitio: publicSite(await store.site(scope)), historial_del_sitio: log.notes(scope) } : {}) });

    if (changes && args.accion !== 'ejecutar') {
      release?.();
      release = undefined;
      return args.accion === 'preparar' ? await prepare(context, args.casos, log) : await permitSite(context, args.aviso, log);
    }
    if (args.accion === 'aclarar') return await clarify(context, args.operacion, log);

    const session = scope.account === null ? null : source.session(scope.projectId, scope.account);
    if (session === undefined) return blocked('session_required', 'La cuenta no tiene una sesión vigente. Vuelve a dar acceso y repite.');
    const run = { store, log, role, scope, folder: context.folder, session, signal, ...(context.browserArgs ? { browserArgs: context.browserArgs } : {}), ...(context.answerMs ? { answerMs: context.answerMs } : {}) };
    const waits = external ? context.searches ?? SEARCHES : undefined;
    if (args.accion === 'comprobar') {
      const doubtful = uncertain(log.list(scope.projectId)).filter(item => item.origin === scope.origin && item.account === scope.account);
      const steps = new Map<string, EffectStep>();
      const openings = new Set<string>();
      for (const id of new Set(doubtful.map(item => item.caseId))) {
        try {
          const plan = planOf(source, scope, [id]);
          for (const { step } of plan.actions) steps.set(stepDigest(step), step);
          for (const path of plan.openings) openings.add(path);
        } catch { /* El caso cambió: no se sabe dónde mirar. */ }
      }
      await checkUncertain(run, doubtful, steps, [...openings], waits);
      const looked = log.list(scope.projectId).filter(item => doubtful.some(other => other.operationId === item.operationId));
      const cleared = looked.filter(item => item.state === 'confirmada');
      return reply({ status: 'ok', operaciones: looked.map(publicOperation), ...recovered, ...await report(context, casesFromLog(cleared, 'found_by_reference'), log.list(scope.projectId)) });
    }
    if (args.accion !== 'ejecutar' || !flowId) return reply({ status: 'error', code: 'invalid_arguments' }, true);
    const granted = await store.flow(flowId);
    const ids = Array.isArray(args.casos) ? args.casos.map(String) : [];
    if (!granted || granted.projectId !== scope.projectId) return blocked('flow_not_authorized', 'Este flujo no tiene un permiso vigente.');
    const plan = planOf(source, scope, ids);
    if (plan.digest !== granted.digest) return blocked('flow_changed', 'Los casos no son los que aceptó la persona. Hay que prepararlo de nuevo.');
    const site = external ? await store.site(scope) : undefined;
    if (external) {
      if (!site || site.siteId !== granted.siteId) return blocked('site_not_authorized', 'El permiso para este sistema se retiró, caducó o es otro. Hay que prepararlo de nuevo.');
      const doubt = doubtIn(log, scope, chargesWithin(plan, site), plan);
      if (doubt) return doubt;
    }
    const before = log.list(scope.projectId, flowId);
    const { pasos, ...outcome } = await runFlow({ ...run, ...(site ? { site } : {}), grantedAt: granted.expiresAt - FLOW_MS }, plan, flowId);
    const steps = new Map(plan.actions.map(({ step }) => [stepDigest(step), step]));
    if (!signal.aborted) await checkUncertain(run, log.list(scope.projectId, flowId), steps, plan.openings, waits).catch(() => undefined);
    const operaciones = log.list(scope.projectId, flowId);
    // Repetir la orden no cuenta como otra prueba, pero sí lo que se aclare al volver a mirar.
    const cleared = operaciones.filter(item => item.state === 'confirmada' && uncertain(before).some(old => old.operationId === item.operationId));
    const done = outcome.casos.filter(item => item.motivo !== 'action_already_used').map(item => ({ report: item, steps: pasos.get(item.caso) ?? [] }));
    const saved = await report(context, [...done, ...casesFromLog(cleared, 'found_by_reference').filter(({ report: { caso } }) => !done.some(item => item.report.caso === caso))], operaciones);
    return reply({ status: 'ok', flujo: flowId, ...outcome, recuento: recount(operaciones), operaciones: operaciones.map(publicOperation), ...recovered, ...saved,
      ...(uncertain(operaciones).length ? { aviso: 'Hay operaciones que no se sabe si se hicieron del todo. No las repitas: díselo a la persona y que decida.' } : {}) });
  } catch (error) {
    if (error instanceof FlowPlanError) return blocked(error.code, error.detail);
    throw error;
  } finally {
    releaseSite?.();
    release?.();
    log.close();
  }
}

const isIds = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string') && new Set(value).size === value.length;

function withLog(store: PermissionStore, use: (log: OperationLog) => void): void {
  const log = new OperationLog(store.location);
  try { use(log); } finally { log.close(); }
}
const publicSite = (site: SiteGrant | undefined) => (site ? { permiso: site.siteId, desde: new Date(site.grantedAt).toISOString(), hasta: new Date(site.expiresAt).toISOString(),
  maximo_operacion: `${canonicalAmount(BigInt(site.perOperation))} ${site.currency}`, maximo_prueba: `${canonicalAmount(BigInt(site.perTest))} ${site.currency}`,
  maximo_total: `${canonicalAmount(BigInt(site.total))} ${site.currency}`, gastado: `${canonicalAmount(BigInt(site.spent))} ${site.currency}`,
  reconocido_por: site.sign.text, direccion_real: site.production ?? 'no existe' } : null);

const tell = (item: Operation) => `${item.effect}${item.amount ? ` ${item.amount} ${item.currency}` : ''}${item.data.destino ? ` a ${item.data.destino}` : ''}${item.data.objeto ? ` sobre ${item.data.objeto}` : ''}, ` +
  `${item.events[0].at.slice(0, 10)}, referencia ${item.reference}`;

/** Con un pago sin aclarar en ese sistema, no sale otro, venga de la carpeta que venga. */
function doubtIn(log: OperationLog, scope: PermissionScope, charges: readonly bigint[], plan: FlowPlan): CallToolResult | undefined {
  if (charges.every(item => item === 0n) && !plan.actions.some(({ step }) => step.effect === 'pagar' || step.effect === 'dispersar' || step.effect === 'revertir')) return undefined;
  const open = log.related(scope).filter(openDoubt);
  return open.length ? blocked('operation_in_doubt', `No se sabe si esto se hizo en ${scope.origin}: ${open.slice(0, 5).map(tell).join('; ')}. Hasta aclararlo no se mueve más dinero ahí. Usa "comprobar"; si no aparece, que la persona lo mire en el sistema y usa "aclarar".`) : undefined;
}

/** Fuera de este equipo, un programa que contesta por la persona no se avisa: se impide. */
const untrusted = (folder: string) => {
  const warning = elicitationHookWarning(folder);
  return warning ? blocked('forms_not_trusted', `${warning} Así no se piden permisos para un sistema que no está en este equipo.`) : undefined;
};
const money = (text: unknown) => (typeof text === 'string' ? cents(text.trim().replace(/^\$\s*/, '')) : undefined);

/** La persona escribe dónde y hasta cuánto. No autoriza ninguna acción: cada prueba pide después su lista. */
async function permitSite({ store, server, source, scope, folder, signal, browserArgs }: Context, notice: unknown, log: OperationLog): Promise<CallToolResult> {
  if (isLocal(scope.origin)) return blocked('site_not_needed', 'Este sistema está en este equipo: no necesita permiso del sitio.');
  const hooked = untrusted(folder);
  if (hooked) return hooked;
  if (!await store.canPersist()) return blocked('permission_storage_unavailable', 'QAP no puede guardar permisos en este equipo, así que no concede ninguno.');
  const { test } = nameSigns(scope.origin);
  let sign: TestSign | undefined = test ? { kind: 'nombre', text: test } : undefined;
  const where = notice as { pagina?: unknown; selector?: unknown } | undefined;
  if (!sign && typeof where?.pagina === 'string' && typeof where.selector === 'string') {
    const url = new URL(where.pagina, scope.origin);
    const session = scope.account === null ? null : source.session(scope.projectId, scope.account);
    if (session === undefined) return blocked('session_required', 'La cuenta no tiene una sesión vigente. Vuelve a dar acceso y repite.');
    const text = url.origin === scope.origin && !url.search && !url.hash ? await readNotice({ session, scope, signal, ...(browserArgs ? { browserArgs } : {}) }, url.href, where.selector) : undefined;
    if (text && saysTest(text) && safeText(text) === text && oneLine(text) === text) sign = { kind: 'aviso', text, page: url.pathname, selector: where.selector };
  }
  if (!sign) {
    return blocked('test_site_unknown', `No puedo comprobar que ${scope.origin} sea de pruebas: su nombre no lo dice y no hay un aviso en pantalla que lo diga. No haré cambios ahí. ` +
      'Se puede seguir explorando sin cambios, o pedir a quien lo administra que ponga un aviso visible de pruebas.');
  }
  const mark = await store.withdrawalMark();
  const message = `QAP pide permiso para cambiar datos en un sistema que NO está en este equipo.\nSistema registrado: ${scope.origin}\nCuenta: ${scope.account ?? 'sin iniciar sesión'}\nCarpeta: ${oneLine(folder)}\n` +
    `Parece de pruebas por ${sign.kind === 'nombre' ? `su nombre («${sign.text}»)` : `este aviso en ${sign.page}: «${sign.text}»`}. QAP no puede saberlo con certeza.\n\n` +
    'Esto no autoriza ninguna acción. Antes de cada prueba verás su lista y tendrás que aceptarla. Puedes retirarlo cuando quieras.';
  if (arrivesHidden(message)) return blocked('case_text_hidden', 'La pregunta llegaría con texto tapado, porque algo parece un secreto. No se ha preguntado ni autorizado nada.');
  let answer;
  try {
    answer = await server.elicitInput({
      mode: 'form',
      message,
      requestedSchema: { type: 'object', properties: {
        direccion: { type: 'string', title: 'Escribe la dirección del sistema de pruebas' },
        direccion_real: { type: 'string', title: 'Escribe la dirección del sistema real, o «no existe»' },
        maximo_operacion: { type: 'string', title: 'Máximo por operación, como 100.00 (0: sin dinero)' },
        maximo_prueba: { type: 'string', title: 'Máximo por prueba, como 100.00' },
        maximo_total: { type: 'string', title: 'Máximo entre todas las pruebas mientras dure el permiso, como 500.00' },
        moneda: { type: 'string', title: 'Moneda, con tres letras', minLength: 3, maxLength: 3 },
        sin_efectos_reales: { type: 'boolean', title: 'Los pagos, correos y mensajes de este sistema no llegan a bancos ni a personas reales', default: false },
        duracion: { type: 'string', title: 'Durante cuánto tiempo', enum: Object.keys(SITE_TIMES) },
      }, required: ['direccion', 'direccion_real', 'maximo_operacion', 'maximo_prueba', 'maximo_total', 'moneda', 'sin_efectos_reales', 'duracion'] },
    }, { signal, timeout: ANSWER_TIMEOUT_MS });
  } catch { return blocked('permission_not_answered', 'La pregunta se cerró sin respuesta. No se ha autorizado nada.'); }
  const said = answer.content;
  if (signal.aborted || answer.action !== 'accept' || said?.sin_efectos_reales !== true) return blocked('permission_declined', 'La persona no autorizó el sitio. No se ha concedido nada.');
  const refuse = (why: string) => blocked('site_answer_invalid', `${why} No se ha concedido nada.`);
  if (typedOrigin(said.direccion) !== scope.origin) return refuse(`La dirección escrita no es ${scope.origin}.`);
  const production = saysNone(said.direccion_real) ? null : typedOrigin(said.direccion_real);
  if (production === undefined) return refuse('Falta la dirección del sistema real. Si no hay, se escribe «no existe».');
  if (production !== null && new URL(production).hostname === new URL(scope.origin).hostname) return blocked('production_closed', 'Esa es la dirección del sistema real. QAP no cambia nada en producción. No se ha concedido nada.');
  const [perOperation, perTest, total] = [said.maximo_operacion, said.maximo_prueba, said.maximo_total].map(money);
  if (perOperation === undefined || perTest === undefined || total === undefined) return refuse('Los topes se escriben como 100.00.');
  if (perTest < perOperation) return refuse('El máximo por prueba no puede ser menor que el máximo por operación.');
  if (total < perTest) return refuse('El máximo entre todas las pruebas no puede ser menor que el máximo por prueba.');
  const currency = String(said.moneda).toUpperCase();
  if (!Intl.supportedValuesOf('currency').includes(currency)) return refuse('La moneda son tres letras, como MXN.');
  const duration = String(said.duracion);
  if (!Object.hasOwn(SITE_TIMES, duration)) return refuse('Falta la duración.');
  const siteId = randomUUID();
  try { await store.grantSite(scope, { siteId, currency, perOperation: String(perOperation), perTest: String(perTest), total: String(total), production, sign }, SITE_TIMES[duration], mark); }
  catch (error) {
    if (error instanceof Error && error.message === 'permission_withdrawn_meanwhile') return blocked(error.message, 'Los permisos se retiraron mientras se preguntaba. No se ha concedido nada.');
    throw error;
  }
  const granted = publicSite(await store.site(scope));
  log.note(scope, 'concedido', { ...granted, declarado: 'no llega a bancos ni a personas reales' });
  return reply({ status: 'ok', sistema: scope.origin, permiso_del_sitio: granted, siguiente: 'Prepara la prueba: la persona verá su lista y tendrá que aceptarla.' });
}

/** Lo que vio la persona en el sistema. Queda como dicho por ella, nunca como comprobado. */
async function clarify({ server, scope, folder, signal }: Context, id: unknown, log: OperationLog): Promise<CallToolResult> {
  const found = () => log.related(scope).find(item => item.operationId === id);
  const item = found();
  if (!item || !uncertain([item]).length || clarified(item)) return blocked('operation_not_in_doubt', 'Esa operación no está en duda en este sistema.');
  const hooked = isLocal(scope.origin) ? undefined : untrusted(folder);
  if (hooked) return hooked;
  const options = { 'La vi hecha en el sistema': 'hecha', 'Comprobé que no se hizo': 'no_hecha' } as const;
  const message = `QAP no sabe si esta operación se hizo:\n${tell(item)}\nSistema: ${item.origin}\nBotón: «${item.label}»\n\nMírala en el sistema antes de contestar. Que no aparezca puede no bastar: algunos sistemas tardan. ` +
    'Se anotará como dicho por ti. Repetirla necesitará una lista nueva.';
  if (arrivesHidden(message)) return blocked('case_text_hidden', 'La pregunta llegaría con texto tapado, porque algo parece un secreto. La operación sigue en duda: míralo con «consultar».');
  let answer;
  try {
    answer = await server.elicitInput({
      mode: 'form',
      message,
      requestedSchema: { type: 'object', properties: { resultado: { type: 'string', title: 'Qué viste', enum: Object.keys(options) } }, required: ['resultado'] },
    }, { signal, timeout: ANSWER_TIMEOUT_MS });
  } catch { return blocked('permission_not_answered', 'La pregunta se cerró sin respuesta. Sigue en duda.'); }
  const said = String(answer.content?.resultado);
  if (signal.aborted || answer.action !== 'accept' || !Object.hasOwn(options, said)) return blocked('permission_declined', 'La persona no contestó qué vio. Sigue en duda.');
  log.add(item.operationId, item.state, { motivo: 'aclarada_por_la_persona', aclarada: options[said as keyof typeof options] });
  return reply({ status: 'ok', operaciones: [publicOperation(found()!)] });
}

async function prepare({ store, server, source, scope, folder, signal }: Context, ids: unknown, log: OperationLog): Promise<CallToolResult> {
  if (!isIds(ids)) return reply({ status: 'error', code: 'invalid_arguments' }, true);
  if (!await store.canPersist()) return blocked('permission_storage_unavailable', 'QAP no puede guardar permisos en este equipo, así que no concede ninguno.');
  const plan = planOf(source, scope, ids);
  if (scope.account !== null && !source.session(scope.projectId, scope.account)) return blocked('session_required', 'La cuenta no tiene una sesión vigente. Da acceso antes de pedir el permiso.');
  const mark = await store.withdrawalMark();
  const external = !isLocal(scope.origin);
  const site = external ? await store.site(scope) : undefined;
  if (external && !site) return blocked('site_not_authorized', 'La persona aún no ha permitido hacer pruebas con cambios en este sistema. Usa "permitir_sitio".');
  const charges = site ? chargesWithin(plan, site) : [];
  const cost = charges.reduce((sum, item) => sum + item, 0n);
  const spent = site ? await store.spentOn(scope.origin) : 0n;
  const stop = site && (untrusted(folder) ?? (spent + cost > BigInt(site.total) ? blocked('over_limit', `Entre todas las pruebas ya se han gastado ${canonicalAmount(spent)} ${site.currency} en ${scope.origin}. Con esta serían ${canonicalAmount(spent + cost)} y el tope mientras dure el permiso es ${canonicalAmount(BigInt(site.total))}.`) : undefined) ?? doubtIn(log, scope, charges, plan));
  if (stop) return stop;
  const all = log.related(scope);
  // Una acción sobre lo creado se escribe igual cada vez, pero siempre es sobre algo nuevo: solo avisa el alta.
  const again = (old: Operation, step: EffectStep) => old.stepDigest === stepDigest(step) && !step.destination?.created && !step.object?.created;
  const repeated = all.filter(old => old.origin === scope.origin && mayHaveHappened(old) &&
    plan.actions.some(({ step }) => again(old, step) || sameAction(old, step))).reverse();
  const list = describeActions(plan);
  const warning = elicitationHookWarning(folder);
  const message = `QAP pide permiso para una prueba que cambia datos.\nSistema: ${scope.origin}${site ? ' · NO está en este equipo' : ''}\nCuenta: ${scope.account ?? 'sin iniciar sesión'}\nCarpeta: ${oneLine(folder)}\n` +
    (site ? `Se reconoce como pruebas por ${site.sign.kind === 'nombre' ? 'su nombre' : 'su aviso'} («${site.sign.text}») y por lo que dijiste el ${new Date(site.grantedAt).toISOString().slice(0, 10)}.\n` +
      `Topes: ${canonicalAmount(BigInt(site.perOperation))} por operación y ${canonicalAmount(BigInt(site.perTest))} por prueba, en ${site.currency}. Esta lista cuenta ${canonicalAmount(cost)}.\n` +
      `Entre todas las pruebas: gastado ${canonicalAmount(spent)} de ${canonicalAmount(BigInt(site.total))}.\n` : '') +
    `\n${list}\n\nLo que no esté en esta lista no se hará. Cada acción se hace una sola vez. El permiso caduca en 2 horas y puedes retirarlo antes. ` +
        'Al aceptar autorizas también esos tipos de acción en este sistema durante ese tiempo.' +
        (repeated.length ? `\nCUIDADO: esto ya se hizo o pudo hacerse antes. Si aceptas, se hará otra vez: ${repeated.slice(0, 5).map(item =>
          `${item.effect}${item.amount ? ` ${item.amount} ${item.currency}` : ''}${item.data.destino ? ` a ${item.data.destino}` : ''}${item.data.objeto ? ` sobre ${item.data.objeto}` : ''}, ` +
          `${operationStatus(item, all)}, ${item.events[0].at.slice(0, 10)}, referencia ${item.reference}`).join('; ')}${repeated.length > 5 ? `; y ${repeated.length - 5} más` : ''}.` : '') +
    (warning ? `\nAviso: ${warning}` : '');
  if (arrivesHidden(message)) return blocked('case_text_hidden', 'La pregunta llegaría con texto tapado, porque algo parece un secreto. Escribe el caso de otra forma y apruébalo de nuevo.');
  let answer;
  try {
    answer = await server.elicitInput({
      mode: 'form',
      message,
      requestedSchema: { type: 'object', properties: {
        pruebas: { type: 'boolean', title: 'Es un sistema de pruebas: no mueve dinero real ni avisa a personas reales', default: false },
        autorizar: { type: 'boolean', title: 'Autorizo exactamente esta lista', default: false },
      }, required: ['pruebas', 'autorizar'] },
    }, { signal, timeout: ANSWER_TIMEOUT_MS });
  } catch { return blocked('permission_not_answered', 'La pregunta se cerró sin respuesta. No se ha autorizado nada.'); }
  if (signal.aborted || answer.action !== 'accept' || answer.content?.pruebas !== true || answer.content.autorizar !== true) {
    return blocked('permission_declined', 'La persona no autorizó la prueba. No se hará nada.');
  }
  const flowId = randomUUID();
  if (planOf(source, scope, ids).digest !== plan.digest) return blocked('flow_changed', 'Los casos cambiaron mientras se preguntaba. No se ha autorizado nada.');
  try { await store.grantFlow(scope, { flowId, digest: plan.digest, effects: plan.actions.map(item => item.step.effect), ...(site ? { site: { siteId: site.siteId, amounts: charges } } : {}) }, FLOW_MS, mark); }
  catch (error) {
    if (error instanceof Error && error.message === 'permission_withdrawn_meanwhile') return blocked(error.message, 'Los permisos se retiraron mientras se preguntaba. No se ha autorizado nada.');
    throw error;
  }
  if (site) log.note(scope, 'lista_aceptada', { flujo: flowId, permiso: site.siteId, texto: list });
  return reply({ status: 'ok', flujo: flowId, casos: ids, acciones: plan.actions.length, siguiente: 'Pasa al ejecutor "flujo" y "casos" para que llame a "ejecutar".' });
}
