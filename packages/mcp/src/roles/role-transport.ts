import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { Transport, TransportSendOptions } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { CallToolResult, JSONRPCMessage, MessageExtraInfo, RequestId, Tool } from '@modelcontextprotocol/sdk/types.js';

import { ANSWER_TIMEOUT_MS } from './chat-test-authorizer.js';
import { permissionScope, type PermissionStore } from './permission-store.js';
import { EFFECTS, PERMISSIONS_TOOL, ROLE_INSTRUCTIONS, roleAllowsCall, roleEffects, roleOffersTool, type Effect, type QapRole } from './policy.js';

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
      sistema: { type: 'string', description: 'Dirección del sistema, por ejemplo http://127.0.0.1:4173' },
      cuenta: { type: 'string', description: 'Cuenta con la que se entra. Omítela si no se inicia sesión.' },
      efectos: { type: 'array', uniqueItems: true, items: { type: 'string', enum: [...EFFECTS] }, description: 'Obligatorio al pedir. Pide solo lo que la tarea necesita.' },
    },
    required: ['accion', 'targetPath', 'sistema'],
  },
};

function reply(payload: Record<string, unknown>, isError = false): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }], ...(isError ? { isError } : {}) };
}
const blocked = (code: string, mensaje: string) => reply({ status: 'blocked', code, mensaje }, true);

export async function handlePermissions(
  role: QapRole, store: PermissionStore, server: Server, args: Record<string, unknown>, signal: AbortSignal,
): Promise<CallToolResult> {
  const scope = permissionScope(args.targetPath, args.sistema, args.cuenta);
  const requested: unknown = args.efectos;
  const known = Array.isArray(requested) && requested.length > 0 && requested.every(item => EFFECTS.some(effect => effect === item));
  if (!scope || (requested !== undefined && !known)) return reply({ status: 'error', code: 'invalid_arguments' }, true);
  const effects = known ? EFFECTS.filter(effect => (requested as unknown[]).includes(effect)) : undefined;

  const current = () => {
    const granted = store.list(scope);
    return {
      sistema: scope.origin, cuenta: scope.account,
      autorizado_por_la_persona: granted.map(({ effect, expiresAt }) => ({ efecto: effect, hasta: expiresAt === null ? 'que lo quite' : new Date(expiresAt).toISOString() })),
      disponible_para_este_rol: granted.map(item => item.effect).filter(effect => roleEffects(role).includes(effect)),
    };
  };
  if (args.accion === 'consultar') return reply({ status: 'ok', ...current() });
  if (!store.canPersist) return blocked('permission_storage_unavailable', 'QAP no puede guardar permisos en este equipo, así que no concede ninguno.');
  if (args.accion === 'revocar') {
    store.revoke(scope, effects);
    return reply({ status: 'ok', ...current() });
  }
  if (args.accion !== 'pedir' || !effects) return reply({ status: 'error', code: 'invalid_arguments' }, true);
  if (server.getClientCapabilities()?.elicitation?.form === undefined) {
    return blocked('chat_form_unavailable', 'Este programa no puede mostrar el formulario de permisos en el chat. No se ha concedido nada.');
  }
  let answer;
  try {
    // Solo datos comprobados: ningún texto redactado por la IA llega al formulario.
    answer = await server.elicitInput({
      mode: 'form',
      message: `QAP pide permiso para cambiar datos.\nSistema: ${scope.origin}\nCuenta: ${scope.account ?? 'sin iniciar sesión'}\nCarpeta: ${scope.folder}\n` +
        'Marca solo lo que autorizas. Lo que dejes sin marcar no se hará.',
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
    return blocked('permission_not_answered', 'La persona no llegó a contestar. No se ha concedido nada.');
  }
  if (signal.aborted || answer.action !== 'accept') return blocked('permission_declined', 'La persona no autorizó. No se ha concedido nada.');
  const chosen = effects.filter(effect => answer.content?.[effect] === true);
  const duration = String(answer.content?.duracion);
  if (chosen.length === 0 || !Object.hasOwn(DURATIONS, duration)) {
    return blocked('permission_declined', 'La persona no marcó ningún permiso. No se ha concedido nada.');
  }
  store.grant(scope, chosen, DURATIONS[duration]);
  return reply({ status: 'ok', ...current() });
}

/** Filtra la conexión entera según su rol, antes de que el servidor vea la llamada. */
export class RoleTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: <T extends JSONRPCMessage>(message: T, extra?: MessageExtraInfo) => void;
  private readonly listing = new Set<RequestId>();
  private readonly initializing = new Set<RequestId>();
  private readonly pending = new Map<RequestId, AbortController>();

  constructor(private readonly inner: Transport, private readonly role: QapRole, private readonly store: PermissionStore, private readonly server: Server) {}

  async start(): Promise<void> {
    this.inner.onclose = () => { this.abortPending(); this.onclose?.(); };
    this.inner.onerror = error => this.onerror?.(error);
    this.inner.onmessage = (message, extra) => this.receive(message, extra);
    await this.inner.start();
  }

  async close(): Promise<void> { this.abortPending(); await this.inner.close(); }

  private abortPending(): void { for (const controller of this.pending.values()) controller.abort(); }

  private receive(message: JSONRPCMessage, extra?: MessageExtraInfo): void {
    if ('method' in message) {
      if ('id' in message) {
        if (message.method === 'initialize') this.initializing.add(message.id);
        if (message.method === 'tools/list') this.listing.add(message.id);
        if (message.method === 'tools/call') {
          const { name, arguments: args } = (message.params ?? {}) as { name?: unknown; arguments?: unknown };
          if (typeof name !== 'string' || !roleAllowsCall(this.role, name, args)) {
            this.answer(message.id, blocked('role_forbids_operation', `El rol "${this.role}" no puede hacer esta operación. Devuélvela al orquestador.`));
            return;
          }
          if (name === PERMISSIONS_TOOL) {
            const controller = new AbortController();
            this.pending.set(message.id, controller);
            void handlePermissions(this.role, this.store, this.server, args as Record<string, unknown>, controller.signal)
              .catch(() => blocked('permission_failed', 'No se pudo guardar el permiso. No se ha concedido nada.'))
              .then(result => { this.pending.delete(message.id); if (!controller.signal.aborted) this.answer(message.id, result); });
            return;
          }
        }
      } else if (message.method === 'notifications/cancelled') {
        const id = (message.params as { requestId?: RequestId } | undefined)?.requestId;
        const controller = id === undefined ? undefined : this.pending.get(id);
        if (controller) { controller.abort(); return; }
      }
    }
    this.onmessage?.(message, extra);
  }

  private answer(id: RequestId, result: CallToolResult): void {
    this.inner.send({ jsonrpc: '2.0', id, result }).catch((error: unknown) => this.onerror?.(error instanceof Error ? error : new Error('send_failed')));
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
    }
    return this.inner.send(message, options);
  }
}
