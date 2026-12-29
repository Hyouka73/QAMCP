import { addressRisk, isActionAddress } from '@qap/shared';

import type { ReconBudget, ReconLimits } from '../reconnaissance/types.js';

export type BlockedRequestReason = 'puede_cambiar_datos' | 'otro_dominio' | 'parece_accion' | 'conexion_permanente' | 'redireccion'
  | 'sin_permiso' | 'limite' | 'sin_respuesta';

/** A request of the page that got no data. The address has no parameters and no part that may identify a record or a person. */
export interface BlockedPageRequest { method: string; address: string; reason: BlockedRequestReason; count: number;
  /** The section that asked for it. */
  page?: string;
  /** Names and types of what a write carried, without values. */
  shape?: string }

const MAX_BLOCKED = 120;
const MAX_SHAPE_BYTES = 65_536;
const MAX_FIELDS = 40;
const VISIT_ASSETS = 1500;
const VISIT_ASSET_BYTES = 128 * 1_048_576;
const DATA = new Set(['fetch', 'xhr']);

/** Limits apart from those of the documents: a modern page loads megabytes of code before it shows anything. Bodies stay in memory. */
export const requestLimits = (base: ReconLimits, kind: 'asset' | 'data'): ReconLimits => {
  const bytes = kind === 'asset' ? 32 * 1_048_576 : 8 * 1_048_576;
  return { ...base, max_requests: kind === 'asset' ? 300 : 200, max_received_bytes: bytes, max_decoded_bytes: bytes, max_retained_bytes: bytes };
};

/** Every section gets the limits of one page, so a heavy one does not leave the next without its code. The whole visit has its own limit. */
export function sectionAssetLimits(base: ReconLimits, previous: readonly ReconBudget[]): ReconLimits {
  const section = requestLimits(base, 'asset');
  const spent = (field: 'requests' | 'received_bytes' | 'decoded_bytes' | 'retained_bytes') => previous.reduce((sum, item) => sum + item[field], 0);
  const left = (limit: number, whole: number, used: number) => Math.max(0, Math.min(limit, whole - used));
  return { ...section, max_requests: left(section.max_requests, VISIT_ASSETS, spent('requests')),
    max_received_bytes: left(section.max_received_bytes, VISIT_ASSET_BYTES, spent('received_bytes')),
    max_decoded_bytes: left(section.max_decoded_bytes, VISIT_ASSET_BYTES, spent('decoded_bytes')),
    max_retained_bytes: left(section.max_retained_bytes, VISIT_ASSET_BYTES, spent('retained_bytes')) };
}

export const emptyBudget = (): ReconBudget => ({ requests: 0, received_bytes: 0, decoded_bytes: 0, retained_bytes: 0, elapsed_ms: 0, concurrency: 1, retries: 0 });

/** Only reads that the page itself makes to its own system, and whose address does not suggest an action. */
export function pageRequestRefusal(request: { method: string; url: string; resource: string }, origin: string): BlockedRequestReason | undefined {
  if (!['GET', 'HEAD'].includes(request.method)) return 'puede_cambiar_datos';
  let url: URL;
  try { url = new URL(request.url); } catch { return 'otro_dominio'; }
  if (url.origin !== origin) return 'otro_dominio';
  if (!DATA.has(request.resource)) return request.resource === 'eventsource' ? 'conexion_permanente' : 'puede_cambiar_datos';
  let query = url.search;
  try { for (let i = 0; i < 4 && query.includes('%'); i++) query = decodeURIComponent(query); } catch { return 'parece_accion'; }
  // Some servers take the real method, or a GraphQL change, from the parameters of a GET.
  if (addressRisk(url.pathname) || isActionAddress(url.href) || /[?&][^=&]*method[^=&]*=|\bmutation\b/i.test(query)) return 'parece_accion';
  return undefined;
}

/** What the page needs to read its own data. Nothing that lets a server treat the read as another method or address. */
export function readHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => ['accept', 'accept-language', 'authorization'].includes(name) ||
    (/^x-[a-z\d-]{1,60}$/.test(name) && !/method|override|forward|original|rewrite|real-ip|action|host/.test(name))).slice(0, 30));
}

/** Without parameters, and with every part that is not a plain word replaced. */
export function publicAddress(value: string, origin: string, redact: (text: string) => string): string {
  try {
    const url = new URL(value);
    const path = url.pathname.split('/').slice(0, 9).map(part => part === '' || /^(?:[a-z][a-z_-]{0,40}|v\d{1,2})$/i.test(part) ? part : '{…}').join('/');
    return redact((url.origin === origin ? '' : url.host) + path).slice(0, 200);
  } catch { return '{…}'; }
}

/** Names that say nothing about a person and that a page may write without a script file. */
const COMMON_FIELDS = new Set(('_method _token action columns csrf_token data dir draw fields filter filters from id ids items length limit name offset order page pageSize page_size ' +
  'params per_page q query search size sort start status to type value values variables operationName').split(' '));

/**
 * Words written in the script files of the system. A field keeps its name only if it is one of them or a common one:
 * a page may use a value as a name, and nothing in the name itself tells the difference.
 */
export class FieldNames {
  private readonly words = new Set<string>();
  learn(source: string): void { for (const [word] of source.matchAll(/[\w$]+(?:-[\w$]+)*/g)) for (const item of [word, ...word.split('-')]) if (item.length <= 41) this.words.add(item); }
  show(name: string): string { return COMMON_FIELDS.has(name) || (/^[a-z_$][\w$-]{0,40}$/i.test(name) && !/\d{3}/.test(name) && this.words.has(name)) ? name : '{…}'; }
}

function shapeOf(value: unknown, names: FieldNames, depth = 0): string {
  if (value === null) return 'nulo';
  if (Array.isArray(value)) return value.length ? `[${depth < 4 ? shapeOf(value[0], names, depth + 1) : '…'}]` : '[]';
  if (typeof value !== 'object') return typeof value === 'number' ? 'número' : typeof value === 'boolean' ? 'sí/no' : 'texto';
  if (depth >= 4) return '{…}';
  const fields = Object.entries(value);
  return `{ ${fields.slice(0, MAX_FIELDS).map(([name, item]) => `${names.show(name)}: ${shapeOf(item, names, depth + 1)}`).join(', ')}${fields.length > MAX_FIELDS ? ', …' : ''} }`;
}

/** One field of a form sent in parts. A file carries neither its name nor its content. */
export type FormPart = { readonly name: string; readonly value: string } | { readonly name: string; readonly file: true };

/** A `multipart/form-data` body as a browser writes it. Anything else gives `undefined`: a server could read it in another way. */
export function readFormParts(body: string, contentType: string): FormPart[] | undefined {
  const boundary = /^multipart\/form-data\s*;\s*boundary=(?:"([\w'()+,./:=? -]{1,70})"|([\w'()+,./:=?-]{1,70}))\s*$/i.exec(contentType);
  if (!boundary) return undefined;
  const pieces = ('\r\n' + body).split('\r\n--' + (boundary[1] ?? boundary[2]));
  if (pieces.length < 2 || pieces[0] !== '' || !/^--(?:\r\n)?$/.test(pieces.pop() ?? '')) return undefined;
  const parts: FormPart[] = [];
  for (const piece of pieces.slice(1)) {
    const end = piece.indexOf('\r\n\r\n');
    if (end < 0) return undefined;
    const head = /^\r\nContent-Disposition: form-data; name="([^"\r\n]*)"(; filename="[^"\r\n]*")?(\r\nContent-Type: [^\r\n]*)?$/i.exec(piece.slice(0, end));
    // A type in a part without a file could change how the server reads the text.
    if (!head || (head[3] && !head[2])) return undefined;
    // The browser writes a quote and a line break of a name in this way.
    const name = head[1].replace(/%(22|0D|0A)/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
    parts.push(head[2] ? { name, file: true } : { name, value: piece.slice(end + 4) });
  }
  return parts;
}

/** The names and types that a person needs to recognize a request. A value never gets here, not even shortened. */
export function requestShape(body: string | null, contentType = '', known = new FieldNames()): string {
  if (!body) return 'sin contenido';
  if (body.length > MAX_SHAPE_BYTES) return 'demasiado grande para leerlo';
  if (/^application\/(?:[\w.-]+\+)?json\b/i.test(contentType) || /^\s*[[{]/.test(body)) {
    try { return shapeOf(JSON.parse(body), known); } catch { return 'contenido que QAP no sabe leer'; }
  }
  // "filtro[oficina][]" is made of names as well.
  const show = (name: string) => name.split(/[[\].]+/).filter(Boolean).map(item => known.show(item)).join('.') || '{…}';
  const form = (title: string, fields: string[]) => { const names = [...new Set(fields)];
    return `${title} { ${names.slice(0, MAX_FIELDS).join(', ')}${names.length > MAX_FIELDS ? ', …' : ''} }`; };
  const parts = readFormParts(body, contentType);
  if (parts) return form('formulario por partes', parts.map(part => `${show(part.name)}: ${'file' in part ? 'archivo' : 'texto'}`));
  if (!/^application\/x-www-form-urlencoded\b/i.test(contentType)) return 'contenido que QAP no sabe leer';
  return form('formulario', body.split('&').filter(Boolean).map(part => {
    // Without "=" it may be a loose text, or the end of a value that contains "&".
    if (!part.includes('=')) return '{…}';
    let name = part.slice(0, part.indexOf('=')).replaceAll('+', ' ');
    try { name = decodeURIComponent(name); } catch { return '{…}'; }
    return show(name);
  }).map(name => name + ': texto'));
}

export class BlockedPageRequests {
  /** Address of the section that is open now. */
  page = '';
  readonly names = new FieldNames();
  private readonly found = new Map<string, BlockedPageRequest>();
  total = 0;
  /** Covers the parts of an address that came as data. It is used at the end, when everything that came is known. */
  cover: (path: string) => string = path => path;
  constructor(private readonly origin: string, private readonly redact: (text: string) => string) {}
  add(method: string, url: string, reason: BlockedRequestReason, body?: { data: string | null; type?: string }, codeFile = false): void {
    this.total++;
    const file = codeFile ? /\/([a-z][\w.-]{0,80}\.(?:js|mjs|css))$/i.exec(new URL(url).pathname)?.[1] : undefined;
    // The name of a code file belongs to the system. What follows the "?" is never written.
    const address = publicAddress(url, this.origin, this.redact).replace(/\{…\}$/, part => file && !/\d{4}/.test(file) ? this.redact(file) : part);
    const page = this.page && publicAddress(this.page, this.origin, this.redact);
    const shape = body && this.redact(requestShape(body.data, body.type, this.names)).slice(0, 1000);
    const key = [method, address, reason, page, shape].join(' ');
    const item = this.found.get(key);
    if (item) item.count++;
    else if (this.found.size < MAX_BLOCKED) this.found.set(key, { method, address, reason, count: 1, ...(page ? { page } : {}), ...(shape ? { shape } : {}) });
  }
  list(): BlockedPageRequest[] {
    // The host of another system stays, and so does the name of a code file.
    const cover = (address: string) => address.replace(/^([^/]*)(\/.*?)(\/[^/]+\.(?:js|mjs|css))?$/, (_all, host: string, path: string, file = '') => host + this.cover(path) + file);
    return [...this.found.values()].map(item => ({ ...item, address: cover(item.address), ...(item.page ? { page: cover(item.page) } : {}) }));
  }
}
