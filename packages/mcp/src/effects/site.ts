import { isIP } from 'node:net';

/** Lo que hace falta saber de un sistema antes de cambiar algo en él. Nada de aquí nombra un cliente ni una dirección. */
export const isLocal = (origin: string) => ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(origin).hostname);

/** Lo decide quien instala QAP. Sin esto, no hay cambios fuera de este equipo. */
export const externalEnabled = (env: NodeJS.ProcessEnv): boolean => env.QAP_EFECTOS_EXTERNOS === '1';

/** Por qué no se puede trabajar en esta dirección, dicho a la persona. */
export function addressProblem(origin: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const url = new URL(origin);
  const host = url.hostname;
  if (url.protocol !== 'https:') return 'La dirección tiene que empezar por https.';
  if (url.username || url.password) return 'La dirección no puede llevar un usuario ni una contraseña.';
  if (host.startsWith('[') || isIP(host)) return 'La dirección tiene que ser un nombre, no un número.';
  if (!host.includes('.') || host.endsWith('.') || host.endsWith('.localhost')) return 'La dirección tiene que ser un nombre completo.';
  if (host.split('.').some(part => part.startsWith('xn--'))) return 'La dirección lleva letras de otro alfabeto y podría imitar a otra.';
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') return 'Este equipo tiene desactivada la comprobación de certificados (NODE_TLS_REJECT_UNAUTHORIZED).';
  return undefined;
}

const TEST = new Set('prueba pruebas test tests testing qa uat staging stage stg sandbox dev desarrollo'.split(' '));
const REAL = new Set('prod produccion production productivo live www'.split(' '));
const parts = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/).map(part => part.replace(/\d+$/, '')).filter(Boolean);

/**
 * Lo que dice el nombre. «preprod» no cuenta: suele estar conectado a servicios reales. A favor solo valen las partes que van
 * delante del dominio propio: en `ejemplo.dev`, «dev» no dice nada. Con una terminación de dos letras y otra corta delante
 * (`qa.com.mx`) no se sabe dónde empieza ese dominio, y entonces tampoco cuenta.
 */
export function nameSigns(origin: string): { readonly test?: string; readonly real?: string } {
  const labels = new URL(origin).hostname.split('.');
  const [second, last] = [labels.at(-2) ?? '', labels.at(-1) ?? ''];
  const own = last.length === 2 && second.length <= 3 ? 3 : 2;
  const real = labels.slice(0, -1).find(label => parts(label).some(part => REAL.has(part)));
  const test = labels.slice(0, -own).find(label => parts(label).some(part => TEST.has(part)));
  return { ...(test ? { test } : {}), ...(real ? { real } : {}) };
}

const PLACE = '(?:ambiente|entorno|sistema|servidor|sitio|instancia|environment|system|server|site|instance)';
const OPENING = '(?:(?:este es|esto es|estas en|esta en|usted esta en|bienvenido al?|bienvenida al?|this is|you are in|you are on|welcome to) )?(?:(?:el|un|una|la|the|a|an) )?';
const KIND = `(?:${[...TEST].join('|')})`;
const NOTICE = new RegExp(`^${OPENING}(?:${PLACE} (?:(?:de|para) )?${KIND}|${KIND} ${PLACE})$`);
/**
 * ¿Dice este aviso, entero, que el sistema es de pruebas? Se compara la frase completa y no palabras sueltas: «Prueba gratis»,
 * «Cliente Prueba» o «Ambiente de prueba con datos productivos» también hablan de pruebas. Ante otra frase, queda cerrado.
 */
export const saysTest = (text: string): boolean => text.length <= 120 && NOTICE.test(parts(text).join(' '));

/** La dirección que escribió la persona, sin lo que no cambia el sistema. */
export function typedOrigin(text: unknown): string | undefined {
  if (typeof text !== 'string' || !text.trim() || /\s/.test(text.trim())) return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`);
    return url.username || url.password || !url.hostname.includes('.') ? undefined : url.origin;
  } catch { return undefined; }
}
export const saysNone = (text: unknown): boolean => typeof text === 'string' && parts(text).join(' ') === 'no existe';
