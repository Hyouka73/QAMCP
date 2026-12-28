import type { Page } from 'playwright-core';

import { cents, type EffectStep, type RequestSpec } from './flow-plan.js';

const READS = new Set(['GET', 'HEAD']);

interface Armed { readonly step: EffectStep; readonly routed: Set<RequestSpec>; readonly sent: Set<RequestSpec>; readonly denied: Set<RequestSpec> }

function parseBody(type: string, body: string): unknown {
  if (/\bjson\b/i.test(type)) return JSON.parse(body) as unknown;
  if (!/application\/x-www-form-urlencoded/i.test(type)) return undefined;
  const fields: Record<string, string> = {};
  const pairs: Array<[string, string]> = [];
  new URLSearchParams(body).forEach((value, name) => { pairs.push([name, value]); });
  for (const [name, value] of pairs) {
    // Un campo repetido se podría leer de dos maneras.
    if (Object.hasOwn(fields, name)) return undefined;
    fields[name] = value;
  }
  return fields;
}
function field(source: unknown, name: string): unknown {
  if (source !== null && typeof source === 'object' && Object.hasOwn(source, name)) return (source as Record<string, unknown>)[name];
  let value = source;
  for (const part of name.split('.')) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, part)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}
const moneyOf = (value: unknown) => typeof value === 'number' || typeof value === 'string' ? cents(String(value)) : undefined;

/** Lo que de verdad sale hacia el sistema lleva el importe y el destino autorizados. */
export function bodyMatches(step: EffectStep, spec: RequestSpec, type: string, body: string): boolean {
  if (!spec.amountField && !spec.destinationField && !spec.listField) return true;
  try {
    const content = parseBody(type, body);
    const total = step.amount && cents(step.amount.value);
    if (spec.amountField && (total === undefined || moneyOf(field(content, spec.amountField)) !== total)) return false;
    if (spec.destinationField) {
      const sent = field(content, spec.destinationField);
      if ((typeof sent !== 'string' && typeof sent !== 'number') || String(sent) !== step.destination?.value) return false;
    }
    if (spec.listField) {
      const list = field(content, spec.listField);
      if (!Array.isArray(list) || !step.recipients || list.length !== step.recipients.list.length) return false;
      // Las mismas cuentas con los mismos importes, en cualquier orden.
      const pending = new Map(step.recipients.list.map(item => [item.destination, cents(item.amount)]));
      for (const item of list) {
        const account = field(item, spec.itemDestinationField!);
        if ((typeof account !== 'string' && typeof account !== 'number') || moneyOf(field(item, spec.itemAmountField!)) !== pending.get(String(account)) || !pending.delete(String(account))) return false;
      }
    }
    return true;
  } catch { return false; }
}

/**
 * Segunda barrera, en la red. Solo se lee, y solo del sistema registrado; una petición de cambio pasa únicamente
 * mientras se ejecuta una acción autorizada, si es una de las suyas, y una sola vez. La manda QAP y no el navegador:
 * Chrome repite por su cuenta un POST si se corta una conexión que ya había usado, y eso sería pagar dos veces.
 */
export class BrowserGate {
  private armed: Armed | undefined;
  /** Cambios que la aplicación intentó fuera de lo autorizado. */
  readonly stopped: string[] = [];

  private constructor(private readonly origin: string) {}

  static async install(page: Page, origin: string): Promise<BrowserGate> {
    const gate = new BrowserGate(origin);
    const context = page.context();
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', async route => {
      const request = route.request();
      let owned = false;
      try { owned = request.frame().page() === page; } catch { /* Lo que no es de esta página no sale. */ }
      const content = () => ({ type: request.headers()['content-type'] ?? '', body: request.postData() ?? '' });
      if (!owned || !gate.allows('routed', request.url(), request.method(), content)) return route.abort('blockedbyclient');
      if (READS.has(request.method())) return route.continue();
      // Sin reintentos ni redirecciones: una redirección vuelve al navegador, que la pide y pasa otra vez por aquí.
      try { await route.fulfill({ response: await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 0 }) }); }
      catch { await route.abort('connectionfailed').catch(() => undefined); }
    });
    context.on('page', popup => { void popup.close().catch(() => undefined); });
    // Playwright solo enseña la primera petición de una cadena de redirecciones; aquí se miran todas.
    const network = await context.newCDPSession(page);
    network.on('Fetch.requestPaused', ({ requestId, request, redirectedRequestId }) => {
      const command = (!redirectedRequestId || READS.has(request.method)) && gate.allows('sent', request.url, request.method)
        ? network.send('Fetch.continueRequest', { requestId })
        : network.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      void command.catch(() => { void context.close().catch(() => undefined); });
    });
    await network.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    return gate;
  }

  private allows(layer: 'routed' | 'sent', address: string, method: string, content?: () => { readonly type: string; readonly body: string }): boolean {
    let url: URL;
    try { url = new URL(address); } catch { return false; }
    if (url.origin !== this.origin || url.username || url.password) return false;
    if (READS.has(method)) return true;
    const armed = this.armed;
    const spec = armed?.step.requests.find(item => item.method === method && item.path === url.pathname && !url.search && !armed[layer].has(item));
    if (armed && spec) {
      const { type, body } = content?.() ?? { type: '', body: '' };
      if (!content || bodyMatches(armed.step, spec, type, body)) { armed[layer].add(spec); return true; }
      armed.denied.add(spec);
    }
    if (this.stopped.length < 50) this.stopped.push(`${method} ${url.pathname}`);
    return false;
  }

  arm(step: EffectStep): void { this.armed = { step, routed: new Set(), sent: new Set(), denied: new Set() }; }
  /** ¿Pudo salir algo? Solo no, si QAP leyó la petición y no la dejó salir. */
  get passed(): boolean {
    const { armed } = this;
    return Boolean(armed && (armed.routed.size || [...armed.sent].some(spec => !armed.denied.has(spec))));
  }
  /** La aplicación intentó la acción, pero con otros datos. */
  get refused(): boolean { return Boolean(this.armed?.denied.size) && !this.passed; }
  /** Desde aquí no sale nada más. Dice si algo pudo salir. */
  disarm(): boolean {
    const { passed } = this;
    this.armed = undefined;
    return passed;
  }
}
