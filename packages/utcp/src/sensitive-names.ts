export type NameMatcher = (name: string) => boolean;

/** Delatan un secreto en cualquier posición del nombre ya unido: `accesstoken`, `PHPSESSID`, `X-CSRF-Token`. */
const STEMS = [
  'authorization', 'cookie', 'apikey', 'accesskey', 'privatekey', 'authkey', 'token', 'secret', 'password', 'passwd', 'pwd', 'passphrase',
  'credential', 'credencial', 'signature', 'sessionid', 'sessid', 'samlresponse', 'samlrequest', 'contrasena', 'contrasenia',
];
/** Delatan un secreto solo como palabra completa: `auth` no debe alcanzar a `author`, ni `sig` a `design`. */
const WORDS = new Set([
  'auth', 'oauth', 'jwt', 'sig', 'ticket', 'session', 'sid', 'otp', 'pin', 'cvv', 'bearer', 'assertion', 'clave', 'claves', 'firma', 'sesion',
]);
/** Demasiado comunes en medio de un nombre: cuentan solo como última palabra (`X-Auth-Key`, `db_pass`), no en `key_count`. */
const LAST_WORDS = new Set(['key', 'keys', 'pass']);
/** `code` es sensible solo (OAuth) o junto a una de estas palabras; `status_code` y `countryCode` no lo son. */
const CODE_CONTEXT = new Set(['access', 'verification', 'device', 'user', 'reset', 'login', 'recovery', 'verifier', 'mfa', 'sms']);

const ASCII = /^[\0-\x7f]*$/;

/** `accessKey`, `ACCESS_KEY`, `access-key` y `x.accesskey2` se reducen a las mismas palabras, sin tildes. */
function wordsOf(name: string): string[] {
  return (ASCII.test(name) ? name : name.normalize('NFKD').replace(/\p{M}/gu, ''))
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((word) => word !== '');
}

export function isSensitiveName(name: string): boolean {
  // Ninguna palabra delatora tiene menos de tres letras. Una entrada hostil trae cientos de miles de nombres así.
  if (name.length < 3 && ASCII.test(name)) return false;
  const words = wordsOf(name);
  const joined = words.join('');
  if (STEMS.some((stem) => joined.includes(stem)) || words.some((word) => WORDS.has(word))) return true;
  if (LAST_WORDS.has(words.at(-1) ?? '')) return true;
  return words.includes('code') && (words.length === 1 || words.some((word) => CODE_CONTEXT.has(word)));
}

/**
 * Amplía la regla con nombres del llamador. Cada uno coincide como secuencia de palabras completas:
 * `numero_socio` alcanza a `numeroSocio` y `X-Numero-Socio`, no a `socio`. Null si alguno no contiene letras.
 */
export function createNameMatcher(extra: readonly string[]): NameMatcher | null {
  const sequences = extra.map((name) => ` ${wordsOf(name).join(' ')} `);
  if (sequences.some((sequence) => sequence.trim() === '')) return null;
  return (name) => {
    if (isSensitiveName(name)) return true;
    const words = ` ${wordsOf(name).join(' ')} `;
    return sequences.some((sequence) => words.includes(sequence));
  };
}

/**
 * Criterio que afecta a la petición: qué cabeceras se retiran al cambiar de origen y qué contratos se rechazan
 * por llevar una credencial fija. Es más estrecho que `isSensitiveName` a propósito: ampliar lo que se oculta en
 * la evidencia no debe cambiar lo que se envía.
 */
export function isCredentialName(name: string): boolean {
  return /authorization|cookie|api[-_]?key|token|secret|passw(?:or)?d|pwd|credential|signature|session[-_]?id|private[-_]?key/i.test(name);
}
