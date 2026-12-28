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
  'buro bureau circulo renapo curp rfc sat ine kyc pld negras score scoring verificacion validacion proxy forward redirect mutation mutations');

export type ReadSignal = 'clara' | 'dudosa';

/** ¿Hay algo que lo descarte? Vale para una dirección, el nombre de una operación o un dato de GraphQL. */
export const looksHarmful = (text: string): boolean => textRisk(text) !== undefined || some(text, NOT_A_READ);

/** ¿Dice esta dirección que solo lee? No basta con que no diga lo contrario. */
export function addressSignal(pathname: string): ReadSignal | undefined {
  const last = pathname.split('/').filter(Boolean).at(-1) ?? '';
  if (some(pathname, READ_VERBS) || some(last, READ_NOUNS)) return 'clara';
  return some(pathname, READ_NOUNS) || some(pathname, READ_HINTS) ? 'dudosa' : undefined;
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
export const isReadingField = (name: string): boolean => READING_FIELDS.has(key(name));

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
