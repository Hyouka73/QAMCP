import { createHash } from 'node:crypto';

import type { ServiceTestCaseRecord } from '@qap/shared';

import { redactCredentials } from '../application/credential-text.js';
import { sanitizeDossierText } from '../application/discovery-dossier.js';
import type { Effect } from '../roles/policy.js';

/** Una petición de cambio que la acción necesita. Cada una puede salir una sola vez. */
export interface RequestSpec {
  readonly method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  /** Campos del cuerpo (con puntos para anidar) que deben llevar el importe y el destino autorizados. */
  readonly amountField?: string;
  readonly destinationField?: string;
  /** Dispersión: lista de destinatarios, y campos del importe y del destino de cada uno. Solo con cuerpo JSON. */
  readonly listField?: string;
  readonly itemAmountField?: string;
  readonly itemDestinationField?: string;
}

/** Un texto que QAP lee en pantalla y que debe coincidir con lo autorizado. */
export interface Reading { readonly selector: string; readonly value: string }

export interface Recipient { readonly destination: string; readonly amount: string }

export interface EffectStep {
  readonly type: 'effect';
  readonly effect: Effect;
  readonly selector: string;
  readonly label: string;
  readonly amount?: Reading & { readonly currency: string };
  readonly destination?: Reading;
  readonly object?: Reading;
  /** Una fila en pantalla por destinatario, con su cuenta y su importe. */
  readonly recipients?: { readonly selector: string; readonly list: readonly Recipient[] };
  readonly requests: readonly RequestSpec[];
  readonly result: { readonly selector: string; readonly success: string; readonly failure?: string; readonly receipt?: string; readonly rows?: string };
  /** Campo donde QAP escribe su referencia, para reconocer después la operación. */
  readonly reference?: string;
  readonly lookup?: { readonly url: string; readonly rows: string };
  /** Dato que otro paso usará como {{nombre}}. */
  readonly capture?: { readonly name: string; readonly selector: string };
  /** Nombre de la captura de la operación que se revierte. */
  readonly reverts?: string;
}
export type FlowStep = EffectStep
  | { readonly type: 'navigate'; readonly url: string }
  | { readonly type: 'fill' | 'select'; readonly selector: string; readonly value: string }
  | { readonly type: 'click' | 'waitFor'; readonly selector: string }
  | { readonly type: 'assert'; readonly selector: string; readonly assertion_type: 'contains' | 'equals' | 'visible' | 'exists'; readonly expected: string };

export interface FlowCase { readonly caseId: string; readonly title: string; readonly steps: readonly FlowStep[] }
export interface PlannedAction { readonly caseId: string; readonly stepIndex: number; readonly step: EffectStep }
export interface FlowPlan { readonly cases: readonly FlowCase[]; readonly actions: readonly PlannedAction[]; readonly digest: string }

export class FlowPlanError extends Error {
  constructor(readonly code: string, readonly detail: string) { super(code); }
}

const MAX_ACTIONS = 25;
const MAX_CASES = 10;
const MAX_RECIPIENTS = 100;
const SHOWN_RECIPIENTS = 15;
const APPROVED = new Set(['approved', 'pass', 'fail', 'not_run', 'technical_error', 'human_accepted']);

/* ---------- Tipo de acción ---------- */

/** De más a menos delicado. Cada patrón se busca en la etiqueta y en la dirección, sin acentos. */
const KINDS: readonly (readonly [Effect, RegExp])[] = [
  ['dispersar', /dispers|payout|masiv|nomina|payroll/],
  ['pagar', /\bpag(?:a|o|u)|cobr|abon|liquid|deposit|transf|retir|\bpay|charge/],
  ['revertir', /revers|revert|reembols|devol|devuel|refund|\banul|chargeback|\bvoid/],
  ['borrar', /elimin|borr|suprim|\bquitar|delet|remov|\bcancel|dar de baja/],
  ['enviar', /envi|mandar|notific|\bsend|\bemail|correo/],
  ['modificar', /guard|edit|actualiz|modific|cambi|\bsave|updat/],
  ['crear', /crea|nuev|\balta|registr|agreg|anad|\badd\b|\bnew\b/],
];
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[-_/]+/g, ' ');

/** El tipo más delicado que sugieren las señales, o `unknown`. Una reversa nombra el pago, pero no es un pago. */
export function classifyEffect(...signals: readonly string[]): Effect | 'unknown' {
  const text = signals.map(plain).join(' | ');
  const found = KINDS.filter(([, pattern]) => pattern.test(text)).map(([kind]) => kind);
  const reversal = found.includes('revertir') || (found.includes('pagar') && /\bcancel|elimin|borr/.test(text));
  return (reversal && !found.includes('dispersar') ? 'revertir' : found[0]) ?? 'unknown';
}
const severity = (effect: Effect) => KINDS.length - KINDS.findIndex(([kind]) => kind === effect);

/** Lo que delata el tipo de una acción: su botón y las peticiones que hace. */
export const effectSignals = (label: string, requests: readonly RequestSpec[]) =>
  [label, ...requests.map(item => (item.method === 'DELETE' ? `eliminar ${item.path}` : item.path))];

/** Lo declarado vale si es al menos tan delicado como lo que QAP reconoce. */
export function effectMatches(declared: Effect, ...signals: readonly string[]): boolean {
  const seen = classifyEffect(...signals);
  return seen !== 'unknown' && (seen === declared || (severity(declared) > severity(seen) && seen !== 'revertir'));
}

/* ---------- Importes y textos ---------- */

/** Céntimos de un importe canónico («500.00»). */
export function cents(value: string): bigint | undefined {
  const match = /^(\d{1,15})(?:\.(\d{1,2}))?$/.exec(value);
  return match ? BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0')) : undefined;
}
export const canonicalAmount = (total: bigint) => `${total / 100n}.${String(total % 100n).padStart(2, '0')}`;

/** Importe que se ve en pantalla. Si admite dos lecturas, otra moneda o varios números, no vale. */
export function readAmount(text: string, currency: string): bigint | undefined {
  const codes = text.match(/\b[A-Z]{3}\b/g) ?? [];
  if (codes.some(code => code !== currency)) return undefined;
  const symbol = /[€£¥]/.exec(text)?.[0];
  if (symbol && ({ '€': 'EUR', '£': 'GBP', '¥': 'JPY' } as Record<string, string>)[symbol] !== currency) return undefined;
  if (/[-−(]\s*[$€£¥]?\s*\d/.test(text)) return undefined;
  const numbers = text.match(/\d[\d.,' \u00A0\u202F]*/g) ?? [];
  if (numbers.length !== 1) return undefined;
  const number = numbers[0].replace(/[' \u00A0\u202F]/g, '').replace(/[.,]$/, '');
  const decimal = /^(.*)[.,](\d{1,2})$/.exec(number);
  const whole = decimal ? decimal[1] : number;
  // «1,234» sin decimales puede ser mil doscientos o uno con doscientos: no se adivina.
  if (!decimal && /[.,]/.test(whole)) return undefined;
  if (!/^\d+$/.test(whole) && !/^\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*$/.test(whole)) return undefined;
  if (decimal && /[.,]/.test(whole) && whole.includes(number[decimal[1].length])) return undefined;
  return cents(`${whole.replace(/[.,]/g, '')}.${decimal ? decimal[2] : '00'}`);
}

/** ¿Hay en la pantalla una fila para cada destinatario, con su cuenta y su importe, y ninguna más? */
export function rowsMatch(rows: readonly string[], list: readonly Recipient[], currency: string): boolean {
  const left = [...rows];
  return rows.length === list.length && list.every(({ destination, amount }) => {
    const at = left.findIndex(row => {
      const place = row.indexOf(destination);
      const around = `${row[place - 1] ?? ' '}${row[place + destination.length] ?? ' '}`;
      return place >= 0 && !/[\p{L}\d]/u.test(around) && readAmount(`${row.slice(0, place)} ${row.slice(place + destination.length)}`, currency) === cents(amount);
    });
    if (at < 0) return false;
    left.splice(at, 1);
    return true;
  });
}

/** Cuentas, tarjetas y CLABE: solo los 4 últimos dígitos. */
export const maskNumbers = (text: string) => text.replace(/\d(?:[ -]?\d){7,}/g, run => `••••${run.replace(/\D/g, '').slice(-4)}`);
export const normalText = (text: string) => text.replace(/\s+/g, ' ').trim();
/** Texto que puede ir al registro o al formulario. */
export const safeText = (text: string, max = 160) => maskNumbers(sanitizeDossierText(redactCredentials(normalText(text)).text, max) ?? '');

/* ---------- Del caso aprobado a la lista ---------- */

type Raw = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Raw => value !== null && typeof value === 'object' && !Array.isArray(value);

class Reader {
  constructor(private readonly where: string, private readonly raw: Raw) {}
  private refuse(name: string): never { throw new FlowPlanError('flow_step_invalid', `${this.where}: revisa «${name}».`); }
  known(...names: readonly string[]): void {
    for (const name of Object.keys(this.raw)) if (!names.includes(name)) this.refuse(name);
  }
  has(name: string): boolean { return this.raw[name] !== undefined; }
  text(name: string, max = 300): string {
    const value = this.raw[name];
    if (typeof value !== 'string' || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) return this.refuse(name);
    return value;
  }
  optional(name: string, max?: number): string | undefined { return this.has(name) ? this.text(name, max) : undefined; }
  one<T extends string>(name: string, allowed: readonly T[]): T { return allowed.find(item => item === this.raw[name]) ?? this.refuse(name); }
  child(name: string): Reader {
    const value = this.raw[name];
    return isRecord(value) ? new Reader(`${this.where}, «${name}»`, value) : this.refuse(name);
  }
  children(name: string, max = 5): Reader[] {
    const value = this.raw[name];
    if (!Array.isArray(value) || value.length === 0 || value.length > max || !value.every(isRecord)) return this.refuse(name);
    return value.map(item => new Reader(`${this.where}, «${name}»`, item));
  }
  address(name: string, origin: string): string {
    try {
      const url = new URL(this.text(name, 2000), origin);
      if (url.origin === origin && !url.username && !url.password) return url.href.replace(/%7B%7B([a-z0-9_]+)%7D%7D/gi, '{{$1}}');
    } catch { /* No es una dirección. */ }
    return this.refuse(name);
  }
  fail(name: string): never { return this.refuse(name); }
}
const compact = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;

function reading(reader: Reader): Reading {
  reader.known('selector', 'value');
  return { selector: reader.text('selector'), value: reader.text('value', 120) };
}

function parseEffect(reader: Reader, origin: string, effects: readonly Effect[]): EffectStep {
  reader.known('type', 'effect', 'selector', 'label', 'amount', 'destination', 'object', 'recipients', 'requests', 'result', 'reference', 'lookup', 'capture', 'reverts');
  const effect = reader.one('effect', effects);
  const money = effect === 'pagar' || effect === 'dispersar';
  const amount = reader.has('amount') ? reader.child('amount') : undefined;
  amount?.known('selector', 'value', 'currency');
  const result = reader.child('result');
  result.known('selector', 'success', 'failure', 'receipt', 'rows');
  const recipients = reader.has('recipients') ? reader.child('recipients') : undefined;
  recipients?.known('selector', 'list');
  const lookup = reader.has('lookup') ? reader.child('lookup') : undefined;
  lookup?.known('url', 'rows');
  const capture = reader.has('capture') ? reader.child('capture') : undefined;
  capture?.known('name', 'selector');
  const step: EffectStep = compact({
    type: 'effect' as const, effect, selector: reader.text('selector'), label: reader.text('label', 60),
    amount: amount && { selector: amount.text('selector'), value: amount.text('value', 20), currency: amount.text('currency', 3) },
    destination: reader.has('destination') ? reading(reader.child('destination')) : undefined,
    object: reader.has('object') ? reading(reader.child('object')) : undefined,
    recipients: recipients && { selector: recipients.text('selector'), list: recipients.children('list', MAX_RECIPIENTS).map(item => {
      item.known('destination', 'amount');
      return { destination: item.text('destination', 60), amount: item.text('amount', 20) };
    }) },
    requests: reader.children('requests').map(item => {
      item.known('method', 'path', 'amountField', 'destinationField', 'listField', 'itemAmountField', 'itemDestinationField');
      const path = item.text('path', 300);
      if (!path.startsWith('/') || /[?#]/.test(path)) item.fail('path');
      return compact({ method: item.one('method', ['POST', 'PUT', 'PATCH', 'DELETE']), path, amountField: item.optional('amountField', 80),
        destinationField: item.optional('destinationField', 80), listField: item.optional('listField', 80), itemAmountField: item.optional('itemAmountField', 80),
        itemDestinationField: item.optional('itemDestinationField', 80) });
    }),
    result: compact({ selector: result.text('selector'), success: result.text('success', 120), failure: result.optional('failure', 120), receipt: result.optional('receipt'), rows: result.optional('rows') }),
    reference: reader.optional('reference'),
    lookup: lookup && { url: lookup.address('url', origin), rows: lookup.text('rows') },
    capture: capture && { name: capture.text('name', 30), selector: capture.text('selector') },
    reverts: reader.optional('reverts', 30),
  });
  if (step.amount && (cents(step.amount.value) === undefined || !/^[A-Z]{3}$/.test(step.amount.currency))) reader.fail('amount');
  if (step.capture && !/^[a-z][a-z0-9_]*$/.test(step.capture.name)) reader.fail('capture');
  // Sin saber cuánto y a quién, o sin poder comprobarlo en lo que sale, no se mueve dinero.
  if (money && !step.amount) reader.fail('amount');
  if (effect === 'pagar' && (!step.destination || !step.requests.some(item => item.amountField && item.destinationField))) reader.fail('requests');
  if (effect === 'dispersar' && (!step.recipients || !step.requests.some(item => item.listField))) reader.fail('requests');
  if (step.recipients) {
    const { list } = step.recipients;
    const parts = list.map(item => cents(item.amount));
    if (new Set(list.map(item => item.destination)).size !== list.length || !step.amount ||
        parts.some(part => part === undefined) || parts.reduce<bigint>((sum, part) => sum + part!, 0n) !== cents(step.amount.value)) reader.fail('recipients');
  }
  if (['revertir', 'borrar', 'enviar'].includes(effect) && !step.object && !step.destination) reader.fail('object');
  if (step.requests.some(item => ((item.amountField || item.listField) && !step.amount) || (item.destinationField && !step.destination) ||
      (item.listField && (!step.recipients || !item.itemAmountField || !item.itemDestinationField)))) reader.fail('requests');
  if (!effectMatches(effect, ...effectSignals(step.label, step.requests))) {
    throw new FlowPlanError('effect_kind_mismatch', `Paso «${safeText(step.label, 60)}»: QAP reconoce «${classifyEffect(...effectSignals(step.label, step.requests))}», no «${effect}».`);
  }
  return step;
}

function parseStep(raw: Raw, where: string, origin: string, effects: readonly Effect[]): FlowStep {
  const reader = new Reader(where, raw);
  const type = reader.one('type', ['effect', 'navigate', 'fill', 'select', 'click', 'waitFor', 'assert']);
  if (type === 'effect') return parseEffect(reader, origin, effects);
  if (type === 'navigate') { reader.known('type', 'url'); return { type, url: reader.address('url', origin) }; }
  if (type === 'fill' || type === 'select') { reader.known('type', 'selector', 'value'); return { type, selector: reader.text('selector'), value: reader.text('value', 500) }; }
  if (type === 'assert') {
    reader.known('type', 'selector', 'assertion_type', 'expected');
    const assertion = reader.has('assertion_type') ? reader.one('assertion_type', ['contains', 'equals', 'visible', 'exists']) : 'contains';
    return { type, selector: reader.text('selector'), assertion_type: assertion,
      expected: assertion === 'contains' || assertion === 'equals' ? reader.text('expected') : reader.optional('expected') ?? '' };
  }
  reader.known('type', 'selector', 'timeout');
  return { type, selector: reader.text('selector') };
}

/** Nadie debe autorizar lo que no ve. */
export const hidesText = (...shown: readonly unknown[]): boolean => /\[(?:REDACTED|DATO PERSONAL)/i.test(JSON.stringify(shown));

/** ¿Cambia datos este caso? Entonces solo se ejecuta como flujo, nunca como una prueba normal. */
export const hasEffects = (steps: readonly Raw[]): boolean => steps.some(step => step.type === 'effect');

/** Pasos de un caso, comprobados uno a uno. Lanza `FlowPlanError` si alguno no vale. */
export const parseSteps = (caseId: string, steps: readonly Raw[], origin: string, effects: readonly Effect[]): FlowStep[] =>
  steps.map((raw, index) => parseStep(raw, `Caso ${caseId}, paso ${index + 1}`, origin, effects));

const usedNames = (value: unknown): string[] => [...JSON.stringify(value).matchAll(/\{\{([^}]*)\}\}/g)].map(match => match[1]);

/** La lista sale de los casos que la persona ya aprobó; aquí no entra ningún otro texto de la IA. */
export function planFlow(records: readonly ServiceTestCaseRecord[], origin: string, effects: readonly Effect[]): FlowPlan {
  if (records.length === 0 || records.length > MAX_CASES) throw new FlowPlanError('flow_size_invalid', `Un flujo lleva entre 1 y ${MAX_CASES} casos.`);
  const captured = new Set<string>();
  const cases = records.map((item): FlowCase => {
    if (!APPROVED.has(item.conformity_status) || !item.confirmed_at) throw new FlowPlanError('case_not_approved', `El caso ${item.case_id} no está aprobado.`);
    if (hidesText(item.title, item.steps)) throw new FlowPlanError('case_text_hidden', `El caso ${item.case_id} tiene texto tapado. Escríbelo de otra forma y apruébalo de nuevo.`);
    const steps = parseSteps(item.case_id, item.steps, origin, effects).map((step, index) => {
      const needs = usedNames(step);
      if (step.type === 'effect' && step.reverts) needs.push(step.reverts);
      for (const name of needs) if (!captured.has(name)) throw new FlowPlanError('flow_value_unknown', `Caso ${item.case_id}, paso ${index + 1}: nada anterior guarda «${safeText(name, 30)}».`);
      if (step.type === 'effect' && step.capture) {
        if (captured.has(step.capture.name)) throw new FlowPlanError('flow_value_repeated', `«${step.capture.name}» se guarda dos veces.`);
        captured.add(step.capture.name);
      }
      return step;
    });
    if (steps[0]?.type !== 'navigate') throw new FlowPlanError('flow_step_invalid', `Caso ${item.case_id}: el primer paso debe abrir una pantalla.`);
    return { caseId: item.case_id, title: item.title, steps };
  });
  const actions = cases.flatMap(item => item.steps.flatMap((step, stepIndex) => step.type === 'effect' ? [{ caseId: item.caseId, stepIndex, step }] : []));
  if (actions.length === 0 || actions.length > MAX_ACTIONS) throw new FlowPlanError('flow_size_invalid', `Un flujo lleva entre 1 y ${MAX_ACTIONS} acciones.`);
  const digest = createHash('sha256').update(JSON.stringify([origin, records.map(item => [item.case_id, item.version, item.steps])])).digest('hex');
  return { cases, actions, digest };
}

/** Las acciones, con los números enmascarados, tal como las lee la persona. */
export function describeActions(plan: FlowPlan): string {
  const from = new Map<string, number>();
  const lines = plan.actions.map(({ step }, index) => {
    const shown = (text: string) => {
      const name = /^\{\{(.+)\}\}$/.exec(text)?.[1];
      return name ? `lo obtenido en la acción ${from.get(name)}` : `«${safeText(text, 60)}»`;
    };
    const parts = [`${index + 1}. ${step.effect.toUpperCase()}`, `botón ${shown(step.label)}`];
    if (step.amount) parts.push(`${step.effect === 'dispersar' ? 'total ' : ''}${canonicalAmount(cents(step.amount.value)!)} ${step.amount.currency}`);
    if (step.recipients) {
      const { list } = step.recipients;
      parts.push(`${list.length} destinatario(s): ${list.slice(0, SHOWN_RECIPIENTS).map(item => `${shown(item.destination)} ${canonicalAmount(cents(item.amount)!)}`).join(', ')}` +
        (list.length > SHOWN_RECIPIENTS ? ` y ${list.length - SHOWN_RECIPIENTS} más` : ''));
    }
    if (step.destination) parts.push(`a ${shown(step.destination.value)}`);
    if (step.object) parts.push(`sobre ${shown(step.object.value)}`);
    if (step.reverts) parts.push(`revierte la acción ${from.get(step.reverts)}`);
    if (step.effect === 'enviar' || step.effect === 'dispersar' || step.effect === 'borrar') parts.push('puede que no se pueda deshacer');
    if (step.capture) from.set(step.capture.name, index + 1);
    return parts.join(' · ');
  });
  const totals = new Map<string, bigint>();
  for (const { step } of plan.actions) if (step.amount && step.effect !== 'revertir') totals.set(step.amount.currency, (totals.get(step.amount.currency) ?? 0n) + cents(step.amount.value)!);
  if (totals.size) lines.push(`Dinero que se moverá como máximo: ${[...totals].map(([currency, total]) => `${canonicalAmount(total)} ${currency}`).join(', ')}.`);
  const text = lines.join('\n');
  if (hidesText(text)) throw new FlowPlanError('case_text_hidden', 'La lista de acciones tiene texto que QAP tapa porque parece un secreto. Escríbelo de otra forma.');
  // Dos cuentas distintas que se ven iguales no se podrían distinguir al autorizar.
  const places = new Set(plan.actions.flatMap(({ step }) => [...(step.destination ? [step.destination.value] : []), ...(step.recipients?.list.map(item => item.destination) ?? [])]));
  if (new Set([...places].map(place => safeText(place, 60))).size !== places.size) throw new FlowPlanError('destinations_look_alike', 'Hay destinos distintos que terminan igual, y la persona no podría distinguirlos. Sepáralos en pruebas distintas.');
  return text;
}
