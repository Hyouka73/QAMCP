/**
 * Decides which observed links stay unopened. A GET cannot be proven harmless from the outside, so a link
 * is opened only when neither its address nor its visible name suggests an action. Doubt means "do not open".
 */
export type LinkRisk =
  /** Suggests a change, a message, a payment or the end of the session. Never opened. */
  | 'ACTION_LINK_NOT_VISITED'
  /** Usually opens a form, but some applications create a record on GET. Opened only as an explicit target. */
  | 'FORM_LINK_NOT_VISITED'
  /** No readable name, or markup that changes what the link does. */
  | 'UNCLEAR_LINK_NOT_VISITED';

export interface ObservedLinkName {
  names: string[];
  icons: string;
  unclear: boolean;
}

/** Substring match kept from the first filter: it covers names written without separators. */
const LEGACY = /logout|logoff|signout|sign-out|delete|remove|revoke|reset|destroy|unsubscribe|purchase|checkout|submit|activate|deactivate|approve|reject|execute|truncate|cancel|confirm/i;

/** Spanish infinitives. Matched as a prefix, so "borrarTodo", "borrartodo" and "borrarlo" are covered. */
const ES_INFINITIVES = ['abonar', 'aceptar', 'activar', 'actualizar', 'anular', 'aplicar', 'aprobar', 'archivar', 'asignar', 'autorizar',
  'bloquear', 'borrar', 'cancelar', 'cerrar', 'cobrar', 'comprar', 'conceder', 'confirmar', 'contratar', 'denegar', 'desactivar',
  'desbloquear', 'descartar', 'desconectar', 'deshabilitar', 'deshacer', 'despublicar', 'destruir', 'detener', 'devolver', 'ejecutar', 'eliminar',
  'emitir', 'enviar', 'expulsar', 'facturar', 'finalizar', 'firmar', 'generar', 'guardar', 'habilitar', 'importar', 'iniciar', 'invitar',
  'lanzar', 'limpiar', 'liquidar', 'marcar', 'mover', 'notificar', 'pagar', 'procesar', 'publicar', 'quitar', 'reactivar', 'reanudar', 'rechazar', 'reembolsar',
  'reenviar', 'registrar', 'reiniciar', 'renovar', 'reservar', 'restablecer', 'restaurar', 'revertir', 'revocar', 'salir', 'sincronizar', 'solicitar',
  'subir', 'suplantar', 'suscribir', 'suspender', 'terminar', 'transferir', 'vaciar', 'validar'];

/** Other Spanish forms that name an action. Forms that are common section names (compra, reserva, factura) are left out. */
const ES_FORMS = ['acepta', 'activa', 'active', 'anula', 'anulacion', 'aprueba', 'apruebe', 'archiva', 'autoriza', 'baja', 'bloquea', 'borra', 'borre',
  'borrado', 'cancela', 'cierra', 'cierre', 'confirma', 'desactiva', 'desconecta', 'ejecuta', 'elimina', 'elimine', 'eliminacion', 'envia', 'envie', 'finaliza',
  'genera', 'guarda', 'guarde', 'paga', 'pague', 'procesa', 'quita', 'rechaza', 'reenvia', 'reinicia', 'restablece', 'restaura', 'sal', 'vacia', 'vacie'];

const EN_WORDS = ['accept', 'apply', 'archive', 'assign', 'authorize', 'ban', 'block', 'buy', 'charge', 'clear', 'close', 'decline', 'deny',
  'deploy', 'disable', 'disconnect', 'discard', 'drop', 'enable', 'end', 'erase', 'exit', 'finish', 'follow', 'generate', 'grant', 'impersonate', 'import',
  'invite', 'kill', 'launch', 'leave', 'like', 'lock', 'mark', 'merge', 'move', 'pay', 'process', 'publish', 'purge', 'quit', 'refund', 'regenerate',
  'renew', 'resend', 'restart', 'restore', 'resume', 'revert', 'run', 'save', 'send', 'sign', 'start', 'stop', 'subscribe', 'suspend', 'sync', 'terminate',
  'toggle', 'transfer', 'trash', 'trigger', 'unarchive', 'unblock', 'undo', 'unfollow', 'unlink', 'unlock', 'unpublish', 'update', 'upgrade', 'upload',
  'void', 'vote', 'wipe', 'withdraw'];

const FORM_PREFIXES = ['agregar', 'anadir', 'crear', 'duplicar', 'editar', 'modificar'];
const FORM_WORDS = ['add', 'alta', 'clone', 'copy', 'create', 'duplicate', 'edit', 'new', 'nueva', 'nuevo'];

const ACTION = new RegExp(`^(?:(?:${ES_INFINITIVES.join('|')})[a-z]*|(?:${ES_FORMS.join('|')})(?:lo|la|los|las|me|se|te)?|(?:${EN_WORDS.join('|')})(?:all|it|me|now)?)$`);
const FORM = new RegExp(`^(?:(?:${FORM_PREFIXES.join('|')})[a-z]*|${FORM_WORDS.join('|')})$`);
const MAX_NAME = 500;

function words(text: string): string[] {
  return text.normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .toLowerCase().split(/[^a-z]+/).filter(Boolean);
}

export function textRisk(text: string): LinkRisk | undefined {
  const found = words(text);
  if (LEGACY.test(text.normalize('NFKC')) || LEGACY.test(found.join('')) || /(?:^| )log (?:out|off)(?: |$)/.test(found.join(' ')) ||
    found.some(word => ACTION.test(word))) return 'ACTION_LINK_NOT_VISITED';
  return found.some(word => FORM.test(word)) ? 'FORM_LINK_NOT_VISITED' : undefined;
}

/** Same-origin script and style files keep the first filter only: pages need them to render. */
export function assetNameAllowed(pathname: string): boolean {
  return !LEGACY.test(pathname.normalize('NFKC'));
}

/** `names` holds the visible text, title, aria-label and image alternatives of one link; `icons`, its icon classes. */
export function linkRisk(pathname: string, { names, icons, unclear }: ObservedLinkName): LinkRisk | undefined {
  const text = names.join(' ');
  if (text.length > MAX_NAME) return 'UNCLEAR_LINK_NOT_VISITED';
  const risk = [textRisk(pathname), textRisk(icons), ...names.map(textRisk)];
  if (risk.includes('ACTION_LINK_NOT_VISITED')) return 'ACTION_LINK_NOT_VISITED';
  if (unclear || !/[\p{L}\p{N}]/u.test(text)) return 'UNCLEAR_LINK_NOT_VISITED';
  return risk.includes('FORM_LINK_NOT_VISITED') ? 'FORM_LINK_NOT_VISITED' : undefined;
}
