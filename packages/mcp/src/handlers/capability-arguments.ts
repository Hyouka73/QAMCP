import { isObject, validateBase } from './state-services.js';

/** Claves admitidas y obligatorias de cada acción, además de `targetPath` y `action`. */
export type ActionKeys = Readonly<Record<string, { readonly required: readonly string[]; readonly optional?: readonly string[] }>>;

export function matchesAction(args: unknown, actions: ActionKeys): args is Record<string, unknown> & { action: string } {
  if (!isObject(args) || typeof args.action !== 'string' || !Object.hasOwn(actions, args.action)) return false;
  const { required, optional = [] } = actions[args.action];
  return validateBase(args, ['targetPath', 'action', ...required, ...optional]) && required.every((key) => args[key] !== undefined);
}

/** Cadena no vacía, acotada y sin caracteres de control (C0, DEL y C1). */
export function boundedText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= max && !hasControl(value);
}

const isControl = (code: number): boolean => code < 32 || (code >= 127 && code <= 159);

/** Con `charCodeAt` y no con una expresión regular: `no-control-regex` es un error de lint en este repositorio. */
export function hasControl(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) if (isControl(value.charCodeAt(i))) return true;
  return false;
}

export function withoutControl(value: string): string {
  return hasControl(value) ? Array.from(value).filter((character) => !isControl(character.charCodeAt(0))).join('') : value;
}

export function integerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

/** `false` si no es serializable, si es demasiado profundo o si supera `maxChars`. */
export function jsonWithin(value: unknown, maxChars: number): boolean {
  try { return (JSON.stringify(value) ?? '').length <= maxChars; } catch { return false; }
}

export function onlyKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isObject(value) && Object.keys(value).every((key) => keys.includes(key));
}
