/**
 * Decides which observed links stay unopened. A GET cannot be proven harmless from the outside, so a link
 * is opened only when neither its address nor its visible name suggests an action. Doubt means "do not open".
 * Only Spanish and English are understood. Shared by the crawler, the direct visit and the plan runner.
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
  /** Icon classes and icon file names. */
  icons: string;
  /** Value of `data-action`. Many frameworks use it on plain menus, so its presence alone is a weak sign. */
  behavior?: string;
  unclear: boolean;
}

/** Substring match kept from the first filter: it covers names written without separators. */
const LEGACY = /logout|logoff|signout|sign-out|delete|remove|revoke|reset|destroy|unsubscribe|purchase|checkout|submit|activate|deactivate|approve|reject|execute|truncate|cancel|confirm/i;

/** Spanish verbs by what they do. `infinitive:stem` adds an irregular stem ("cerrar" also gives "cierra"). */
const ES_VERBS = [
  // Delete or empty
  'eliminar borrar suprimir purgar depurar vaciar limpiar truncar formatear destruir:destruy anular descartar desechar quitar retirar expulsar',
  'excluir:excluy triturar tirar sobrescribir reemplazar sustituir:sustituy resetear',
  // Send or notify
  'enviar reenviar mandar notificar avisar alertar comunicar transmitir difundir emitir expedir:expid despachar publicar despublicar',
  'invitar responder contestar postear distribuir:distribuy repartir',
  // Money and tax documents
  'pagar cobrar abonar reembolsar devolver:devuelv comprar vender contratar facturar refacturar timbrar sellar liquidar dispersar transferir:transfier:transfir',
  'depositar debitar acreditar condonar girar domiciliar contabilizar recontabilizar conciliar provisionar traspasar surtir entregar adjudicar descontar:descuent',
  // Approve, refuse or change state
  'aceptar aprobar:aprueb autorizar rechazar denegar:denieg conceder otorgar confirmar validar firmar refrendar activar reactivar desactivar inactivar',
  'habilitar deshabilitar inhabilitar bloquear desbloquear suspender reanudar cancelar rescindir revocar:revoc revertir:reviert:revirt restaurar restablecer:restablezc',
  'renovar:renuev caducar expirar archivar desarchivar marcar desmarcar asignar reasignar desasignar vincular desvincular desligar desasociar aplicar',
  'suscribir solicitar reservar liberar finalizar terminar concluir:concluy cerrar:cierr votar tramitar',
  // Run processes
  'ejecutar correr procesar reprocesar lanzar disparar iniciar reiniciar arrancar detener:detien apagar encender:enciend sincronizar importar',
  'actualizar guardar registrar generar regenerar calcular recalcular recuperar migrar respaldar instalar desinstalar reindexar compactar programar',
  'subir mover:muev fusionar combinar ajustar conectar desconectar deshacer rehacer desplegar:despleg:desplieg',
  'forzar:fuerz encolar abortar convertir:conviert intercambiar congelar descongelar poblar:puebl verificar probar imprimir bajar escalar',
  // People, obligations and other everyday requests
  'echar despedir:despid botar barrer sacar matar extinguir disolver:disuelv perdonar castigar sancionar multar embargar retener:retien dictaminar cortar',
  'empujar pedir:pid ordenar encargar rentar alquilar donar prestar canjear reclamar llamar adjuntar inscribir matricular desafiliar desuscribir desmatricular reabrir',
  // Session and identity
  'salir suplantar impersonar',
].join(' ').split(' ');

/** Forms above that are everyday section names or common words. The infinitive always counts as an action. */
const ES_NOUNS = new Set(('abono activas activo ajuste ajustes alerta alertas archivo aviso bloqueo calculo ' +
  'cierres cobro compra compras conecta contrato debito deposito desbloqueo descuento despacho despliegue despliegues disparo ' +
  'domicilio entrega entregas envio factura facturas firma firmas genero gira giro importe importes inicio invito lanza limpio liquida mando marca marcas marco pago ' +
  'proceso programa programas publica publicas publico quito reembolso registro reinicio reparto reserva reservas respaldo retiro sala salas sale salen sales sello ' +
  'adjunta adjuntas adjunto adjuntos bajas bajo bajos bota botas bote botes canje canjes corta corte cortes corto embargo embargos encargo encargos ' +
  'despido despidos escala escalas fuerza fuerzas intercambio intercambios matricula matriculas multa multas ordenes prestamo prestamos barrio echo forces pueblo pueblos reclamo reclamos ' +
  'renta rentas saco sacos timbre timbres tiro tramite tramites traspaso valido validas venda voto').split(' '));

/** Other Spanish forms that name an action, including nouns that name the deed itself. */
const ES_FORMS = ['active', 'anulacion', 'baja', 'borrado', 'cierre', 'depuracion', 'deten', 'eliminacion', 'formateo', 'parar', 'sal', 'supresion'];

const EN_VERBS = ('abort accept activate allocate apply approve archive assign authorize ban block broadcast buy cancel capture charge clean cleanse clear close commit confirm convert deactivate debit deduct dequeue decline delete deny deploy destroy ' +
  'detach disable disburse discard disconnect dismiss dispatch distribute donate drop dump eject empty enable end enqueue erase escalate evict execute exit expel expire finish fire flush force follow ' +
  'forward freeze generate grant halt hire impersonate import install invite invoke kick kill launch leave like lock mark merge migrate move mute notify nuke obliterate ' +
  'overwrite pause pay process print prune publish pull purge push quit reboot rebuild redeem reject remove reopen reprocess reset revoke submit truncate recalculate reconcile refund regenerate reindex renew replace reply resend ' +
  'restart restore resume revert rollback rotate run save send settle ship shut shutdown sign start stop subscribe suspend swap sync synchronize terminate thaw toggle ' +
  'transfer trash trigger unarchive unblock undo unfollow unfreeze uninstall unlink unlock unmute unpublish unshare update upgrade upload verify void vote wipe withdraw').split(' ');
const EN_FORMS = ['cleanup', 'cron', 'elim', 'exec', 'mailto', 'payout', 'ping', 'recalc', 'regen', 'rm', 'sudo', 'takedown', 'teardown', 'unset'];
const EN_NOUNS = new Set(['ending', 'shipping']);
/** What English verbs are usually glued to: "closecase", "cacheclear". */
const EN_OBJECTS = '(?:account|cache|case|cart|data|db|email|file|invoice|item|job|mail|message|order|password|payment|record|server|service|session|task|token|trash|user)s?';

/** Spanish verbs that mean nothing else, so they count inside a longer word as well ("pedidoeliminar"). */
const EMBEDDED_VERBS = ('elimin borr suprim purg depur vaci trunc formate desactiv reactiv envi timbr dispers rechaz revoc reinici ejecut notific autoriz ' +
  'desbloque bloque sincroniz finaliz guard cobr factur transfer transfir destru anul aprob restablec').split(' ');

const FORM_PREFIXES = ['agregar', 'anadir', 'cambiar', 'capturar', 'cargar', 'compartir', 'copiar', 'cotizar', 'crear', 'duplicar', 'editar', 'modificar', 'renombrar'];
const FORM_WORDS = ['add', 'alta', 'change', 'clone', 'copy', 'create', 'duplicate', 'edit', 'modify', 'new', 'nueva', 'nuevo', 'rename'];

function spanishForms(entry: string): string[] {
  const [infinitive, ...irregular] = entry.split(':');
  const ar = infinitive.endsWith('ar');
  const regular = infinitive.slice(0, -2);
  const forms: string[] = [];
  for (const stem of [regular, ...irregular]) {
    // "pagar" gives "pague", "aplicar" gives "aplique", "autorizar" gives "autorice".
    const soft = ar ? stem.replace(/c$/, 'qu').replace(/g$/, 'gu').replace(/z$/, 'c') : stem;
    forms.push(...['a', 'as', 'an', 'amos', 'o', ...(ar ? ['aron', 'aba', 'ando'] : [])].map(end => stem + end),
      ...['e', 'es', 'en', 'emos', ...(ar ? [] : ['imos', 'io', 'ieron', 'iendo', 'yendo'])].map(end => soft + end));
  }
  return forms.filter(form => !ES_NOUNS.has(form));
}

function englishForms(verb: string): string[] {
  const base = verb.replace(/e$/, '');
  return [verb, `${base}ing`, `${verb}${verb.at(-1)}ing`].filter(form => !EN_NOUNS.has(form));
}

const EXACT = new Set([...ES_VERBS.flatMap(spanishForms), ...ES_FORMS, ...EN_FORMS, ...EN_VERBS.flatMap(englishForms)]);
const INFINITIVE = new RegExp(`^(?!mandarina)(?:${ES_VERBS.map(entry => entry.split(':')[0]).join('|')})[a-z]*$`);
const GLUED = new RegExp(`^(?:(?:${EN_VERBS.join('|')})${EN_OBJECTS}|${EN_OBJECTS}(?:${EN_VERBS.join('|')}))$`);
const FORM = new RegExp(`^(?:(?:${FORM_PREFIXES.join('|')})[a-z]*|${FORM_WORDS.join('|')})$`);
const EMBEDDED = new RegExp(`(?<!pr(?=elimin))(?<!(?:gr|m)(?=anul))(?:${EMBEDDED_VERBS.join('|')})(?:[ai]r|ando|[iy]endo)|` +
  'mandar(?!in)|pagar|cerrarsesi|dardebaja|shutdown|poweroff|turnoff|switchoff|cleanup|purge|sendmail|sendemail|killall|flushall|unsuscribe');
/** "clienteelimina": the same verbs closing a longer word. */
const EMBEDDED_END = /(?:(?<!pr)elimin[ae]|suprime|purga|depura|desactiva|reenvia|rechaza|revoca|restablece|reinicia|ejecuta|notifica|transfiere|destruye|aprueba|timbra)$/;
/** Several words that only act together. */
const PHRASE = /(?:^| )(?:(?:log|power|shut|switch|turn) (?:down|off|on|out)|sign ?in as|(?:leer|read) (?:todo|todos|all)|hacer (?:el )?corte|abrir (?:caja|turno|periodo|mes|ejercicio))(?: |$)/;
const CLITIC = /(?:me|se|(?<!n)te)?(?:lo|la|los|las)?$/;
const EN_SUFFIX = /(?:all|it|me|now)$/;

const MAX_NAME = 500;
const DESTRUCTIVE_ICON = new RegExp('trash|delete|remove|erase|times|xmark|power-?off|sign-?out|log-?out|borrar|eliminar|basura|' +
  '(?:^|[\\s-])(?:bin|ban)(?:$|[\\s-])|(?:^|\\s)(?:[a-z]{2,8}-)?x(?:-(?:lg|circle|square|octagon)[\\w-]*)?(?=\\s|$)', 'i');
const DESTRUCTIVE_EMOJI = /[\u{1F5D1}\u{1F6AE}\u{1F9F9}\u{274C}\u{274E}\u{2716}\u{2715}\u{23CF}]/u;
/** Words that say nothing about where a link leads. */
const GENERIC = new Set(('ver abrir aqui mas detalle detalles opcion opciones continuar siguiente anterior volver click clic link enlace ficha item elemento accion acciones ' +
  'registro fila todo todos los las del para por con una uno view open here more detail details next back continue show page pagina row index all the and for').split(' '));

/** Invisible characters can split a word that people still read whole. */
const visible = (text: string) => text.replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, '');

function words(text: string): string[] {
  return visible(text).normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .toLowerCase().split(/[^a-z]+/).filter(Boolean);
}

function isAction(word: string): boolean {
  if (EXACT.has(word) || INFINITIVE.test(word) || GLUED.test(word) || EMBEDDED_END.test(word)) return true;
  const plain = word.replace(CLITIC, '');
  return (plain !== word && plain.length > 2 && EXACT.has(plain) && !ES_NOUNS.has(word)) || EXACT.has(word.replace(EN_SUFFIX, ''));
}

export function textRisk(text: string): LinkRisk | undefined {
  const found = words(text);
  const joined = found.join('');
  if (LEGACY.test(visible(text).normalize('NFKC')) || LEGACY.test(joined) || EMBEDDED.test(joined) || PHRASE.test(found.join(' ')) ||
    found.some(isAction)) return 'ACTION_LINK_NOT_VISITED';
  return found.some(word => FORM.test(word)) ? 'FORM_LINK_NOT_VISITED' : undefined;
}

/** Same-origin script and style files keep the first filter only: pages need them to render. */
export function assetNameAllowed(pathname: string): boolean {
  return !LEGACY.test(pathname.normalize('NFKC'));
}

function decoded(pathname: string): string {
  let path = pathname;
  try { for (let i = 0; i < 4 && path.includes('%'); i++) path = decodeURIComponent(path); } catch { /* Keep the last readable form. */ }
  return path;
}

/** One key for every spelling of an address: case, encoding, repeated and final slashes do not make it another page. */
export function addressKey(pathname: string): string {
  return visible(decoded(pathname)).normalize('NFKC').replace(/\/{2,}/g, '/').replace(/(?<=.)\/+$/, '').toLowerCase();
}

/** The address itself names an action. Used where only the URL is known. */
export function isActionAddress(url: string): boolean {
  try {
    const { pathname, search, hash } = new URL(url, 'http://relative.invalid');
    return [pathname, search, hash].some(part => textRisk(decoded(part)) === 'ACTION_LINK_NOT_VISITED');
  }
  catch { return false; }
}

/** Letters the filter cannot read, alone or mixed into a Latin word to disguise it. */
function unreadable(text: string): boolean {
  const readable = visible(text).normalize('NFKC');
  return !/[\p{Script=Latin}\p{N}]/u.test(readable) || /\p{Script=Latin}[\p{Script=Cyrillic}\p{Script=Greek}]|[\p{Script=Cyrillic}\p{Script=Greek}]\p{Script=Latin}/u.test(readable);
}

/** `names` holds the visible text, title, aria-label and image alternatives of one link. */
export function linkRisk(pathname: string, { names, icons, behavior, unclear }: ObservedLinkName): LinkRisk | undefined {
  const text = names.join(' ');
  if (text.length > MAX_NAME) return 'UNCLEAR_LINK_NOT_VISITED';
  const risk = [textRisk(pathname), ...names.map(textRisk)];
  if (risk.includes('ACTION_LINK_NOT_VISITED')) return 'ACTION_LINK_NOT_VISITED';

  // Icons and data-action are hints. They do not outweigh a name and an address that both say where the link leads.
  const meaningful = (value: string) => words(value).filter(word => word.length > 2 && !GENERIC.has(word));
  const name = meaningful(text);
  const address = meaningful(pathname);
  const destination = name.length > 0 && address.length > 0;
  const agrees = name.some(word => word.length > 3 && address.some(other => other.slice(0, 4) === word.slice(0, 4)));
  const destructive = DESTRUCTIVE_ICON.test(icons) || names.some(value => DESTRUCTIVE_EMOJI.test(value)) || DESTRUCTIVE_ICON.test(behavior ?? '');
  if (destructive ? !agrees : !destination && [icons, behavior ?? ''].some(value => textRisk(value) === 'ACTION_LINK_NOT_VISITED')) {
    return 'ACTION_LINK_NOT_VISITED';
  }
  if (unclear || unreadable(text) || (behavior !== undefined && !destination)) return 'UNCLEAR_LINK_NOT_VISITED';
  return risk.includes('FORM_LINK_NOT_VISITED') ? 'FORM_LINK_NOT_VISITED' : undefined;
}
