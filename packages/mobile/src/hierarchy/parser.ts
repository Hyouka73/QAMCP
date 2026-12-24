import { fail, ok, type MobileErrorCode, type MobileResult } from '../result.js';

import type { Bounds, UiHierarchy, UiNode } from './types.js';

export interface XmlLimits {
  readonly maxBytes: number;
  readonly maxDepth: number;
  readonly maxNodes: number;
}

export const DEFAULT_XML_LIMITS: XmlLimits = { maxBytes: 8 * 1024 * 1024, maxDepth: 256, maxNodes: 50_000 };

const WEBVIEW_CLASS = 'android.webkit.WebView';
const NAME = '[A-Za-z_][A-Za-z0-9_.:-]*';
const PARTIAL_TAG_RE = new RegExp(`^\\s*(?:(?:${NAME})\\s*(?:=\\s*(?:"[^"<]*|'[^'<]*)?)?|/)?$`);
const MODELED = new Set([
  'index', 'text', 'resource-id', 'class', 'package', 'content-desc', 'checkable', 'checked', 'clickable', 'enabled',
  'focusable', 'focused', 'scrollable', 'long-clickable', 'password', 'selected', 'bounds',
]);

/** Control de flujo interno: nunca sale de `parseHierarchyXml`. */
class XmlFailure extends Error {
  constructor(
    readonly code: MobileErrorCode,
    message: string,
    readonly offset: number,
  ) {
    super(message);
  }
}

type MutableNode = Omit<UiNode, 'children'> & { readonly children: MutableNode[] };

/** Parser del subconjunto de XML que emite UIAutomator. Iterativo: la profundidad no consume pila. */
export function parseHierarchyXml(xml: string, limits: Partial<XmlLimits> = {}): MobileResult<UiHierarchy> {
  try {
    return ok(parse(xml, { ...DEFAULT_XML_LIMITS, ...limits }));
  } catch (error) {
    if (error instanceof XmlFailure) return fail(error.code, error.message, { offset: error.offset });
    throw error;
  }
}

function parse(xml: string, limits: XmlLimits): UiHierarchy {
  if (typeof xml !== 'string') throw new XmlFailure('xml_malformed', 'La jerarquía debe ser una cadena XML.', 0);
  if (Buffer.byteLength(xml, 'utf8') > limits.maxBytes) {
    throw new XmlFailure('xml_too_large', `La jerarquía supera ${limits.maxBytes} bytes.`, 0);
  }

  let pos = xml.charCodeAt(0) === 0xfeff ? 1 : 0;
  const declaration = /<\?xml\s[^<>?]*\?>/y;
  declaration.lastIndex = pos;
  if (declaration.test(xml)) pos = declaration.lastIndex;

  let rotation: number | null = null;
  const roots: MutableNode[] = [];
  const stack: MutableNode[] = [];
  let closed = false;
  let count = 0;

  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    const between = xml.slice(pos, lt === -1 ? xml.length : lt);
    if (between.trim() !== '') throw new XmlFailure('xml_malformed', 'Texto inesperado fuera de atributos.', pos);
    if (lt === -1) break;
    pos = lt;

    if (xml.startsWith('<!--', pos)) {
      const end = xml.indexOf('-->', pos + 4);
      if (end === -1) throw new XmlFailure('xml_truncated', 'Comentario XML sin cerrar.', pos);
      pos = end + 3;
      continue;
    }
    if (/^<!(?:DOCTYPE|ENTITY)/i.test(xml.slice(pos, pos + 9))) {
      throw new XmlFailure('xml_forbidden_declaration', 'No se admiten declaraciones DOCTYPE ni ENTITY.', pos);
    }

    const closing = /<\/([A-Za-z]+)\s*>/y;
    closing.lastIndex = pos;
    const close = closing.exec(xml);
    if (close) {
      const expected = stack.length > 0 ? 'node' : rotation !== null && !closed ? 'hierarchy' : null;
      if (close[1] !== expected) throw new XmlFailure('xml_malformed', 'Etiqueta de cierre inesperada.', pos);
      if (stack.length > 0) stack.pop();
      else closed = true;
      pos = closing.lastIndex;
      continue;
    }

    const tag = readOpenTag(xml, pos);
    if (closed) throw new XmlFailure('xml_malformed', 'Contenido después del elemento raíz.', pos);
    if (rotation === null) {
      if (tag.name !== 'hierarchy') throw new XmlFailure('xml_malformed', 'El elemento raíz debe ser <hierarchy>.', pos);
      const raw = tag.attributes.get('rotation') ?? '0';
      if (!/^[0-3]$/.test(raw)) throw new XmlFailure('xml_invalid_attribute', 'Atributo rotation inválido.', pos);
      rotation = Number(raw);
      closed = tag.selfClosing;
    } else {
      if (tag.name !== 'node') throw new XmlFailure('xml_malformed', 'Solo se admiten elementos <node>.', pos);
      count += 1;
      if (count > limits.maxNodes) throw new XmlFailure('xml_too_many_nodes', `La jerarquía supera ${limits.maxNodes} nodos.`, pos);
      if (stack.length + 1 > limits.maxDepth) {
        throw new XmlFailure('xml_too_deep', `La jerarquía supera ${limits.maxDepth} niveles.`, pos);
      }
      const parent = stack.at(-1);
      const siblings = parent ? parent.children : roots;
      const node = buildNode(tag.attributes, `${parent?.path ?? ''}/${siblings.length}`, parent?.inWebView ?? false, pos);
      siblings.push(node);
      if (!tag.selfClosing) stack.push(node);
    }
    pos = tag.end;
  }

  if (rotation === null) throw new XmlFailure('xml_truncated', 'La jerarquía está vacía.', pos);
  if (!closed) throw new XmlFailure('xml_truncated', 'La jerarquía termina con elementos sin cerrar.', pos);
  return { rotation, roots };
}

interface OpenTag {
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly selfClosing: boolean;
  readonly end: number;
}

function readOpenTag(xml: string, start: number): OpenTag {
  const nameRe = new RegExp(`<(${NAME})`, 'y');
  nameRe.lastIndex = start;
  const name = nameRe.exec(xml)?.[1];
  if (name === undefined) {
    // `<`, `</`, `</nod` o `<!DOC` al final del documento son un corte, no basura.
    if (/^<(?:\/[A-Za-z]*\s*|!-?|![A-Za-z]+)?$/.test(xml.slice(start, start + 64))) {
      throw new XmlFailure('xml_truncated', 'La jerarquía termina dentro de una etiqueta.', start);
    }
    throw new XmlFailure('xml_malformed', 'Etiqueta XML inválida.', start);
  }

  const attributes = new Map<string, string>();
  const attributeRe = new RegExp(`\\s+(${NAME})\\s*=\\s*(?:"([^"<]*)"|'([^'<]*)')`, 'y');
  const endRe = /\s*(\/?)>/y;
  let pos = nameRe.lastIndex;
  for (;;) {
    endRe.lastIndex = pos;
    const end = endRe.exec(xml);
    if (end) return { name, attributes, selfClosing: end[1] === '/', end: endRe.lastIndex };
    attributeRe.lastIndex = pos;
    const attribute = attributeRe.exec(xml);
    if (!attribute) {
      if (PARTIAL_TAG_RE.test(xml.slice(pos))) {
        throw new XmlFailure('xml_truncated', 'La jerarquía termina dentro de una etiqueta.', pos);
      }
      throw new XmlFailure('xml_malformed', 'Atributo XML inválido.', pos);
    }
    const key = attribute[1] ?? '';
    if (attributes.has(key)) throw new XmlFailure('xml_malformed', 'Atributo XML duplicado.', pos);
    attributes.set(key, decodeAttribute(attribute[2] ?? attribute[3] ?? '', pos));
    pos = attributeRe.lastIndex;
  }
}

const NAMED_ENTITIES = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"]]);

function decodeAttribute(raw: string, offset: number): string {
  // XML normaliza los blancos literales de un atributo; los saltos reales llegan como &#10;.
  const normalized = raw.replace(/\r\n|[\t\n\r]/g, ' ');
  if (!normalized.includes('&')) return normalized;
  const decoded = normalized.replace(/&(?:#x([0-9a-fA-F]+)|#([0-9]+)|([A-Za-z]+));|&/g, (_all, hex?: string, dec?: string, named?: string) => {
    if (named !== undefined) {
      const value = NAMED_ENTITIES.get(named);
      if (value !== undefined) return value;
    } else if (hex !== undefined || dec !== undefined) {
      const code = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec ?? '', 10);
      if (code <= 0x10ffff && (code >= 0x20 || code === 0x9 || code === 0xa || code === 0xd)) return String.fromCodePoint(code);
    }
    throw new XmlFailure('xml_malformed', 'Referencia de entidad XML inválida.', offset);
  });
  // Android puede emitir un emoji como dos referencias (par sustituto); suelto es inválido.
  if (/\p{Surrogate}/u.test(decoded)) throw new XmlFailure('xml_malformed', 'Referencia de entidad XML inválida.', offset);
  return decoded;
}

function buildNode(attributes: ReadonlyMap<string, string>, path: string, parentInWebView: boolean, offset: number): MutableNode {
  const text = (name: string): string => attributes.get(name) ?? '';
  // Ausente equivale a false: nunca se presume que un nodo esté habilitado.
  const flag = (name: string): boolean => {
    const value = attributes.get(name) ?? 'false';
    if (value !== 'true' && value !== 'false') {
      throw new XmlFailure('xml_invalid_attribute', `Atributo ${name} inválido.`, offset);
    }
    return value === 'true';
  };
  const rawIndex = attributes.get('index');
  if (rawIndex !== undefined && !/^-?\d{1,9}$/.test(rawIndex)) {
    throw new XmlFailure('xml_invalid_attribute', 'Atributo index inválido.', offset);
  }
  const bounds = parseBounds(attributes.get('bounds'), offset);
  return {
    path,
    index: rawIndex === undefined ? null : Number(rawIndex),
    text: text('text'),
    resourceId: text('resource-id'),
    className: text('class'),
    packageName: text('package'),
    contentDesc: text('content-desc'),
    checkable: flag('checkable'),
    checked: flag('checked'),
    clickable: flag('clickable'),
    enabled: flag('enabled'),
    focusable: flag('focusable'),
    focused: flag('focused'),
    scrollable: flag('scrollable'),
    longClickable: flag('long-clickable'),
    password: flag('password'),
    selected: flag('selected'),
    bounds,
    center:
      bounds && bounds.x2 > bounds.x1 && bounds.y2 > bounds.y1
        ? { x: Math.floor((bounds.x1 + bounds.x2) / 2), y: Math.floor((bounds.y1 + bounds.y2) / 2) }
        : null,
    inWebView: parentInWebView || text('class') === WEBVIEW_CLASS,
    extra: Object.fromEntries([...attributes].filter(([name]) => !MODELED.has(name))),
    children: [],
  };
}

function parseBounds(raw: string | undefined, offset: number): Bounds | null {
  if (raw === undefined) return null;
  const match = /^\[(-?\d{1,9}),(-?\d{1,9})\]\[(-?\d{1,9}),(-?\d{1,9})\]$/.exec(raw);
  if (!match) throw new XmlFailure('xml_invalid_attribute', 'Atributo bounds inválido.', offset);
  return { x1: Number(match[1]), y1: Number(match[2]), x2: Number(match[3]), y2: Number(match[4]) };
}
