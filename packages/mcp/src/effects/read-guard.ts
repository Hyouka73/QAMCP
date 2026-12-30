import { assetNameAllowed, isActionAddress } from '@qap/shared';

/** «idCuentaDestino», «cuenta_destino» y «Cuenta destino» son lo mismo. */
const words = (name: string) => name.replace(/(\p{Ll}|\d)(\p{Lu})/gu, '$1 $2').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z\d]+/).filter(Boolean);
const plainName = (name: string) => words(name).join(' ');
const AMOUNT = /import|monto|amount|cantidad|total|saldo|dinero|money|\bmto|\bmnto?\b|\bimp\b|\bimpte|\bamn?t\b|\bcant\b|\bsdo\b|\btot\b/;
/** Palabras que también acompañan a una cuenta: «cuenta_abono» es un destino. */
const MAYBE_AMOUNT = /valor|price|precio|capital|abono|comision|\bfee/;
const PLACE = /destin|cuenta|account|\bct[ao]|\bacct|clabe|iban|tarjeta|card|\bbenef|recipient|receiver|payee|credito|receptor|wallet|monedero|\bdest\b|\bdst\b|\bto\b/;
/** A quién le llega un mensaje. */
const CONTACT = /correo|mail|telefon|\btel\b|phone|celular|\bmovil|\bcel\b|whats|\bsms\b|contact|destinat|\bpara\b|\bc?cc\b|\bcco\b|\bbcc\b/;
/** Donde cobra alguien: nunca puede ser algo que acaba de dar el sistema. */
const BANK = /cuenta|account|\bct[ao]|\bacct|clabe|iban|tarjeta|card|\bbenef|recipient|receiver|payee|receptor|wallet|monedero/;
const CURRENCY = /moned|currenc|\bdivisas?\b|\bccy\b|\bcurr?\b/;
/** Con todas estas palabras, un campo solo puede nombrar la operación que se revierte. */
const FOLIO = new Set('id uuid folio num numero no de pago payment operacion operation transaccion transaction movimiento movement referencia reference ref original'.split(' '));

export const isPlaceName = (name: string) => PLACE.test(plainName(name));
export const isMoneyName = (name: string) => AMOUNT.test(plainName(name)) || (MAYBE_AMOUNT.test(plainName(name)) && !isPlaceName(name));
export const isBankName = (name: string) => BANK.test(plainName(name));
export const isContactName = (name: string) => CONTACT.test(plainName(name));
export const isCurrencyName = (name: string) => CURRENCY.test(plainName(name));
export const isFolioName = (name: string) => words(name).length > 0 && words(name).every(word => FOLIO.has(word));
/** En un envío, «id» o «numero» podrían ser los de una persona. «folio», «referencia» o «folio_pago», no. */
export const isPaperName = (name: string) => isFolioName(name) && words(name).some(word => /^(?:folio|referencia|reference|ref)$/.test(word));

export type NamedValue = readonly [name: string, value?: string];
/** ¿Es un importe por su nombre o por su forma («500.00»)? */
export const isMoneyField = ([name, value]: NamedValue) => isMoneyName(name) || (value !== undefined && /^\d[\d,]*\.\d{2}$/.test(value));

/** ¿Llevan estos campos un importe y un destino? Entonces la petición puede mover dinero, se llame como se llame. */
export const movesMoney = (fields: readonly NamedValue[]): boolean =>
  fields.some((field, at) => isMoneyField(field) && fields.some(([other], place) => place !== at && isPlaceName(other)));

/** «tipo_credito = nómina» dice de qué clase es, no a quién va. Con un número largo dentro ya no se cree. */
export const isKindField = ([name, value]: NamedValue) => value !== undefined && !/\d(?:[ .-]?\d){3}|\{\{/.test(value) &&
  (/^(?:tipo|type|clase)$/.test(words(name)[0] ?? '') || /^(?:tipo|type)$/.test(words(name).at(-1) ?? ''));

const ASSET = /\.(?:css|js|mjs|otf|ttf|woff2?)$/i;
const ASSET_TYPES = new Set(['script', 'stylesheet', 'font']);
/** «/pagar», «/creditos/pagar» o «/registrar-pago»: una sección como mucho, y la acción al final. */
const SCREEN = /^\/(?:([\p{Ll}-]+)\/)?[\p{Ll}-]+\/?$/u;

/**
 * Una lectura también puede cambiar datos. `libre`: nada lo sugiere. `con_aviso`: su nombre parece una acción, pero no
 * dice sobre qué («/pagar» suele ser un formulario); solo se abre si la persona la vio en la lista. `no`: lleva datos, o
 * hay algo más que una sección y la acción («/pagos/7/ejecutar», «/clientes/ana/eliminar»); no se abre nunca.
 * `kind` es para qué la pide el navegador: a un programa o un estilo de la página se le mira menos el nombre.
 */
export function readRisk(address: string, kind = 'document'): 'libre' | 'con_aviso' | 'no' {
  const url = new URL(address);
  url.hash = '';
  const fields: NamedValue[] = [];
  url.searchParams.forEach((value, name) => { fields.push([name, value]); });
  if (movesMoney(fields)) return 'no';
  const asset = ASSET_TYPES.has(kind.toLowerCase()) && ASSET.test(url.pathname);
  if (asset ? assetNameAllowed(url.pathname) : !isActionAddress(url.href)) return 'libre';
  let path = url.pathname;
  try { path = decodeURIComponent(path).normalize('NFC'); } catch { return 'no'; }
  const screen = url.search ? null : SCREEN.exec(path);
  // «/eliminar/ana»: lo que sigue a la acción es sobre qué se hace.
  return screen && !(screen[1] && isActionAddress(new URL(`/${screen[1]}`, url).href)) ? 'con_aviso' : 'no';
}
