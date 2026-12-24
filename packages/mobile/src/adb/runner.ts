import { validateArtifactName, type ArtifactKind, type ArtifactRef, type ArtifactSink } from '../artifacts/sink.js';
import { parseHierarchyXml, type XmlLimits } from '../hierarchy/parser.js';
import { isOnScreen, type UiHierarchy, type UiNode } from '../hierarchy/types.js';
import type {
  CaptureOptions,
  HierarchyDump,
  MobileRunnerPort,
  Screenshot,
  SwipeGesture,
  TapOutcome,
  TapTarget,
  WaitOutcome,
} from '../port.js';
import { fail, ok, type MobileErrorCode, type MobileResult } from '../result.js';
import { resolveSelector, validateSelector, type MobileSelector } from '../selectors/selector.js';
import {
  isRecord,
  MAX_SWIPE_DURATION_MS,
  validateDeviceId,
  validateInteger,
  validatePoint,
  validateWaitOptions,
  type Point,
  type WaitOptions,
} from '../validation.js';

import { encodeInputText } from './device-shell.js';
import { parseAdbDevices, type MobileDevice } from './devices.js';
import type { AdbExecResult, AdbExecutor } from './executor.js';

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface AdbUiAutomator2RunnerOptions {
  readonly executor: AdbExecutor;
  /** Opcional solo para `listDevices`; el resto de operaciones lo exige. */
  readonly deviceId?: string;
  readonly artifactSink?: ArtifactSink;
  readonly clock?: Clock;
  readonly xmlLimits?: Partial<XmlLimits>;
  readonly timeouts?: { readonly commandMs?: number; readonly dumpMs?: number; readonly screenshotMs?: number };
}

const SYSTEM_CLOCK: Clock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
const KEYCODE_BACK = '4';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_END = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
/** Fallos de la pantalla o del volcado que pueden resolverse solos al volver a sondear. */
const RETRYABLE_WHILE_WAITING: ReadonlySet<MobileErrorCode> = new Set<MobileErrorCode>([
  'not_found',
  'ambiguous_selector',
  'hierarchy_not_idle',
  'hierarchy_null_root',
  'hierarchy_dump_failed',
  'xml_truncated',
]);

type Exited = Extract<AdbExecResult, { kind: 'exited' }>;

export class AdbUiAutomator2Runner implements MobileRunnerPort {
  private readonly clock: Clock;
  private readonly commandMs: number;
  private readonly dumpMs: number;
  private readonly screenshotMs: number;

  constructor(private readonly options: AdbUiAutomator2RunnerOptions) {
    this.clock = options.clock ?? SYSTEM_CLOCK;
    this.commandMs = options.timeouts?.commandMs ?? 15_000;
    this.dumpMs = options.timeouts?.dumpMs ?? 30_000;
    this.screenshotMs = options.timeouts?.screenshotMs ?? 30_000;
  }

  async listDevices(): Promise<MobileResult<readonly MobileDevice[]>> {
    const result = await this.exec(['devices', '-l'], this.commandMs);
    return result.ok ? parseAdbDevices(result.value.stdout.toString('utf8')) : result;
  }

  async dumpHierarchy(options: CaptureOptions = {}): Promise<MobileResult<HierarchyDump>> {
    const ready = this.checkCapture(options);
    if (!ready.ok) return ready;
    // /dev/tty y no un archivo: uiautomator sale con código 0 aunque falle, y un `cat`
    // posterior devolvería el volcado de una pantalla anterior como si fuera la actual.
    const result = await this.execOnDevice(['exec-out', 'uiautomator', 'dump', '/dev/tty'], this.dumpMs);
    if (!result.ok) return result;
    const xml = extractHierarchyXml(result.value);
    if (!xml.ok) return xml;
    const hierarchy = parseHierarchyXml(xml.value, this.options.xmlLimits);
    if (!hierarchy.ok) return hierarchy;
    const artifact = await this.persist('hierarchy', options, Buffer.from(xml.value, 'utf8'));
    if (!artifact.ok) return artifact;
    return ok({ hierarchy: hierarchy.value, xml: xml.value, ...(artifact.value ? { artifact: artifact.value } : {}) });
  }

  async find(selector: MobileSelector): Promise<MobileResult<UiNode>> {
    const located = await this.locate(selector);
    return located.ok ? ok(located.value.node) : located;
  }

  async tap(target: TapTarget): Promise<MobileResult<TapOutcome>> {
    if (isRecord(target) && 'selector' in target) {
      const located = await this.locate(target.selector);
      if (!located.ok) return located;
      const { node, hierarchy } = located.value;
      const point = tappablePoint(hierarchy, node);
      if (!point.ok) return point;
      const sent = await this.sendTap(point.value);
      return sent.ok ? ok({ point: point.value, node }) : sent;
    }
    const point = validatePoint('point', target);
    if (!point.ok) return point;
    const sent = await this.sendTap(point.value);
    return sent.ok ? ok({ point: point.value }) : sent;
  }

  async type(text: string): Promise<MobileResult<void>> {
    const encoded = encodeInputText(text);
    return encoded.ok ? this.input(['text', encoded.value]) : encoded;
  }

  async swipe(gesture: SwipeGesture): Promise<MobileResult<void>> {
    const valid = validateSwipe(gesture);
    if (!valid.ok) return valid;
    const { from, to, durationMs } = valid.value;
    return this.input(['swipe', ...[from.x, from.y, to.x, to.y, durationMs].map(String)], durationMs);
  }

  async back(): Promise<MobileResult<void>> {
    return this.input(['keyevent', KEYCODE_BACK]);
  }

  /**
   * Sondea hasta que el selector resuelva a un único nodo. El último sondeo ocurre al
   * vencer el plazo; un volcado ya iniciado no se interrumpe y puede rebasarlo.
   */
  async waitFor(selector: MobileSelector, options: WaitOptions): Promise<MobileResult<WaitOutcome>> {
    const valid = validateWaitOptions(options);
    if (!valid.ok) return valid;
    const { timeoutMs, intervalMs } = valid.value;
    const start = this.clock.now();
    for (let attempts = 1; ; attempts += 1) {
      const found = await this.find(selector);
      const elapsedMs = Math.round(this.clock.now() - start);
      if (found.ok) return ok({ node: found.value, attempts, elapsedMs });
      if (!RETRYABLE_WHILE_WAITING.has(found.error.code)) return found;
      const remaining = timeoutMs - elapsedMs;
      if (remaining <= 0) {
        // Solo una pantalla observada sin el nodo es un timeout; lo demás conserva su causa.
        if (found.error.code !== 'not_found') return found;
        return fail('wait_timeout', `El selector no apareció en ${timeoutMs} ms.`, { attempts, elapsedMs });
      }
      await this.clock.sleep(Math.min(intervalMs, remaining));
    }
  }

  async screenshot(options: CaptureOptions = {}): Promise<MobileResult<Screenshot>> {
    const ready = this.checkCapture(options);
    if (!ready.ok) return ready;
    const result = await this.execOnDevice(['exec-out', 'screencap', '-p'], this.screenshotMs);
    if (!result.ok) return result;
    const png = result.value.stdout;
    if (png.length < 45 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || !png.subarray(-12).equals(PNG_END)) {
      return fail('screenshot_not_png', 'screencap no devolvió un PNG completo.', { sizeBytes: png.length });
    }
    const artifact = await this.persist('screenshot', options, png);
    if (!artifact.ok) return artifact;
    return ok({
      png,
      width: png.readUInt32BE(16),
      height: png.readUInt32BE(20),
      ...(artifact.value ? { artifact: artifact.value } : {}),
    });
  }

  private async locate(selector: MobileSelector): Promise<MobileResult<{ node: UiNode; hierarchy: UiHierarchy }>> {
    const valid = validateSelector(selector);
    if (!valid.ok) return valid;
    const dump = await this.dumpHierarchy();
    if (!dump.ok) return dump;
    const { hierarchy } = dump.value;
    const node = resolveSelector(hierarchy, valid.value);
    return node.ok ? ok({ node: node.value, hierarchy }) : node;
  }

  private sendTap(point: Point): Promise<MobileResult<void>> {
    return this.input(['tap', String(point.x), String(point.y)]);
  }

  private async input(args: readonly string[], extraMs = 0): Promise<MobileResult<void>> {
    const result = await this.execOnDevice(['shell', 'input', ...args], this.commandMs + extraMs);
    if (!result.ok) return result;
    // Sin shell v2 el código de salida del dispositivo se pierde; `input` calla cuando funciona.
    const output = `${result.value.stdout.toString('utf8')}\n${result.value.stderr.toString('utf8')}`;
    if (/^\s*(?:Error\b|usage:)|Exception\b|INJECT_EVENTS|not found/im.test(output)) {
      return fail('input_rejected', 'El dispositivo rechazó el evento de entrada.');
    }
    return ok(undefined);
  }

  private async execOnDevice(args: readonly string[], timeoutMs: number): Promise<MobileResult<Exited>> {
    if (this.options.deviceId === undefined) return fail('device_not_selected', 'La operación exige un deviceId.');
    const deviceId = validateDeviceId(this.options.deviceId);
    return deviceId.ok ? this.exec(['-s', deviceId.value, ...args], timeoutMs) : deviceId;
  }

  private async exec(args: readonly string[], timeoutMs: number): Promise<MobileResult<Exited>> {
    let result: AdbExecResult;
    try {
      result = await this.options.executor.run(args, { timeoutMs });
    } catch {
      return fail('adb_spawn_failed', 'El ejecutor de adb lanzó una excepción.');
    }
    if (result.kind === 'failed') {
      switch (result.reason) {
        case 'not_found':
          return fail('adb_not_found', 'No existe el binario de adb configurado.');
        case 'timeout':
          return fail('adb_timeout', `adb no terminó en ${timeoutMs} ms.`, { timeoutMs });
        case 'killed':
          return fail('adb_killed', 'El proceso de adb fue terminado externamente.');
        case 'output_limit':
          return fail('adb_output_limit', 'La salida de adb superó el límite configurado.');
        case 'spawn_failed':
          return fail('adb_spawn_failed', 'No se pudo iniciar adb.');
      }
    }
    return result.exitCode === 0 ? ok(result) : classifyExit(result);
  }

  private checkCapture(options: CaptureOptions): MobileResult<void> {
    if (options.artifactName === undefined) return ok(undefined);
    if (!this.options.artifactSink) return fail('artifact_sink_missing', 'Se pidió un artefacto sin configurar ArtifactSink.');
    const name = validateArtifactName(options.artifactName);
    return name.ok ? ok(undefined) : name;
  }

  private async persist(kind: ArtifactKind, options: CaptureOptions, data: Buffer): Promise<MobileResult<ArtifactRef | null>> {
    if (options.artifactName === undefined || !this.options.artifactSink) return ok(null);
    try {
      return await this.options.artifactSink.write({ name: options.artifactName, kind, data });
    } catch {
      return fail('artifact_write_failed', 'El ArtifactSink lanzó una excepción.');
    }
  }
}

export function validateSwipe(value: unknown): MobileResult<SwipeGesture> {
  if (!isRecord(value)) return fail('invalid_argument', 'swipe exige {from, to, durationMs}.', { argument: 'gesture' });
  const from = validatePoint('from', value.from);
  if (!from.ok) return from;
  const to = validatePoint('to', value.to);
  if (!to.ok) return to;
  const durationMs = validateInteger('durationMs', value.durationMs, 1, MAX_SWIPE_DURATION_MS);
  if (!durationMs.ok) return durationMs;
  return ok({ from: from.value, to: to.value, durationMs: durationMs.value });
}

/** Política de tap por selector: habilitado, con área y con el centro dentro del área visible. */
export function tappablePoint(hierarchy: UiHierarchy, node: UiNode): MobileResult<Point> {
  if (!node.enabled) return fail('node_disabled', 'El nodo está deshabilitado.', { path: node.path });
  if (!node.center) return fail('node_no_bounds', 'El nodo no tiene un área pulsable.', { path: node.path });
  if (!isOnScreen(hierarchy, node.center)) {
    return fail('node_off_screen', 'El centro del nodo queda fuera de la pantalla.', { path: node.path });
  }
  return ok(node.center);
}

function classifyExit(result: Exited): MobileResult<never> {
  const output = `${result.stderr.toString('utf8')}\n${result.stdout.subarray(0, 4096).toString('utf8')}`;
  const details = { exitCode: result.exitCode };
  if (/no permissions/i.test(output)) return fail('device_no_permissions', 'El host no tiene permisos sobre el dispositivo.', details);
  if (/device unauthorized/i.test(output)) return fail('device_unauthorized', 'El dispositivo no autorizó la depuración.', details);
  if (/device offline/i.test(output)) return fail('device_offline', 'El dispositivo está offline.', details);
  if (/device (?:'[^']*' )?not found|no devices\/emulators found/i.test(output)) {
    return fail('device_not_found', 'El dispositivo no está conectado.', details);
  }
  if (/cannot connect to daemon|failed to (?:start|check) (?:daemon|server)/i.test(output)) {
    return fail('adb_server_unavailable', 'El servidor de adb no está disponible.', details);
  }
  return fail('adb_command_failed', `adb terminó con código ${result.exitCode}.`, details);
}

function extractHierarchyXml(result: Exited): MobileResult<string> {
  let stdout: string;
  try {
    stdout = new TextDecoder('utf-8', { fatal: true }).decode(result.stdout);
  } catch {
    return fail('xml_malformed', 'El volcado no es UTF-8 válido.');
  }
  const start = stdout.indexOf('<');
  // Los mensajes de error solo se buscan si no hay XML: el texto de la app podría imitarlos.
  if (start === -1) {
    const output = `${stdout}\n${result.stderr.toString('utf8')}`;
    if (output.includes('could not get idle state')) {
      return fail('hierarchy_not_idle', 'La interfaz no alcanzó un estado de reposo.');
    }
    if (output.includes('null root node returned by UiTestAutomationBridge')) {
      return fail('hierarchy_null_root', 'UIAutomator no obtuvo el nodo raíz.');
    }
    return fail('hierarchy_dump_failed', 'uiautomator no devolvió ninguna jerarquía.');
  }
  // «hierchary» es la errata literal de AOSP.
  return ok(stdout.slice(start).replace(/UI hier(?:chary|archy) dumped to: \S+\s*$/, '').trimEnd());
}
