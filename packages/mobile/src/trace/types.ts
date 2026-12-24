import type { SwipeGesture } from '../port.js';
import type { MobileSelector } from '../selectors/selector.js';
import type { Point } from '../validation.js';

/** Todo evento lleva el volcado de la pantalla tal como estaba ANTES de la acción. */
interface TraceEventBase {
  readonly hierarchyXml: string;
}

export type TraceEvent =
  | (TraceEventBase & { readonly kind: 'tap'; readonly target: Point | { readonly nodePath: string } })
  | (TraceEventBase & { readonly kind: 'type'; readonly text: string })
  | (TraceEventBase & { readonly kind: 'swipe' } & SwipeGesture)
  | (TraceEventBase & { readonly kind: 'back' });

export interface ExplorationTrace {
  readonly schemaVersion: 1;
  readonly events: readonly TraceEvent[];
}

export type SelectorStrategy = 'resource-id' | 'content-desc' | 'text' | 'class+attribute' | 'class+instance';

export type FragileReason =
  /** El punto no cae sobre ningún nodo del volcado. */
  | 'no_node_at_point'
  /** El nodo ocupa la mayor parte de la pantalla: pulsar su centro sería otro gesto. */
  | 'target_covers_viewport'
  /** Ningún selector lleva a un punto que active el mismo elemento. */
  | 'no_equivalent_selector'
  /** Un swipe siempre depende de coordenadas de pantalla. */
  | 'gesture_uses_raw_coordinates'
  /** El volcado no identifica qué nodo tenía el foco al teclear. */
  | 'no_focused_node';

export type Stability =
  | { readonly fragile: false; readonly strategy: SelectorStrategy | 'global-action' }
  | { readonly fragile: true; readonly strategy: 'coordinates' | 'focus-assumed'; readonly reason: FragileReason };

interface MobileStepBase {
  readonly id: string;
  /** Índice del evento de la traza que originó el paso. */
  readonly sourceEvent: number;
  readonly stability: Stability;
}

export type MobileStep =
  | (MobileStepBase & {
      readonly kind: 'waitFor';
      readonly selector: MobileSelector;
      readonly timeoutMs: number;
      readonly intervalMs: number;
    })
  | (MobileStepBase & { readonly kind: 'tap'; readonly target: Point | { readonly selector: MobileSelector } })
  /** `focus`: nodo que debe tener el foco antes de teclear. */
  | (MobileStepBase & { readonly kind: 'type'; readonly text: string; readonly focus?: MobileSelector })
  | (MobileStepBase & { readonly kind: 'swipe' } & SwipeGesture)
  | (MobileStepBase & { readonly kind: 'back' });

export interface MobilePlan {
  readonly schemaVersion: 1;
  readonly steps: readonly MobileStep[];
  /** SHA-256 del JSON canónico de `{ schemaVersion, steps }`. */
  readonly sha256: string;
}
