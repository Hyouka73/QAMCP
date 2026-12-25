import { lstatSync } from 'node:fs';
import { join } from 'node:path';

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { flattenHierarchy, parseHierarchyXml, parsePlan, type ExplorationTrace, type MobileRunReport, type MobileSelector, type Point, type TraceEvent } from '@qap/mobile';

import type { CapabilityRuntime } from '../capability-runtime.js';
import type { IMcpToolHandler, McpInvocationContext } from '../dispatcher.js';
import type { CapabilityUnavailable, MobileAutomationPort, MobileNode, PortFailure, PortResult } from '../ports/index.js';
import { confineExistingPath, readConfinedFile } from '../ports/workspace-confinement.js';

import { boundedText, integerIn, jsonWithin, matchesAction, onlyKeys, type ActionKeys } from './capability-arguments.js';
import {
  BAD_REQUEST, busy, cancelled, classifyFileFailure, clip, failed, notAvailable, operator, success, TECHNICAL_ERROR, tool, type FailureClass,
} from './capability-response.js';
import { definition, isObject, projectRoot, result, type StateDependencies } from './state-services.js';

const CAPABILITY = 'mobile_automation';
const ACTIONS: ActionKeys = {
  list_devices: { required: [] },
  capture_hierarchy: { required: ['device_id', 'artifact_name'] },
  capture_screen: { required: ['device_id', 'artifact_name'] },
  find_node: { required: ['device_id', 'selector'] },
  wait_for_node: { required: ['device_id', 'selector'], optional: ['timeout_ms', 'interval_ms'] },
  tap: { required: ['device_id'], optional: ['selector', 'point'] },
  type_text: { required: ['device_id', 'text'] },
  swipe: { required: ['device_id', 'from', 'to', 'duration_ms'] },
  press_back: { required: ['device_id'] },
  compile_plan: { required: ['events'] },
  replay_plan: { required: ['device_id', 'serialized_plan'] },
};
/** Solo observan: repetirlas no duplica efectos en el dispositivo. */
const OBSERVERS = ['list_devices', 'capture_hierarchy', 'capture_screen', 'find_node', 'wait_for_node'];
/** Cancelada a medias, una de estas pudo llegar al dispositivo. */
const EFFECTS = ['tap', 'type_text', 'swipe', 'press_back', 'replay_plan'];

const MAX_WAIT_MS = 60_000;
const MAX_INTERVAL_MS = 5_000;
const MAX_GESTURE_MS = 10_000;
const DEFAULT_WAIT = { timeoutMs: 10_000, intervalMs: 500 };
const MAX_PLAN_CHARS = 262_144;
const MAX_PLAN_STEPS = 200;
/** Compilar analiza el XML de cada evento, aunque se repita: se acota cada archivo y la suma de todos los eventos. */
const HIERARCHY_LIMITS = { maxBytes: 1_048_576, maxNodes: 5_000 };
const MAX_TRACE_BYTES = 16 * 1024 * 1024;
const MAX_TRACE_NODES = 100_000;

interface EventArguments {
  readonly kind: 'tap' | 'type' | 'swipe' | 'back';
  readonly hierarchy_path: string;
  readonly node_path?: string;
  readonly point?: Point;
  readonly text?: string;
  readonly from?: Point;
  readonly to?: Point;
  readonly duration_ms?: number;
}

/** Datos de la llamada, ya validados. */
interface MobileArguments {
  readonly action: string;
  readonly device_id?: string;
  readonly artifact_name?: string;
  readonly selector?: MobileSelector;
  readonly point?: Point;
  readonly from?: Point;
  readonly to?: Point;
  readonly duration_ms?: number;
  readonly timeout_ms?: number;
  readonly interval_ms?: number;
  readonly text?: string;
  readonly events?: readonly EventArguments[];
  readonly serialized_plan?: string;
}

const isPoint = (value: unknown): boolean =>
  onlyKeys(value, ['x', 'y']) && integerIn(value.x, 0, 32_767) && integerIn(value.y, 0, 32_767);
/** El juego de caracteres lo decide la librería, que explica el motivo. */
const isTypedText = (value: unknown): boolean => typeof value === 'string' && value.length >= 1 && value.length <= 1_000;
const isGestureTime = (value: unknown): boolean => integerIn(value, 1, MAX_GESTURE_MS);

const FIELDS: Readonly<Record<string, (value: unknown) => boolean>> = {
  // El primer carácter alfanumérico impide que adb lo lea como una opción.
  device_id: (value) => typeof value === 'string' && value.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value),
  artifact_name: (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(value),
  selector: (value) => onlyKeys(value, ['resourceId', 'className', 'text', 'contentDesc', 'bounds', 'instance']) && jsonWithin(value, 4_096),
  point: isPoint,
  from: isPoint,
  to: isPoint,
  duration_ms: isGestureTime,
  timeout_ms: (value) => integerIn(value, 0, MAX_WAIT_MS),
  interval_ms: (value) => integerIn(value, 100, MAX_INTERVAL_MS),
  text: isTypedText,
  events: (value) => Array.isArray(value) && value.length >= 1 && value.length <= 100 && value.every(isEvent),
  serialized_plan: (value) => typeof value === 'string' && value.length >= 1 && value.length <= MAX_PLAN_CHARS,
};

export function validateMobileArguments(args: unknown): boolean {
  if (!matchesAction(args, ACTIONS)) return false;
  if (args.action === 'tap' && (args.selector === undefined) === (args.point === undefined)) return false;
  return Object.entries(FIELDS).every(([key, accepts]) => args[key] === undefined || accepts(args[key]));
}

function isEvent(value: unknown): boolean {
  if (!isObject(value) || !boundedText(value.hierarchy_path, 1_024)) return false;
  const only = (...keys: string[]): boolean => onlyKeys(value, ['kind', 'hierarchy_path', ...keys]);
  switch (value.kind) {
    case 'tap':
      return value.point === undefined ? only('node_path') && boundedText(value.node_path, 1_024) : only('point') && isPoint(value.point);
    case 'type':
      return only('text') && isTypedText(value.text);
    case 'swipe':
      return only('from', 'to', 'duration_ms') && isPoint(value.from) && isPoint(value.to) && isGestureTime(value.duration_ms);
    case 'back':
      return only();
    default:
      return false;
  }
}

/** Una llamada en curso. */
interface Call {
  readonly root: string;
  readonly args: MobileArguments;
  readonly port: MobileAutomationPort;
  readonly scope: AbortSignal;
}

export class MobileHandler implements IMcpToolHandler {
  readonly definition = definition('qap_mobile');

  constructor(private readonly dependencies: StateDependencies, private readonly runtime: CapabilityRuntime) {}

  validateArguments(args: unknown): boolean {
    return validateMobileArguments(args);
  }

  async execute(raw: unknown, { signal }: McpInvocationContext): Promise<CallToolResult> {
    const root = projectRoot(raw, this.dependencies, true);
    const availability = this.runtime.availability(root, CAPABILITY);
    if (availability !== 'available') return notAvailable(CAPABILITY, availability);
    const call: Call = { root, args: raw as MobileArguments, port: this.runtime.ports(root).mobile, scope: this.runtime.signalFor(root, signal) };
    const release = this.runtime.enter(root, 'mobile');
    if (!release) return busy(CAPABILITY);
    try {
      const { action, device_id: device } = call.args;
      if (device !== undefined && !this.allows(device)) {
        return this.reject(call, { code: 'device_not_allowed', message: 'El dispositivo no está entre los que autorizó el operador del host.' });
      }
      const response = call.scope.aborted ? null : await this.runtime.withCancellation(call.scope, () => this.run(call));
      return response === null || call.scope.aborted ? cancelled(CAPABILITY, !EFFECTS.includes(action)) : response;
    } finally {
      release();
    }
  }

  private allows(device: string): boolean {
    return this.runtime.mobilePolicy?.allowedDevices.includes(device) ?? false;
  }

  private async run(call: Call): Promise<CallToolResult> {
    const { args, port } = call;
    const { action } = args;
    const device = args.device_id ?? '';
    switch (action) {
      case 'list_devices':
        return this.respond(call, await port.listDevices(), (connected) => {
          const devices = connected.filter(({ id }) => this.allows(id));
          return { devices, hidden_count: connected.length - devices.length };
        });
      case 'capture_hierarchy':
      case 'capture_screen':
        return this.capture(call, device);
      case 'find_node':
        return this.respond(call, await port.findNode(device, args.selector!), (node) => ({ node: publicNode(node) }));
      case 'wait_for_node': {
        const wait = { timeoutMs: args.timeout_ms ?? DEFAULT_WAIT.timeoutMs, intervalMs: args.interval_ms ?? DEFAULT_WAIT.intervalMs };
        return this.respond(call, await port.waitForNode(device, args.selector!, wait), (node) => ({ node: publicNode(node) }));
      }
      case 'tap':
        return this.respond(call, await port.tap(device, args.point ?? { selector: args.selector! }), ({ point }) => ({ point }));
      case 'type_text':
        // El texto puede ser sensible: solo se informa de su longitud.
        return this.respond(call, await port.typeText(device, args.text!), () => ({ typed_chars: args.text!.length }));
      case 'swipe':
        return this.respond(call, await port.swipe(device, { from: args.from!, to: args.to!, durationMs: args.duration_ms! }), () => ({}));
      case 'press_back':
        return this.respond(call, await port.pressBack(device), () => ({}));
      case 'compile_plan':
        return this.compile(call);
      default:
        return this.replay(call, device);
    }
  }

  private async capture(call: Call, device: string): Promise<CallToolResult> {
    const { args, port, root } = call;
    // Crear `.qa` aquí haría que el servidor tomara la carpeta por un proyecto.
    if (!lstatSync(join(root, '.qa'), { throwIfNoEntry: false })?.isDirectory()) {
      return this.reject(call, { code: 'project_not_initialized', message: 'Las capturas se guardan en el proyecto, que todavía no está inicializado.' });
    }
    const release = await this.runtime.reserveCapture(root);
    if (!release) return this.reject(call, { code: 'artifact_quota_exceeded', message: 'El directorio de capturas alcanzó su cuota de archivos o de espacio.' });
    try {
      const options = { artifactName: args.artifact_name! };
      const captured: PortResult<Record<string, unknown> & { artifact: unknown }, string> = args.action === 'capture_screen'
        ? project(await port.captureScreen(device, options), ({ artifact, width, height }) => ({ artifact, width, height }))
        : project(await port.captureHierarchy(device, options), ({ artifact, nodeCount }) => ({ artifact, node_count: nodeCount }));
      if (captured.ok && captured.value.artifact === null) {
        return this.reject(call, { code: 'artifact_sink_missing', message: 'La captura no se guardó.' });
      }
      return this.respond(call, captured, (value) => value);
    } finally {
      release();
    }
  }

  private async compile(call: Call): Promise<CallToolResult> {
    const trace = await this.readTrace(call);
    if (!trace.ok) return this.reject(call, trace.failure);
    const compiled = call.port.compilePlan(trace.value);
    if (!compiled.ok) return this.reject(call, compiled.failure);
    const { serializedPlan, sha256, stepCount, fragileStepIds } = compiled.value;
    if (serializedPlan.length > MAX_PLAN_CHARS) return this.reject(call, { code: 'plan_too_long', message: `El plan supera ${MAX_PLAN_CHARS} caracteres.` });
    // Fuera del tope general de respuesta: un plan recortado no serviría.
    return result({
      status: 'success', action: 'compile_plan', serialized_plan: serializedPlan, sha256, step_count: stepCount, fragile_step_ids: fragileStepIds,
    });
  }

  /** Lee y acota las jerarquías antes de compilar, que es síncrono. Se deja de leer en cuanto la suma excede el tope. */
  private async readTrace({ args, root, scope }: Call): Promise<PortResult<ExplorationTrace, string>> {
    const events = args.events!;
    const files = new Map<string, { readonly xml: string; readonly bytes: number }>();
    let bytes = 0;
    for (const { hierarchy_path: path } of events) {
      let file = files.get(path);
      if (!file) {
        if (scope.aborted) return refuse('cancelled', 'La llamada se canceló.');
        const confined = await confineExistingPath(root, path);
        if (!confined.ok) return confined;
        const read = await readConfinedFile(root, confined.value.realPath, HIERARCHY_LIMITS.maxBytes);
        if (!read.ok) return read;
        file = { xml: read.value.toString('utf8'), bytes: read.value.length };
        files.set(path, file);
      }
      bytes += file.bytes;
      if (bytes > MAX_TRACE_BYTES) return refuse('trace_too_large', `Las jerarquías de todos los eventos suman más de ${MAX_TRACE_BYTES} bytes.`);
    }
    const nodes = new Map<string, number>();
    let total = 0;
    for (const { hierarchy_path: path } of events) {
      let count = nodes.get(path);
      if (count === undefined) {
        const parsed = parseHierarchyXml(files.get(path)!.xml, HIERARCHY_LIMITS);
        if (!parsed.ok) return { ok: false, failure: parsed.error };
        count = flattenHierarchy(parsed.value).length;
        nodes.set(path, count);
      }
      total += count;
      if (total > MAX_TRACE_NODES) return refuse('trace_too_large', `Las jerarquías de todos los eventos suman más de ${MAX_TRACE_NODES} nodos.`);
    }
    return { ok: true, value: { schemaVersion: 1, events: events.map((event) => toTraceEvent(event, files.get(event.hierarchy_path)!.xml)) } };
  }

  private async replay(call: Call, device: string): Promise<CallToolResult> {
    const { args, port, scope } = call;
    const plan = parsePlan(args.serialized_plan!);
    if (!plan.ok) return this.reject(call, plan.error);
    const { steps } = plan.value;
    const patient = steps.every((step) => (step.kind === 'waitFor' ? step.timeoutMs <= MAX_WAIT_MS && step.intervalMs <= MAX_INTERVAL_MS
      : step.kind !== 'swipe' || step.durationMs <= MAX_GESTURE_MS));
    if (steps.length > MAX_PLAN_STEPS || !patient) {
      return this.reject(call, { code: 'plan_too_long', message: `El plan supera ${MAX_PLAN_STEPS} pasos o contiene esperas o gestos demasiado largos.` });
    }
    const deadline = AbortSignal.timeout(this.runtime.replayDeadlineMs);
    const replayed = await this.runtime.withCancellation(AbortSignal.any([scope, deadline]), () => port.replayPlan(device, args.serialized_plan!));
    if (!replayed.ok) return this.reject(call, replayed.failure);
    const { errorCode, ...report } = publicReport(replayed.value);
    if (report.verdict === 'PASS') return success('replay_plan', report, ['steps']);
    if (deadline.aborted) {
      return this.reject(call, { code: 'replay_deadline_exceeded', message: 'La reproducción agotó su plazo y se detuvo.' }, { steps: report.steps });
    }
    if (report.verdict !== 'ERROR') return success('replay_plan', report, ['steps']);
    // Nunca reintentable, sea cual sea el código: el plan ya se ejecutó a medias.
    return failed(TECHNICAL_ERROR, {
      capability: CAPABILITY, code: errorCode, message: report.reason ?? 'La reproducción falló.', hidden: this.hidden(call),
      extra: { verdict: report.verdict, steps: report.steps },
    }, ['steps']);
  }

  private respond<T>(call: Call, outcome: PortResult<T, string>, describe: (value: T) => Record<string, unknown>): CallToolResult {
    return outcome.ok ? success(call.args.action, describe(outcome.value)) : this.reject(call, outcome.failure);
  }

  private reject(call: Call, failure: PortFailure<string> | CapabilityUnavailable, extra?: Record<string, unknown>): CallToolResult {
    if ('reason' in failure) return notAvailable(CAPABILITY, failure.reason);
    const { code, message, details } = failure;
    return failed(classify(code, call.args.action), {
      capability: CAPABILITY, code: publicCode(code), message, details, hidden: this.hidden(call), extra,
    }, ['steps']);
  }

  private hidden({ root }: Call): string[] {
    return [root, ...this.runtime.hostPaths];
  }
}

const refuse = (code: string, message: string): PortResult<never, string> => ({ ok: false, failure: { code, message } });

function project<T, R>(outcome: PortResult<T, string>, describe: (value: T) => R): PortResult<R, string> {
  return outcome.ok ? { ok: true, value: describe(outcome.value) } : outcome;
}

/** La bitácora leería «rejected» como una autorización denegada. */
const publicCode = (code: string): string => (code === 'input_rejected' ? 'device_input_refused' : code);

function publicReport(report: MobileRunReport) {
  const steps = report.steps.map((step) => ('code' in step ? { ...step, code: publicCode(step.code) } : step));
  const error = steps.find((step) => step.verdict === 'ERROR');
  return {
    verdict: report.verdict,
    ...('reason' in report ? { reason: report.reason } : {}),
    steps,
    errorCode: error && 'code' in error ? error.code : 'unexpected_exception',
  };
}

function publicNode(node: MobileNode): Record<string, unknown> {
  const shown = Object.fromEntries(Object.entries(node).map(([key, value]) => [key, typeof value === 'string' ? clip(value) : value]));
  return node.password ? { ...shown, text: null, contentDesc: null, redacted: true } : shown;
}

function toTraceEvent(event: EventArguments, hierarchyXml: string): TraceEvent {
  switch (event.kind) {
    case 'tap':
      return { kind: 'tap', hierarchyXml, target: event.point ?? { nodePath: event.node_path! } };
    case 'type':
      return { kind: 'type', hierarchyXml, text: event.text! };
    case 'swipe':
      return { kind: 'swipe', hierarchyXml, from: event.from!, to: event.to!, durationMs: event.duration_ms! };
    case 'back':
      return { kind: 'back', hierarchyXml };
  }
}

function classify(code: string, action: string): FailureClass {
  const blocked = (retryable: boolean, descripcion: string): FailureClass =>
    ({ status: 'blocked', category: 'technical_error', retryable, unlock: operator(descripcion) });
  switch (code) {
    case 'device_not_allowed':
      return { status: 'blocked', category: 'human_authorization', retryable: false,
        unlock: operator('Añade el dispositivo a mobile.allowed_devices en capabilities.json y reinicia el servidor MCP.') };
    case 'artifact_quota_exceeded':
      return blocked(false, 'Archiva o borra capturas del directorio de artefactos.');
    case 'project_not_initialized':
      return { status: 'blocked', category: 'missing_information', retryable: false, unlock: tool('qap_start', 'Inicializa el proyecto antes de guardar capturas.') };
    case 'device_unauthorized':
      return { status: 'blocked', category: 'human_authorization', retryable: true, unlock: operator('Acepta la depuración USB en el dispositivo.') };
    case 'device_no_permissions':
    case 'device_offline':
    case 'device_not_found':
    case 'adb_server_unavailable':
      return blocked(true, 'Revisa la conexión del dispositivo; list_devices muestra su estado.');
    case 'adb_not_found':
    case 'adb_spawn_failed':
    case 'invalid_config':
      return blocked(false, 'Revisa mobile.adb_path en capabilities.json.');
    case 'adb_timeout':
    case 'adb_killed':
    case 'adb_output_limit':
    case 'adb_command_failed':
    case 'devices_output_unrecognized':
      return { ...TECHNICAL_ERROR, retryable: OBSERVERS.includes(action) };
    case 'hierarchy_not_idle':
    case 'hierarchy_null_root':
    case 'hierarchy_dump_failed':
    case 'wait_timeout':
    case 'not_found':
      return { ...TECHNICAL_ERROR, retryable: true };
    case 'node_disabled':
    case 'node_no_bounds':
    case 'node_off_screen':
    case 'node_not_focused':
    case 'ambiguous_selector':
    case 'invalid_selector':
    case 'selector_regex_timeout':
    case 'invalid_device_id':
    case 'device_not_selected':
    case 'invalid_argument':
    case 'invalid_text':
    case 'text_unrepresentable':
    case 'artifact_invalid_name':
    case 'artifact_exists':
    case 'invalid_step':
      return BAD_REQUEST;
    default:
      return classifyFileFailure(code) ?? (/^(?:trace|plan)_/.test(code) ? BAD_REQUEST : TECHNICAL_ERROR);
  }
}
