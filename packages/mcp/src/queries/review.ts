import { createHmac, timingSafeEqual } from 'node:crypto';

import { addressRisk, isActionAddress } from '@qap/shared';

import { movesMoney } from '../effects/read-guard.js';

import { readGraphql, type GraphqlProblem, type GraphqlRead } from './graphql.js';
import { changesMethod, choosesOperation, dateForm, describesRecord, endsInList, fieldProblem, isDatePath, isOperationName, isPagePath, isReadingField, isReadOperation, isNumber, isShownState, isSizePath, isSmallInteger, isStateFilter, isStatus, isTokenHeader,
  isTokenPath, isTokenValue, isYesOrNo, looksHarmful, onlyBrowses, readsOnly, textProblem } from './names.js';
import { boundaryOf, readForm, readJson, readParts, rejectRepeated, UnreadableBody, type Leaf } from './strict-body.js';

/** Un envío que la propia página intentó hacer mientras QAP exploraba. */
export interface PageWrite {
  readonly method: string;
  readonly url: string;
  /** Para qué lo pidió el navegador. */
  readonly resource: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | null;
}
/** Para quién vale: el mismo envío con otra cuenta o en otro proyecto es otro. */
export interface QueryScope { readonly project: string; readonly origin: string; readonly account: string }

export type QueryProblem = UnreadableBody['code'] | GraphqlProblem | 'metodo' | 'no_es_de_la_pagina' | 'otro_dominio' | 'cambia_el_metodo' | 'direccion_no_clara' | 'parece_accion' |
  'sin_senal_de_lectura' | 'operacion_no_clara' | 'dato_secreto' | 'texto_no_entendido' | 'cabecera_no_clara' | 'mueve_dinero' | 'valor_no_valido';

/** Lo que se enseña a la persona y lo que hace falta para reconocer el mismo envío. */
export interface QueryOffer {
  readonly address: string;
  /** Nombres de campo, sin valores. */
  readonly fields: readonly string[];
  /** Únicos valores que se enseñan: el que elige la operación y el sí o no, o el número, de un estado. */
  readonly operations: readonly { readonly field: string; readonly value: string }[];
  /** Datos principales que pide una consulta GraphQL. */
  readonly graphql: readonly string[];
  readonly dates: readonly string[];
  /** Tamaño de página de cada campo: después no puede ser mayor. */
  readonly sizes: Readonly<Record<string, number>>;
  readonly fingerprint: string;
}
export type QueryReview = { readonly offer: QueryOffer } | { readonly problem: QueryProblem };

const MAX_BYTES = 65_536;
const SEGMENT = /^(?:[a-z][a-z_-]{0,40}(?:\.(?:php|json|aspx|jsp|do))?|v\d{1,2})$/i;
/** Un texto largo y seguido puede llevar cualquier cosa dentro. */
const OPAQUE = /^[\w+/=.:-]{80,}$/;
/** Las que pone el navegador, y las que QAP reenvía tal cual. */
const USUAL_HEADER = /^(?:accept|accept-(?:language|encoding)|authorization|cache-control|pragma|connection|content-(?:type|length|encoding)|cookie|dnt|host|origin|priority|referer|user-agent|upgrade-insecure-requests|sec-[a-z-]+)$/;
const no = (problem: QueryProblem): never => { throw new Refused(problem); };
class Refused extends Error { constructor(readonly problem: QueryProblem) { super(problem); } }

/** Un campo de texto puede llevar otra petición escrita dentro: también se lee. */
function unfold(leaves: readonly Leaf[], depth = 0): Leaf[] {
  return leaves.flatMap(leaf => {
    if (leaf.kind !== 'texto' || !/^\s*[[{]/.test(leaf.text)) return [leaf];
    if (depth === 2) return no('contenido_ilegible');
    return [leaf, ...unfold(readJson(leaf.text).map(item => ({ ...item, path: [...leaf.path, '(texto)', ...item.path] })), depth + 1)];
  });
}

function reviewed(write: PageWrite, scope: QueryScope, key: Uint8Array, isSecret: (text: string) => boolean): QueryOffer {
  if (write.method !== 'POST') no('metodo');
  if (write.resource !== 'fetch' && write.resource !== 'xhr') no('no_es_de_la_pagina');
  const url = new URL(write.url);
  if (url.origin !== scope.origin || url.username || url.password) no('otro_dominio');

  const headers = Object.entries(write.headers).map(([name, value]) => [name.toLowerCase(), value] as const);
  if (new Set(headers.map(([name]) => name)).size !== headers.length) no('campos_repetidos');
  if (headers.some(([name]) => changesMethod(name) || /^x-.*(?:method|action|forward|original|rewrite|host|real-ip)/.test(name))) no('cambia_el_metodo');
  if (headers.some(([name]) => name === 'content-encoding')) no('contenido_ilegible');
  const operations: { field: string; value: string }[] = [];
  const own: string[] = [];
  for (const [name, value] of headers) {
    if (USUAL_HEADER.test(name)) { if (name === 'accept' && (looksHarmful(value) || !/^[\w*/+.,;= -]*$/.test(value))) no('cabecera_no_clara'); continue; }
    // QAP no la reenviaría, y la petición dejaría de ser la que la persona aceptó.
    if (!/^x-[a-z\d-]{1,60}$/.test(name) || own.length > 20) no('cabecera_no_clara');
    if (isTokenHeader(name)) { if (!isTokenValue(value)) no('valor_no_valido'); continue; }
    if (name === 'x-requested-with' && value === 'XMLHttpRequest') continue;
    const problem = fieldProblem(name);
    if (problem) no(problem);
    if (isSecret(value)) no('dato_secreto');
    // La misma regla que para un campo: si elige la operación, su valor se conoce y se enseña.
    if (choosesOperation(name)) { if (!isReadOperation(value)) no('operacion_no_clara'); operations.push({ field: name, value }); }
    else {
      const unclear = textProblem(value, []);
      if (unclear) no(unclear);
      if (isStatus([name]) && value !== '') operations.push({ field: name, value });
    }
    own.push(name);
  }

  const segments = url.pathname.split('/').filter(Boolean);
  // Con códigos, una parte que no sea una palabra o barras de más, la dirección podría ser otra para el sistema.
  if (!segments.length || segments.length > 9 || url.pathname.replace(/\/$/, '') !== '/' + segments.join('/') || !segments.every(part => SEGMENT.test(part))) no('direccion_no_clara');
  if (addressRisk(url.pathname) || isActionAddress(url.origin + url.pathname) || looksHarmful(url.pathname)) no('parece_accion');

  // Sin contenido a la vista no se sabe si no lo hay o si el navegador no lo enseña.
  const body = write.body || no('contenido_ilegible');
  if (Buffer.byteLength(body) > MAX_BYTES) no('demasiado_grande');
  if (body.includes('\uFFFD')) no('contenido_ilegible');
  const type = headers.find(([name]) => name === 'content-type')?.[1] ?? '';
  const boundary = boundaryOf(type);
  const format = boundary !== undefined ? 'partes' : /^application\/json(?:\s*;\s*charset="?utf-8"?)?$/i.test(type) ? 'json'
    : /^application\/x-www-form-urlencoded(?:\s*;\s*charset="?utf-8"?)?$/i.test(type) ? 'formulario' : no('contenido_ilegible');
  // El separador cambia en cada envío: no cuenta para reconocerlo.
  const sent = boundary !== undefined ? readParts(body, boundary) : format === 'json' ? readJson(body) : readForm(body);
  const leaves = [...readForm(url.search.slice(1)), ...sent];
  // El mismo campo en la dirección y en el contenido: no se sabe cuál lee el sistema.
  rejectRepeated(leaves);

  let graphql: readonly string[] = [];
  let inGraphql: GraphqlRead['values'] = [];
  /** «estado: $e»: el valor llega en «variables.e», que por su nombre no dice que sea un estado. */
  const stateOf = new Map<string, string>();
  const source = sent.find(({ path }) => path.length === 1 && path[0].toLowerCase() === 'query');
  const isGraphql = /^(?:graphql|gql)$/i.test(segments.at(-1)!) || (source !== undefined && /[{}]/.test(source.text)) || sent.some(({ path }) => /^(?:operationname|variables|extensions)$/i.test(path[0]));
  let checked = unfold(leaves.filter(leaf => !(isGraphql && leaf === source)));
  if (isGraphql) {
    // Con solo un identificador o con datos de más, no se ve qué hará.
    if (format !== 'json' || source?.kind !== 'texto' || source.path[0] !== 'query' || sent.some(({ path }) => !['query', 'variables', 'operationName'].includes(path[0]))) return no('graphql_ilegible');
    const name = sent.find(({ path }) => path[0] === 'operationName');
    if (name && (name.path.length > 1 || !['texto', 'nulo'].includes(name.kind))) no('graphql_ilegible');
    const read = readGraphql(source.text, name?.kind === 'texto' ? name.text : undefined);
    if ('problem' in read) return no(read.problem);
    if (isSecret(source.text)) no('dato_secreto');
    ({ fields: graphql, values: inGraphql } = read);
    operations.push(...read.operations, ...read.states.filter(({ value, variable }) => !variable && value !== '').map(({ field, value }) => ({ field, value })));
    for (const { field, value } of read.states.filter(({ variable }) => variable)) stateOf.set(value, field);
    checked = checked.filter(leaf => leaf !== name);
  }

  const sizes: Record<string, number> = {};
  const dates: string[] = [];
  const free = new Map<Leaf, string>();
  let chosen = false;
  const paged = !isGraphql && endsInList(url.pathname) && checked.some(({ path, text }) => isPagePath(path) && isSmallInteger(text));
  const isState = ({ path, kind }: Leaf) => path.length === 1 && isStateFilter(path[0]) && kind !== 'grupo vacío' && kind !== 'lista vacía';
  /** Con GraphQL el registro puede ir escrito en la propia consulta. Nada más, ni en la dirección ni en una cabecera, señala un registro. Vacío también puede: «ids[7]=» lo dice en el nombre. */
  const alone = (state: Leaf) => !isGraphql && !own.length && checked.every(leaf => leaf === state || isTokenPath(leaf.path) ||
    (!leaf.path.some(part => /\d/.test(part)) && (leaf.text === '' || onlyBrowses(leaf.path, leaf.text))));
  for (const leaf of checked) {
    const { path, kind, text } = leaf;
    const names = path.filter(part => !/^\d+$/.test(part) && part !== '(texto)');
    const field = names.join('.');
    if (isTokenPath(path)) {
      if (kind !== 'texto' || !isTokenValue(text)) no('valor_no_valido');
      free.set(leaf, '(testigo)');
      continue;
    }
    if (isSecret(text)) no('dato_secreto');
    // «confirmedContract» en una lista por páginas, vacío, es un filtro. Con sí o no podría confirmar el contrato que diga otro campo.
    if (paged && isState(leaf) && (text === '' || (isYesOrNo(text) && alone(leaf)))) {
      if (text !== '') operations.push({ field, value: text });
      continue;
    }
    const wrong = names.map(fieldProblem).find(problem => problem !== undefined);
    if (wrong) no(wrong);
    if (describesRecord(names)) no('parece_accion');
    // «tipo» también elige cuando es un grupo: «accion[nombre]=borrar».
    const selector = names.find(choosesOperation);
    if (selector) {
      if (kind !== 'texto' || !isReadOperation(text)) no('operacion_no_clara');
      operations.push({ field, value: text });
      chosen ||= isOperationName(selector);
      continue;
    }
    const asked = isGraphql && names[0] === 'variables' ? stateOf.get(names[1]) : undefined;
    // «id=7» con «autorizado=1» puede ser una búsqueda o el cambio de ese registro: la persona tiene que ver el valor.
    // Con «true» o «false», cualquier campo puede ser un estado.
    if (text !== '' && kind !== 'nulo' && (asked !== undefined || isStatus(names) ? !dateForm(text) : /^(?:true|false)$/.test(text) && !isReadingField(names.at(-1) ?? '')) && !alone(leaf)) {
      operations.push({ field: asked ?? field, value: text });
      if (isNumber(text) || isYesOrNo(text)) { if (!isShownState(text)) no('valor_no_valido'); continue; }
    }
    if (isPagePath(path) || isSizePath(path)) {
      if (!['número', 'texto'].includes(kind) || !isSmallInteger(text)) no('valor_no_valido');
      if (isSizePath(path)) sizes[path.join('.')] = Number(text);
      free.set(leaf, isSizePath(path) ? '(tamaño)' : '(página)');
      continue;
    }
    if (isDatePath(path)) {
      const form = kind === 'texto' ? dateForm(text) : undefined;
      if (form) { dates.push(field); free.set(leaf, `(fecha ${form})`); continue; }
      if (text !== '' && kind !== 'nulo') no('valor_no_valido');
    }
    if (kind === 'texto' && !/^\s*[[{]/.test(text)) {
      if (OPAQUE.test(text)) no('contenido_ilegible');
      const unclear = textProblem(text, names);
      if (unclear) no(unclear);
    }
  }
  if (movesMoney([...inGraphql, ...checked.filter(leaf => leaf.text !== '' && leaf.kind !== 'nulo' && !free.has(leaf)).map(({ path, text }) => [path.join(' '), text] as const)])) no('mueve_dinero');

  if (!isGraphql && !chosen && !readsOnly(url.pathname, checked.map(({ path }) => path.filter(part => !/^\d+$/.test(part) && part !== '(texto)')))) no('sin_senal_de_lectura');

  // Una sola huella de todo. Lo que puede variar entra por su forma, nunca por su valor.
  const text = (leaf: Leaf) => [leaf.path, leaf.kind, free.get(leaf) ?? `=${leaf.text}`] as const;
  const order = (a: unknown, b: unknown) => { const [x, y] = [JSON.stringify(a), JSON.stringify(b)]; return x < y ? -1 : x > y ? 1 : 0; };
  const inAddress = leaves.length - sent.length;
  const whole = JSON.stringify(['consulta-1', scope.project, scope.origin, scope.account, write.method, url.pathname, format,
    headers.filter(([name]) => name.startsWith('x-')).map(([name, value]) => [name, isTokenHeader(name) ? '(testigo)' : `=${value}`]).sort(order),
    leaves.slice(0, inAddress).map(text).sort(order), leaves.slice(inAddress).map(text).sort(order)]);
  // También los nombres que van dentro de un texto: la persona tiene que ver todo lo que hay.
  const shown = [...new Set([...own, ...(isGraphql ? ['query'] : []), ...checked.filter(leaf => !isTokenPath(leaf.path)).map(({ path }) => path.filter(part => !/^\d+$/.test(part) && part !== '(texto)').join('.'))])];
  return { address: url.pathname, fields: shown, operations, graphql, dates: [...new Set(dates)], sizes, fingerprint: createHmac('sha256', key).update(whole).digest('hex') };
}

/**
 * Decide si un envío se puede ofrecer a la persona como consulta. Ante la duda, no. Que se ofrezca no prueba que sea
 * inofensivo: solo que nada lo desmiente y que algo dice que lee.
 */
export function reviewQuery(write: PageWrite, scope: QueryScope, key: Uint8Array, isSecret: (text: string) => boolean = () => false): QueryReview {
  if (key.length < 32) throw new Error('query_key_too_short');
  try { return { offer: reviewed(write, scope, key, isSecret) }; } catch (error) {
    if (error instanceof Refused) return { problem: error.problem };
    if (error instanceof UnreadableBody) return { problem: error.code };
    return { problem: 'contenido_ilegible' };
  }
}

/** ¿Es el envío que la persona aceptó? Se revisa entero otra vez: una regla más estricta también vale para lo ya aceptado. */
export function sameQuery(accepted: Pick<QueryOffer, 'fingerprint' | 'sizes'>, review: QueryReview): boolean {
  if (!('offer' in review)) return false;
  const [a, b] = [Buffer.from(accepted.fingerprint, 'hex'), Buffer.from(review.offer.fingerprint, 'hex')];
  return a.length === 32 && b.length === 32 && timingSafeEqual(a, b) &&
    Object.entries(review.offer.sizes).every(([field, size]) => Object.hasOwn(accepted.sizes, field) && size <= accepted.sizes[field]);
}
