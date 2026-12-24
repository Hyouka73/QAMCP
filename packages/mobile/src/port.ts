import type { MobileDevice } from './adb/devices.js';
import type { ArtifactRef } from './artifacts/sink.js';
import type { UiHierarchy, UiNode } from './hierarchy/types.js';
import type { MobileResult } from './result.js';
import type { MobileSelector } from './selectors/selector.js';
import type { Point, WaitOptions } from './validation.js';

export interface CaptureOptions {
  /** Si se indica, la captura se persiste con ese nombre en el `ArtifactSink`. */
  readonly artifactName?: string;
}

export interface HierarchyDump {
  readonly hierarchy: UiHierarchy;
  readonly xml: string;
  readonly artifact?: ArtifactRef;
}

export interface Screenshot {
  readonly png: Buffer;
  readonly width: number;
  readonly height: number;
  readonly artifact?: ArtifactRef;
}

export type TapTarget = Point | { readonly selector: MobileSelector };

export interface TapOutcome {
  readonly point: Point;
  /** Nodo resuelto; ausente en un tap por coordenadas. */
  readonly node?: UiNode;
}

export interface SwipeGesture {
  readonly from: Point;
  readonly to: Point;
  readonly durationMs: number;
}

export interface WaitOutcome {
  readonly node: UiNode;
  readonly attempts: number;
  readonly elapsedMs: number;
}

/**
 * Puerto interno de automatización móvil, ligado a un único dispositivo.
 * Ningún método rechaza su promesa: todo fallo es un `MobileFailure` con código estable.
 * Las llamadas a un mismo dispositivo deben ser secuenciales.
 */
export interface MobileRunnerPort {
  listDevices(): Promise<MobileResult<readonly MobileDevice[]>>;
  dumpHierarchy(options?: CaptureOptions): Promise<MobileResult<HierarchyDump>>;
  find(selector: MobileSelector): Promise<MobileResult<UiNode>>;
  tap(target: TapTarget): Promise<MobileResult<TapOutcome>>;
  type(text: string): Promise<MobileResult<void>>;
  swipe(gesture: SwipeGesture): Promise<MobileResult<void>>;
  back(): Promise<MobileResult<void>>;
  waitFor(selector: MobileSelector, options: WaitOptions): Promise<MobileResult<WaitOutcome>>;
  screenshot(options?: CaptureOptions): Promise<MobileResult<Screenshot>>;
}
