import vm from 'node:vm';

import { flattenHierarchy, type Bounds, type UiHierarchy, type UiNode } from '../hierarchy/types.js';
import { fail, ok, type MobileResult } from '../result.js';
import { isRecord } from '../validation.js';

/** Una cadena equivale a `{ exact }`. */
export type TextMatcher =
  | string
  | { readonly exact: string }
  | { readonly contains: string }
  | { readonly regex: string; readonly flags?: string };

/** Criterios combinados con AND. Exige al menos uno además de `instance`. */
export interface MobileSelector {
  readonly resourceId?: string;
  readonly contentDesc?: TextMatcher;
  readonly text?: TextMatcher;
  readonly className?: string;
  readonly bounds?: Bounds;
  /** N-ésima coincidencia (base 0) en orden de documento. */
  readonly instance?: number;
}

const KEYS = new Set(['resourceId', 'contentDesc', 'text', 'className', 'bounds', 'instance']);
const MAX_PATTERN_LENGTH = 512;
const REGEX_BUDGET_MS = 250;

/** Valida también selectores deserializados: una clave desconocida ampliaría la búsqueda en silencio. */
export function validateSelector(value: unknown): MobileResult<MobileSelector> {
  if (!isRecord(value)) return invalid('El selector debe ser un objeto.');
  const keys = Object.keys(value).filter((key) => value[key] !== undefined);
  if (keys.some((key) => !KEYS.has(key))) return invalid('El selector contiene claves desconocidas.');
  if (!keys.some((key) => key !== 'instance')) return invalid('El selector no tiene ningún criterio.');
  for (const key of ['resourceId', 'className'] as const) {
    const item = value[key];
    if (item !== undefined && (typeof item !== 'string' || item === '')) return invalid(`${key} debe ser una cadena no vacía.`);
  }
  for (const key of ['text', 'contentDesc'] as const) {
    if (value[key] !== undefined && !isValidMatcher(value[key])) return invalid(`${key} no es un criterio de texto válido.`);
  }
  if (value.bounds !== undefined && !isBounds(value.bounds)) return invalid('bounds debe ser {x1, y1, x2, y2} con enteros.');
  const { instance } = value;
  if (instance !== undefined && (typeof instance !== 'number' || !Number.isSafeInteger(instance) || instance < 0)) {
    return invalid('instance debe ser un entero mayor o igual a 0.');
  }
  return ok(value);
}

export function resolveSelector(hierarchy: UiHierarchy, selector: MobileSelector): MobileResult<UiNode> {
  const matches = matchSelector(hierarchy, selector);
  if (!matches.ok) return matches;
  const { value: nodes } = matches;
  if (selector.instance === undefined && nodes.length > 1) {
    return fail('ambiguous_selector', `El selector coincide con ${nodes.length} nodos y no declara instance.`, {
      matches: nodes.length,
    });
  }
  const node = nodes[selector.instance ?? 0];
  return node ? ok(node) : fail('not_found', 'Ningún nodo coincide con el selector.', { matches: nodes.length });
}

/** Coincidencias en orden de documento, sin aplicar `instance`. */
export function matchSelector(hierarchy: UiHierarchy, selector: MobileSelector): MobileResult<UiNode[]> {
  const valid = validateSelector(selector);
  if (!valid.ok) return valid;
  const { resourceId, className, bounds, text, contentDesc } = selector;
  let nodes = flattenHierarchy(hierarchy).filter(
    (node) =>
      (resourceId === undefined || node.resourceId === resourceId) &&
      (className === undefined || node.className === className) &&
      (bounds === undefined || sameBounds(node.bounds, bounds)),
  );
  for (const [matcher, read] of [
    [text, (node: UiNode) => node.text],
    [contentDesc, (node: UiNode) => node.contentDesc],
  ] as const) {
    if (matcher === undefined) continue;
    const hits = matchTexts(nodes.map(read), matcher);
    if (!hits.ok) return hits;
    nodes = nodes.filter((_node, i) => hits.value[i]);
  }
  return ok(nodes);
}

function matchTexts(values: readonly string[], matcher: TextMatcher): MobileResult<readonly boolean[]> {
  if (typeof matcher === 'string') return ok(values.map((value) => value === matcher));
  if ('exact' in matcher) return ok(values.map((value) => value === matcher.exact));
  if ('contains' in matcher) return ok(values.map((value) => value.includes(matcher.contains)));
  // Un patrón con backtracking exponencial bloquearía el proceso: vm permite acotarlo.
  // El patrón viaja como dato JSON; el código evaluado es constante.
  try {
    const output: unknown = vm.runInNewContext(
      '(() => { const i = JSON.parse(input); const r = new RegExp(i.p, i.f); return JSON.stringify(i.v.map((t) => r.test(t))); })()',
      { input: JSON.stringify({ p: matcher.regex, f: matcher.flags ?? '', v: values }) },
      { timeout: REGEX_BUDGET_MS },
    );
    return ok(JSON.parse(String(output)) as boolean[]);
  } catch {
    return fail('selector_regex_timeout', `La expresión regular superó ${REGEX_BUDGET_MS} ms.`);
  }
}

function isValidMatcher(value: unknown): value is TextMatcher {
  if (typeof value === 'string') return value !== '';
  if (!isRecord(value)) return false;
  const keys = Object.keys(value).sort().join(',');
  if (keys === 'exact') return typeof value.exact === 'string' && value.exact !== '';
  if (keys === 'contains') return typeof value.contains === 'string' && value.contains !== '';
  if (keys !== 'regex' && keys !== 'flags,regex') return false;
  const { regex, flags = '' } = value;
  if (typeof regex !== 'string' || regex === '' || regex.length > MAX_PATTERN_LENGTH) return false;
  // Sin g/y: su lastIndex haría depender el resultado del nodo anterior.
  if (typeof flags !== 'string' || !/^[imsu]*$/.test(flags)) return false;
  try {
    new RegExp(regex, flags);
    return true;
  } catch {
    return false;
  }
}

function isBounds(value: unknown): value is Bounds {
  return (
    isRecord(value) &&
    Object.keys(value).sort().join(',') === 'x1,x2,y1,y2' &&
    Object.values(value).every((item) => Number.isSafeInteger(item))
  );
}

function sameBounds(a: Bounds | null, b: Bounds): boolean {
  return a !== null && a.x1 === b.x1 && a.y1 === b.y1 && a.x2 === b.x2 && a.y2 === b.y2;
}

function invalid(message: string): MobileResult<never> {
  return fail('invalid_selector', message);
}
