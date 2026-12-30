import type { Page } from 'playwright-core';

import { cents, fitsFormat, isCurrency, isTokenName, maskNumbers, safeText, type EffectStep, type RequestSpec } from './flow-plan.js';
import { readRisk } from './read-guard.js';

const READS = new Set(['GET', 'HEAD']);

interface Armed {
  readonly step: EffectStep;
  readonly known: Known;
  readonly routed: Set<RequestSpec>;
  readonly sent: Set<RequestSpec>;
  readonly denied: Set<RequestSpec>;
  readonly stopped: string[];
  reads: number;
}
/** Lo que pasó en la red mientras se hacía una acción. */
export interface Traffic {
  /** Pudo salir una petición autorizada. */
  readonly passed: boolean;
  /** Lecturas que salieron: alguna pudo cambiar datos. */
  readonly reads: number;
  readonly stopped: readonly string[];
}
/** Lo que QAP sabe antes de pulsar: su referencia y los códigos técnicos que ya tenía la página. */
export interface Known { readonly reference: string; readonly tokens: ReadonlySet<string> }
interface Sent { readonly headers: Readonly<Record<string, string>>; readonly body: string }

/** Cabeceras que ponen el navegador y las herramientas web corrientes. Otra podría llevar un dato que nadie ha visto. */
const HEADERS = /^(?:accept(?:-.+)?|authorization|cache-control|connection|content-(?:length|type)|cookie|dnt|host|if-.+|idempotency-key|origin|pragma|priority|referer|sec-.+|te|traceparent|tracestate|upgrade-insecure-requests|user-agent|x-(?:csrf|xsrf)-?token|x-csrftoken|x-inertia(?:-version)?|x-requested-with)$/i;

type Leaf = readonly [name: string, value: unknown];

/** Todos los valores del cuerpo con su nombre. La lista de destinatarios se deja entera. */
function leaves(value: unknown, list: string | undefined, name = ''): Leaf[] {
  if (value !== null && typeof value === 'object' && (name === '' || name !== list)) {
    const inner = Object.entries(value);
    if (inner.length > 0 || name === '') return Array.isArray(value) && name === '' ? [['', value]] : inner.flatMap(([key, item]) => leaves(item, list, name ? `${name}.${key}` : key));
  }
  return [[name, value]];
}

function parseBody(type: string, body: string, list: string | undefined): Leaf[] | undefined {
  if (body === '') return [];
  if (/^application\/x-www-form-urlencoded\b/i.test(type)) {
    const found: Leaf[] = [];
    new URLSearchParams(body).forEach((value, name) => { found.push([name, value]); });
    return found;
  }
  if (!/^application\/(?:[\w.-]+\+)?json\b/i.test(type)) return undefined;
  const content = JSON.parse(body) as unknown;
  // `JSON.parse` se queda con el último de dos campos iguales; el sistema podría leer el primero.
  const written = [...body.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/g)].filter(match => match[1]).length;
  const names = (value: unknown): number => value === null || typeof value !== 'object' ? 0 :
    Object.values(value).reduce<number>((sum, item) => sum + names(item), Array.isArray(value) ? 0 : Object.keys(value).length);
  if (names(content) !== written) return undefined;
  return content !== null && typeof content === 'object' ? leaves(content, list) : undefined;
}

const scalar = (value: unknown) => (value !== null && typeof value === 'object' ? undefined : String(value));
const isMoney = (value: unknown, total: bigint | undefined) => total !== undefined && (typeof value === 'number' || typeof value === 'string') && cents(String(value)) === total;
/** Un código técnico: largo, sin espacios, que no sea un número y que no nombre una cuenta ni un importe. */
const looksRandom = (value: string) => /^[\w+/=.:|-]{16,}$/.test(value) && !/^[\d.,-]+$/.test(value) && !/import|monto|amount|cuenta|account|clabe|destin/i.test(value);

/** Los códigos técnicos que la página o sus cookies tienen ya, con nombre de código técnico. */
export async function pageTokens(page: Page): Promise<ReadonlySet<string>> {
  const written = await page.locator('input[name], meta[name][content]').evaluateAll(nodes => nodes.map(node => {
    const element = node as unknown as { value?: string; getAttribute(name: string): string | null };
    return [element.getAttribute('name') ?? '', element.getAttribute('content') ?? element.value ?? ''] as const;
  }));
  const cookies = (await page.context().cookies(page.url())).flatMap(({ name, value }) => {
    try { return [[name, value], [name, decodeURIComponent(value)]] as const; } catch { return [[name, value]] as const; }
  });
  return new Set([...written, ...cookies].flatMap(([name, value]) => (isTokenName(name) && looksRandom(value) ? [value] : [])));
}

/** Las mismas cuentas con los mismos importes, en cualquier orden, y nada más en cada una. */
function listProblem(step: EffectStep, spec: RequestSpec, value: unknown): string | undefined {
  const name = spec.listField!;
  const pending = new Map(step.recipients?.list.map(item => [item.destination, cents(item.amount)]));
  if (!Array.isArray(value) || value.length !== pending.size) return name;
  for (const item of value) {
    const fields = leaves(item, undefined);
    const extra = fields.find(([key]) => key !== spec.itemAmountField && key !== spec.itemDestinationField);
    if (extra) return `${name}.${extra[0]}`;
    const [account, amount] = [spec.itemDestinationField, spec.itemAmountField].map(key => fields.find(field => field[0] === key)?.[1]);
    const place = scalar(account) ?? '';
    if (!pending.has(place) || !isMoney(amount, pending.get(place))) return name;
    pending.delete(place);
  }
  return undefined;
}

/** Nombre de lo primero que no coincide con lo que aceptó la persona. Sin nada que objetar, `undefined`. */
export function requestProblem(step: EffectStep, spec: RequestSpec, { reference, tokens }: Known, { headers, body }: Sent): string | undefined {
  const expected = new Map<string, (value: unknown) => boolean>();
  const want = (name: string | undefined, matches: (value: unknown) => boolean) => { if (name !== undefined) expected.set(name, matches); };
  want(spec.amountField, value => isMoney(value, step.amount && cents(step.amount.value)));
  want(spec.destinationField, value => step.destination !== undefined && scalar(value) === step.destination.value);
  want(spec.currencyField, value => step.amount !== undefined && isCurrency(value, step.amount.currency));
  want(spec.referenceField, value => value === reference);
  for (const [name, fixed] of Object.entries(spec.fields ?? {})) want(name, value => scalar(value) === fixed);
  for (const name of spec.tokenFields ?? []) want(name, value => typeof value === 'string' && tokens.has(value));

  // La cabecera contra envíos falsos lleva el mismo código que el campo, y se comprueba igual.
  const odd = Object.keys(headers).find(name => !HEADERS.test(name) || (/^x-(?:csrf|xsrf)/i.test(name) && !tokens.has(headers[name])));
  if (odd) return `cabecera «${safeText(odd, 60)}»`;
  let content: Leaf[] | undefined;
  try { content = parseBody(headers['content-type'] ?? '', body, spec.listField); } catch { /* No se entiende. */ }
  if (!content) return 'contenido que QAP no sabe leer';
  let listed = spec.listField === undefined;
  for (const [name, value] of content) {
    if (!listed && name === spec.listField) {
      const problem = listProblem(step, spec, value);
      if (problem) return `campo «${safeText(problem, 60)}»`;
      listed = true;
    } else if (!expected.get(name)?.(value) || !expected.delete(name)) return `campo «${safeText(name, 60) || 'sin nombre'}»`;
  }
  const missing = listed ? [...expected.keys()][0] : spec.listField;
  return missing === undefined ? undefined : `falta el campo «${safeText(missing, 60)}»`;
}

/** Lo que el sistema dice haber creado, o por qué no se puede usar. */
export type Created = { readonly id: string } | { readonly problem: 'created_id_invalid' | 'created_reference_mismatch' };
const MAX_ANSWER = 256 * 1024;

/** Lee la respuesta a la petición que creó algo. Tiene que traer un solo identificador, con la forma acordada, y la referencia de QAP. */
export function readCreated({ idField, referenceField, format }: NonNullable<EffectStep['creates']>, reference: string, status: number, type: string, body: Buffer): Created {
  const invalid: Created = { problem: 'created_id_invalid' };
  if (status < 200 || status > 299 || body.length > MAX_ANSWER || !/^application\/(?:[\w.-]+\+)?json\b/i.test(type)) return invalid;
  let content: Leaf[] | undefined;
  try { content = parseBody(type, body.toString('utf8'), undefined); } catch { /* No se entiende. */ }
  const only = (name: string) => { const found = content?.filter(leaf => leaf[0] === name) ?? []; return found.length === 1 ? found[0][1] : undefined; };
  const raw = only(idField);
  const id = typeof raw === 'string' || Number.isSafeInteger(raw) ? String(raw) : '';
  if (!fitsFormat(id, format)) return invalid;
  return only(referenceField) === reference ? { id } : { problem: 'created_reference_mismatch' };
}

/**
 * Segunda barrera, en la red. Solo se habla con el sistema registrado. Una lectura pasa si su dirección no parece una
 * acción, o si es una pantalla que la persona vio en la lista. Una petición de cambio pasa únicamente mientras se
 * ejecuta una acción autorizada, si coincide entera con una de las suyas, y una sola vez. La manda QAP y no el navegador:
 * Chrome repite por su cuenta un POST si se corta una conexión que ya había usado, y eso sería pagar dos veces.
 */
export class BrowserGate {
  private armed: Armed | undefined;
  private made: Created | undefined;
  /** Cambios que la aplicación intentó fuera de lo autorizado. */
  readonly stopped: string[] = [];

  private constructor(private readonly origin: string, private readonly openings: readonly string[]) {}

  static async install(page: Page, origin: string, openings: readonly string[] = []): Promise<BrowserGate> {
    const gate = new BrowserGate(origin, openings);
    const context = page.context();
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', async route => {
      const request = route.request();
      let owned = false;
      try { owned = request.frame().page() === page; } catch { /* Lo que no es de esta página no sale. */ }
      const content = () => ({ headers: request.headers(), body: request.postDataBuffer()?.toString('utf8') ?? '' });
      if (!owned || !gate.allows('routed', request.url(), request.method(), request.resourceType(), content)) return route.abort('blockedbyclient');
      if (READS.has(request.method())) return route.continue();
      // Sin reintentos ni redirecciones: una redirección vuelve al navegador, que la pide y pasa otra vez por aquí.
      const { armed } = gate;
      try {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 0 });
        // Se lee antes que la página, que podría enseñar otra cosa.
        if (armed?.step.creates && gate.armed === armed) gate.made = readCreated(armed.step.creates, armed.known.reference, response.status(), response.headers()['content-type'] ?? '', await response.body());
        await route.fulfill({ response });
      }
      catch { await route.abort('connectionfailed').catch(() => undefined); }
    });
    context.on('page', popup => { void popup.close().catch(() => undefined); });
    // Playwright solo enseña la primera petición de una cadena de redirecciones; aquí se miran todas.
    const network = await context.newCDPSession(page);
    network.on('Fetch.requestPaused', ({ requestId, request, resourceType, redirectedRequestId }) => {
      const command = (!redirectedRequestId || READS.has(request.method)) && gate.allows('sent', request.url, request.method, resourceType)
        ? network.send('Fetch.continueRequest', { requestId })
        : network.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      void command.catch(() => { void context.close().catch(() => undefined); });
    });
    await network.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    return gate;
  }

  private allows(layer: 'routed' | 'sent', address: string, method: string, kind: string, content?: () => Sent): boolean {
    let url: URL;
    try { url = new URL(address); } catch { return false; }
    if (url.origin !== this.origin || url.username || url.password) return false;
    const armed = this.armed;
    if (READS.has(method)) {
      const risk = readRisk(url.href, kind);
      if (risk === 'no' || (risk === 'con_aviso' && !this.openings.includes(url.pathname))) return this.stop(method, url, 'su dirección parece una acción');
      // También las imágenes: un nombre que acaba en «.png» no prueba que solo se lea.
      if (armed) armed.reads += 1;
      return true;
    }
    const spec = armed?.step.requests.find(item => item.method === method && item.path === url.pathname && !url.search && !armed[layer].has(item));
    if (armed && spec) {
      const problem = content && requestProblem(armed.step, spec, armed.known, content());
      if (!problem) { armed[layer].add(spec); return true; }
      armed.denied.add(spec);
      return this.stop(method, url, problem);
    }
    return this.stop(method, url);
  }

  /** Dice qué se frenó y por qué, sin copiar ningún valor. */
  private stop(method: string, url: URL, reason?: string): false {
    const text = `${method} ${maskNumbers(url.pathname).slice(0, 200)}${reason ? ` · ${reason}` : ''}`;
    for (const list of [this.stopped, this.armed?.stopped]) if (list && list.length < 50) list.push(text);
    return false;
  }

  /** Lo creado por la última acción, según la respuesta del sistema. */
  get created(): Created { return this.made ?? { problem: 'created_id_invalid' }; }
  arm(step: EffectStep, known: Known): void { this.made = undefined; this.armed = { step, known, routed: new Set(), sent: new Set(), denied: new Set(), stopped: [], reads: 0 }; }
  /** ¿Pudo salir algo? Solo no, si QAP leyó la petición y no la dejó salir. */
  get passed(): boolean {
    const { armed } = this;
    return Boolean(armed && (armed.routed.size || [...armed.sent].some(spec => !armed.denied.has(spec))));
  }
  /** La aplicación intentó la acción, pero con otros datos. */
  get refused(): boolean { return Boolean(this.armed?.denied.size) && !this.passed; }
  /** Desde aquí no sale ningún cambio más. Dice qué pudo salir. */
  disarm(): Traffic {
    const { passed, armed } = this;
    this.armed = undefined;
    return { passed, reads: armed?.reads ?? 0, stopped: [...new Set(armed?.stopped)] };
  }
}
