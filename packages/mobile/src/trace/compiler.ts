import { encodeInputText } from '../adb/device-shell.js';
import { tappablePoint, validateSwipe } from '../adb/runner.js';
import { parseHierarchyXml, type XmlLimits } from '../hierarchy/parser.js';
import { boundsContain, flattenHierarchy, type UiHierarchy, type UiNode } from '../hierarchy/types.js';
import type { SwipeGesture } from '../port.js';
import { fail, ok, type MobileResult } from '../result.js';
import type { MobileSelector } from '../selectors/selector.js';
import { isRecord, validatePoint, validateWaitOptions, type Point, type WaitOptions } from '../validation.js';

import { createPlan } from './plan.js';
import type { ExplorationTrace, FragileReason, MobilePlan, MobileStep, SelectorStrategy, Stability } from './types.js';

export interface CompileOptions {
  readonly wait?: WaitOptions;
  readonly xmlLimits?: Partial<XmlLimits>;
}

const DEFAULT_WAIT: WaitOptions = { timeoutMs: 10_000, intervalMs: 500 };
/** A partir de esta fracción de pantalla, el centro del nodo no representa el punto pulsado. */
const VIEWPORT_COVER_RATIO = 0.5;
const STRATEGY_ORDER: readonly SelectorStrategy[] = ['resource-id', 'content-desc', 'text', 'class+attribute', 'class+instance'];

interface ExactSelector {
  readonly resourceId?: string;
  readonly contentDesc?: string;
  readonly text?: string;
  readonly className?: string;
}

interface Choice {
  readonly selector: MobileSelector;
  readonly strategy: SelectorStrategy;
}

type StepBody = MobileStep extends infer S ? (S extends MobileStep ? Omit<S, 'id' | 'sourceEvent'> : never) : never;

/** Función pura: sin reloj, azar ni E/S. La misma traza produce los mismos bytes. */
export function compileTrace(trace: ExplorationTrace, options: CompileOptions = {}): MobileResult<MobilePlan> {
  const wait = validateWaitOptions(options.wait ?? DEFAULT_WAIT);
  if (!wait.ok) return wait;
  const input: unknown = trace;
  if (!isRecord(input) || input.schemaVersion !== 1 || !Array.isArray(input.events)) {
    return fail('trace_invalid', 'La traza no cumple el formato {schemaVersion: 1, events}.');
  }
  if (input.events.length === 0) return fail('trace_invalid', 'La traza no contiene eventos.');

  const steps: MobileStep[] = [];
  for (const [index, event] of (input.events as unknown[]).entries()) {
    const bodies = compileEvent(event, wait.value, options.xmlLimits);
    if (!bodies.ok) {
      const { code, message, details } = bodies.error;
      return fail(code, `Evento ${index}: ${message}`, { ...details, eventIndex: index });
    }
    for (const body of bodies.value) {
      steps.push({ id: `step-${String(steps.length + 1).padStart(4, '0')}`, sourceEvent: index, ...body });
    }
  }
  return ok(createPlan(steps));
}

function compileEvent(event: unknown, wait: WaitOptions, limits?: Partial<XmlLimits>): MobileResult<StepBody[]> {
  if (!isRecord(event) || typeof event.hierarchyXml !== 'string') {
    return fail('trace_invalid', 'El evento exige kind y hierarchyXml.');
  }
  const parsed = parseHierarchyXml(event.hierarchyXml, limits);
  if (!parsed.ok) return parsed;
  const screen = new Screen(parsed.value);
  const waitFor = (choice: Choice): StepBody => ({
    kind: 'waitFor',
    selector: choice.selector,
    ...wait,
    stability: stable(choice.strategy),
  });
  /** Acciones sin nodo propio: se espera a un nodo que identifique la pantalla. */
  const afterAnchor = (body: StepBody, preferred?: UiNode): MobileResult<StepBody[]> => {
    const anchor = (preferred && screen.select(preferred)) ?? screen.anchor();
    return anchor
      ? ok([waitFor(anchor), body])
      : fail('trace_no_anchor', 'El volcado no contiene ningún nodo que sirva para esperar la pantalla.');
  };

  switch (event.kind) {
    case 'tap': {
      const target = compileTap(screen, event.target);
      if (!target.ok) return target;
      if ('choice' in target.value) {
        const { choice } = target.value;
        return ok([waitFor(choice), { kind: 'tap', target: { selector: choice.selector }, stability: stable(choice.strategy) }]);
      }
      const { point, reason } = target.value;
      return afterAnchor({ kind: 'tap', target: point, stability: { fragile: true, strategy: 'coordinates', reason } });
    }
    case 'type': {
      const text = encodeInputText(event.text);
      if (!text.ok) return text;
      const literal = event.text as string;
      const focused = screen.focused();
      const choice = focused && screen.select(focused);
      if (choice) {
        return ok([waitFor(choice), { kind: 'type', text: literal, focus: choice.selector, stability: stable(choice.strategy) }]);
      }
      return afterAnchor({
        kind: 'type',
        text: literal,
        stability: { fragile: true, strategy: 'focus-assumed', reason: 'no_focused_node' },
      });
    }
    case 'swipe': {
      const gesture = validateSwipe(event);
      if (!gesture.ok) return gesture;
      const swipe: SwipeGesture = gesture.value;
      return afterAnchor(
        {
          kind: 'swipe',
          ...swipe,
          stability: { fragile: true, strategy: 'coordinates', reason: 'gesture_uses_raw_coordinates' },
        },
        screen.nodesAt(swipe.from).filter((node) => node.scrollable).at(-1),
      );
    }
    case 'back':
      return afterAnchor({ kind: 'back', stability: { fragile: false, strategy: 'global-action' } });
    default:
      return fail('trace_invalid', 'Tipo de evento desconocido.');
  }
}

type TapPlan = { readonly choice: Choice } | { readonly point: Point; readonly reason: FragileReason };

function compileTap(screen: Screen, target: unknown): MobileResult<TapPlan> {
  if (isRecord(target) && 'nodePath' in target) {
    const node = screen.nodes.find((candidate) => candidate.path === target.nodePath);
    if (!node) return fail('trace_invalid', 'nodePath no existe en el volcado del evento.');
    const point = tappablePoint(screen.hierarchy, node);
    if (!point.ok) return fail('trace_target_untappable', point.error.message, { cause: point.error.code });
    const choice = screen.select(node);
    return ok(choice ? { choice } : { point: point.value, reason: 'no_equivalent_selector' });
  }

  const valid = validatePoint('target', target);
  if (!valid.ok) return valid;
  const point = valid.value;
  const hit = screen.nodesAt(point).at(-1);
  if (!hit) return ok({ point, reason: 'no_node_at_point' });
  if (screen.coverage(hit) >= VIEWPORT_COVER_RATIO) return ok({ point, reason: 'target_covers_viewport' });

  // El nodo tocado o un ancestro hasta el que recibe el click, siempre que pulsar
  // su centro active ese mismo elemento y no un hijo o una capa superpuesta.
  const receiver = screen.clickReceiver(hit);
  const candidates = [hit];
  for (let node: UiNode | undefined = hit; receiver && node && node !== receiver; ) {
    node = screen.parent(node);
    if (node) candidates.push(node);
  }
  let best: Choice | undefined;
  for (const node of candidates) {
    const center = tappablePoint(screen.hierarchy, node);
    if (!center.ok) continue;
    const reached = screen.nodesAt(center.value).at(-1);
    const equivalent = reached && (receiver ? screen.clickReceiver(reached) === receiver : reached === hit);
    const choice = equivalent ? screen.select(node) : undefined;
    if (choice && (!best || rank(choice) < rank(best))) best = choice;
  }
  return ok(best ? { choice: best } : { point, reason: 'no_equivalent_selector' });
}

class Screen {
  readonly nodes: readonly UiNode[];
  private readonly byPath: ReadonlyMap<string, UiNode>;

  constructor(readonly hierarchy: UiHierarchy) {
    this.nodes = flattenHierarchy(hierarchy);
    this.byPath = new Map(this.nodes.map((node) => [node.path, node]));
  }

  parent(node: UiNode): UiNode | undefined {
    return this.byPath.get(node.path.slice(0, node.path.lastIndexOf('/')));
  }

  /** Nodos bajo el punto en orden de documento: el último es el dibujado encima. */
  nodesAt(point: Point): UiNode[] {
    return this.nodes.filter((node) => node.bounds !== null && boundsContain(node.bounds, point));
  }

  clickReceiver(node: UiNode): UiNode | undefined {
    let current: UiNode | undefined = node;
    while (current && !current.clickable) current = this.parent(current);
    return current;
  }

  /** Nodo con foco más profundo; `undefined` si no hay exactamente uno. */
  focused(): UiNode | undefined {
    const focused = this.nodes.filter((node) => node.focused);
    // Cada nodo se marca una sola vez: comparar los enfocados entre sí sería cuadrático.
    const ancestors = new Set<UiNode>();
    for (const node of focused) {
      for (let up = this.parent(node); up && !ancestors.has(up); up = this.parent(up)) ancestors.add(up);
    }
    const deepest = focused.filter((node) => !ancestors.has(node));
    return deepest.length === 1 ? deepest[0] : undefined;
  }

  coverage(node: UiNode): number {
    const viewport = Math.max(0, ...this.hierarchy.roots.map(area));
    return viewport === 0 ? 0 : area(node) / viewport;
  }

  /** Selector más estable que identifica solo a este nodo en este volcado. */
  select(node: UiNode): Choice | undefined {
    const id = node.resourceId === '' ? undefined : { resourceId: node.resourceId };
    const desc = node.contentDesc === '' ? undefined : { contentDesc: node.contentDesc };
    // El texto de un campo de contraseña son viñetas: solo revelaría su longitud.
    const text = node.text === '' || node.password ? undefined : { text: node.text };

    if (id && this.isUnique(id)) return { selector: id, strategy: 'resource-id' };
    if (desc && this.isUnique(desc)) return { selector: desc, strategy: 'content-desc' };
    if (text && this.isUnique(text)) return { selector: text, strategy: 'text' };
    if (node.className === '') return undefined;

    const className = { className: node.className };
    for (const parts of [[id], [desc], [text], [id, desc], [id, text], [desc, text], [id, desc, text]]) {
      if (parts.some((part) => part === undefined)) continue;
      const selector = parts.reduce<ExactSelector>((merged, part) => ({ ...merged, ...part }), className);
      if (this.isUnique(selector)) return { selector, strategy: 'class+attribute' };
    }
    const instance = this.nodes.filter((other) => other.className === node.className).indexOf(node);
    return { selector: { ...className, instance }, strategy: 'class+instance' };
  }

  /** Primer nodo, por estrategia y luego por orden de documento, que identifica la pantalla. */
  anchor(): Choice | undefined {
    for (const [key, strategy] of [
      ['resourceId', 'resource-id'],
      ['contentDesc', 'content-desc'],
      ['text', 'text'],
    ] as const) {
      const counts = new Map<string, number>();
      for (const node of this.nodes) counts.set(node[key], (counts.get(node[key]) ?? 0) + 1);
      const node = this.nodes.find(
        (candidate) => candidate[key] !== '' && counts.get(candidate[key]) === 1 && !(key === 'text' && candidate.password),
      );
      if (node) return { selector: { [key]: node[key] }, strategy };
    }
    const first = this.nodes.find((node) => node.className !== '');
    return first && { selector: { className: first.className, instance: 0 }, strategy: 'class+instance' };
  }

  private isUnique(expected: ExactSelector): boolean {
    let count = 0;
    for (const node of this.nodes) {
      if (
        (expected.resourceId === undefined || node.resourceId === expected.resourceId) &&
        (expected.contentDesc === undefined || node.contentDesc === expected.contentDesc) &&
        (expected.text === undefined || node.text === expected.text) &&
        (expected.className === undefined || node.className === expected.className)
      ) {
        count += 1;
        if (count > 1) return false;
      }
    }
    return count === 1;
  }
}

function area(node: UiNode): number {
  return node.bounds && node.center ? (node.bounds.x2 - node.bounds.x1) * (node.bounds.y2 - node.bounds.y1) : 0;
}

function rank(choice: Choice): number {
  return STRATEGY_ORDER.indexOf(choice.strategy);
}

function stable(strategy: SelectorStrategy | 'global-action'): Stability {
  return { fragile: false, strategy };
}
