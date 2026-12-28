import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import type { StorageState } from '@qap/auth';
import type { ServiceTestCaseRecord } from '@qap/shared';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';

import { acquireProjectOperation, ProjectOperationError } from '../project-reset.js';
import { ANSWER_TIMEOUT_MS } from '../roles/chat-test-authorizer.js';
import { elicitationHookWarning } from '../roles/elicitation-hooks.js';
import type { PermissionScope, PermissionStore } from '../roles/permission-store.js';
import { EFFECTS, FLOW_TOOL, type QapRole } from '../roles/policy.js';

import { arrivesHidden, describeActions, FlowPlanError, planFlow, sameAction, type EffectStep, type FlowPlan } from './flow-plan.js';
import { casesFromLog, countOperations, operationStatus, type RecordedCase } from './flow-record.js';
import { checkUncertain, runFlow, stepDigest } from './flow-runner.js';
import { mayHaveHappened, OperationLog, type Operation } from './operation-log.js';

const FLOW_MS = 2 * 60 * 60_000;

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
    'las operaciones en duda. "consultar" enseña el registro. "retirar" anula un permiso.',
  inputSchema: {
    type: 'object',
    properties: {
      accion: { type: 'string', enum: ['preparar', 'ejecutar', 'comprobar', 'consultar', 'retirar'] },
      targetPath: { type: 'string', description: 'Ruta absoluta de la carpeta del proyecto.' },
      cuenta: { type: 'string', description: 'Cuenta ya registrada en QAP. Omítela si no se inicia sesión.' },
      casos: { type: 'array', minItems: 1, maxItems: 10, uniqueItems: true, items: { type: 'string' }, description: 'Casos aprobados, en orden. Obligatorio al preparar.' },
      flujo: { type: 'string', description: 'Identificador que devolvió "preparar".' },
    },
    required: ['accion', 'targetPath'],
  },
};

/** Mientras este bloque no tenga el visto bueno de su auditoría, solo funciona contra este mismo equipo. */
export function effectsEnabled(env: NodeJS.ProcessEnv): boolean { return env.QAP_EFECTOS_LOCAL === '1'; }
export const isLocal = (origin: string) => ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(origin).hostname);

interface Context {
  readonly role: QapRole;
  readonly store: PermissionStore;
  readonly server: Server;
  readonly source: FlowSource;
  readonly scope: PermissionScope;
  readonly folder: string;
  readonly signal: AbortSignal;
  readonly answerMs?: number;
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
  if (!isLocal(scope.origin)) return blocked('effects_not_available', 'Las acciones que cambian datos aún no están disponibles para este sistema.');
  if (args.flujo !== undefined && (typeof args.flujo !== 'string' || !/^[0-9a-f-]{1,80}$/.test(args.flujo))) return reply({ status: 'error', code: 'invalid_arguments' }, true);
  const flowId = args.flujo;
  if (args.accion === 'retirar') {
    if (!flowId) return reply({ status: 'error', code: 'invalid_arguments' }, true);
    await store.revokeFlow(flowId);
    return reply({ status: 'ok', flujo: flowId, retirado: true });
  }

  const log = new OperationLog(store.location);
  let release: (() => void) | undefined;
  let recovered: Record<string, unknown> = {};
  try {
    try {
      // Una sola ejecución por proyecto; el sistema operativo suelta el cerrojo si el proceso muere.
      release = acquireProjectOperation(join(store.location, 'effect-runs', scope.projectId));
      for (const cut of log.recover(scope.projectId)) {
        const operations = log.list(scope.projectId, cut);
        recovered = { ...recovered, ...await report(context, casesFromLog(operations, 'interrumpida'), operations) };
      }
    } catch (error) {
      if (!(error instanceof ProjectOperationError)) throw error;
      if (args.accion !== 'consultar') return blocked('flow_running', 'Ya hay una prueba con cambios en marcha en este proyecto. Espera a que termine.');
    }
    if (args.accion === 'consultar') return reply({ status: 'ok', operaciones: log.list(scope.projectId, flowId).map(publicOperation), ...recovered });

    if (args.accion === 'preparar') {
      release?.();
      release = undefined;
      return await prepare(context, args.casos, log);
    }

    const session = scope.account === null ? null : source.session(scope.projectId, scope.account);
    if (session === undefined) return blocked('session_required', 'La cuenta no tiene una sesión vigente. Vuelve a dar acceso y repite.');
    const run = { store, log, role, scope, folder: context.folder, session, signal, ...(context.answerMs ? { answerMs: context.answerMs } : {}) };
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
      await checkUncertain(run, doubtful, steps, [...openings]);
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
    const before = log.list(scope.projectId, flowId);
    const { pasos, ...outcome } = await runFlow({ ...run, grantedAt: granted.expiresAt - FLOW_MS }, plan, flowId);
    const steps = new Map(plan.actions.map(({ step }) => [stepDigest(step), step]));
    if (!signal.aborted) await checkUncertain(run, log.list(scope.projectId, flowId), steps, plan.openings).catch(() => undefined);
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
    release?.();
    log.close();
  }
}

const isIds = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string') && new Set(value).size === value.length;

async function prepare({ store, server, source, scope, folder, signal }: Context, ids: unknown, log: OperationLog): Promise<CallToolResult> {
  if (!isIds(ids)) return reply({ status: 'error', code: 'invalid_arguments' }, true);
  if (!await store.canPersist()) return blocked('permission_storage_unavailable', 'QAP no puede guardar permisos en este equipo, así que no concede ninguno.');
  const plan = planOf(source, scope, ids);
  if (scope.account !== null && !source.session(scope.projectId, scope.account)) return blocked('session_required', 'La cuenta no tiene una sesión vigente. Da acceso antes de pedir el permiso.');
  const mark = await store.withdrawalMark();
  const all = log.list(scope.projectId);
  // Una acción sobre lo creado se escribe igual cada vez, pero siempre es sobre algo nuevo: solo avisa el alta.
  const again = (old: Operation, step: EffectStep) => old.stepDigest === stepDigest(step) && !step.destination?.created && !step.object?.created;
  const repeated = all.filter(old => old.origin === scope.origin && mayHaveHappened(old) &&
    plan.actions.some(({ step }) => again(old, step) || sameAction(old, step))).reverse();
  const list = describeActions(plan);
  const warning = elicitationHookWarning(folder);
  const message = `QAP pide permiso para una prueba que cambia datos.\nSistema: ${scope.origin}\nCuenta: ${scope.account ?? 'sin iniciar sesión'}\nCarpeta: ${folder}\n\n` +
    `${list}\n\nLo que no esté en esta lista no se hará. Cada acción se hace una sola vez. El permiso caduca en 2 horas y puedes retirarlo antes. ` +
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
  try { await store.grantFlow(scope, { flowId, digest: plan.digest, effects: plan.actions.map(item => item.step.effect) }, FLOW_MS, mark); }
  catch (error) {
    if (error instanceof Error && error.message === 'permission_withdrawn_meanwhile') return blocked(error.message, 'Los permisos se retiraron mientras se preguntaba. No se ha autorizado nada.');
    throw error;
  }
  return reply({ status: 'ok', flujo: flowId, casos: ids, acciones: plan.actions.length, siguiente: 'Pasa al ejecutor "flujo" y "casos" para que llame a "ejecutar".' });
}
