/** Un valor suelto de la petición, con el camino de nombres que lleva a él. Los números conservan su escritura. */
export interface Leaf {
  readonly path: readonly string[];
  readonly kind: 'texto' | 'número' | 'sí/no' | 'nulo' | 'lista vacía' | 'grupo vacío';
  readonly text: string;
}
export class UnreadableBody extends Error {
  constructor(readonly code: 'contenido_ilegible' | 'campos_repetidos' | 'nombre_raro' | 'varias_operaciones' | 'demasiado_grande' | 'lleva_archivos') { super(code); }
}
const stop = (code: UnreadableBody['code']): never => { throw new UnreadableBody(code); };

const MAX_DEPTH = 8;
const MAX_LEAVES = 300;
/** Nombres corrientes. Uno raro podría llegar al sistema convertido en otro. */
const NAME = /^[a-z_$][\w$-]{0,60}$/i;
const checkedName = (name: string) => (NAME.test(name) && !/\d{4}/.test(name) && !/^(?:__proto__|constructor|prototype|_charset_)$/i.test(name) ? name : stop('nombre_raro'));
// Muchos sistemas no distinguen «accion» de «Accion».
const sameName = (name: string) => name.toLowerCase();

/**
 * Lee JSON sin perder nada. `JSON.parse` se queda con el último de dos campos iguales y oculta el primero, que puede ser
 * el que lea el sistema; también si uno viene escrito con códigos (`\u0061ccion`).
 */
export function readJson(source: string): Leaf[] {
  let at = 0;
  const leaves: Leaf[] = [];
  const bad = () => stop('contenido_ilegible');
  const space = () => { while (/[ \t\r\n]/.test(source[at] ?? '')) at += 1; };
  const add = (path: readonly string[], kind: Leaf['kind'], text: string) => { if (leaves.push({ path, kind, text }) > MAX_LEAVES) stop('demasiado_grande'); };
  const string = (): string => {
    const found = /"(?:[^"\\\p{Cc}]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*"/uy;
    found.lastIndex = at;
    const match = found.exec(source) ?? bad();
    at += match[0].length;
    return JSON.parse(match[0]) as string;
  };
  const value = (path: readonly string[], depth: number): void => {
    if (depth > MAX_DEPTH) stop('demasiado_grande');
    space();
    const first = source[at];
    if (first === '"') return add(path, 'texto', string());
    if (first === '{' || first === '[') {
      const close = first === '{' ? '}' : ']';
      const seen = new Set<string>();
      let count = 0;
      at += 1;
      space();
      if (source[at] === close) { at += 1; return add(path, first === '{' ? 'grupo vacío' : 'lista vacía', ''); }
      for (;;) {
        space();
        let name = String(count);
        if (first === '{') {
          if (source[at] !== '"') bad();
          name = checkedName(string());
          if (seen.has(sameName(name))) stop('campos_repetidos');
          seen.add(sameName(name));
          space();
          if (source[at] !== ':') bad();
          at += 1;
        }
        value([...path, name], depth + 1);
        count += 1;
        space();
        if (source[at] === ',') { at += 1; continue; }
        if (source[at] !== close) bad();
        at += 1;
        return;
      }
    }
    const word = /(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)(?![\w.+-])/y;
    word.lastIndex = at;
    const match = word.exec(source) ?? bad();
    at += match[0].length;
    add(path, match[0] === 'null' ? 'nulo' : /^[tf]/.test(match[0]) ? 'sí/no' : 'número', match[0]);
  };
  space();
  // Una lista en la raíz son varias peticiones en una.
  if (source[at] === '[') stop('varias_operaciones');
  if (source[at] !== '{') bad();
  value([], 0);
  space();
  if (at !== source.length) bad();
  return leaves;
}

/** Lee un formulario simple, o los datos de una dirección. */
export function readForm(source: string): Leaf[] {
  if (source === '') return [];
  // Hay sistemas que también separan los campos con «;».
  if (source.includes(';')) stop('contenido_ilegible');
  const leaves: Leaf[] = [];
  for (const pair of source.split('&')) {
    const cut = pair.indexOf('=');
    if (cut < 1) stop('contenido_ilegible');
    const decode = (text: string): string => { try { return decodeURIComponent(text.replaceAll('+', ' ')); } catch { return stop('contenido_ilegible'); } };
    add(leaves, decode(pair.slice(0, cut)), decode(pair.slice(cut + 1)));
  }
  rejectRepeated(leaves);
  return leaves;
}

/** El separador de los navegadores: sin comillas ni nada detrás. */
const BOUNDARY = /^multipart\/form-data; ?boundary=([\w-]{10,70})$/i;
export const boundaryOf = (type: string): string | undefined => BOUNDARY.exec(type)?.[1];

/**
 * Lee un formulario por partes, solo si está escrito como lo escribe un navegador: así todos los sistemas leen lo mismo.
 * Cada parte es un nombre y un texto. Un archivo, otra cabecera o algo fuera de las partes no se entiende.
 */
export function readParts(source: string, boundary: string): Leaf[] {
  const end = `--${boundary}--`;
  const inside = source.endsWith(`${end}\r\n`) ? source.slice(0, -end.length - 2) : source.endsWith(end) ? source.slice(0, -end.length) : stop('contenido_ilegible');
  const leaves: Leaf[] = [];
  if (inside === '') return leaves;
  const [before, ...parts] = inside.split(`--${boundary}\r\n`);
  if (before !== '' || !parts.length) stop('contenido_ilegible');
  for (const part of parts) {
    // El separador dentro de un texto podría abrir otra parte para el sistema.
    if (part.includes(boundary) || !part.endsWith('\r\n')) stop('contenido_ilegible');
    const cut = part.indexOf('\r\n\r\n');
    const head = part.slice(0, Math.max(cut, 0));
    if (/filename|content-type/i.test(head)) stop('lleva_archivos');
    const name = /^Content-Disposition: form-data; name="([^"\\%\p{Cc}]+)"$/iu.exec(head)?.[1] ?? stop('contenido_ilegible');
    const text = part.slice(cut + 4, -2);
    if (/\p{Cc}/u.test(text)) stop('contenido_ilegible');
    add(leaves, name, text);
  }
  rejectRepeated(leaves);
  return leaves;
}

/** «filtros[estado]» es el campo «estado» dentro de «filtros». */
function add(leaves: Leaf[], name: string, text: string): void {
  const parts = /^([^[\]]+)((?:\[[^[\]]*\])*)$/.exec(name) ?? stop('nombre_raro');
  const path = [checkedName(parts[1]), ...[...parts[2].matchAll(/\[([^\]]*)\]/g)].map(([, inner]) => (inner === '' || /^\d{1,3}$/.test(inner) ? inner || '0' : checkedName(inner)))];
  if (path.length > MAX_DEPTH) stop('demasiado_grande');
  if (leaves.push({ path, kind: 'texto', text }) > MAX_LEAVES) stop('demasiado_grande');
}

/** «a» y «a[b]» a la vez también son el mismo campo dos veces: uno tapa al otro. */
export function rejectRepeated(leaves: readonly Leaf[]): void {
  const whole = new Set<string>();
  const groups = new Set<string>();
  for (const { path } of leaves) {
    const keys = path.map((_, at) => sameName(path.slice(0, at + 1).join('\n')));
    const own = keys.pop()!;
    if (whole.has(own) || groups.has(own) || keys.some(key => whole.has(key))) stop('campos_repetidos');
    whole.add(own);
    for (const key of keys) groups.add(key);
  }
}
