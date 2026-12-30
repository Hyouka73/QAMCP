import { textRisk } from '@qap/shared';

/** «porPagina», «por_pagina» y «Por página» son lo mismo. */
export const words = (name: string): string[] => name.replace(/(\p{Ll}|\d)(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
  .normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z\d]+/).filter(Boolean);
const key = (name: string) => words(name).join('_');
const set = (list: string) => new Set(list.split(' '));
const some = (text: string, list: ReadonlySet<string>) => words(text).some(word => list.has(word));

/** Verbos que solo leen. */
const READ_VERBS = set('listar buscar search find consultar filtrar get fetch lookup browse mostrar');
/** Al final de la dirección dicen que se lee; en medio podrían ser el nombre de lo que se cambia. */
const READ_NOUNS = set('lista listado list index filter filtro query grid busqueda buscador datatable datatables paginado');
/** «POST /consultas» también es como se crea una consulta: hace falta que los campos sean de búsqueda. */
const READ_HINTS = set('consulta consultas catalogo catalogos catalog catalogs listas listados lists filtros filters busquedas searches queries');

/**
 * Nombres que el filtro de enlaces no ve como acción y que tampoco se dejan pasar: cambian algo, gastan un número,
 * reparten trabajo, entregan un acceso, o consultan fuera a alguien que cobra o lo anota.
 */
const NOT_A_READ = set('upsert insert put patch post set unset create delete next siguiente proximo rpc call calls batch bulk lote exec eval sql action actions job jobs queue cola ' +
  'claim take tomar pop consume ack acknowledge seen visto leido leida touch track tracking log logs bitacora counter contador consecutivo secuencia sequence folio folios numerador lock turno ' +
  'otp login auth oauth token tokens session sesion password webhook hook callback export exportar download descarga upload mail correo email sms whatsapp mensaje mensajes message messages push ' +
  'idempotency idempotencia idempotent merge drop truncate alter grant revoke execute rename vacuum shutdown kill ' +
  'buro bureau circulo renapo curp rfc sat ine kyc pld negras score scoring verificacion validacion proxy forward redirect mutation mutations');


/** ¿Hay algo que lo descarte? Vale para una dirección, el nombre de una operación o un dato de GraphQL. */
export const looksHarmful = (text: string): boolean => textRisk(text) !== undefined || some(text, NOT_A_READ);

const FILTERS = set('filtro filtros filter filters');
/** Solo se mandan para recorrer una lista. */
const BROWSES = set('page pagina offset desplazamiento draw search q buscar busqueda sort sort_by order_by orden_por ordenar_por');
/** También los tiene algo que se crea: un filtro que se guarda, una lista con sus fechas. */
const MAY_BROWSE = set('filtro filtros filter filters query per_page limit por_pagina limite');
const LABEL = set('nombre name titulo title etiqueta label');

/**
 * ¿Dice algo que solo lee? No basta con que nada diga lo contrario. Un verbo como «buscar» basta. «Lista», «filtro» o
 * «consulta» también son cosas que se crean: hacen falta campos de búsqueda, y más claros si lo enviado lleva nombre.
 */
export function readsOnly(pathname: string, paths: readonly (readonly string[])[]): boolean {
  if (some(pathname, READ_VERBS)) return true;
  if (!some(pathname, READ_NOUNS) && !some(pathname, READ_HINTS)) return false;
  const has = (list: ReadonlySet<string>) => paths.some(path => path.some(name => list.has(key(name))));
  if (has(BROWSES)) return true;
  if (some(pathname, FILTERS) || paths.some(path => !FILTERS.has(key(path[0] ?? '')) && path.some(name => LABEL.has(key(name))))) return false;
  return has(MAY_BROWSE) || paths.some(path => path.length > 0 && isDatePath(path));
}

/** Valor conocido de lectura para un campo que elige la operación: «listar», «getClientes», «consulta_pagos». */
export const isReadOperation = (value: string): boolean => /^[a-z][\w.-]{1,60}$/i.test(value) && !looksHarmful(value) &&
  (some(value, READ_VERBS) || some(value, READ_NOUNS) || /^(?:consulta|catalogo|read|view|ver)$/i.test(value) || words(value)[0] === 'consulta');

/** Eligen qué hace el sistema con la misma dirección. */
const OPERATION = set('accion action act method metodo op operacion operation cmd comando command');
const MAY_CHOOSE = set('opcion option funcion function func fn do tarea task evento event modo mode proceso procedimiento procedure proc sp servicio service handler ' +
  'controller controlador ctrl tipo type kind verbo verb route ruta endpoint');
export const isOperationName = (name: string): boolean => some(name, OPERATION);
export const choosesOperation = (name: string): boolean => isOperationName(name) || some(name, MAY_CHOOSE);

/** Llevan una orden escrita, no un dato. */
const EXECUTES = set('where having pipeline aggregate aggregation mapreduce raw expression expresion expr script statement sentencia formula select join');
/** Describen algo que se guarda, no algo que se busca. */
const DESCRIBES = set('descripcion description compartido compartida compartir shared publico publica public comentario comentarios comment comments nota notas notes observaciones');
export const describesRecord = (path: readonly string[]): boolean => !FILTERS.has(key(path[0])) && path.some(name => some(name, DESCRIBES));

/** Agrupan varias operaciones en una sola petición. */
const GROUPS = set('calls batch operations operaciones requests commands comandos actions acciones jobs tasks queries mutations');
export const groupsOperations = (name: string): boolean => GROUPS.has(key(name));

/** Cambian el método con el que el sistema trata la petición. */
export const changesMethod = (name: string): boolean => /^_+(?:method|metodo)$/i.test(name) || /override/i.test(name) || /^x[-_](?:http[-_])?method$/i.test(name);

const SECRET = set('password passwd pass pwd contrasena contrasenia clave claves secret secreto nip pin otp cvv cvc credential credentials credencial apikey token jwt bearer firma huella');
export const isSecretName = (name: string): boolean => some(name, SECRET) || /password|contrase|api_?key/i.test(key(name));

/** Lo que solo hace falta para escribir a alguien. */
const MESSAGE = set('mensaje message asunto subject html plantilla template sql');
export const writesMessage = (name: string): boolean => some(name, MESSAGE);

/** Nombres de búsqueda que el filtro de enlaces confunde con órdenes: «start» o «ordenar_por». */
const READING_FIELDS = set('start length draw order orden order_by orden_por ordenar ordenar_por sort sort_by sort_dir direction dir columns column search searchable orderable regex q query value filtro filtros filter filters busqueda buscar');
/** «sorter_by» y «typefilter», también mal escritos o pegados: con qué se ordena o se filtra. */
const SORTS = /^sort(?:h?er|ing|ed)(?:_(?:by|code|column|dir|direction|field|key|name|order|type))?$/;
const JOINED_FILTER = /^(?:date|name|search|state|status|text|type)filters?$/;
export const isReadingField = (name: string): boolean => READING_FIELDS.has(key(name)) || SORTS.test(key(name)) || JOINED_FILTER.test(key(name));

/** Un estado y una cosa, «confirmedContract»: puede ser un filtro o lo que se cambia. Solo lo aclara lo que lo acompaña. */
const STATES = set('confirmed approved rejected cancelled canceled active inactive');
export function isStateFilter(name: string): boolean {
  const [state, thing, ...more] = words(name);
  // «confirmedContract7» ya dice cuál.
  return !/\d/.test(name) && STATES.has(state) && thing !== undefined && !more.length && fieldProblem(thing) === undefined && !choosesOperation(thing);
}
export const isYesOrNo = (text: string): boolean => /^(?:0|1|true|false)$/.test(text);
/** Valor de un estado que se puede enseñar: sí o no, o un número corto. No dice nada de una persona. */
export const isShownState = (text: string): boolean => isYesOrNo(text) || /^-?\d{1,6}$/.test(text);
export const isNumber = (text: string): boolean => /^-?\d+(?:\.\d+)?$/.test(text);
const STATUS = set('status state estado estatus situacion fase etapa stage resultado result outcome decision resolucion resolution dictamen veredicto verdict respuesta conclusion ' +
  'aprobacion approval autorizacion authorization aceptacion acceptance rechazo rejection cancelacion cancellation confirmacion confirmation active inactive activo activa inactivo inactiva vigente ' +
  'confirmed approved rejected cancelled canceled authorized enabled disabled paid closed locked blocked verified settled processed deleted signed archived released reviewed published');
const PARTICIPLES = set('autoriza aproba liquida confirma cancela rechaza paga cerra bloquea verifica valida aplica habilita deshabilita venci firma dispersa castiga condona procesa ' +
  'revisa publica elimina borra libera entrega envia asigna finaliza termina completa suspendi reverti recibi archiva acepta registra');
/** Dicen cuál es el valor de lo que los contiene: «estado.id» o «resolucion.codigo». */
const HOLDS_VALUE = set('id ids uuid value values valor valores val codigo code cod key numero number num nombre name etiqueta label nuevo nueva new actual current');
/** «status», «filtros.estado_contrato», «autorizado», «aprobada», «decision» o «estado.id». */
export const isStatus = (names: readonly string[]): boolean => words(names.filter((name, at) => at === 0 || !HOLDS_VALUE.has(key(name))).at(-1) ?? '')
  .some(word => STATUS.has(word) || (/d[oa]s?$/.test(word) && PARTICIPLES.has(word.replace(/d[oa]s?$/, ''))));
const ORDERS = set('sort sort_by sort_dir order order_by orden orden_por ordenar ordenar_por dir direction');
const COUNTS = set('rows length count counts start draw');
/**
 * ¿Solo dice cómo se ve la lista? Página, tamaño, orden, fecha o lo que se busca. Un número en un orden o en una búsqueda
 * podría ser el registro que se cambia («order» también es «pedido»), así que ahí no vale.
 */
export function onlyBrowses(path: readonly string[], text: string): boolean {
  if (path.length !== 1) return false;
  const name = key(path[0]);
  if (isPagePath(path) || isSizePath(path) || COUNTS.has(name)) return isSmallInteger(text);
  if (isDatePath(path)) return dateForm(text) !== undefined;
  return (ORDERS.has(name) || SORTS.test(name) || SEARCH_TEXT.has(name)) && !/\d/.test(text);
}
/** El nombre de una lista al final de la dirección. */
export const endsInList = (pathname: string): boolean => /^(?:list|lista|listado)$/i.test(pathname.split('/').filter(Boolean).at(-1) ?? '');

const PAGE = set('page pagina offset desplazamiento');
const SIZE = set('per_page limit por_pagina limite');
const DATES = set('desde hasta fecha_inicio fecha_fin fecha_inicial fecha_final fecha_desde fecha_hasta start_date end_date date_from date_to from_date to_date');
const TOKENS = set('token csrf csrf_token csrfmiddlewaretoken xsrf_token authenticity_token request_verification_token');
const PAGING_GROUP = set('paginacion pagination paginado variables');
const FILTER_GROUP = set('filtro filtros filter filters variables');

const within = (path: readonly string[], groups: ReadonlySet<string>) => path.length === 1 || (path.length === 2 && groups.has(key(path[0])));
const last = (path: readonly string[]) => key(path.at(-1)!);
/** Dentro de otro grupo, «limite» podría ser el de un crédito. */
export const isPagePath = (path: readonly string[]): boolean => within(path, PAGING_GROUP) && PAGE.has(last(path));
export const isSizePath = (path: readonly string[]): boolean => within(path, PAGING_GROUP) && SIZE.has(last(path));
export const isDatePath = (path: readonly string[]): boolean => within(path, FILTER_GROUP) && DATES.has(last(path));
export const isTokenPath = (path: readonly string[]): boolean => path.length === 1 && TOKENS.has(last(path)) && (last(path) !== 'token' || path[0] === '_token');
export const isTokenHeader = (name: string): boolean => /^x-(?:csrf|xsrf)-token$/.test(name);
/** Un número entero sin ceros delante, con tope. */
export const isSmallInteger = (text: string): boolean => /^(?:0|[1-9]\d{0,5})$/.test(text);
/** Largo, mezclado y sin palabras sueltas: nada que se pueda leer como una orden. */
export const isTokenValue = (text: string): boolean => {
  const plain = text.replace(/%(?:2B|2F|3D)/gi, '+');
  return /^[\w+/=.:~-]{20,1024}$/.test(plain) && /\d/.test(plain) && /[a-z]/i.test(plain);
};

/** Forma de la fecha, si es una de verdad. `2026-02-31` no lo es. */
export function dateForm(text: string): string | undefined {
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:([T ])([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(\.\d{3})?)?(Z|[+-](?:0\d|1[0-4]):[0-5]\d)?)?$/.exec(text);
  const latin = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  const found = iso ? [iso[1], iso[2], iso[3]] : latin ? [latin[3], latin[2], latin[1]] : undefined;
  if (!found) return undefined;
  const [year, month, day] = found.map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1900 || year > 2100 || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return text.replace(/\d/g, '0').replace(/[+-]00:00$/, '+00:00');
}

export type FieldProblem = 'nombre_raro' | 'cambia_el_metodo' | 'varias_operaciones' | 'dato_secreto' | 'operacion_no_clara' | 'parece_accion';
/** Lo que dice el nombre de un campo por sí solo. */
export function fieldProblem(name: string): FieldProblem | undefined {
  // «$out» o «$where» son órdenes de la base de datos.
  if (name.includes('$')) return 'nombre_raro';
  if (changesMethod(name)) return 'cambia_el_metodo';
  if (groupsOperations(name)) return 'varias_operaciones';
  if (isSecretName(name)) return 'dato_secreto';
  if (some(name, EXECUTES)) return 'operacion_no_clara';
  if (writesMessage(name)) return 'parece_accion';
  return isReadingField(name) || isPagePath([name]) || isSizePath([name]) || isDatePath([name]) || choosesOperation(name) || !looksHarmful(name) ? undefined : 'parece_accion';
}

/** Aquí la persona escribe lo que busca, con espacios. «query» no está: también lleva órdenes. */
const SEARCH_TEXT = set('q search buscar busqueda termino term keyword palabra');
const ORDER_WORDS = set('select union where into from having');
const LETTERS = 'A-Za-z\\dÁÉÍÓÚÜÑáéíóúüñ';
const PLAIN = new RegExp(`^[_${LETTERS}]+(?:[.-][_${LETTERS}]+)*$`);
const PHRASE = new RegExp(`^[${LETTERS}]+(?:[ .,'-]{1,2}[${LETTERS}]+)*\\.?$`);
/** Un texto que al descifrarse vuelve a ser texto está escrito en clave. */
const isEncoded = (text: string): boolean => text.length >= 8 && /^[\x20-\x7e]{5,}$/.test(Buffer.from(text, 'base64').toString('latin1'));
/** Cada parte es un número o una palabra, con pocas cifras al final: letras y números mezclados pueden ser una clave. */
const PART = new RegExp(`^(?:\\d*|[${LETTERS.replace('\\d', '')}]{1,24}\\d{0,4})$`);
const isPlain = (text: string): boolean => text.length <= 60 && PLAIN.test(text) && !isEncoded(text) && text.split(/[_.-]/).every(part => PART.test(part) && !isEncoded(part));

export type TextProblem = 'parece_accion' | 'texto_no_entendido';
/** Solo pasa un texto que QAP entiende entero: palabras sueltas, un número, una fecha o lo que se busca. */
export function textProblem(text: string, path: readonly string[]): TextProblem | undefined {
  if (text === '') return undefined;
  if (looksHarmful(text) || some(text, ORDER_WORDS)) return 'parece_accion';
  if (/^-?\d{1,20}(?:\.\d{1,10})?$/.test(text) || dateForm(text) || text.split(/, ?/).every(isPlain)) return undefined;
  return path.some(name => SEARCH_TEXT.has(key(name))) && text.length <= 80 && PHRASE.test(text) && !text.split(/[ .,'-]+/).some(isEncoded) ? undefined : 'texto_no_entendido';
}
