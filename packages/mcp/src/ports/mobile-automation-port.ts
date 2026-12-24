import path from 'node:path';

import {
  AdbUiAutomator2Runner,
  compileTrace,
  createAdbExecutor,
  createDirectoryArtifactSink,
  flattenHierarchy,
  parsePlan,
  runSteps,
  serializePlan,
  type AdbExecutor,
  type ArtifactRef,
  type CaptureOptions,
  type ExplorationTrace,
  type MobileDevice,
  type MobileError,
  type MobileErrorCode,
  type MobileResult,
  type MobileRunReport,
  type MobileSelector,
  type Point,
  type SwipeGesture,
  type TapTarget,
  type UiNode,
  type WaitOptions,
} from '@qap/mobile';

import { reject, succeed, unavailable, type CapabilityState, type PortResult } from './result.js';
import { ensureConfinedDirectory, isAbsoluteRoot, relativeInside, type ConfinementCode } from './workspace-confinement.js';

/** Política del host. `adbPath` nunca procede de argumentos, trazas ni planes. */
export interface MobileHostConfig {
  /** Ruta absoluta del binario de adb. */
  readonly adbPath: string;
  /** Directorio bajo la raíz del workspace. Sin él no se pueden guardar capturas. Se crea al usarlo. */
  readonly artifactDirectory?: string;
}

export type MobileFailureCode = MobileErrorCode | ConfinementCode;
type Outcome<T> = Promise<PortResult<T, MobileFailureCode>>;

export type MobileNode = Pick<
  UiNode,
  'path' | 'text' | 'resourceId' | 'contentDesc' | 'className' | 'enabled' | 'focused' | 'password' | 'inWebView' | 'bounds' | 'center'
>;

export interface MobileArtifact extends Omit<ArtifactRef, 'path'> {
  /** Relativa a la raíz del workspace, con `/`. */
  readonly workspacePath: string;
}

export interface MobileHierarchyCapture {
  readonly xml: string;
  readonly nodeCount: number;
  readonly artifact: MobileArtifact | null;
}

export interface MobileScreenCapture {
  readonly png: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly artifact: MobileArtifact | null;
}

export interface MobileCompiledPlan {
  /** Contiene en claro el texto tecleado: no debe llevar credenciales reales. */
  readonly serializedPlan: string;
  readonly sha256: string;
  readonly stepCount: number;
  /** Pasos que dependen de coordenadas o de un foco supuesto. */
  readonly fragileStepIds: readonly string[];
}

/**
 * Automatización Android. Las operaciones sobre un mismo `deviceId` se ejecutan de una en una en todo
 * el proceso, y `replayPlan` retiene el dispositivo hasta terminar el plan.
 */
export interface MobileAutomationPort {
  listDevices(): Outcome<readonly MobileDevice[]>;
  captureHierarchy(deviceId: string, options?: CaptureOptions): Outcome<MobileHierarchyCapture>;
  captureScreen(deviceId: string, options?: CaptureOptions): Outcome<MobileScreenCapture>;
  findNode(deviceId: string, selector: MobileSelector): Outcome<MobileNode>;
  waitForNode(deviceId: string, selector: MobileSelector, options: WaitOptions): Outcome<MobileNode>;
  tap(deviceId: string, target: TapTarget): Outcome<{ readonly point: Point }>;
  typeText(deviceId: string, text: string): Outcome<void>;
  swipe(deviceId: string, gesture: SwipeGesture): Outcome<void>;
  pressBack(deviceId: string): Outcome<void>;
  /** Pura: no usa dispositivo. */
  compilePlan(trace: ExplorationTrace): PortResult<MobileCompiledPlan, MobileFailureCode>;
  /** Comprueba el hash del plan antes de tocar el dispositivo. `PASS` acredita la reproducción, no un requisito. */
  replayPlan(deviceId: string, serializedPlan: string): Outcome<MobileRunReport>;
}

interface MobileRuntime {
  readonly executor: AdbExecutor;
  readonly artifacts: { readonly root: string; readonly relative: string } | null;
}

/** Global al proceso: dos composiciones (p. ej. dos workspaces) pueden compartir dispositivo. */
const deviceTails = new Map<string, Promise<void>>();

function onDevice<T>(deviceId: string, task: () => Promise<T>): Promise<T> {
  const run = (deviceTails.get(deviceId) ?? Promise.resolve()).then(task);
  const tail = run.then(() => undefined, () => undefined);
  deviceTails.set(deviceId, tail);
  void tail.then(() => {
    if (deviceTails.get(deviceId) === tail) deviceTails.delete(deviceId);
  });
  return run;
}

export function createMobileAutomationPort(
  config: MobileHostConfig | undefined,
  workspaceRoot: string | undefined,
  executor?: AdbExecutor,
): { port: MobileAutomationPort; state: CapabilityState<unknown> } {
  const state = compose(config, workspaceRoot, executor);

  const run = async <T, R>(
    deviceId: string,
    action: (runner: AdbUiAutomator2Runner) => Promise<MobileResult<T>>,
    project: (value: T) => R,
  ): Outcome<R> => {
    if (!state.ok) return state;
    const { executor: adb } = state.value;
    return onDevice(deviceId, async () => fromMobile(await action(new AdbUiAutomator2Runner({ executor: adb, deviceId })), project));
  };

  const capture = async <T extends { readonly artifact?: ArtifactRef }, R>(
    deviceId: string,
    options: CaptureOptions,
    action: (runner: AdbUiAutomator2Runner) => Promise<MobileResult<T>>,
    project: (value: T, artifact: MobileArtifact | null) => R,
  ): Outcome<R> => {
    if (!state.ok) return state;
    const { executor: adb, artifacts } = state.value;
    if (options.artifactName === undefined || artifacts === null) {
      return run(deviceId, action, (value) => project(value, null));
    }
    return onDevice(deviceId, async (): Outcome<R> => {
      // El directorio se valida antes de actuar sobre el dispositivo.
      const directory = await ensureConfinedDirectory(artifacts.root, artifacts.relative);
      if (!directory.ok) return directory;
      const sink = createDirectoryArtifactSink(directory.value.realPath);
      if (!sink.ok) return mobileFailure(sink.error);
      const runner = new AdbUiAutomator2Runner({ executor: adb, deviceId, artifactSink: sink.value });
      return fromMobile(await action(runner), (value) => project(value, describeArtifact(value.artifact, directory.value.workspacePath)));
    });
  };

  const port: MobileAutomationPort = {
    listDevices: async () => {
      if (!state.ok) return state;
      return fromMobile(await new AdbUiAutomator2Runner({ executor: state.value.executor }).listDevices(), (devices) => devices);
    },
    captureHierarchy: (deviceId, options = {}) => capture(deviceId, options, (runner) => runner.dumpHierarchy(options),
      ({ xml, hierarchy }, artifact) => ({ xml, nodeCount: flattenHierarchy(hierarchy).length, artifact })),
    captureScreen: (deviceId, options = {}) => capture(deviceId, options, (runner) => runner.screenshot(options),
      ({ png, width, height }, artifact) => ({ png, width, height, artifact })),
    findNode: (deviceId, selector) => run(deviceId, (runner) => runner.find(selector), describeNode),
    waitForNode: (deviceId, selector, options) => run(deviceId, (runner) => runner.waitFor(selector, options), ({ node }) => describeNode(node)),
    tap: (deviceId, target) => run(deviceId, (runner) => runner.tap(target), ({ point }) => ({ point })),
    typeText: (deviceId, text) => run(deviceId, (runner) => runner.type(text), () => undefined),
    swipe: (deviceId, gesture) => run(deviceId, (runner) => runner.swipe(gesture), () => undefined),
    pressBack: (deviceId) => run(deviceId, (runner) => runner.back(), () => undefined),
    compilePlan: (trace) => {
      if (!state.ok) return state;
      return fromMobile(compileTrace(trace), (plan) => ({
        serializedPlan: serializePlan(plan),
        sha256: plan.sha256,
        stepCount: plan.steps.length,
        fragileStepIds: plan.steps.filter((step) => step.stability.fragile).map((step) => step.id),
      }));
    },
    replayPlan: async (deviceId, serializedPlan) => {
      if (!state.ok) return state;
      const plan = parsePlan(serializedPlan);
      if (!plan.ok) return mobileFailure(plan.error);
      return run(deviceId, async (runner) => ({ ok: true, value: await runSteps(runner, plan.value.steps) }), (report) => report);
    },
  };
  return { port, state };
}

function compose(config: MobileHostConfig | undefined, workspaceRoot: string | undefined, override: AdbExecutor | undefined): CapabilityState<MobileRuntime> {
  if (config === undefined) return unavailable('mobile_automation', 'not_configured', 'El host no ha configurado la automatización móvil.');
  const invalid = (detail: string) => unavailable('mobile_automation', 'invalid_configuration', `Configuración móvil inválida: ${detail}`);
  try {
    // Solo valida la ruta: adb no se lanza hasta la primera operación.
    const executor = createAdbExecutor({ adbPath: config.adbPath });
    if (!executor.ok) return invalid(executor.error.message);
    const runtime = { executor: override ?? executor.value };
    if (config.artifactDirectory === undefined) return succeed({ ...runtime, artifacts: null });
    if (!isAbsoluteRoot(workspaceRoot)) return invalid('artifactDirectory exige una raíz de workspace absoluta.');
    const relative = relativeInside(path.resolve(workspaceRoot), path.resolve(workspaceRoot, config.artifactDirectory));
    if (relative === null) return invalid('artifactDirectory debe quedar dentro de la raíz del workspace.');
    return succeed({ ...runtime, artifacts: { root: workspaceRoot, relative } });
  } catch {
    return invalid('no se pudo interpretar.');
  }
}

function fromMobile<T, R>(result: MobileResult<T>, project: (value: T) => R): PortResult<R, MobileFailureCode> {
  return result.ok ? succeed(project(result.value)) : mobileFailure(result.error);
}

function mobileFailure({ code, message, details }: MobileError): PortResult<never, MobileFailureCode> {
  return reject(code, message, details);
}

function describeNode(node: UiNode): MobileNode {
  const { path: nodePath, text, resourceId, contentDesc, className, enabled, focused, password, inWebView, bounds, center } = node;
  return { path: nodePath, text, resourceId, contentDesc, className, enabled, focused, password, inWebView, bounds, center };
}

function describeArtifact(artifact: ArtifactRef | undefined, directory: string): MobileArtifact | null {
  if (artifact === undefined) return null;
  const { kind, fileName, mediaType, sha256, sizeBytes } = artifact;
  return { kind, fileName, mediaType, sha256, sizeBytes, workspacePath: `${directory}/${fileName}` };
}
