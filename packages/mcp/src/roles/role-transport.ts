import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { Transport, TransportSendOptions } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { CallToolResult, JSONRPCMessage, MessageExtraInfo, RequestId, Tool } from '@modelcontextprotocol/sdk/types.js';

import { ANSWER_TIMEOUT_MS } from './chat-test-authorizer.js';
import { elicitationHookWarning } from './elicitation-hooks.js';
import { FORM_UNAVAILABLE_MESSAGE, WINDOW_MESSAGE, WINDOW_NOT_ALLOWED } from './no-windows.js';
import type { PermissionStore } from './permission-store.js';
import { EFFECTS, PERMISSIONS_TOOL, ROLE_INSTRUCTIONS, roleAllowsCall, roleEffects, roleOffersTool, type Effect, type QapRole } from './policy.js';
import { registeredScope, type ProjectDirectory, type ScopeProblem } from './project-directory.js';

const HOUR = 60 * 60_000;
const DURATIONS: Readonly<Record<string, number | null>> = {
  '8 horas': 8 * HOUR, '30 días': 30 * 24 * HOUR, 'Hasta que lo quite': null,
};
const LABELS: Readonly<Record<Effect, string>> = {
  crear: 'Crear datos', modificar: 'Modificar datos', borrar: 'Borrar datos', enviar: 'Enviar (correos, avisos, cobros)',
};

const permissionsTool: Tool = {
  name: PERMISSIONS_TOOL,
  description: 'Permisos que la persona dio a QAP para cambiar datos de un sistema. "consultar" los muestra. "pedir" abre un formulario en el chat ' +
    'que solo contesta la persona. "revocar" los quita. Llamar a esta herramienta nunca concede un permiso por sí mismo.',
  inputSchema: {
    type: 'object',
    properties: {
      accion: { type: 'string', enum: ['consultar', 'pedir', 'revocar'] },
      targetPath: { type: 'string', description: 'Ruta absoluta de la carpeta del proyecto.' },
      sistema: { type: 'string', description: 'Opcional. Si se indica, debe ser el sistema registrado del proyecto.' },
      cuenta: { type: 'string', description: 'Cuenta ya registrada en QAP. Omítela si no se inicia sesión.' },
      efectos: { type: 'array', uniqueItems: true, items: { type: 'string', enum: [...EFFECTS] }, description: 'Obligatorio al pedir. Pide solo lo que la tarea necesita.' },
    },
    required: ['accion', 'targetPath'],
  },
};

function reply(payload: Record<string, unknown>, isError = false): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }], ...(isError ? { isError } : {}) };
}
const PROBLEMS: Readonly<Record<ScopeProblem, string>> = {
  project_not_registered: 'Esa carpeta no es un proyecto autorizado en QAP. Ábrelo primero con qap_start.',
  system_not_registered: 'Ese sistema no es el del proyecto. Solo se piden permisos para el sistema registrado.',
  account_not_registered: 'Esa cuenta no está registrada en el proyecto. Regístrala antes de pedir permisos para ella.',
};
/** Desde esta versión, Claude Code bloquea la llamada si falla la segunda barrera del plugin. */
export const MIN_CLAUDE_CODE = [2, 1, 295] as const;

function tooOld(client: unknown): boolean {
  const { name, version } = (client ?? {}) as { name?: unknown; version?: unknown };
  if (name !== 'claude-code') return false;
  const parts = typeof version === 'string' ? /^(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number) : undefined;
  if (!parts) return true;
  const index = MIN_CLAUDE_CODE.findIndex((minimum, at) => parts[at] !== minimum);
  return index >= 0 && parts[index] < MIN_CLAUDE_CODE[index];
}
const day = (time: number) => new Date(time).toISOString();
const blocked = (code: string, mensaje: string) => reply({ status: 'blocked', code, mensaje }, true);

/** El motor contesta con un código cuando no puede abrir una ventana; aquí se dice qué hacer. */
function explainMissingWindow(result: CallToolResult): CallToolResult {
  const [first] = result.content;
  if (result.content.length !== 1 || first.type !== 'text' || !/"code":\s*"(?:window_not_allowed|credential_dialog_[a-z_]+|[a-z_]+_gui_unavailable)"/.test(first.text)) return result;
  try {
    const payload = JSON.parse(first.text) as Record<string, unknown>;
    return typeof payload.mensaje === 'string' ? result : { ...result, content: [{ type: 'text', text: JSON.stringify({ ...payload, mensaje: WINDOW_MESSAGE }) }] };
  } catch { return result; }
}

interface PendingForm {
  readonly controller: AbortController;
  projectId?: string;
  /** Lo canceló quien llamó: ya no espera respuesta. */
  cancelled?: boolean;
}

interface Session {
  readonly role: QapRole;
  readonly store: PermissionStore;
  readonly server: Server;
  readonly projects: ProjectDirectory;
}
const canAsk = (server: Server) => server.getClientCapabilities()?.elicitation?.form !== undefined;

async function handlePermissions(
  { role, store, server, projects }: Session, args: Record<string, unknown>, signal: AbortSignal,
  forms: { opened(projectId: string): void; withdraw(projectId: string): void },
): Promise<CallToolResult> {
  const requested: unknown = args.efectos;
  const known = Array.isArray(requested) && requested.length > 0 && requested.every(item => EFFECTS.some(effect => effect === item));
  if (requested !== undefined && !known) return reply({ status: 'error', code: 'invalid_arguments' }, true);
  const effects = known ? EFFECTS.filter(effect => (requested as unknown[]).includes(effect)) : undefined;
  const registered = registeredScope(projects, args.targetPath, args.sistema, args.cuenta);
  if ('problem' in registered) return blocked(registered.problem, PROBLEMS[registered.problem]);
  const { scope, folder } = registered;

  const current = () => {
    const granted = store.list(scope);
    const aviso = elicitationHookWarning(folder);
    return {
      sistema: scope.origin, cuenta: scope.account,
      autorizado_por_la_persona: granted.map(({ effect, grantedAt, expiresAt }) => ({
        efecto: effect, desde: day(grantedAt), hasta: expiresAt === null ? 'que lo quite' : day(expiresAt) })),
      disponible_para_este_rol: granted.map(item => item.effect).filter(effect => roleEffects(role).includes(effect)),
      ...(aviso ? { aviso } : {}),
    };
  };
  if (args.accion === 'consultar') return reply({ status: 'ok', ...current() });
  if (!store.canPersist) return blocked('permission_storage_unavailable', 'QAP no puede guardar permisos en este equipo, así que no concede ninguno.');
  if (args.accion === 'revocar') {
    store.revoke(scope, effects);
    forms.withdraw(scope.projectId);
    return reply({ status: 'ok', ...current() });
  }
  if (args.accion !== 'pedir' || !effects) return reply({ status: 'error', code: 'invalid_arguments' }, true);
  const mark = store.withdrawalMark(scope.projectId);
  forms.opened(scope.projectId);
  const held = store.list(scope);
  const warning = elicitationHookWarning(folder);
  let answer;
  try {
    // Carpeta, sistema y cuenta salen del registro de QAP: ningún texto de la IA llega al formulario.
    answer = await server.elicitInput({
      mode: 'form',
      message: `QAP pide permiso para cambiar datos.\nSistema: ${scope.origin} (todo lo que haya en esa dirección)\n` +
        `Cuenta: ${scope.account ?? 'sin iniciar sesión'}\nCarpeta: ${folder}\n` +
        `Ya autorizado: ${held.length ? held.map(item => `${item.effect} (desde ${day(item.grantedAt).slice(0, 10)})`).join(', ') : 'nada'}\n` +
        'Marca solo lo que autorizas. Vale también en otras conversaciones sobre esta carpeta, hasta que caduque o lo retires. ' +
        'Para borrar y para enviar, QAP te preguntará además cada vez.' + (warning ? `\nAviso: ${warning}` : ''),
      requestedSchema: {
        type: 'object',
        properties: {
          ...Object.fromEntries(effects.map(effect => [effect, { type: 'boolean' as const, title: LABELS[effect], default: false }])),
          duracion: { type: 'string', title: 'Durante cuánto tiempo', enum: Object.keys(DURATIONS), default: '8 horas' },
        },
        required: ['duracion'],
      },
    }, { signal, timeout: ANSWER_TIMEOUT_MS });
  } catch {
    return blocked('permission_not_answered', 'La pregunta se cerró sin respuesta. No se ha concedido nada.');
  }
  if (signal.aborted || answer.action !== 'accept') return blocked('permission_declined', 'La persona no autorizó. No se ha concedido nada.');
  const chosen = effects.filter(effect => answer.content?.[effect] === true);
  const duration = String(answer.content?.duracion);
  if (chosen.length === 0 || !Object.hasOwn(DURATIONS, duration)) {
    return blocked('permission_declined', 'La persona no marcó ningún permiso. No se ha concedido nada.');
  }
  // El proyecto pudo cambiar de sistema o borrarse mientras el formulario estaba abierto.
  const still = registeredScope(projects, args.targetPath, args.sistema, args.cuenta);
  if ('problem' in still || JSON.stringify(still.scope) !== JSON.stringify(scope)) {
    return blocked('permission_context_changed', 'El proyecto cambió mientras se preguntaba. No se ha concedido nada.');
  }
  try { store.grant(scope, chosen, DURATIONS[duration], mark); }
  catch (error) {
    if (error instanceof Error && error.message === 'permission_withdrawn_meanwhile') {
      return blocked(error.message, 'Los permisos se retiraron mientras se preguntaba. No se ha concedido nada.');
    }
    throw error;
  }
  return reply({ status: 'ok', ...current() });
}

/** Borrar un proyecto lo decide la persona en el chat, sea cual sea el rol. `undefined`: ha dicho que sí. */
async function askProjectDeletion({ server, projects }: Session, args: Record<string, unknown>, signal: AbortSignal): Promise<CallToolResult | undefined> {
  const no = (code: string, mensaje: string) => blocked(code, `${mensaje} No se ha borrado nada.`);
  let folder: string | undefined;
  try { folder = typeof args.project_id === 'string' ? projects.folderOf(args.project_id) : undefined; } catch { /* Sin carpeta no hay qué preguntar. */ }
  if (!folder) return no('project_not_found', 'QAP no encuentra ese proyecto.');
  try {
    const answer = await server.elicitInput({
      mode: 'form',
      message: `QAP va a borrar lo que sabe de este proyecto: su memoria, sus reglas, sus pruebas y sus permisos.\nCarpeta: ${folder}\n` +
        (args.purge_workspace_qa === true ? 'También borrará la carpeta .qa, con las imágenes y los informes.' : 'La carpeta .qa con sus archivos se conserva.') +
        '\nTu sistema y tu código no se tocan.',
      requestedSchema: { type: 'object', properties: { borrar: { type: 'boolean', title: 'Sí, borrar este proyecto de QAP', default: false } }, required: ['borrar'] },
    }, { signal, timeout: ANSWER_TIMEOUT_MS });
    if (signal.aborted || answer.action !== 'accept' || answer.content?.borrar !== true) return no('project_delete_declined', 'La persona no autorizó el borrado.');
    return undefined;
  } catch { return no('project_delete_not_answered', 'La pregunta se cerró sin respuesta.'); }
}

/** Sin preguntas en el chat, solo queda mirar el estado y quitar permisos. */
const worksWithoutForms = (name: string, args: Record<string, unknown>) =>
  name === 'qap_status' || (name === PERMISSIONS_TOOL && (args.accion === 'consultar' || args.accion === 'revocar'));

/** Filtra la conexión entera según su rol, antes de que el servidor vea la llamada. */
export class RoleTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: <T extends JSONRPCMessage>(message: T, extra?: MessageExtraInfo) => void;
  private readonly listing = new Set<RequestId>();
  private readonly initializing = new Set<RequestId>();
  private readonly calling = new Set<RequestId>();
  private readonly pending = new Map<RequestId, PendingForm>();
  private readonly session: Session;

  constructor(private readonly inner: Transport, private readonly role: QapRole, store: PermissionStore, server: Server, projects: ProjectDirectory) {
    this.session = { role, store, server, projects };
  }

  async start(): Promise<void> {
    this.inner.onclose = () => { this.abortPending(); this.onclose?.(); };
    this.inner.onerror = error => this.onerror?.(error);
    this.inner.onmessage = (message, extra) => this.receive(message, extra);
    await this.inner.start();
  }

  async close(): Promise<void> { this.abortPending(); await this.inner.close(); }

  private abortPending(): void { for (const entry of this.pending.values()) { entry.cancelled = true; entry.controller.abort(); } }

  /** Atiende la llamada fuera del servidor mientras la persona contesta. */
  private hold(id: RequestId, work: (signal: AbortSignal, entry: PendingForm) => Promise<CallToolResult | undefined>, onAllowed?: () => void): void {
    const entry: PendingForm = { controller: new AbortController() };
    this.pending.set(id, entry);
    void work(entry.controller.signal, entry)
      .catch(() => blocked('permission_failed', 'QAP no pudo completar la operación. No se ha concedido ni borrado nada.'))
      .then(outcome => {
        this.pending.delete(id);
        if (entry.cancelled) return;
        if (outcome) this.answer(id, outcome); else onAllowed?.();
      });
  }

  private receive(message: JSONRPCMessage, extra?: MessageExtraInfo): void {
    if ('method' in message) {
      if ('id' in message) {
        if (message.method === 'initialize') {
          if (tooOld((message.params as { clientInfo?: unknown } | undefined)?.clientInfo)) {
            this.deliver({ jsonrpc: '2.0', id: message.id, error: { code: -32600, message: `QAP necesita Claude Code ${MIN_CLAUDE_CODE.join('.')} o posterior. Actualízalo y vuelve a abrirlo.` } });
            return;
          }
          this.initializing.add(message.id);
        }
        if (message.method === 'tools/list') this.listing.add(message.id);
        if (message.method === 'tools/call') {
          const { name, arguments: raw } = (message.params ?? {}) as { name?: unknown; arguments?: unknown };
          if (typeof name !== 'string' || !roleAllowsCall(this.role, name, raw)) {
            this.answer(message.id, blocked('role_forbids_operation', `El rol "${this.role}" no puede hacer esta operación. Devuélvela al orquestador.`));
            return;
          }
          const args = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
          if (args.headed === true) {
            this.answer(message.id, blocked(WINDOW_NOT_ALLOWED, 'QAP trabaja sin abrir ventanas. Repite la llamada sin "headed".'));
            return;
          }
          if (!canAsk(this.session.server) && !worksWithoutForms(name, args)) {
            this.answer(message.id, blocked('chat_form_unavailable', FORM_UNAVAILABLE_MESSAGE));
            return;
          }
          if (name === PERMISSIONS_TOOL) {
            this.hold(message.id, (signal, entry) => handlePermissions(this.session, args, signal, {
              opened: projectId => { entry.projectId = projectId; },
              withdraw: projectId => { for (const other of this.pending.values()) if (other !== entry && other.projectId === projectId) other.controller.abort(); },
            }));
            return;
          }
          this.calling.add(message.id);
          if (name === 'qap_project' && args.action === 'delete_confirm') {
            this.hold(message.id, signal => askProjectDeletion(this.session, args, signal), () => this.onmessage?.(message, extra));
            return;
          }
        }
      } else if (message.method === 'notifications/cancelled') {
        const id = (message.params as { requestId?: RequestId } | undefined)?.requestId;
        const entry = id === undefined ? undefined : this.pending.get(id);
        if (entry) { entry.cancelled = true; entry.controller.abort(); return; }
      }
    }
    this.onmessage?.(message, extra);
  }

  private answer(id: RequestId, result: CallToolResult): void {
    this.calling.delete(id);
    this.deliver({ jsonrpc: '2.0', id, result });
  }

  private deliver(message: JSONRPCMessage): void {
    this.inner.send(message).catch((error: unknown) => this.onerror?.(error instanceof Error ? error : new Error('send_failed')));
  }

  send(message: JSONRPCMessage, options?: TransportSendOptions): Promise<void> {
    if ('result' in message && message.id !== undefined) {
      if (this.initializing.delete(message.id)) {
        return this.inner.send({ ...message, result: { ...message.result, instructions: ROLE_INSTRUCTIONS[this.role] } }, options);
      }
      if (this.listing.delete(message.id)) {
        const tools = (message.result as { tools: Tool[] }).tools.filter(tool => roleOffersTool(this.role, tool.name));
        if (roleOffersTool(this.role, PERMISSIONS_TOOL)) tools.push(permissionsTool);
        return this.inner.send({ ...message, result: { ...message.result, tools } }, options);
      }
      if (this.calling.delete(message.id)) {
        return this.inner.send({ ...message, result: explainMissingWindow(message.result as CallToolResult) }, options);
      }
    }
    return this.inner.send(message, options);
  }
}
