import { addressRisk, isActionAddress } from '@qap/shared';

import type { ReconBudget, ReconLimits } from '../reconnaissance/types.js';

export type BlockedRequestReason = 'puede_cambiar_datos' | 'otro_dominio' | 'parece_accion' | 'conexion_permanente' | 'redireccion'
  | 'sin_permiso' | 'limite' | 'sin_respuesta';

/** A request of the page that got no data. The address has no parameters and no part that may identify a record or a person. */
export interface BlockedPageRequest { method: string; address: string; reason: BlockedRequestReason; count: number }

const MAX_BLOCKED = 60;
const DATA = new Set(['fetch', 'xhr']);

/** Limits apart from those of the documents: a modern page loads megabytes of code before it shows anything. Bodies stay in memory. */
export const requestLimits = (base: ReconLimits, kind: 'asset' | 'data'): ReconLimits => {
  const bytes = kind === 'asset' ? 32 * 1_048_576 : 8 * 1_048_576;
  return { ...base, max_requests: kind === 'asset' ? 300 : 200, max_received_bytes: bytes, max_decoded_bytes: bytes, max_retained_bytes: bytes };
};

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

export class BlockedPageRequests {
  private readonly found = new Map<string, BlockedPageRequest>();
  total = 0;
  constructor(private readonly origin: string, private readonly redact: (text: string) => string) {}
  add(method: string, url: string, reason: BlockedRequestReason): void {
    this.total++;
    const address = publicAddress(url, this.origin, this.redact);
    const key = [method, address, reason].join(' ');
    const item = this.found.get(key);
    if (item) item.count++;
    else if (this.found.size < MAX_BLOCKED) this.found.set(key, { method, address, reason, count: 1 });
  }
  list(): BlockedPageRequest[] { return [...this.found.values()]; }
}
