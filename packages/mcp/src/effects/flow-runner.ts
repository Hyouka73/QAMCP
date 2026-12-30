import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

import type { StorageState } from '@qap/auth';
import { captureFocusedOrFallbackScreenshot, findWholeText, NoVerdict, readVisibleText, sameText } from '@qap/playwright-runner';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';

import type { PermissionScope, PermissionStore, SiteGrant } from '../roles/permission-store.js';
import type { QapRole } from '../roles/policy.js';

import { BrowserGate, pageTokens } from './browser-gate.js';
import { affirms, cents, clearlyDone, contradicts, classifyEffect, FlowPlanError, effectMatches, effectSignals, maskNumbers, MONEY, normalText, operationData, readAmount, recordAddress, rowsMatch, safeKeeping, safeText, sameAction,
  statesCurrency, stepAmount, type Creation, type EffectStep, type FlowPlan, type FlowStep } from './flow-plan.js';
import { mayHaveHappened, type Operation, type OperationLog, type OperationState } from './operation-log.js';
import { isLocal } from './site.js';

export type CaseOutcome = 'pasa' | 'falla' | 'sin_comprobar';
export interface CaseReport {
  readonly caso: string;
  readonly resultado: CaseOutcome;
  readonly motivo?: string;
  readonly paso?: number;
  readonly sin_ejecutar?: number;
}
/** Lo que pasó en un paso, para el informe. Una acción con efecto solo apunta a su operación. */
export interface StepTrace {
  readonly index: number;
  readonly action: string;
  readonly selector?: string;
  readonly expected?: string;
  readonly observed?: string;
  readonly ok: boolean;
  readonly motive?: string;
  readonly operationId?: string;
  readonly startedAt: string;
  readonly finishedAt: string;
}
export interface FlowReport { readonly casos: readonly CaseReport[]; readonly cambios_impedidos: readonly string[]; readonly pasos: ReadonlyMap<string, readonly StepTrace[]> }

export interface FlowContext {
  readonly store: PermissionStore;
  readonly log: OperationLog;
  readonly role: QapRole;
  readonly scope: PermissionScope;
  readonly folder: string;
  readonly session: StorageState | null;
  readonly signal: AbortSignal;
  /** Cuándo aceptó la persona la lista. */
  readonly grantedAt?: number;
  /** Permiso del sitio, cuando no está en este equipo. */
  readonly site?: SiteGrant;
  /** Solo para las pruebas de QAP: ninguna herramienta ni variable de entorno llega aquí. */
  readonly browserArgs?: readonly string[];
  /** Tiempo que se espera la respuesta del sistema a una acción. */
  readonly answerMs?: number;
}

/** Un motivo por el que el caso no sigue. `falla` es solo para lo que el sistema hizo mal. */
class Stop extends Error {
  constructor(readonly outcome: 'falla' | 'sin_comprobar', readonly reason: string) { super(reason); }
}
/** Elementos que se leen uno a uno en una comprobación. */
const MAX_ELEMENTS = 500;
const unsure = (reason: string) => new Stop('sin_comprobar', reason);
const STEP_MS = 10_000;
/** Una fila entera, para que la persona juzgue lo que QAP dio por hecho. */
const ROW_MAX = 1000;

/** Ruta del Chromium reducido de Playwright, que está junto al completo y con su mismo número. */
export function reducedBrowser(full: string): string | undefined {
  const [, base, revision] = /^(.*[\\/])chromium-(\d+)[\\/]/.exec(full) ?? [];
  if (!revision) return undefined;
  const folder = join(base, `chromium_headless_shell-${revision}`);
  return (existsSync(folder) ? readdirSync(folder) : []).flatMap(inside => ['chrome-headless-shell.exe', 'chrome-headless-shell', 'headless_shell'].map(name => join(folder, inside, name))).find(path => existsSync(path));
}

/**
 * Solo el Chromium reducido, por su ruta y sin otro de respaldo: en Windows, abrir Chrome, Edge o el Chromium completo con
 * un perfil nuevo suma intentos de contraseña fallidos y puede bloquear la cuenta de la persona.
 */
export async function openBrowser(signal: AbortSignal, full = chromium.executablePath(), args: readonly string[] = []): Promise<Browser> {
  signal.throwIfAborted();
  const executablePath = reducedBrowser(full);
  if (!executablePath) {
    throw new FlowPlanError('browser_not_available', 'Falta el navegador reducido de Playwright (chrome-headless-shell), y QAP no abre otro para esto. No se ha hecho nada. Se instala con: npx playwright install chromium-headless-shell');
  }
  try { return await chromium.launch({ executablePath, headless: true, timeout: 10_000, args: [...args] }); }
  catch { signal.throwIfAborted(); throw new FlowPlanError('browser_not_started', 'El navegador reducido de Playwright no arrancó a tiempo. No se ha hecho nada: vuelve a intentarlo.'); }
}

/** Un navegador aislado con las dos barreras puestas antes de abrir nada. */
export async function withGuardedPage<T>(context: Pick<FlowContext, 'session' | 'scope' | 'signal' | 'browserArgs'>, openings: readonly string[], run: (page: Page, gate: BrowserGate) => Promise<T>): Promise<T> {
  const browser = await openBrowser(context.signal, undefined, context.browserArgs);
  const close = () => { void browser.close().catch(() => undefined); };
  context.signal.addEventListener('abort', close, { once: true });
  try {
    const page = await (await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false,
      ...(context.session ? { storageState: context.session as never } : {}) })).newPage();
    page.setDefaultTimeout(STEP_MS);
    page.on('dialog', dialog => { void dialog.dismiss().catch(() => undefined); });
    return await run(page, await BrowserGate.install(page, context.scope.origin, openings));
  } finally {
    context.signal.removeEventListener('abort', close);
    await browser.close().catch(() => undefined);
  }
}

/** Texto o valor de un elemento único y visible. */
async function look(page: Page, selector: string): Promise<string> {
  const found = page.locator(selector);
  await found.first().waitFor({ state: 'visible' }).catch(() => { throw unsure('element_not_found'); });
  if (await found.count() !== 1) throw unsure('element_not_unique');
  return normalText(await found.evaluate(node => {
    const element = node as unknown as { value?: string; tagName: string; innerText?: string; getAttribute(name: string): string | null;
      selectedOptions?: ArrayLike<{ text: string }> };
    if (element.tagName === 'SELECT') return element.selectedOptions?.[0]?.text ?? '';
    return ['INPUT', 'TEXTAREA'].includes(element.tagName) ? element.value ?? '' : element.innerText || element.getAttribute('aria-label') || '';
  }));
}
const shows = async (page: Page, selector: string, text: string) =>
  (await page.locator(selector).allInnerTexts().catch(() => [] as string[])).some(item => affirms(normalText(item), text));

/**
 * ¿Dice la fila que se hizo? La celda del estado, entera, tiene que ser exactamente `success`, y ninguna otra puede
 * contradecirla. No vale si el estado no es uno solo, o si la fila tiene texto suelto fuera de sus celdas.
 */
async function rowDone(row: Locator, selector: string, success: string): Promise<boolean> {
  const read = await row.evaluate((node, query) => {
    interface Node { tagName: string; parentElement: Node | null; innerText: string; childNodes: ArrayLike<{ nodeType: number; textContent: string | null; innerText?: string }>; closest(query: string): Node | null; contains(other: Node): boolean; querySelectorAll(query: string): ArrayLike<Node> }
    const root = node as unknown as Node;
    const found = root.querySelectorAll(query);
    if (found.length !== 1 || Array.from(root.childNodes).some(child => child.nodeType === 3 && child.textContent?.trim())) return undefined;
    // Un trozo de la celda podría decir «Aplicado» y el resto «(reversado)».
    let cell = found[0].closest('td, th, [role="cell"], [role="gridcell"]');
    if (!cell || cell === root || !root.contains(cell)) for (cell = found[0]; cell.parentElement && cell.parentElement !== root;) cell = cell.parentElement;
    // El resto de la fila: todo menos esa celda, que es la única donde sobra la palabra declarada.
    const others: string[] = [];
    for (let at: Node = cell; at !== root && at.parentElement; at = at.parentElement) {
      for (const next of Array.from(at.parentElement.childNodes)) if ((next as unknown) !== at) others.push((next.nodeType === 1 ? next.innerText : next.nodeType === 3 ? next.textContent : '') ?? '');
    }
    // El nombre de un botón dice lo que se podría hacer, no lo que pasó: «Cancelar», «Revertir».
    const buttons = Array.from(root.querySelectorAll('button, a, [role="button"]')).map(item => item.innerText.trim()).filter(name => /^\p{L}+[aei]r$/u.test(name));
    return { state: cell.innerText, others: others.join(' | '), buttons };
  }, selector).catch(() => undefined);
  if (!read || normalText(read.state) !== normalText(success)) return false;
  return !contradicts(read.buttons.reduce((text, name) => text.replace(name, ' '), normalText(read.others)), success);
}

/** Compara lo que hay en pantalla con lo que aceptó la persona. Devuelve por qué no coincide. */
async function mismatch(page: Page, step: EffectStep): Promise<string | undefined> {
  const label = await look(page, step.selector);
  if (label !== normalText(step.label)) return 'label_changed';
  if (!await page.locator(step.selector).isEnabled()) return 'button_disabled';
  if (!effectMatches(step.effect, ...effectSignals(label, step.requests))) return 'effect_kind_mismatch';
  if (step.amount) {
    const seen = await look(page, step.amount.selector);
    if (readAmount(seen, step.amount.currency) !== cents(step.amount.value)) return 'amount_changed';
    const carriers = step.requests.filter(item => item.amountField ?? item.listField);
    if (!statesCurrency(seen, step.amount.currency) && !(carriers.length > 0 && carriers.every(item => item.currencyField))) return 'currency_unknown';
  }
  for (const [reading, code] of [[step.destination, 'destination_changed'], [step.object, 'object_changed']] as const) {
    if (reading && await look(page, reading.selector) !== normalText(reading.value)) return code;
  }
  if (step.recipients && !rowsMatch((await page.locator(step.recipients.selector).allInnerTexts()).map(normalText), step.recipients.list, step.amount!.currency)) return 'recipients_changed';
  return undefined;
}

const encoded = (values: ReadonlyMap<string, string>, text: string, address: boolean) =>
  text.replace(/\{\{([^}]*)\}\}/g, (_, name: string) => (address ? encodeURIComponent(values.get(name) ?? '') : values.get(name) ?? ''));

/** Sustituye {{nombre}} por lo que QAP leyó antes en pantalla. */
function resolveStep<T extends FlowStep>(step: T, values: ReadonlyMap<string, string>): T {
  const walk = (value: unknown, key = ''): unknown => {
    if (typeof value === 'string') return encoded(values, value, key === 'url' || key === 'path');
    if (Array.isArray(value)) return value.map(item => walk(item, key));
    return value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([name, item]) => [name, walk(item, name)])) : value;
  };
  return walk(step) as T;
}

async function capture(page: Page, folder: string, name: string, selector?: string): Promise<string | null> {
  return (await captureFocusedOrFallbackScreenshot({ page, projectRoot: folder, screenshotsDir: join(folder, '.qa', 'reports', 'screenshots'),
    filename: name, ...(selector ? { selector } : {}) })).relativePath;
}

interface Settled { readonly state: OperationState; readonly detail: Readonly<Record<string, unknown>> }

/** Espera a que el sistema diga qué pasó. Lo que no está claro es `incierta`, nunca un fallo. */
async function settle(page: Page, step: EffectStep, gate: BrowserGate, statuses: readonly number[], answerMs: number, reference: string): Promise<Settled> {
  const until = Date.now() + answerMs;
  const said = async (text: string | undefined) => text !== undefined && await shows(page, step.result.selector, text);
  const confirmed = async () => (await page.locator(step.result.selector).allInnerTexts().catch(() => [] as string[])).some(item => clearlyDone(normalText(item), step.result.success));
  let answer: 'success' | 'failure' | undefined;
  while (Date.now() < until && !page.isClosed()) {
    if (gate.passed) {
      const [good, bad] = [await confirmed(), await said(step.result.failure)];
      if (good || bad) { answer = good && bad ? undefined : good ? 'success' : 'failure'; break; }
      if (statuses.some(status => status >= 400)) break;
    } else if (gate.refused) break;
    await new Promise(done => setTimeout(done, 100));
  }
  // Lo que se frenó pudo tener un segundo intento por otro camino.
  if (!gate.passed) await new Promise(done => setTimeout(done, 300));
  const { passed, reads, stopped } = gate.disarm();
  const impedido = stopped.length ? { impedido: stopped.slice(0, 10) } : {};
  if (!passed) {
    // Una lectura también puede cambiar datos: solo se dice que no se hizo si no salió nada.
    return reads > 0 ? { state: 'incierta', detail: { motivo: 'only_reads_sent', ...impedido } }
      : { state: 'rechazada', detail: { motivo: stopped.length ? 'request_not_allowed' : 'nothing_sent', ...impedido } };
  }
  const respuesta = { ...(statuses.length ? { respuesta: [...statuses] } : {}), ...impedido };
  const complete = statuses.length > 0 && statuses.every(status => status < 400);
  // Un 4xx es un «no» del sistema, salvo los que pueden llegar con la operación ya hecha.
  const refused = statuses.length > 0 && statuses.every(status => status >= 400 && status < 500 && ![408, 409, 425, 429].includes(status));
  if (answer === 'success' && complete) {
    if (step.result.rows) {
      const rows = await Promise.all((await page.locator(step.result.rows).all()).map(async row =>
        ({ resultado: safeKeeping(await row.innerText(), [reference], ROW_MAX), hecho: await rowDone(row, step.result.rowStatus!, step.result.success) })));
      const done = rows.filter(row => row.hecho).length;
      const destinatarios = rows.slice(0, 500);
      return { state: rows.length === step.recipients?.list.length && done === rows.length ? 'confirmada' : done > 0 ? 'parcial' : 'incierta', detail: { ...respuesta, destinatarios } };
    }
    return { state: 'confirmada', detail: respuesta };
  }
  if (refused || (answer === 'failure' && statuses.length > 0 && statuses.every(status => status < 500))) return { state: 'fallida', detail: { motivo: 'system_refused', ...respuesta } };
  return { state: 'incierta', detail: { motivo: statuses.length ? 'answer_unclear' : 'no_answer', ...respuesta } };
}

/** Lo que creó esta misma ejecución. Solo vive en memoria: otra prueba, otra cuenta o un reinicio no lo tienen. */
interface Made { readonly id: string; readonly operationId: string; readonly reference: string; readonly holder: string; readonly creates: Creation; readonly used: Set<string> }

/** Un identificador se guarda entero, salvo que pueda ser una tarjeta o una cuenta. */
const keptId = (text: string) => (text.length > 60 || /\d{13,}/.test(text) ? safeText(text) : text);
const sameId = (value: unknown, id: string) => [id, safeText(id), keptId(id)].some(text => normalText(String(value)).toLowerCase() === text.toLowerCase());
/** ¿Constaba ya en alguna operación de este sistema? Entonces no es nuevo. */
const alreadyKnown = (operations: readonly Operation[], origin: string, id: string) => operations.some(item => item.origin === origin &&
  [item.data.destino, item.data.objeto, ...item.events.flatMap(({ detail }) => [detail.folio, detail.creado])].some(value => value !== undefined && sameId(value, id)));

/** Abre la ficha de lo creado en un navegador aparte, con la misma cuenta y las mismas barreras, y dice por qué no se puede seguir. Los pagos solo se miran para pagar. */
async function recordProblem(context: FlowContext, page: Page, { id, reference, holder, creates: { record } }: Made, paying: boolean): Promise<string | undefined> {
  const url = recordAddress(record.url, id);
  try {
    const session = await page.context().storageState();
    return await withGuardedPage({ ...context, session }, [], async file => {
      const response = await file.goto(url, { waitUntil: 'load' });
      if (!response?.ok() || response.request().redirectedFrom()) return 'created_record_mismatch';
      for (const [selector, value] of [[record.id, id], [record.reference, reference], [record.holder, holder]]) {
        if (await look(file, selector) !== normalText(value)) return 'created_record_mismatch';
      }
      for (const reading of paying ? [record.payments, record.balance] : []) if (reading && await look(file, reading.selector) !== normalText(reading.value)) return 'created_has_payments';
      return file.url() === url ? undefined : 'created_record_mismatch';
    });
  } catch (error) { return context.signal.aborted ? 'cancelled' : error instanceof FlowPlanError ? error.code : 'created_record_mismatch'; }
}

export class FlowRun {
  private readonly made = new Map<string, Made | { readonly problem: string }>();
  private readonly values = new Map<string, string>();
  /** Captura → operación que la produjo, para enlazar las reversas. */
  private readonly origins = new Map<string, string>();
  readonly traces = new Map<string, StepTrace[]>();

  /** Las que puso QAP en esta prueba. */
  private readonly references: string[] = [];
  private operationId: string | undefined;
  private seen: { expected: string; observed: string } | undefined;

  constructor(private readonly page: Page, private readonly gate: BrowserGate, private readonly context: FlowContext,
    private readonly plan: FlowPlan, private readonly flowId: string) {}

  async runCase(position: number): Promise<CaseReport> {
    const { caseId, steps } = this.plan.cases[position];
    let index = 0;
    try {
      for (; index < steps.length; index += 1) {
        this.context.signal.throwIfAborted();
        await this.traced(caseId, index, steps[index]);
      }
      // Sin una comprobación de lo esperado no hay nada que dar por bueno.
      return steps.some(step => step.type === 'assert') ? { caso: caseId, resultado: 'pasa' } : { caso: caseId, resultado: 'sin_comprobar', motivo: 'no_assertion' };
    } catch (error) {
      const stop = error instanceof Stop ? error : unsure(this.context.signal.aborted ? 'cancelled' : 'technical_error');
      return { caso: caseId, resultado: stop.outcome, motivo: stop.reason, paso: index + 1, sin_ejecutar: steps.length - index - 1 };
    }
  }

  /** El valor escrito en un campo no se anota: podría ser una contraseña. */
  private async traced(caseId: string, index: number, step: FlowStep): Promise<void> {
    const list = this.traces.get(caseId) ?? [];
    this.traces.set(caseId, list);
    const startedAt = new Date().toISOString();
    this.operationId = undefined;
    this.seen = undefined;
    const add = (motive?: string) => {
      const operationId = this.operationId;
      const finishedAt = new Date().toISOString();
      list.push({ index, action: step.type === 'effect' ? step.effect : step.type, ok: motive === undefined, startedAt, finishedAt,
        ...('selector' in step ? { selector: safeText(step.selector) } : {}), ...(motive ? { motive } : {}), ...(operationId ? { operationId } : {}),
        ...(step.type === 'assert' && this.seen ? this.seen : {}) });
      // El «no» del sistema es una comprobación con su resultado, no solo una acción que no salió.
      if (step.type === 'effect' && motive === 'system_refused' && this.seen) {
        list.push({ index, action: 'assert', selector: safeText(step.result.selector), ...this.seen, ok: false, motive, startedAt: finishedAt, finishedAt });
      }
    };
    try { await this.runStep(caseId, index, step); }
    catch (error) { add(error instanceof Stop ? error.reason : this.context.signal.aborted ? 'cancelled' : 'technical_error'); throw error; }
    add();
  }

  /** Lo que creó otra acción, si se puede usar. */
  private madeBy(name: string): Made {
    const found = this.made.get(name);
    if (!found) throw unsure('previous_action_missing');
    if ('problem' in found) throw unsure(found.problem);
    return found;
  }

  private async runStep(caseId: string, index: number, raw: FlowStep): Promise<void> {
    for (const [, name] of JSON.stringify(raw).matchAll(/\{\{([^}]*)\}\}/g)) if (!this.values.has(name)) this.values.set(name, this.madeBy(name).id);
    const { page } = this;
    const step = resolveStep(raw, this.values);
    if (step.type === 'effect') {
      const { destination, object } = step;
      const name = destination?.created ?? object?.created;
      if (!name) return this.runEffect(caseId, index, step);
      const made = this.madeBy(name);
      if (made.used.has(step.effect)) throw unsure('created_already_used');
      return this.runEffect(caseId, index, destination?.created ? { ...step, destination: { ...destination, value: made.id } } : { ...step, object: { ...object!, value: made.id } }, made);
    }
    if (step.type === 'navigate') {
      const response = await page.goto(step.url, { waitUntil: 'load' }).catch(() => null);
      if (!response || response.status() >= 400) throw unsure('page_not_available');
      return;
    }
    if (step.type === 'assert') return this.check(step);
    if (step.type === 'fill') { await page.locator(step.selector).fill(step.value).catch(() => { throw unsure('element_not_found'); }); return; }
    if (step.type === 'select') { await page.locator(step.selector).selectOption(step.value).catch(() => { throw unsure('element_not_found'); }); return; }
    if (step.type === 'waitFor') { await page.locator(step.selector).first().waitFor({ state: 'visible' }).catch(() => { throw unsure('element_not_found'); }); return; }
    // Un clic sin declarar no puede ser una acción con efecto disfrazada.
    if (classifyEffect(await look(page, step.selector)) !== 'unknown') throw unsure('undeclared_effect');
    await page.locator(step.selector).click();
  }

  private async check(step: Extract<FlowStep, { type: 'assert' }>): Promise<void> {
    const { page } = this;
    const until = Date.now() + 5000;
    let doubt: string | undefined;
    const holds = async () => {
      if (step.assertion_type === 'exists') return await page.locator(step.selector).count() > 0;
      if (step.assertion_type === 'visible') return await page.locator(step.selector).first().isVisible();
      const elements = await page.locator(step.selector).all();
      if (elements.length > MAX_ELEMENTS) throw unsure('text_too_long');
      const answers = await Promise.all(elements.map(async element => {
        const text = await readVisibleText(element);
        return step.assertion_type === 'equals' ? sameText(text, step.expected) ? 'yes' : 'no' : findWholeText(text, step.expected);
      })).catch((error: unknown) => { throw error instanceof NoVerdict ? unsure('text_too_long') : error; });
      if (answers.includes('yes')) return true;
      if (step.whole_text) { doubt = answers.includes('doubt') ? 'figure_in_doubt' : undefined; return false; }
      const texts = (await page.locator(step.selector).allInnerTexts()).map(normalText);
      // Se aprobó cuando bastaba un trozo del texto: ni es bueno ni es un fallo, lo tiene que decir la persona.
      doubt = texts.some(text => (step.assertion_type === 'equals' ? text === normalText(step.expected) : text.includes(normalText(step.expected)))) ? 'rule_in_doubt' : undefined;
      return false;
    };
    const presence = step.assertion_type === 'exists' || step.assertion_type === 'visible';
    const wanted = presence ? step.assertion_type === 'exists' ? 'existe' : 'visible' : safeText(step.expected ?? '');
    for (;;) {
      const good = await holds();
      if (good || Date.now() > until) {
        if (!good && doubt) throw unsure(doubt);
        this.seen = { expected: wanted, observed: presence ? good ? wanted : `no ${wanted}` : await this.text(step.selector) };
        if (good) return;
        throw new Stop('falla', 'expected_not_met');
      }
      await page.waitForTimeout(100);
    }
  }

  private async text(selector: string): Promise<string> {
    return safeKeeping((await this.page.locator(selector).allInnerTexts().catch(() => [] as string[])).join(' '), this.references) || '(sin texto)';
  }

  private async runEffect(caseId: string, index: number, step: EffectStep, target?: Made): Promise<void> {
    const { page, gate, context: { store, log, role, scope, folder, signal, grantedAt, site, answerMs = site ? 60_000 : 15_000 } } = this;
    const operationId = randomUUID();
    const reference = `QAP-${operationId.slice(0, 8).toUpperCase()}`;
    this.references.push(reference);
    const actionIndex = this.plan.actions.findIndex(item => item.caseId === caseId && item.stepIndex === index);
    if (step.reference) await page.locator(step.reference).fill(reference).catch(() => { throw unsure('element_not_found'); });
    const approved = this.plan.actions[actionIndex].step;
    const reverts = approved.reverts ? this.origins.get(approved.reverts) ?? null : null;
    if (approved.reverts && !reverts) throw unsure('previous_action_missing');

    const problem = await mismatch(page, step);
    const data: Record<string, string | number> = {
      ...operationData(step),
      ...(target ? { [step.effect === 'pagar' ? 'paga_lo_creado_en' : 'envia_lo_creado_en']: target.operationId } : {}),
      ...(this.context.site ? { permiso_del_sitio: this.context.site.siteId, reconocido_por: this.context.site.sign.text } : {}),
      peticiones: step.requests.map(item => maskNumbers(`${item.method} ${item.path}`)).join(', '),
    };
    let permission: string | undefined;
    if (!problem) {
      if (await shows(page, step.result.selector, step.result.success)) permission = 'result_already_visible';
      // Otra prueba la hizo después de que la persona contestara: entonces no pudo ver el aviso.
      else if (log.related(scope).some(item => item.flowId !== this.flowId && item.origin === scope.origin && mayHaveHappened(item) &&
        (target !== undefined || Date.parse(item.events[0].at) >= (grantedAt ?? Infinity)) && sameAction(item, step))) permission = 'repeated_meanwhile';
      else {
        // Salga como salga, lo creado no se vuelve a pagar ni a enviar.
        target?.used.add(step.effect);
        try { await store.reserve(role, scope, { flowId: this.flowId, digest: this.plan.digest }, actionIndex); }
        catch (error) { permission = error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'permission_failed'; }
      }
    }
    // La acción ya está gastada en el permiso: si el registro fallara aquí, no se pulsa ni se puede repetir.
    if (permission !== 'action_already_used') {
      log.prepare(scope, {
        operationId, flowId: this.flowId, actionIndex, caseId, stepIndex: index, stepDigest: stepDigest(approved), effect: step.effect,
        label: safeText(step.label), page: maskNumbers(new URL(page.url()).pathname), amount: stepAmount(step),
        currency: step.amount?.currency ?? null, data, reference, reverts,
      });
      this.operationId = operationId;
    }
    const refuse = async (motivo: string): Promise<never> => {
      if (motivo !== 'action_already_used') {
        log.add(operationId, 'rechazada', { motivo, despues: await capture(page, folder, `operacion-${operationId}-no-hecha`).catch(() => null) });
      }
      throw unsure(motivo);
    };
    if (problem ?? permission) await refuse((problem ?? permission)!);

    const before = await capture(page, folder, `operacion-${operationId}-antes`);
    const unfit = target && await recordProblem(this.context, page, target, step.effect === 'pagar');
    if (unfit) await refuse(unfit);
    if (site && (step.amount || MONEY.includes(step.effect))) {
      if (!await signSeen(this.context).catch(() => false)) await refuse(signal.aborted ? 'cancelled' : 'test_sign_missing');
      if (MONEY.includes(step.effect)) {
        const original = reverts ? log.list(scope.projectId, this.flowId).find(item => item.operationId === reverts) : undefined;
        const blind = await searchProblem(this.context, page, this.plan.openings, step, reference, original);
        if (blind) await refuse(blind);
      }
    }
    const tokens = await pageTokens(page).catch(() => new Set<string>());
    const statuses: number[] = [];
    const listen = (response: { request(): { method(): string }; status(): number }) => {
      if (!['GET', 'HEAD'].includes(response.request().method())) statuses.push(response.status());
    };
    // Todo pudo cambiar mientras se pedía permiso o se abría la ficha: se vuelve a mirar pegado al clic. Aún no ha podido salir nada.
    const late = await mismatch(page, step).catch(() => 'screen_changed');
    if (late) await refuse(late);
    if (signal.aborted) await refuse('cancelled');
    const withdrawn = await store.stillPermitted(role, scope, { flowId: this.flowId, digest: this.plan.digest }, actionIndex)
      .then(() => undefined, (error: unknown) => (error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'permission_failed'));
    if (withdrawn) await refuse(withdrawn);
    log.add(operationId, 'enviada', { antes: before });
    page.on('response', listen);
    gate.arm(step, { reference, tokens });
    let settled: Settled;
    try {
      await page.locator(step.selector).click({ noWaitAfter: true, timeout: 5000 }).catch(() => undefined);
      settled = await settle(page, step, gate, statuses, answerMs, reference);
    } catch { settled = { state: 'incierta', detail: { motivo: 'interrumpida' } }; }
    finally { gate.disarm(); page.off('response', listen); }

    const after = await capture(page, folder, `operacion-${operationId}-despues`).catch(() => null);
    const receipt = step.result.receipt && settled.state === 'confirmada'
      ? normalText(await page.locator(step.result.receipt).first().innerText({ timeout: 3000 }).catch(() => '')) : '';
    const made = step.creates && settled.state === 'confirmada' ? gate.created : undefined;
    const known = made && 'id' in made && alreadyKnown(log.related(scope).filter(item => item.operationId !== operationId), scope.origin, made.id);
    log.add(operationId, settled.state, { ...settled.detail, ...(receipt ? { folio: keptId(receipt) } : {}),
      ...(made && 'id' in made ? { creado: keptId(made.id) } : {}), despues: after });
    if (settled.state === 'fallida') {
      this.seen = { expected: safeText(step.result.success), observed: await this.text(step.result.selector) };
      throw new Stop('falla', 'system_refused');
    }
    if (settled.state !== 'confirmada') throw unsure(settled.state === 'rechazada' ? String(settled.detail.motivo) : `operation_${settled.state}`);
    if (step.creates && made) {
      const problem = 'problem' in made ? made.problem : known ? 'created_id_known' : undefined;
      this.made.set(step.creates.name, 'id' in made && !problem ? { id: made.id, operationId, reference, holder: step.object!.value, creates: step.creates, used: new Set() } : { problem: problem! });
      if (problem) throw unsure(problem);
    }
    if (step.capture) {
      const value = await look(page, step.capture.selector);
      if (!value || value.length > 120) throw unsure('capture_not_readable');
      this.values.set(step.capture.name, value);
      this.origins.set(step.capture.name, operationId);
    }
  }
}

export const stepDigest = (step: EffectStep) => createHash('sha256').update(JSON.stringify(step)).digest('hex');

export async function runFlow(context: FlowContext, plan: FlowPlan, flowId: string): Promise<FlowReport> {
  if (!await signSeen(context)) throw new FlowPlanError('test_sign_missing', 'Ya no se ve el aviso de que es un sistema de pruebas. No se ha hecho nada.');
  return withGuardedPage(context, plan.openings, async (page, gate) => {
    const run = new FlowRun(page, gate, context, plan, flowId);
    const casos: CaseReport[] = [];
    for (let position = 0; position < plan.cases.length; position += 1) {
      // Fuera de este equipo, una duda para la prueba entera: lo que sigue podría agravarla.
      const doubt = context.site && context.log.list(context.scope.projectId, flowId).some(item => item.state === 'incierta' || item.state === 'parcial');
      const { caseId, steps } = plan.cases[position];
      casos.push(doubt ? { caso: caseId, resultado: 'sin_comprobar', motivo: 'stopped_by_doubt', sin_ejecutar: steps.length } : await run.runCase(position));
    }
    return { casos, cambios_impedidos: [...new Set(gate.stopped)], pasos: run.traces };
  });
}

/** ¿Es la misma operación, además de llevar la referencia? Compara las celdas que el caso declaró. */
async function rowMatches(row: Locator, { amount, target }: NonNullable<EffectStep['lookup']>, wanted: Pick<Operation, 'amount' | 'currency' | 'data'>): Promise<boolean> {
  const cell = async (selector: string) => (await row.locator(selector).count() === 1 ? normalText(await row.locator(selector).innerText()) : '');
  if (amount && (wanted.amount === null || readAmount(await cell(amount), wanted.currency!) !== cents(wanted.amount))) return false;
  if (!target) return true;
  const about = wanted.data.destino ?? wanted.data.objeto;
  return about !== undefined && safeText(await cell(target)) === about;
}

/** Una reversa sin referencia propia se busca en la fila de lo que revierte. */
const searched = (operation: Pick<Operation, 'reference'>, original: Operation | undefined, step: EffectStep) => (step.reference || !original ? operation.reference : original.reference);

/**
 * Antes de mover dinero fuera de este equipo: ¿sabría QAP encontrarlo después? Que la lista cargue no basta, porque podría
 * estar filtrada. Tiene que aparecer un movimiento que ya existe, con sus celdas legibles, y no la referencia nueva.
 */
async function searchProblem(context: FlowContext, page: Page, openings: readonly string[], step: EffectStep, reference: string, original: Operation | undefined): Promise<string | undefined> {
  const { lookup } = step;
  if (!lookup) return 'search_not_proven';
  try {
    const session = await page.context().storageState();
    return await withGuardedPage({ ...context, session }, openings, async view => {
      const response = await view.goto(lookup.url, { waitUntil: 'load' });
      if (!response?.ok() || view.url() !== lookup.url) return 'search_not_proven';
      const rows = view.locator(lookup.rows);
      await rows.first().waitFor({ state: 'visible', timeout: 5000 });
      if (step.reference && await rows.filter({ hasText: reference }).count() > 0) return 'search_not_proven';
      const text = normalText(lookup.known ?? '');
      // El movimiento conocido, en una celda entera: «P-200» no es «P-2001».
      const known = rows.filter(original ? { hasText: original.reference } : { has: view.getByText(text, { exact: true }) });
      if ((!original && !text) || await known.count() !== 1) return 'search_not_proven';
      const read = async (selector: string) => (await known.locator(selector).count() === 1 ? normalText(await known.locator(selector).innerText()) : '');
      if (!await read(lookup.status) || (lookup.target && !await read(lookup.target))) return 'search_not_proven';
      if (lookup.amount && readAmount(await read(lookup.amount), step.amount?.currency ?? original?.currency ?? '') === undefined) return 'search_not_proven';
      // Si ya dice «Revertido», después no probaría que se revirtió ahora.
      return original && (!await rowMatches(known, lookup, original) || await rowDone(known, lookup.status, lookup.success)) ? 'search_not_proven' : undefined;
    });
  } catch (error) { return context.signal.aborted ? 'cancelled' : error instanceof FlowPlanError ? error.code : 'search_not_proven'; }
}

/** El aviso de que es un sistema de pruebas, tal como se lee ahora. */
export async function readNotice(context: Pick<FlowContext, 'session' | 'scope' | 'signal' | 'browserArgs'>, address: string, selector: string): Promise<string | undefined> {
  return withGuardedPage(context, [], async page => {
    const response = await page.goto(address, { waitUntil: 'load' }).catch(() => null);
    return response?.ok() ? look(page, selector).catch(() => undefined) : undefined;
  });
}
const signSeen = async (context: FlowContext) => {
  const sign = context.site?.sign;
  return sign?.kind !== 'aviso' || await readNotice(context, new URL(sign.page, context.scope.origin).href, sign.selector) === sign.text;
};

/**
 * Busca, sin cambiar nada, las operaciones que quedaron en duda. Solo las da por hechas una fila con la referencia
 * única que puso QAP, con la celda del estado exactamente como se declaró y sin otra que la contradiga. No encontrarla no prueba que no llegara, y otro estado
 * hay que mirarlo: en los dos casos siguen en duda. Fuera de este equipo lo intenta varias veces, porque el sistema puede tardar en anotarla.
 */
export async function checkUncertain(context: Pick<FlowContext, 'session' | 'scope' | 'signal' | 'log' | 'folder' | 'browserArgs'>, operations: readonly Operation[],
  steps: ReadonlyMap<string, EffectStep>, openings: readonly string[], waits: readonly number[] = [0]): Promise<void> {
  const { log, scope } = context;
  const external = !isLocal(scope.origin);
  for (const wait of waits) {
    const all = log.related(scope);
    const pending = operations.flatMap(({ operationId }) => {
      const operation = all.find(item => item.operationId === operationId);
      const step = operation && steps.get(operation.stepDigest);
      const original = operation?.reverts ? all.find(item => item.operationId === operation.reverts) : undefined;
      return operation?.state === 'incierta' && step?.lookup && (step.reference || (external && original)) && !step.lookup.url.includes('{{') ? [{ operation, step, original, lookup: step.lookup }] : [];
    });
    if (pending.length === 0) return;
    if (wait) await pause(wait, undefined, { signal: context.signal });
    await withGuardedPage(context, openings, async page => {
      for (const { operation, step, original, lookup } of pending) {
        const reference = searched(operation, original, step);
        const last = operation.events.at(-1)!.detail;
        // Cada búsqueda queda anotada, sin perder por qué quedó en duda.
        const still = (busqueda: string) => { if (external) log.add(operation.operationId, 'incierta', { motivo: last.motivo ?? 'no_answer', busqueda }); };
        const response = await page.goto(lookup.url, { waitUntil: 'load' }).catch(() => null);
        if (!response?.ok() || (external && page.url() !== lookup.url)) { still('lista_no_disponible'); continue; }
        await page.locator(lookup.rows).first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
        const rows = page.locator(lookup.rows).filter({ hasText: reference });
        const count = await rows.count();
        if (count !== 1) { still(count ? 'varias_filas' : 'no_aparece'); continue; }
        const row = normalText(await rows.innerText());
        const encontrado = safeKeeping(row, [reference], ROW_MAX);
        const same = await rowMatches(rows, lookup, original ?? operation);
        if (!same || !await rowDone(rows, lookup.status, lookup.success)) {
          const motivo = same ? 'found_not_done' : 'found_different';
          if (external || last.encontrado !== encontrado) log.add(operation.operationId, 'incierta', { motivo, encontrado, ...(external ? { busqueda: motivo } : {}) });
          continue;
        }
        log.add(operation.operationId, 'confirmada', { motivo: 'found_by_reference', encontrado,
          despues: await capture(page, context.folder, `operacion-${operation.operationId}-comprobada`).catch(() => null) });
      }
    });
  }
}
