import { assetNameAllowed, isActionAddress } from '@qap/shared';

const plainName = (name: string) => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const MONEY = /import|monto|amount|cantidad|total|saldo|valor|price|precio|capital|abono|comision|\bfee/;
const PLACE = /destin|cuenta|account|clabe|iban|tarjeta|card|benefic|recipient|payee|credito|receptor|\bto\b/;

export const isMoneyName = (name: string) => MONEY.test(plainName(name));

/** ¿Llevan estos campos un importe y un destino? Entonces la petición puede mover dinero, se llame como se llame. */
export function movesMoney(names: readonly string[]): boolean {
  const plain = names.map(plainName);
  return plain.some((name, at) => MONEY.test(name) && plain.some((other, place) => place !== at && PLACE.test(other)));
}

const ASSET = /\.(?:avif|css|gif|ico|jpe?g|js|map|mjs|png|svg|webp|woff2?)$/i;
export const isAsset = (url: URL) => ASSET.test(url.pathname);

/**
 * Una lectura también puede cambiar datos. `libre`: nada lo sugiere. `con_aviso`: su nombre parece una acción, pero no
 * dice sobre qué («/pagar» suele ser un formulario); solo se abre si la persona la vio en la lista. `no`: además señala
 * un registro o lleva datos («/pagos/7/ejecutar»); no se abre nunca.
 */
export function readRisk(address: string): 'libre' | 'con_aviso' | 'no' {
  const url = new URL(address);
  url.hash = '';
  const names: string[] = [];
  url.searchParams.forEach((_, name) => { names.push(name); });
  if (movesMoney(names)) return 'no';
  if (isAsset(url) ? assetNameAllowed(url.pathname) : !isActionAddress(url.href)) return 'libre';
  let path = url.pathname;
  try { path = decodeURIComponent(path); } catch { return 'no'; }
  return url.search || /[\d{]/.test(path) ? 'no' : 'con_aviso';
}
