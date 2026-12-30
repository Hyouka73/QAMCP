import { createHash } from 'node:crypto';

import { redactCredentials, redactSensitiveTexts, type ServiceTestCaseRecord } from '@qap/shared';

import { sanitizeDossierText } from '../application/discovery-dossier.js';
import type { Effect } from '../roles/policy.js';

import { isBankName, isContactName, isCurrencyName, isFolioName, isKindField, isMoneyField, isMoneyName, isPaperName, isPlaceName, movesMoney, readRisk, type NamedValue } from './read-guard.js';

/**
 * Una petición de cambio que la acción necesita. Cada una puede salir una sola vez, y solo si lleva exactamente los
 * campos que se declaran aquí, que son los que lee la persona. Uno de más, de menos o con otro valor la frena.
 */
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
  /** El único campo que puede decir la moneda, y solo la autorizada: «MXN» o su número, 484. Hace falta si la pantalla solo enseña un signo como «$». */
  readonly currencyField?: string;
  /** Campo con la referencia que escribe QAP. */
  readonly referenceField?: string;
  /** Los demás campos, con su valor exacto. */
  readonly fields?: Readonly<Record<string, string>>;
  /** Códigos técnicos contra envíos falsos. Cambian cada vez: tienen que ser los que la página ya tenía antes de pulsar. */
  readonly tokenFields?: readonly string[];
}

/** Un texto que QAP lee en pantalla y que debe coincidir con lo autorizado. */
export interface Reading { readonly selector: string; readonly value: string }

/** A quién va: un valor fijo, o lo que creó otra acción de la misma prueba. En ese caso `value` está vacío hasta que QAP lo comprueba. */
export interface Destination extends Reading { readonly created?: string }

/** Lo que una acción da de alta, para pagarlo después. Su identificador solo sale de la respuesta a la petición autorizada. */
export interface Creation {
  readonly name: string;
  /** Qué es, para la lista: «crédito». */
  readonly what: string;
  /** Campos de la respuesta con el identificador y con la referencia que puso QAP. */
  readonly idField: string;
  readonly referenceField: string;
  /** Texto fijo y un `#` por cifra: «CR-#####». */
  readonly format: string;
  /** Su ficha, y dónde dice cada dato. */
  readonly record: { readonly url: string; readonly id: string; readonly reference: string; readonly holder: string;
    /** Uno de los dos, al menos: «Sin pagos», o el saldo con el importe entero del alta. */
    readonly payments?: Reading; readonly balance?: Reading };
}

export interface Recipient { readonly destination: string; readonly amount: string }

export interface EffectStep {
  readonly type: 'effect';
  readonly effect: Effect;
  readonly selector: string;
  readonly label: string;
  readonly amount?: Reading & { readonly currency: string };
  readonly destination?: Destination;
  /** Sobre qué. En un envío puede ser lo que creó otra acción. */
  readonly object?: Destination;
  /** Una fila en pantalla por destinatario, con su cuenta y su importe. */
  readonly recipients?: { readonly selector: string; readonly list: readonly Recipient[] };
  readonly requests: readonly RequestSpec[];
  readonly result: { readonly selector: string; readonly success: string; readonly failure?: string; readonly receipt?: string;
    /** Una fila por destinatario, y la celda de su estado, que debe decir exactamente `success`. */
    readonly rows?: string; readonly rowStatus?: string };
  /** Campo donde QAP escribe su referencia, para reconocer después la operación. */
  readonly reference?: string;
  /** Dónde buscarla después, qué celda de su fila es el estado y qué dice, exactamente, cuando se hizo. */
  readonly lookup?: { readonly url: string; readonly rows: string; readonly status: string; readonly success: string;
    /** Celdas del importe y de a quién o sobre qué: si se dicen, también tienen que coincidir. */
    readonly amount?: string; readonly target?: string;
    /** Un movimiento que ya está en esa lista. Encontrarlo prueba que la búsqueda funciona. */
    readonly known?: string };
  /** Dato que otro paso usará como {{nombre}}. */
  readonly capture?: { readonly name: string; readonly selector: string };
  readonly creates?: Creation;
  /** Nombre de la captura de la operación que se revierte. */
  readonly reverts?: string;
}
export type FlowStep = EffectStep
  | { readonly type: 'navigate'; readonly url: string }
  | { readonly type: 'fill' | 'select'; readonly selector: string; readonly value: string }
  | { readonly type: 'click' | 'waitFor'; readonly selector: string }
  | { readonly type: 'assert'; readonly selector: string; readonly assertion_type: 'contains' | 'equals' | 'visible' | 'exists'; readonly expected: string; readonly whole_text?: true };

export interface FlowCase { readonly caseId: string; readonly title: string; readonly steps: readonly FlowStep[] }
export interface PlannedAction { readonly caseId: string; readonly stepIndex: number; readonly step: EffectStep }
export interface FlowPlan { readonly cases: readonly FlowCase[]; readonly actions: readonly PlannedAction[]; readonly digest: string;
  /** Pantallas cuyo nombre parece una acción. Se enseñan, y solo esas se pueden abrir. */
  readonly openings: readonly string[] }

export class FlowPlanError extends Error {
  constructor(readonly code: string, readonly detail: string) { super(code); }
}

const MAX_ACTIONS = 25;
const MAX_CASES = 10;
const MAX_RECIPIENTS = 100;
const MAX_SHOWN = 120;
/** Lo que no cabe en el formulario no se puede leer, así que tampoco aceptar. */
const MAX_LIST = 8000;
const APPROVED = new Set(['approved', 'pass', 'fail', 'not_run', 'technical_error', 'human_accepted']);

/* ---------- Tipo de acción ---------- */

/** De más a menos delicado. Cada patrón se busca en la etiqueta y en la dirección, sin acentos. */
const KINDS: readonly (readonly [Effect, RegExp])[] = [
  ['dispersar', /dispers|payout|masiv|nomina|payroll/],
  ['pagar', /\bpag(?:a|o|u)|cobr|abon|liquid|deposit|transf|retir|\bpay|charge|[a-z]pagos?\b|payments?\b|acredit(?!ad[oa])|creditar(?!ch)|debitar/],
  ['revertir', /revers|revert|reembols|devol|devuel|refund|\banul|chargeback|\bvoid/],
  ['borrar', /elimin|borr|suprim|\bquitar|delet|remov|\bcancel|dar de baja/],
  ['enviar', /envi|mandar|notific|\bsend|\bemail|correo/],
  // «Crédito» lleva dentro «edit», pero no es editar.
  ['modificar', /guard|(?<!cr)edit|(?<!exp|m)edicion|actualiz|modific|cambi|\bsave|updat/],
  ['crear', /crea|nuev|\balta|registr|agreg|anad|\badd\b|\bnew\b/],
];
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[-_/]+/g, ' ');

/** El tipo más delicado que sugieren las señales, o `unknown`. Una reversa nombra el pago, pero no es un pago. */
export function classifyEffect(...signals: readonly string[]): Effect | 'unknown' {
  // «hacerPago» también se lee como «hacer pago».
  const text = signals.flatMap(signal => [signal, signal.replace(/(\p{Ll}|\d)(?=\p{Lu})/gu, '$1 ')]).map(plain).join(' | ');
  const found = KINDS.filter(([, pattern]) => pattern.test(text)).map(([kind]) => kind);
  const reversal = found.includes('revertir') || (found.includes('pagar') && /\bcancel|elimin|borr/.test(text));
  return (reversal && !found.includes('dispersar') ? 'revertir' : found[0]) ?? 'unknown';
}
const severity = (effect: Effect) => KINDS.length - KINDS.findIndex(([kind]) => kind === effect);

const namesOf = (item: RequestSpec) => [item.amountField, item.destinationField, item.currencyField, item.referenceField, item.listField, ...Object.keys(item.fields ?? {}), ...(item.tokenFields ?? [])]
  .filter(name => name !== undefined);
const paysWith = (item: RequestSpec) => Boolean((item.amountField && item.destinationField) || item.listField);

const fieldsOf = (item: RequestSpec): NamedValue[] => [...namesOf(item).filter(name => item.fields?.[name] === undefined).map(name => [name] as const), ...Object.entries(item.fields ?? {})];

const pays = (item: RequestSpec) => movesMoney(fieldsOf(item).filter(field => !isKindField(field)));

/** Lo que delata el tipo de una acción: su botón, las peticiones que hace y los campos que llevan. */
export const effectSignals = (label: string, requests: readonly RequestSpec[]) =>
  [label, ...requests.map(item => (item.method === 'DELETE' ? `eliminar ${item.path}` : item.path)), ...(requests.some(pays) ? ['pagar'] : [])];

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

const COMMON_CODES = /\b(?:ars|aud|brl|cad|chf|clp|cny|cop|crc|eur|gbp|gtq|hnl|jpy|mxn|nio|pen|usd|uyu)\b/gi;
const NUMBERS: Readonly<Record<string, string>> = { ARS: '032', AUD: '036', BRL: '986', CAD: '124', CHF: '756', CLP: '152', CNY: '156', COP: '170', CRC: '188', EUR: '978', GBP: '826', GTQ: '320',
  HNL: '340', JPY: '392', MXN: '484', NIO: '558', PEN: '604', USD: '840', UYU: '858' };
/** ¿Nombra este valor la moneda autorizada, por su código o por su número? */
export const isCurrency = (value: unknown, currency: string): boolean => (typeof value === 'string' || typeof value === 'number') &&
  (String(value).toUpperCase() === currency || (NUMBERS[currency] !== undefined && String(value).padStart(3, '0') === NUMBERS[currency]));
const CODES = new Set(Intl.supportedValuesOf('currency'));
const namesCurrency = (value: string) => CODES.has(value) || NUMBERS[value.toUpperCase()] !== undefined || /^(?:d[oó]lar(?:es)?|euros?|libras?|yen(?:es)?|[$€£¥]|(?:us|mx)\$)$/i.test(value);
const otherCurrency = (value: string, currency: string) => !isCurrency(value, currency) && (namesCurrency(value) || Object.values(NUMBERS).includes(value));

/** ¿Dice la pantalla qué moneda es? «$» no basta: lo usan muchas. */
export const statesCurrency = (text: string, currency: string) => new RegExp(`\\b${currency}\\b`).test(text) || (text.includes('€') && currency === 'EUR') || (text.includes('£') && currency === 'GBP');

/** Importe que se ve en pantalla. Si admite dos lecturas, otra moneda o varios números, no vale. */
export function readAmount(text: string, currency: string): bigint | undefined {
  if ((text.match(COMMON_CODES) ?? []).some(code => code.toUpperCase() !== currency)) return undefined;
  // «US$», «A$», «R$»: otra moneda, salvo que sea la inicial de la autorizada («MX$»).
  const prefix = /(\p{L}+)\$/u.exec(text)?.[1].toUpperCase();
  if (prefix && prefix !== currency && prefix !== currency.slice(0, 2)) return undefined;
  if ((/d[oó]lar/i.test(text) && !/USD|CAD|AUD/.test(currency)) || (/\beuros?\b/i.test(text) && currency !== 'EUR')) return undefined;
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

const NOT_DONE = /rechaz|fall[oai]|fail|error|cancel|anulad|devuel|devoluc|revert|revers|pendiente|proceso|procesando|declin|deneg|denied|reject|pending|void|expirad|no se pudo|parcial|partial|revis|review|reten|held|contracarg|chargeback|programad|scheduled|extorn|bloquead|disput|aclarac|invalid|suspend|sin aplicar|sin efecto|sin fondos|desaplic|reembols|refund|\bpor (?:aplicar|pagar|cobrar|procesar|confirmar|autorizar|abonar|liquidar)|insuficien|insufficien|regres|estorn|\bnul[oa]s?\b|rebot|bounce|unpaid|impag|incomplet|retorn|returned|en espera|en cola|queued|abort|errone|\bnot\b|\bno (?:se |fue |ha sido |esta )?(?:aplic|pag|hech|hizo|realiz|complet|liquid|acredit|abon|cobr|envi|efectu|autoriz|recib|entreg|exitos)/;
/** ¿Dice el texto que se hizo? «No aplicado» o «Desaplicado» no lo dicen. */
export function affirms(text: string, success: string): boolean {
  for (let at = text.indexOf(success); at >= 0; at = text.indexOf(success, at + 1)) {
    const [before, after] = [text.slice(0, at), text.slice(at + success.length)];
    if (!/[\p{L}\d]$/u.test(before) && !/^[\p{L}\d]/u.test(after) && !/(?:^|[^\p{L}])(?:no|sin|not|nunca)\s*(?:fue|se ha|ha sido|est[aá])?\s*$/iu.test(before)) return true;
  }
  return false;
}
/** ¿Dice algo de este texto que la operación no quedó hecha? También si niega lo declarado: «No aplicado», «Desaplicado». */
export function contradicts(text: string, success: string): boolean {
  const [said, wanted] = [plain(text), plain(success).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')];
  return NOT_DONE.test(said) || new RegExp(`(?:\\p{L}|(?:^|\\P{L})(?:no|sin|not|nunca)\\P{L}+(?:(?:fue|se ha|ha sido|esta)\\P{L}+)?)${wanted}`, 'u').test(said);
}

/** El mensaje de la pantalla dice que se hizo y nada más lo contradice. */
export const clearlyDone = (row: string, success: string) => affirms(row, success) && !NOT_DONE.test(plain(row.replace(success, ' ')));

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

/** Igual, pero deja leer las referencias que generó QAP. Solo esas y enteras: cualquier otro número largo se tapa. */
export function safeKeeping(text: string, references: readonly string[], max?: number): string {
  // Cada una se cambia por un signo de uso privado mientras se tapa lo demás.
  const mark = (at: number) => String.fromCodePoint(0xF0000 + at);
  const hidden = references.reduce((all, reference, at) => all.replace(new RegExp(`(?<![\\p{L}\\d])${reference}(?![\\p{L}\\d])`, 'gu'), mark(at)), text.replace(/\p{Co}/gu, ' '));
  return references.reduce((all, reference, at) => all.replaceAll(mark(at), reference), safeText(hidden, max));
}

/* ---------- Del caso aprobado a la lista ---------- */

type Raw = Readonly<Record<string, unknown>>;
const FIELD_NAME = /^[\p{L}_][\p{L}\d_.[\] -]{0,79}$/u;
const TOKEN_NAME = /csrf|xsrf|token|nonce|authenticity|verification/i;
/** Un código técnico que se llama como una cuenta, un importe o una moneda no es un código técnico. */
export const isTokenName = (name: string) => TOKEN_NAME.test(name) && !isPlaceName(name) && !isMoneyName(name) && !isCurrencyName(name);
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
  /** La persona aprobó leerlo completo y a la vista. */
  wholeText(reads: boolean): boolean {
    return this.has('whole_text') && ((reads && this.raw.whole_text === true) || this.refuse('whole_text'));
  }
  optional(name: string, max?: number): string | undefined { return this.has(name) ? this.text(name, max) : undefined; }
  pairs(name: string): Record<string, string> | undefined {
    const value = this.raw[name];
    if (value === undefined) return undefined;
    if (!isRecord(value) || Object.keys(value).length > 40) return this.refuse(name);
    for (const [key, item] of Object.entries(value)) {
      if (!FIELD_NAME.test(key) || typeof item !== 'string' || item.length > MAX_SHOWN || item !== normalText(item) || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(item)) return this.refuse(`${name}.${key}`);
    }
    return { ...value } as Record<string, string>;
  }
  names(name: string): string[] | undefined {
    const value = this.raw[name];
    if (value === undefined) return undefined;
    return Array.isArray(value) && value.length > 0 && value.length <= 5 && value.every(item => typeof item === 'string' && FIELD_NAME.test(item)) ? value as string[] : this.refuse(name);
  }
  field(name: string): string | undefined {
    const value = this.optional(name, 80);
    return value === undefined || FIELD_NAME.test(value) ? value : this.refuse(name);
  }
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

/** ¿Tiene el identificador la forma que vio la persona? */
export const fitsFormat = (id: string, format: string) => id.length === format.length && [...format].every((sign, at) => (sign === '#' ? /\d/.test(id[at]) : sign === id[at]));
const PAYMENTS = '(?:pagos?|abonos?|cobros?|recibos?|movimientos?|payments?)';
/** «Sin pagos» sí; «Sin pagos pendientes» no, porque puede estar pagado del todo. */
const NONE = new RegExp(`^(?:(?:aun|todavia) )?(?:sin|no|no hay|no tiene|no hay ningun|ningun|cero) ${PAYMENTS}(?: (?:registrad|realizad|aplicad|recibid|hech|previ)os?| anterior(?:es)?| aun| todavia| yet)?$`);
const ZERO = new RegExp(`^(?:(?:total|importe|monto|pagado|abonado|cobrado|de|${PAYMENTS}) )*0(?: 0+)?(?: (?:[a-z]{3}|${PAYMENTS}))?$`);
/** Un cero o una frase que niega los pagos. «No disponible» o «No se pudieron cargar los pagos» no prueban nada. */
export function saysNoPayments(text: string): boolean {
  const said = plain(text).replace(/[^\p{L}\d]+/gu, ' ').trim();
  return NONE.test(said) || (ZERO.test(said) && !/[-−]/.test(text));
}
/** «Pagado: $10,000.00» dice lo contrario de un saldo pendiente. */
const ALREADY_PAID = /pagad|pagos?\b|abonad|abonos?\b|liquidad|cobrad|cobros?\b|cubiert|recibid|saldad|amortizad|finiquit|cancelad|satisfech|\bpaid|payment|settled/;
/** Importe de un texto fijo del caso, con la moneda que diga su signo. */
const writtenAmount = (text: string) => readAmount(text, /\b[A-Z]{3}\b/.exec(text)?.[0] ?? (text.includes('€') ? 'EUR' : text.includes('£') ? 'GBP' : 'MXN'));

function creation(reader: Reader, origin: string): Creation {
  reader.known('name', 'what', 'idField', 'referenceField', 'format', 'record');
  const [name, what, format] = [reader.text('name', 30), reader.text('what', 30), reader.text('format', 40)];
  if (!/^[a-z][a-z0-9_]*$/.test(name)) reader.fail('name');
  if (!/^\p{L}+(?: \p{L}+)*$/u.test(what)) reader.fail('what');
  if (!/^[A-Za-z\d#._-]+$/.test(format)) reader.fail('format');
  if ((format.match(/#/g) ?? []).length < 4) {
    throw new FlowPlanError('created_id_too_short', `El identificador «${safeText(format, 40)}» tiene menos de cuatro cifras. Uno tan corto se confunde con otros números, así que QAP no paga a lo creado con él.`);
  }
  const record = reader.child('record');
  record.known('url', 'id', 'reference', 'holder', 'payments', 'balance');
  const url = new URL(record.address('url', origin));
  // El identificador ocupa un tramo entero y no hay nada más que la página pueda leer.
  if (url.search || url.hash || url.href.includes('{{') || url.pathname.split('/').filter(part => /%7B|%7D/i.test(part)).join() !== '%7Bid%7D') record.fail('url');
  const [payments, balance] = ['payments', 'balance'].map(key => (record.has(key) ? reading(record.child(key)) : undefined));
  if (payments && !saysNoPayments(payments.value)) throw new FlowPlanError('created_payments_unknown', `«${safeText(payments.value, 60)}» no prueba que no haya pagos. Tiene que ser un cero o negarlos, como «Sin pagos».`);
  if (readRisk(recordAddress(url.href, format.replaceAll('#', '7'))) !== 'libre') throw new FlowPlanError('address_changes_data', `Abrir «${safeText(url.pathname.replace('%7Bid%7D', '{id}'))}» podría cambiar datos por sí solo.`);
  return compact({ name, what, format, idField: reader.field('idField') ?? reader.fail('idField'), referenceField: reader.field('referenceField') ?? reader.fail('referenceField'),
    record: compact({ url: url.href, id: record.text('id'), reference: record.text('reference'), holder: record.text('holder'), payments, balance }) });
}
export const recordAddress = (url: string, id: string) => url.replace('%7Bid%7D', encodeURIComponent(id));

/** La moneda se dice en un solo sitio, el que QAP compara. Otra, con el nombre que sea, no se puede declarar. */
function checkCurrency(step: EffectStep): void {
  const named = step.requests.flatMap(item => [item.amountField, item.destinationField, item.referenceField, item.listField, item.itemAmountField, item.itemDestinationField, ...(item.tokenFields ?? []), ...Object.keys(item.fields ?? {})])
    .find(name => name !== undefined && isCurrencyName(name));
  const other = step.amount && step.requests.flatMap(item => [...Object.entries(item.fields ?? {}).filter(([, value]) => otherCurrency(value, step.amount!.currency)).map(([name]) => name),
    ...item.path.split('/').filter(part => namesCurrency(part) && !isCurrency(part, step.amount!.currency))])[0];
  if (named ?? other) throw new FlowPlanError('currency_not_declared', `Paso «${safeText(step.label, 60)}»: «${safeText((named ?? other)!, 60)}» habla de la moneda. Solo puede decirla «currencyField», y tiene que ser la autorizada.`);
}

/** Lo que va delante del identificador, sin el prefijo técnico: `/api/v1/creditos/` y `/creditos/` son el mismo sitio. */
const collection = (path: string) => path.replace(/^(?:\/(?:api|app|rest|v\d+)(?=\/))+/, '').replace(/\/$/, '');

/**
 * El mismo número puede ser un crédito y una persona. Por eso el identificador de lo creado solo vale donde el sistema lo
 * creó o donde está su ficha, comparando la dirección entera: ningún nombre se da por bueno por cómo suena.
 */
function checkPlace(step: EffectStep, { creates, path }: { readonly creates: Creation; readonly path: string }): void {
  const own = `{{${creates.name}}}`;
  const places = [collection(path), collection(new URL(creates.record.url).pathname.split('/%7Bid%7D')[0])].filter(Boolean);
  for (const item of step.requests) {
    if (!item.path.includes(own)) continue;
    const [before, ...after] = item.path.split(`/${own}`);
    if (!places.includes(collection(before)) || after.length !== 1 || /%|\\|;|\/\/|\/\.{1,2}(?:\/|$)/.test(item.path)) {
      throw new FlowPlanError('created_other_place', `Paso «${safeText(step.label, 60)}»: el identificador de lo creado solo puede ir en la dirección donde se creó o donde está su ficha (${places.map(place => `«${safeText(place, 60)}/…»`).join(' o ')}). En otra, el mismo número podría ser una persona.`);
    }
  }
}

/**
 * Donde hay dinero, nada lo decide la página: el destino y los demás datos son los que vio la persona. En una reversa
 * puede venir de antes una sola cosa, el folio de la operación que revierte, y solo donde se nombra esa operación.
 */
function checkFixed(step: EffectStep): void {
  // A quién o adónde va algo no lo decide la página, sea cual sea la acción.
  if (step.destination?.value.includes('{{') || step.requests.some(item => Object.entries(item.fields ?? {}).some(([name, value]) => (isPlaceName(name) || isContactName(name)) && value.includes('{{')))) {
    throw new FlowPlanError('payment_not_fixed', `Paso «${safeText(step.label, 60)}»: un destino tiene que ser fijo, no salir de otra acción.`);
  }
  // En un envío, casi cualquier dato puede decidir quién lo recibe: también el registro o la dirección. De antes solo puede venir un
  // folio, y a la dirección solo llega el identificador de lo creado, que QAP comprueba en su ficha. `checkPlace` dice en qué dirección.
  const own = step.object?.created ? `{{${step.object.created}}}` : undefined;
  if (step.effect === 'enviar' && JSON.stringify({ ...step, requests: step.requests.map(item => ({ ...item,
    path: item.path.split('/').filter(part => part !== own).join('/'),
    fields: Object.entries(item.fields ?? {}).filter(([name]) => !isPaperName(name)) })) }).includes('{{')) {
    throw new FlowPlanError('payment_not_fixed', `Paso «${safeText(step.label, 60)}»: en un envío, quien lo recibe tiene que ser fijo. De otra acción solo puede venir un folio, en un campo que lo nombre, o el identificador de lo creado en la dirección, declarado en «object» con «created».`);
  }
  if (!['pagar', 'dispersar', 'revertir'].includes(step.effect) && !step.amount && !step.requests.some(item => fieldsOf(item).some(isMoneyField))) return;
  const folio = step.effect === 'revertir' && step.reverts ? `{{${step.reverts}}}` : undefined;
  const rest = folio === undefined ? step : { ...step, object: step.object?.value === folio ? undefined : step.object, requests: step.requests.map(item => ({ ...item,
    path: item.path.split('/').filter((part, at, all) => part !== folio || isPlaceName(all[at - 1])).join('/'),
    fields: Object.entries(item.fields ?? {}).filter(([name, value]) => value !== folio || !isFolioName(name)) })) };
  if (JSON.stringify(rest).includes('{{')) throw new FlowPlanError('payment_not_fixed', `Paso «${safeText(step.label, 60)}»: donde hay dinero, el destino y los demás datos tienen que ser fijos. En una reversa solo puede venir de otra acción el folio que se revierte.`);
}

function parseEffect(reader: Reader, origin: string, effects: readonly Effect[]): EffectStep {
  reader.known('type', 'effect', 'selector', 'label', 'amount', 'destination', 'object', 'recipients', 'requests', 'result', 'reference', 'lookup', 'capture', 'creates', 'reverts');
  const effect = reader.one('effect', effects);
  const money = effect === 'pagar' || effect === 'dispersar';
  const amount = reader.has('amount') ? reader.child('amount') : undefined;
  amount?.known('selector', 'value', 'currency');
  const result = reader.child('result');
  result.known('selector', 'success', 'failure', 'receipt', 'rows', 'rowStatus');
  const recipients = reader.has('recipients') ? reader.child('recipients') : undefined;
  recipients?.known('selector', 'list');
  const lookup = reader.has('lookup') ? reader.child('lookup') : undefined;
  lookup?.known('url', 'rows', 'status', 'success', 'amount', 'target', 'known');
  const capture = reader.has('capture') ? reader.child('capture') : undefined;
  capture?.known('name', 'selector');
  const destination = reader.has('destination') ? reader.child('destination') : undefined;
  const created = destination?.optional('created', 30);
  if (created) { destination!.known('selector', 'created'); if (effect !== 'pagar') destination!.fail('created'); }
  const object = reader.has('object') ? reader.child('object') : undefined;
  const about = object?.optional('created', 30);
  if (about) { object!.known('selector', 'created'); if (effect !== 'enviar') object!.fail('created'); }
  const step: EffectStep = compact({
    type: 'effect' as const, effect, selector: reader.text('selector'), label: reader.text('label', 60),
    amount: amount && { selector: amount.text('selector'), value: amount.text('value', 20), currency: amount.text('currency', 3) },
    destination: destination && (created ? { selector: destination.text('selector'), value: '', created } : reading(destination)),
    object: object && (about ? { selector: object.text('selector'), value: '', created: about } : reading(object)),
    recipients: recipients && { selector: recipients.text('selector'), list: recipients.children('list', MAX_RECIPIENTS).map(item => {
      item.known('destination', 'amount');
      return { destination: item.text('destination', 60), amount: item.text('amount', 20) };
    }) },
    requests: reader.children('requests').map(item => {
      item.known('method', 'path', 'amountField', 'destinationField', 'listField', 'itemAmountField', 'itemDestinationField',
        'currencyField', 'referenceField', 'fields', 'tokenFields');
      const path = item.text('path', 300);
      if (!path.startsWith('/') || /[?#]/.test(path)) item.fail('path');
      return compact({ method: item.one('method', ['POST', 'PUT', 'PATCH', 'DELETE']), path, amountField: item.field('amountField'),
        destinationField: item.field('destinationField'), listField: item.field('listField'), itemAmountField: item.field('itemAmountField'),
        itemDestinationField: item.field('itemDestinationField'), currencyField: item.field('currencyField'), referenceField: item.field('referenceField'),
        fields: item.pairs('fields'), tokenFields: item.names('tokenFields') });
    }),
    result: compact({ selector: result.text('selector'), success: result.text('success', 120), failure: result.optional('failure', 120), receipt: result.optional('receipt'), rows: result.optional('rows'), rowStatus: result.optional('rowStatus') }),
    reference: reader.optional('reference'),
    lookup: lookup && compact({ url: lookup.address('url', origin), rows: lookup.text('rows'), status: lookup.text('status'), success: lookup.text('success', 60),
      amount: lookup.optional('amount'), target: lookup.optional('target'), known: lookup.optional('known', 60) }),
    capture: capture && { name: capture.text('name', 30), selector: capture.text('selector') },
    creates: reader.has('creates') ? creation(reader.child('creates'), origin) : undefined,
    reverts: reader.optional('reverts', 30),
  });
  if (step.amount && (cents(step.amount.value) === undefined || !/^[A-Z]{3}$/.test(step.amount.currency))) reader.fail('amount');
  if (step.result.rows ? !step.result.rowStatus : step.result.rowStatus) reader.fail('result');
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
      (item.listField && (!step.recipients || !item.itemAmountField || !item.itemDestinationField)) ||
      (item.currencyField && !item.amountField && !item.listField) || (item.referenceField && !step.reference) ||
      (item.tokenFields ?? []).some(name => !isTokenName(name)) || new Set(namesOf(item)).size !== namesOf(item).length ||
      // Lo que lleva importe y destino tiene que ser el importe y el destino autorizados, no otros escritos aparte.
      (pays(item) && !paysWith(item)))) reader.fail('requests');
  // «Pagos» o «1» estarían en cualquier lista.
  if (step.lookup?.known !== undefined && (step.lookup.known.includes('{{') || !/\d/.test(step.lookup.known) || step.lookup.known.length < 4)) reader.fail('lookup');
  // «Rechazado» no puede ser la señal de que un pago se hizo.
  if (!['revertir', 'borrar'].includes(effect) && [step.result.success, step.lookup?.success ?? ''].some(text => NOT_DONE.test(plain(text)))) reader.fail('success');
  // Una sola petición, con la referencia de QAP: así la respuesta que la repite es la de esta alta y no otra.
  if (step.creates && (effect !== 'crear' || !step.object || step.object.value.includes('{{') || step.requests.length !== 1 || !step.requests[0].referenceField)) reader.fail('creates');
  // El saldo solo prueba algo si es el importe principal del alta, no su comisión. A cero podría estar ya pagado.
  if (step.creates?.record.balance) {
    const { value } = step.creates.record.balance;
    const owed = ALREADY_PAID.test(plain(value)) ? undefined : writtenAmount(value);
    const asked = [...(step.amount ? [step.amount.value] : []), ...Object.entries(step.requests[0].fields ?? {}).filter(isMoneyField).map(([, item]) => item)].map(writtenAmount);
    // Si no se entiende uno de los importes, podría ser el principal.
    if (!owed || asked.includes(undefined) || asked.some(item => item! > owed) || !asked.includes(owed)) throw new FlowPlanError('created_payments_unknown', 'El saldo de la ficha solo prueba que no hay pagos si es igual al importe principal del alta, se entienden todos sus importes y no habla de algo ya pagado. Si no, usa «payments».');
  }
  if (created) {
    const paying = step.requests.filter(item => item.destinationField);
    const bank = paying.find(item => isBankName(item.destinationField!));
    if (bank) throw new FlowPlanError('created_not_account', `Paso «${safeText(step.label, 60)}»: «${safeText(bank.destinationField!, 60)}» parece la cuenta de quien cobra. Esa tiene que ser siempre fija y verse en la lista.`);
    if (paying.length !== 1) throw new FlowPlanError('created_paid_twice', `Paso «${safeText(step.label, 60)}»: a lo creado en la prueba solo se le hace un pago.`);
  }
  // Si la petición no nombra lo creado, no hay forma de saber qué se envía.
  if (about && !step.requests.some(item => usedNames(item).includes(about))) reader.fail('requests');
  checkCurrency(step);
  checkFixed(step);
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
    reader.known('type', 'selector', 'assertion_type', 'expected', 'whole_text');
    const assertion = reader.has('assertion_type') ? reader.one('assertion_type', ['contains', 'equals', 'visible', 'exists']) : 'contains';
    const reads = assertion === 'contains' || assertion === 'equals';
    return { type, selector: reader.text('selector'), assertion_type: assertion, expected: reads ? reader.text('expected') : reader.optional('expected') ?? '',
      ...(reader.wholeText(reads) ? { whole_text: true } : {}) };
  }
  reader.known('type', 'selector', 'timeout');
  return { type, selector: reader.text('selector') };
}

/** Nadie debe autorizar lo que no ve. */
export const hidesText = (...shown: readonly unknown[]): boolean => /\[(?:REDACTED|DATO PERSONAL)/i.test(JSON.stringify(shown));
/** Los formularios pasan por el detector de secretos al salir: este texto le llegaría tapado a la persona, aunque aquí esté entero. */
export const arrivesHidden = (message: string): boolean => hidesText(redactSensitiveTexts(message));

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
  const created = new Map<string, { readonly creates: Creation; readonly path: string }>();
  const used = new Set<string>();
  const cases = records.map((item): FlowCase => {
    if (!APPROVED.has(item.conformity_status) || !item.confirmed_at) throw new FlowPlanError('case_not_approved', `El caso ${item.case_id} no está aprobado.`);
    if (hidesText(item.title, item.steps)) throw new FlowPlanError('case_text_hidden', `El caso ${item.case_id} tiene texto tapado. Escríbelo de otra forma y apruébalo de nuevo.`);
    const steps = parseSteps(item.case_id, item.steps, origin, effects).map((step, index) => {
      const needs = usedNames(step);
      if (step.type === 'effect' && step.reverts) needs.push(step.reverts);
      for (const name of needs) if (created.has(name) && step.type === 'effect' && step.object?.created !== name) throw new FlowPlanError('created_not_here', `Caso ${item.case_id}, paso ${index + 1}: lo creado en la prueba solo puede ir en el «destination» de un pago o en el «object» de un envío, con «created».`);
      for (const name of needs) if (!captured.has(name) && !created.has(name)) throw new FlowPlanError('flow_value_unknown', `Caso ${item.case_id}, paso ${index + 1}: nada anterior guarda «${safeText(name, 30)}».`);
      if (step.type === 'effect' && step.capture) {
        if (captured.has(step.capture.name) || created.has(step.capture.name)) throw new FlowPlanError('flow_value_repeated', `«${step.capture.name}» se guarda dos veces.`);
        captured.add(step.capture.name);
      }
      if (step.type === 'effect' && step.creates) {
        if (captured.has(step.creates.name) || created.has(step.creates.name)) throw new FlowPlanError('flow_value_repeated', `«${step.creates.name}» se guarda dos veces.`);
        created.set(step.creates.name, { creates: step.creates, path: step.requests[0].path });
      }
      const target = step.type === 'effect' ? step.destination?.created ?? step.object?.created : undefined;
      if (step.type === 'effect' && target !== undefined) {
        if (!created.has(target)) throw new FlowPlanError('flow_value_unknown', `Caso ${item.case_id}, paso ${index + 1}: nada anterior crea «${safeText(target, 30)}».`);
        const origin = created.get(target)!;
        const { payments, balance } = origin.creates.record;
        if (step.object?.created) checkPlace(step, origin);
        if (step.effect === 'pagar' && !payments && !balance) throw new FlowPlanError('created_payments_unknown', 'El caso no dice dónde se ve en la ficha que lo creado no tiene pagos. Añade «payments» o «balance».');
        if (used.has(`${step.effect} ${target}`)) {
          throw step.effect === 'pagar' ? new FlowPlanError('created_paid_twice', `Caso ${item.case_id}, paso ${index + 1}: a lo creado en la prueba solo se le hace un pago.`)
            : new FlowPlanError('created_sent_twice', `Caso ${item.case_id}, paso ${index + 1}: lo creado en la prueba solo se envía una vez.`);
        }
        used.add(`${step.effect} ${target}`);
      }
      return step;
    });
    if (steps[0]?.type !== 'navigate') throw new FlowPlanError('flow_step_invalid', `Caso ${item.case_id}: el primer paso debe abrir una pantalla.`);
    return { caseId: item.case_id, title: item.title, steps };
  });
  const openings = new Set<string>();
  for (const step of cases.flatMap(item => item.steps)) {
    const address = step.type === 'navigate' ? step.url : step.type === 'effect' ? step.lookup?.url : undefined;
    const risk = address === undefined ? 'libre' : readRisk(address);
    if (risk === 'no') throw new FlowPlanError('address_changes_data', `Abrir «${safeText(new URL(address!).pathname)}» podría cambiar datos por sí solo. Llega a esa pantalla de otra forma.`);
    if (risk === 'con_aviso') openings.add(new URL(address!).pathname);
  }
  const actions = cases.flatMap(item => item.steps.flatMap((step, stepIndex) => step.type === 'effect' ? [{ caseId: item.caseId, stepIndex, step }] : []));
  if (actions.length === 0 || actions.length > MAX_ACTIONS) throw new FlowPlanError('flow_size_invalid', `Un flujo lleva entre 1 y ${MAX_ACTIONS} acciones.`);
  const digest = createHash('sha256').update(JSON.stringify([origin, records.map(item => [item.case_id, item.version, item.steps])])).digest('hex');
  return { cases, actions, digest, openings: [...openings] };
}

/** Lo que identifica una acción en el registro, ya enmascarado. */
export const operationData = (step: EffectStep): Record<string, string | number> => ({
  ...(step.destination?.value ? { destino: safeText(step.destination.value) } : {}), ...(step.object?.value ? { objeto: safeText(step.object.value) } : {}),
  ...(step.recipients ? { destinatarios: step.recipients.list.length } : {}),
});
export const stepAmount = (step: EffectStep) => (step.amount ? canonicalAmount(cents(step.amount.value)!) : null);

/* ---------- Fuera de este equipo ---------- */

export interface Limits { readonly currency: string; readonly perOperation: string; readonly perTest: string }
export const MONEY: readonly Effect[] = ['pagar', 'dispersar', 'revertir'];
/** La acción de esta misma lista que se revierte. */
export const reversed = (plan: FlowPlan, step: EffectStep): EffectStep | undefined => (step.reverts ? plan.actions.find(item => item.step.capture?.name === step.reverts)?.step : undefined);

/** Lo que mueve una acción, en céntimos: por petición, el mayor de sus importes. Un importe que no se entiende no se puede limitar. */
function charge(step: EffectStep, currency: string): bigint {
  const unknown = (): never => { throw new FlowPlanError('amount_unknown', `Paso «${safeText(step.label, 60)}»: hay un importe que QAP no entiende o en otra moneda, así que no puede compararlo con el tope de ${currency}.`); };
  if (step.amount && step.amount.currency !== currency) unknown();
  const own = step.amount ? cents(step.amount.value)! : 0n;
  const sent = step.requests.map(item => {
    const amounts = [item.amountField || item.listField ? own : 0n, ...Object.entries(item.fields ?? {}).filter(field => field[1] !== '' && isMoneyField(field))
      .map(([, value]) => (otherCurrency(value, currency) ? unknown() : readAmount(value, currency) ?? unknown()))];
    return amounts.reduce((most, item) => (item > most ? item : most), 0n);
  }).reduce((sum, item) => sum + item, 0n);
  return sent > own ? sent : own;
}

/**
 * Lo que se exige además en un sistema que no está en este equipo: caber en los topes que puso la persona y, donde hay
 * dinero, poder averiguar después qué pasó. Devuelve lo que gasta cada acción.
 */
export function chargesWithin(plan: FlowPlan, { currency, perOperation, perTest }: Limits): bigint[] {
  const over = (which: string, total: bigint, limit: string): never => {
    throw new FlowPlanError('over_limit', `${which} mueve ${canonicalAmount(total)} ${currency} y el tope es ${canonicalAmount(BigInt(limit))} ${currency}.`);
  };
  const charges = plan.actions.map(({ step }, index) => {
    const original = reversed(plan, step);
    const total = charge(step, currency);
    if (total > BigInt(perOperation)) over(`La acción ${index + 1}`, total, perOperation);
    if (!MONEY.includes(step.effect)) return total;
    const { lookup } = step;
    const own = step.reference && step.requests.some(item => item.referenceField);
    if (!lookup || lookup.url.includes('{{') || !lookup.amount || (step.effect !== 'dispersar' && !lookup.target) || !(own ? lookup.known ?? original : original?.reference)) {
      throw new FlowPlanError('search_required', `Acción ${index + 1}: fuera de este equipo no se mueve dinero si después no se puede averiguar qué pasó. El caso tiene que decir dónde va la referencia de QAP («reference» y «referenceField») y dónde se busca («lookup», con «amount», «target» y «known», un movimiento que ya esté en esa lista).`);
    }
    if (step.effect === 'revertir' && !original && !step.amount) throw new FlowPlanError('amount_unknown', `Acción ${index + 1}: la reversa no dice de cuánto es. Decláralo en «amount».`);
    // Deshacer algo de esta misma lista, por lo mismo, no gasta más.
    return original && total <= charge(original, currency) ? 0n : total;
  });
  const total = charges.reduce((sum, item) => sum + item, 0n);
  if (total > BigInt(perTest)) over('La prueba', total, perTest);
  return charges;
}

interface Done { readonly effect: Effect; readonly amount: string | null; readonly currency: string | null; readonly label: string; readonly data: Readonly<Record<string, string | number>> }
const bare = (value: string | number) => String(value).normalize('NFKC').replace(/[^\p{L}\d]/gu, '').toLowerCase();
/**
 * ¿Es la misma acción, venga del caso que venga? Con dinero cuentan el tipo, el importe, la moneda y el destino, y nada
 * más: otro botón u otro dato no la hacen distinta. Ante la duda dice que sí, porque solo sirve para avisar.
 */
export function sameAction(done: Done, step: EffectStep): boolean {
  // Con lo que aún no existe no se hizo nada antes. Con su identificador ya puesto, se compara como cualquiera.
  if (done.effect !== step.effect || [step.destination, step.object].some(item => item?.created && !item.value)) return false;
  const [one, two] = [done.data, operationData(step)];
  const differ = (key: 'destino' | 'objeto') => one[key] !== undefined && two[key] !== undefined && bare(one[key]) !== bare(two[key]);
  const amount = stepAmount(step);
  if (done.amount !== null && amount !== null) return done.amount === amount && done.currency === step.amount!.currency && !differ('destino');
  if (differ('destino') || differ('objeto')) return false;
  return (one.destino !== undefined && two.destino !== undefined) || (one.objeto !== undefined && two.objeto !== undefined) || bare(done.label) === bare(safeText(step.label));
}

/** Las acciones y todo lo que envían, tal como lo lee la persona. Lo que no se pueda enseñar entero no se puede aceptar. */
export function describeActions(plan: FlowPlan): string {
  const from = new Map<string, number>();
  const made = new Map<string, { readonly at: number; readonly step: EffectStep }>();
  const passed = (name: string) => (made.has(name) ? `lo creado en la acción ${made.get(name)!.at}` : `lo obtenido en la acción ${from.get(name)}`);
  const whom = ({ created, value }: Destination) => (created ? `lo creado en la acción ${made.get(created)!.at} (${made.get(created)!.step.creates!.what})` : shown(value));
  const tooLong = (): never => { throw new FlowPlanError('flow_too_long', 'La lista no cabe entera en la pregunta, y nadie debe autorizar lo que no ve. Repártela en varias pruebas.'); };
  const inside = (text: string, max = MAX_SHOWN) => {
    if (normalText(text).length > max) tooLong();
    const parts = text.split(/(\{\{[^}]*\}\})/).map(part => {
      const name = /^\{\{(.+)\}\}$/.exec(part)?.[1];
      return name ? `[${passed(name)}]` : part && (safeText(part, max + 40) || part);
    });
    const digits = text.replace(/\D/g, '').length;
    return parts.join('') + (/••••/.test(parts.join('')) ? ` (${digits} cifras)` : '');
  };
  const shown = (text: string) => {
    const name = /^\{\{(.+)\}\}$/.exec(text)?.[1];
    return name ? passed(name) : `«${inside(text)}»`;
  };
  const sends = (step: EffectStep, item: RequestSpec) => {
    const total = step.amount && `${stepAmount(step)}`;
    const parts = [
      ...(item.amountField ? [`${item.amountField} = ${total}`] : []), ...(item.currencyField ? [`${item.currencyField} = «${step.amount!.currency}»`] : []),
      ...(item.destinationField ? [`${item.destinationField} = ${whom(step.destination!)}`] : []),
      ...(item.listField ? [`${item.listField} = los ${step.recipients!.list.length} destinatarios de arriba, cada uno con ${item.itemDestinationField} e ${item.itemAmountField}`] : []),
      ...(item.referenceField ? [`${item.referenceField} = la referencia que pone QAP`] : []),
      ...Object.entries(item.fields ?? {}).map(([name, value]) => {
        if (hidesText(safeText(`${name}: ${value}`, 400))) throw new FlowPlanError('case_text_hidden', `El campo «${name}» parece un secreto. QAP no lo enseña, así que no se puede autorizar.`);
        return `${name} = ${value ? shown(value) : 'vacío'}`;
      }),
      // Con «_token = …», el detector de secretos taparía la línea entera en el formulario.
      ...(item.tokenFields ?? []).map(name => `el campo técnico «${name}», tal como ya venía en la página`),
    ];
    return `   Envía ${item.method} ${inside(item.path, 300)}${parts.length ? `: ${parts.join('; ')}` : ', sin datos'}`;
  };
  const totals = new Map<string, bigint>();
  const lines = plan.actions.flatMap(({ step }, index) => {
    const parts = [`${index + 1}. ${step.effect.toUpperCase()}`, `botón ${shown(step.label)}`];
    if (step.amount) parts.push(`${step.effect === 'dispersar' ? 'total ' : ''}${stepAmount(step)} ${step.amount.currency}`);
    if (step.recipients) parts.push(`${step.recipients.list.length} destinatario(s)`);
    if (step.destination) parts.push(`a ${whom(step.destination)}${step.destination.created ? `, a nombre de ${shown(made.get(step.destination.created)!.step.object!.value)} · 1 pago` : ''}`);
    if (step.object) parts.push(`sobre ${whom(step.object)}${step.object.created ? `, a nombre de ${shown(made.get(step.object.created)!.step.object!.value)}` : ''}`);
    if (step.reverts) parts.push(`revierte la acción ${from.get(step.reverts)}`);
    if (step.effect === 'enviar' || step.effect === 'dispersar' || step.effect === 'borrar') parts.push('puede que no se pueda deshacer');
    if (step.lookup) parts.push(`si queda en duda, vale como hecha si su estado dice «${inside(step.lookup.success)}»`);
    const paying = step.requests.filter(paysWith).length;
    if (step.amount && step.effect !== 'revertir') totals.set(step.amount.currency, (totals.get(step.amount.currency) ?? 0n) + cents(step.amount.value)! * BigInt(Math.max(1, paying)));
    const block = [parts.join(' · '), ...(step.recipients?.list ?? []).map((item, at) => `   ${at + 1}) ${shown(item.destination)} ${canonicalAmount(cents(item.amount)!)}`),
      ...step.requests.map(item => sends(step, item)),
      ...(paying > 1 ? [`   OJO: manda el importe y el destino en ${paying} peticiones. Si cada una paga, se pagará ${paying} veces.`] : [])];
    if (step.lookup?.known) block.push(`   Antes de pulsar, QAP comprueba que puede buscarla después: abre ${inside(new URL(step.lookup.url).pathname, 300)} y tiene que encontrar ${shown(step.lookup.known)}.`);
    if (step.creates) block.push(`   El sistema dará el identificador en «${step.creates.idField}», con la forma ${inside(step.creates.format)}, y tiene que devolver la referencia en «${step.creates.referenceField}».`);
    const target = step.destination?.created && made.get(step.destination.created)!.step.creates!.record;
    if (target) {
      const unpaid = [target.payments, target.balance].flatMap(item => (item ? [shown(item.value)] : []));
      block.push(`   Antes de pagar, QAP abre su ficha y comprueba identificador, referencia y titular. También tiene que decir ${unpaid.join(' y ')}, para saber que no tiene pagos. Si algo no coincide, no paga.`);
    }
    if (step.object?.created) {
      block.push('   OJO: quién lo recibe lo decide el sistema, no esta lista.');
      block.push('   Antes de enviar, QAP abre su ficha y comprueba identificador, referencia y titular. Si algo no coincide, no lo envía.');
    }
    for (const [name, value] of step.requests.flatMap(item => Object.entries(item.fields ?? {}))) {
      if (!value) continue;
      if ((isPlaceName(name) && !isKindField([name, value])) || (step.effect === 'enviar' && isContactName(name))) block.push(`   OJO: «${name}» parece otro destino.`);
      if (isMoneyField([name, value]) && /[1-9]/.test(value)) block.push(`   OJO: «${name}» también parece un importe y no está en la suma.`);
    }
    const twin = plan.actions.slice(0, index).findIndex(other => !other.step.destination?.created && !other.step.object?.created && sameAction({ effect: other.step.effect, amount: stepAmount(other.step), currency: other.step.amount?.currency ?? null,
      label: safeText(other.step.label), data: operationData(other.step) }, step));
    if (twin >= 0) block.push(`   OJO: parece igual que la acción ${twin + 1}. Se harán las dos.`);
    if (step.capture) from.set(step.capture.name, index + 1);
    if (step.creates) made.set(step.creates.name, { at: index + 1, step });
    return block;
  });
  if (totals.size) lines.push(`Suma de los importes: ${[...totals].map(([currency, total]) => `${canonicalAmount(total)} ${currency}`).join(', ')}.`);
  if (plan.openings.length) lines.push(`Abre ${plan.openings.map(path => `«${inside(path, 300)}»`).join(', ')}. El nombre parece una acción: acepta solo si es una pantalla que no cambia nada al abrirse.`);
  const text = lines.join('\n');
  if (hidesText(text)) throw new FlowPlanError('case_text_hidden', 'La lista de acciones tiene texto que QAP tapa porque parece un secreto. Escríbelo de otra forma.');
  if (text.length > MAX_LIST) tooLong();
  // Dos datos distintos que se ven iguales no se podrían distinguir al autorizar.
  const values = new Set(plan.actions.flatMap(({ step }) => [...(step.destination ? [step.destination.value] : []), ...(step.object ? [step.object.value] : []), ...(step.recipients?.list.map(item => item.destination) ?? []),
    ...step.requests.flatMap(item => Object.values(item.fields ?? {}))]).map(normalText));
  if (new Set([...values].map(value => safeText(value, MAX_SHOWN))).size !== values.size) throw new FlowPlanError('destinations_look_alike', 'Hay destinos distintos que terminan igual, y la persona no podría distinguirlos. Sepáralos en pruebas distintas.');
  return text;
}
