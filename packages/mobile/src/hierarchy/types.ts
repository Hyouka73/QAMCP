import type { Point } from '../validation.js';

/** Rectángulo de UIAutomator: x2/y2 son exclusivos. */
export interface Bounds {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface UiNode {
  /** Posición entre hermanos desde la raíz, p. ej. `/0/2/1`. No usa el atributo `index`, que puede tener huecos. */
  readonly path: string;
  readonly index: number | null;
  readonly text: string;
  readonly resourceId: string;
  readonly className: string;
  readonly packageName: string;
  readonly contentDesc: string;
  readonly checkable: boolean;
  readonly checked: boolean;
  readonly clickable: boolean;
  readonly enabled: boolean;
  readonly focusable: boolean;
  readonly focused: boolean;
  readonly scrollable: boolean;
  readonly longClickable: boolean;
  readonly password: boolean;
  readonly selected: boolean;
  readonly bounds: Bounds | null;
  /** `null` cuando no hay bounds o su área es cero. */
  readonly center: Point | null;
  /** Verdadero en el propio `android.webkit.WebView` y en todo su subárbol. */
  readonly inWebView: boolean;
  /** Atributos no modelados (`hint`, `drawing-order`, `displayed`...). */
  readonly extra: Readonly<Record<string, string>>;
  readonly children: readonly UiNode[];
}

export interface UiHierarchy {
  readonly rotation: number;
  readonly roots: readonly UiNode[];
}

/** Todos los nodos en orden de documento (preorden). */
export function flattenHierarchy(hierarchy: UiHierarchy): UiNode[] {
  const result: UiNode[] = [];
  const stack = [...hierarchy.roots].reverse();
  for (let node = stack.pop(); node; node = stack.pop()) {
    result.push(node);
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const child = node.children[i];
      if (child) stack.push(child);
    }
  }
  return result;
}

export function boundsContain(bounds: Bounds, point: Point): boolean {
  return point.x >= bounds.x1 && point.x < bounds.x2 && point.y >= bounds.y1 && point.y < bounds.y2;
}

/** El dump no declara el tamaño de pantalla: el área visible es la de los nodos raíz. */
export function isOnScreen(hierarchy: UiHierarchy, point: Point): boolean {
  if (point.x < 0 || point.y < 0) return false;
  const roots = hierarchy.roots.filter((root) => root.center !== null);
  return roots.length === 0 || roots.some((root) => root.bounds !== null && boundsContain(root.bounds, point));
}
