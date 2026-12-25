import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { compileTrace, serializePlan, type AdbExecResult, type AdbExecutor, type ExplorationTrace } from '@qap/mobile';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CapabilityRuntime, type CapabilityOptions, type MobileToolConfig } from '../capability-runtime.js';
import { MobileHandler } from '../handlers/mobile.handler.js';

import { closeAll, connect, eventLog, gate, onClose, reply, temporaryDirectory, type Reply, type Session } from './fixtures/capability-tools.js';

const TOOL = 'qap_mobile';
const SLOW = 30_000;
const DEVICE = 'emulator-5554';
const ADB = resolve('no-existe', 'adb');
const INVALID = { code: 'invalid_arguments', message: 'Invalid tool arguments.' };
const TYPED = 'texto-privado-4815';

let base: string;
let workspace: string;
beforeEach(() => {
  base = temporaryDirectory();
  workspace = join(base, 'workspace');
  mkdirSync(join(workspace, '.qa'), { recursive: true });
});
afterEach(closeAll);

// --- Dobles y configuración ---------------------------------------------------------------------------------

function node(attributes: Record<string, string>, children = ''): string {
  const all = {
    index: '0', text: '', 'resource-id': '', class: 'android.widget.TextView', package: 'app', 'content-desc': '', checkable: 'false', checked: 'false',
    clickable: 'false', enabled: 'true', focusable: 'true', focused: 'false', scrollable: 'false', 'long-clickable': 'false', password: 'false',
    selected: 'false', bounds: '[0,0][100,40]', ...attributes,
  };
  return `<node ${Object.entries(all).map(([name, value]) => `${name}="${value}"`).join(' ')}>${children}</node>`;
}
const screen = (...nodes: string[]): string =>
  `<hierarchy rotation="0">${node({ class: 'android.widget.FrameLayout', bounds: '[0,0][1080,2340]' }, nodes.join(''))}</hierarchy>`;
const button = (over: Record<string, string> = {}): string =>
  node({ text: 'ENTRAR', 'resource-id': 'app:id/login', class: 'android.widget.Button', clickable: 'true', ...over });
const LOGIN = screen(button());

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.from([0, 0, 4, 56, 0, 0, 9, 36, 8, 6, 0, 0, 0, 0, 0, 0, 0]),
  Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]),
]);

const exited = (stdout: string | Buffer = '', exitCode = 0, stderr = ''): AdbExecResult =>
  ({ kind: 'exited', exitCode, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) });

/** adb falso: registra cada argv. Las respuestas se cambian por orden y se puede retener la siguiente. */
class FakeAdb implements AdbExecutor {
  readonly calls: string[][] = [];
  devices = `${DEVICE} device model:Pixel`;
  xml = LOGIN;
  /** Respuesta de `shell input`. */
  input = exited();
  dump: (() => AdbExecResult) | null = null;
  private held: { entered: () => void; release: Promise<void> } | null = null;

  /** Retiene la próxima orden. `entered` se cumple cuando llega. */
  hold(): { entered: Promise<void>; release: () => void } {
    const entered = gate();
    const release = gate();
    this.held = { entered: entered.open, release: release.opened };
    return { entered: entered.opened, release: release.open };
  }

  async run(args: readonly string[]): Promise<AdbExecResult> {
    this.calls.push([...args]);
    const { held } = this;
    this.held = null;
    if (held) {
      held.entered();
      await held.release;
    }
    if (args[0] === 'devices') return exited(`List of devices attached\n${this.devices}\n`);
    if (args.includes('uiautomator')) return this.dump?.() ?? exited(this.xml);
    if (args.includes('screencap')) return exited(PNG);
    return this.input;
  }
}

const policy = (over: Partial<MobileToolConfig> = {}): MobileToolConfig =>
  ({ port: { adbPath: ADB }, projectRoots: [workspace], allowedDevices: [DEVICE], ...over });
const options = (adb: AdbExecutor, over: CapabilityOptions = {}): CapabilityOptions =>
  ({ config: { mobile: policy() }, dependencies: { adbExecutor: adb }, ...over });
const open = (adb: AdbExecutor, over: CapabilityOptions = {}, managed = false): Promise<Session> => connect([workspace], options(adb, over), managed);

const use = (session: Session, action: string, args: Record<string, unknown> = {}, root = workspace): Promise<Reply> =>
  session.call(TOOL, { targetPath: root, action, ...args });
/** Como `use`, sobre el dispositivo autorizado. */
const on = (session: Session, action: string, args: Record<string, unknown> = {}): Promise<Reply> => use(session, action, { device_id: DEVICE, ...args });

const DUMP = ['-s', DEVICE, 'exec-out', 'uiautomator', 'dump', '/dev/tty'];
const input = (...args: string[]): string[] => ['-s', DEVICE, 'shell', 'input', ...args];

/** Escribe una jerarquía en el workspace, como si la hubiera capturado la herramienta. */
function hierarchy(name: string, xml: string): string {
  writeFileSync(join(workspace, name), xml);
  return name;
}
async function compile(session: Session, events: unknown[]): Promise<string> {
  const { body } = await use(session, 'compile_plan', { events });
  if (body.status !== 'success') throw new Error(JSON.stringify(body));
  return body.serialized_plan as string;
}
function planOf(events: ExplorationTrace['events'], wait: { timeoutMs: number; intervalMs: number }): string {
  const plan = compileTrace({ schemaVersion: 1, events }, { wait });
  if (!plan.ok) throw new Error(plan.error.message);
  return serializePlan(plan.value);
}

// --- Casos --------------------------------------------------------------------------------------------------

describe('qap_mobile: flujo nominal', () => {
  it('cada acción de dispositivo envía exactamente las órdenes previstas', async () => {
    const adb = new FakeAdb();
    const session = await open(adb);
    const expectCalls = async (action: string, args: Record<string, unknown>, body: Record<string, unknown>, calls: string[][]): Promise<void> => {
      adb.calls.length = 0;
      expect(await on(session, action, args), action).toMatchObject({ isError: false, body: { status: 'success', action, ...body } });
      expect(adb.calls, action).toEqual(calls);
    };
    const selector = { resourceId: 'app:id/login' };
    await expectCalls('find_node', { selector }, { node: { text: 'ENTRAR', enabled: true } }, [DUMP]);
    await expectCalls('wait_for_node', { selector, timeout_ms: 0, interval_ms: 100 }, { node: { text: 'ENTRAR' } }, [DUMP]);
    await expectCalls('tap', { selector: { text: 'ENTRAR' } }, { point: { x: 50, y: 20 } }, [DUMP, input('tap', '50', '20')]);
    await expectCalls('tap', { point: { x: 7, y: 9 } }, { point: { x: 7, y: 9 } }, [input('tap', '7', '9')]);
    await expectCalls('type_text', { text: 'hola' }, { typed_chars: 4 }, [input('text', "'hola'")]);
    await expectCalls('swipe', { from: { x: 1, y: 2 }, to: { x: 3, y: 4 }, duration_ms: 300 }, {}, [input('swipe', '1', '2', '3', '4', '300')]);
    await expectCalls('press_back', {}, {}, [input('keyevent', '4')]);
  });

  it('lista solo los dispositivos autorizados y no toca los demás', async () => {
    const adb = new FakeAdb();
    adb.devices = `${DEVICE} device model:Pixel\nR58PERSONAL device model:Galaxy`;
    const session = await open(adb);
    const listed = await use(session, 'list_devices');
    expect(listed.body).toMatchObject({ status: 'success', devices: [{ id: DEVICE, state: 'device', model: 'Pixel' }], hidden_count: 1 });
    expect(listed.text).not.toContain('R58PERSONAL');
    expect(adb.calls).toEqual([['devices', '-l']]);

    adb.calls.length = 0;
    const selector = { text: 'ENTRAR' };
    const actions: Array<[string, Record<string, unknown>]> = [
      ['capture_hierarchy', { artifact_name: 'a' }], ['capture_screen', { artifact_name: 'a' }], ['find_node', { selector }], ['wait_for_node', { selector }],
      ['tap', { selector }], ['type_text', { text: 'x' }], ['swipe', { from: { x: 1, y: 1 }, to: { x: 2, y: 2 }, duration_ms: 1 }], ['press_back', {}],
      ['replay_plan', { serialized_plan: '{}' }],
    ];
    for (const [action, args] of actions) {
      expect((await use(session, action, { device_id: 'R58PERSONAL', ...args })).body, action)
        .toMatchObject({ status: 'blocked', category: 'human_authorization', code: 'device_not_allowed', desbloquear_con: { mecanismo: 'local_host' } });
    }
    expect(adb.calls).toEqual([]);
  });

  it('captura, compila y reproduce', async () => {
    const adb = new FakeAdb();
    const session = await open(adb);
    const captured = await on(session, 'capture_hierarchy', { artifact_name: 'inicio' });
    expect(captured.body).toMatchObject({ status: 'success', node_count: 2, artifact: { kind: 'hierarchy', fileName: 'inicio.xml', workspacePath: '.qa/evidence/mobile/inicio.xml' } });
    expect(captured.text).not.toContain('hierarchy rotation');
    const file = readFileSync(join(workspace, '.qa', 'evidence', 'mobile', 'inicio.xml'));
    expect(file.toString()).toBe(LOGIN);
    expect(captured.body.artifact.sha256).toBe(createHash('sha256').update(file).digest('hex'));

    const image = await on(session, 'capture_screen', { artifact_name: 'inicio' });
    expect(image.body).toMatchObject({ status: 'success', width: 1080, height: 2340, artifact: { mediaType: 'image/png', sizeBytes: PNG.length } });
    expect(image.text).not.toContain(PNG.toString('base64').slice(0, 20));
    expect(readFileSync(join(workspace, '.qa', 'evidence', 'mobile', 'inicio.png'))).toEqual(PNG);

    const path = captured.body.artifact.workspacePath as string;
    const compiled = await use(session, 'compile_plan', { events: [
      { kind: 'tap', hierarchy_path: path, point: { x: 50, y: 20 } }, { kind: 'tap', hierarchy_path: path, node_path: '/0/0' },
      { kind: 'swipe', hierarchy_path: path, from: { x: 1, y: 2 }, to: { x: 3, y: 4 }, duration_ms: 5 }, { kind: 'back', hierarchy_path: path },
    ] });
    expect(compiled.body).toMatchObject({ status: 'success', step_count: 8, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(compiled.body.fragile_step_ids).toEqual(['step-0006']);

    adb.calls.length = 0;
    const replayed = await on(session, 'replay_plan', { serialized_plan: compiled.body.serialized_plan });
    expect(replayed).toMatchObject({ isError: false, body: { status: 'success', verdict: 'PASS' } });
    expect(replayed.body.steps).toHaveLength(8);
    expect(replayed.body).not.toHaveProperty('errorCode');
    expect(adb.calls.filter((call) => call.includes('input'))).toEqual([
      input('tap', '50', '20'), input('tap', '50', '20'), input('swipe', '1', '2', '3', '4', '5'), input('keyevent', '4'),
    ]);
  });
});

describe('qap_mobile: rechazos', () => {
  it('sin configuración, inválida o fuera de project_roots', async () => {
    const adb = new FakeAdb();
    const other = join(base, 'otro');
    mkdirSync(other);
    const unset = await connect([workspace, other], options(adb, { config: {} }));
    const absent = await use(unset, 'list_devices');
    expect(absent).toMatchObject({ isError: true, body: {
      status: 'blocked', category: 'human_authorization', code: 'not_configured', capability: 'mobile_automation', retryable: false,
      desbloquear_con: { mecanismo: 'local_host', descripcion: expect.stringContaining('sección mobile') },
    } });
    const scoped = await connect([workspace, other], options(adb));
    expect(await use(scoped, 'list_devices', {}, other)).toEqual(absent);
    expect((await use(scoped, 'list_devices')).body.status).toBe('success');
    adb.calls.length = 0;
    for (const mobile of ['invalid', policy({ port: { adbPath: 'adb' } })] as const) {
      const session = await open(adb, { config: { mobile } });
      expect((await use(session, 'list_devices')).body).toMatchObject({ code: 'invalid_configuration', category: 'technical_error' });
    }
    expect(adb.calls).toEqual([]);
  });

  it('estado del dispositivo', async () => {
    const adb = new FakeAdb();
    const session = await open(adb);
    adb.input = exited('', 1, 'error: device unauthorized.');
    expect((await on(session, 'press_back')).body).toMatchObject({ status: 'blocked', category: 'human_authorization', code: 'device_unauthorized', retryable: true });
    adb.input = exited('', 1, `error: device '${DEVICE}' not found`);
    expect((await on(session, 'press_back')).body).toMatchObject({ status: 'blocked', category: 'technical_error', code: 'device_not_found', retryable: true });
    adb.input = { kind: 'failed', reason: 'timeout' };
    expect((await on(session, 'press_back')).body).toMatchObject({ status: 'error', code: 'adb_timeout', retryable: false });
    adb.dump = () => ({ kind: 'failed', reason: 'timeout' });
    expect((await on(session, 'find_node', { selector: { text: 'x' } })).body).toMatchObject({ status: 'error', code: 'adb_timeout', retryable: true });
    adb.input = { kind: 'failed', reason: 'not_found' };
    const missing = await on(session, 'press_back');
    expect(missing.body).toMatchObject({ status: 'blocked', code: 'adb_not_found', retryable: false, desbloquear_con: { mecanismo: 'local_host' } });
    expect(missing.text).not.toContain('no-existe');
  });

  it('una captura no crea el proyecto ni sobrescribe otra', async () => {
    const adb = new FakeAdb();
    const bare = join(base, 'sin-proyecto');
    mkdirSync(bare);
    const session = await connect([workspace, bare], options(adb, { config: { mobile: policy({ projectRoots: [workspace, bare] }) } }));
    expect((await use(session, 'capture_screen', { device_id: DEVICE, artifact_name: 'a' }, bare)).body)
      .toMatchObject({ status: 'blocked', code: 'project_not_initialized', desbloquear_con: { tool: 'qap_start' } });
    expect(adb.calls).toEqual([]);
    expect(existsSync(join(bare, '.qa'))).toBe(false);

    expect((await on(session, 'capture_screen', { artifact_name: 'a' })).body.status).toBe('success');
    expect((await on(session, 'capture_screen', { artifact_name: 'a' })).body).toMatchObject({ status: 'error', code: 'artifact_exists', category: 'missing_information' });
  });

  it('hierarchy_path no sale del workspace', async () => {
    const adb = new FakeAdb();
    const session = await open(adb);
    const outside = join(base, 'fuera');
    mkdirSync(outside);
    writeFileSync(join(outside, 'a.xml'), LOGIN);
    symlinkSync(outside, join(workspace, 'enlace'), 'junction');
    for (const path of ['../fuera/a.xml', join(outside, 'a.xml'), '\\\\servidor\\recurso\\a.xml', 'enlace/a.xml']) {
      // Fuera de Windows, una ruta UNC es un nombre de archivo corriente.
      const code = path.startsWith('\\\\') && process.platform !== 'win32' ? 'path_not_found' : 'path_outside_workspace';
      expect((await use(session, 'compile_plan', { events: [{ kind: 'back', hierarchy_path: path }] })).body, path).toMatchObject({ code });
    }
    expect((await use(session, 'compile_plan', { events: [{ kind: 'back', hierarchy_path: 'no-existe.xml' }] })).body)
      .toMatchObject({ status: 'error', code: 'path_not_found', category: 'missing_information' });
    symlinkSync(outside, join(workspace, '.qa', 'enlace'), 'junction');
    expect((await use(session, 'compile_plan', { events: [{ kind: 'back', hierarchy_path: '.qa/enlace/a.xml' }] })).body).toEqual(INVALID);
  });

  it('un plan alterado no toca el dispositivo', async () => {
    const adb = new FakeAdb();
    const session = await open(adb);
    const plan = await compile(session, [{ kind: 'type', hierarchy_path: hierarchy('a.xml', LOGIN), text: 'hola' }]);
    expect((await on(session, 'replay_plan', { serialized_plan: plan.replace('hola', 'otro') })).body).toMatchObject({ status: 'error', code: 'plan_hash_mismatch' });
    expect((await on(session, 'replay_plan', { serialized_plan: '{' })).body).toMatchObject({ status: 'error', code: 'plan_invalid' });
    const deep = `{"schemaVersion":1,"sha256":"x","steps":[{"id":"a","sourceEvent":0,"stability":{"fragile":false},"kind":"back","z":${'['.repeat(20_000)}${']'.repeat(20_000)}}]}`;
    expect((await on(session, 'replay_plan', { serialized_plan: deep })).body)
      .toMatchObject({ status: 'error', category: 'missing_information', code: 'plan_invalid', capability: 'mobile_automation', retryable: false });
    expect(adb.calls).toEqual([]);
  });

  it('un targetPath no autorizado no toca el dispositivo', async () => {
    const adb = new FakeAdb();
    const foreign = join(base, 'ajeno');
    mkdirSync(foreign);
    const session = await open(adb, { config: { mobile: policy({ projectRoots: [workspace, foreign] }) } });
    expect(await use(session, 'list_devices', {}, foreign)).toMatchObject({ isError: true, body: INVALID });
    expect(adb.calls).toEqual([]);
  });
});

describe('qap_mobile: veredictos de la reproducción', () => {
  it('FAIL es un resultado, no un fallo de la herramienta', async () => {
    const adb = new FakeAdb();
    const session = await open(adb);
    const plan = await compile(session, [{ kind: 'tap', hierarchy_path: hierarchy('a.xml', LOGIN), node_path: '/0/0' }]);
    adb.xml = screen(button({ enabled: 'false' }));
    expect(await on(session, 'replay_plan', { serialized_plan: plan })).toMatchObject({ isError: false, body: {
      status: 'success', verdict: 'FAIL', reason: expect.any(String), steps: [{ verdict: 'PASS' }, { verdict: 'FAIL', code: 'node_disabled' }],
    } });
  });

  it('ERROR nunca es reintentable y la bitácora no lo toma por una autorización', async () => {
    const adb = new FakeAdb();
    const session = await open(adb, {}, true);
    await session.call('qap_start', { targetPath: workspace, base_url: 'http://127.0.0.1:9' });
    const plan = await compile(session, [{ kind: 'back', hierarchy_path: hierarchy('a.xml', LOGIN) }]);
    adb.input = exited('Error: java.lang.SecurityException');
    expect(await on(session, 'replay_plan', { serialized_plan: plan })).toMatchObject({ isError: true, body: {
      status: 'error', category: 'technical_error', code: 'device_input_refused', retryable: false, verdict: 'ERROR',
      steps: [{ verdict: 'PASS' }, { verdict: 'ERROR', code: 'device_input_refused' }],
    } });
    const event = eventLog(workspace).events.find(({ tool, result }) => tool === TOOL && result.status === 'error');
    expect(event).toMatchObject({ result: { code: 'device_input_refused' }, authorization: { state: 'not_indicated' } });
  }, SLOW);
});

describe('qap_mobile: límites', () => {
  it('un plan más paciente de lo admitido no se ejecuta', async () => {
    const adb = new FakeAdb();
    const session = await open(adb);
    const back = { kind: 'back', hierarchyXml: LOGIN } as const;
    for (const plan of [
      planOf([back], { timeoutMs: 60_001, intervalMs: 500 }), planOf([back], { timeoutMs: 0, intervalMs: 5_001 }),
      planOf([{ kind: 'swipe', hierarchyXml: LOGIN, from: { x: 1, y: 1 }, to: { x: 2, y: 2 }, durationMs: 10_001 }], { timeoutMs: 0, intervalMs: 500 }),
      planOf(Array.from({ length: 101 }, () => back), { timeoutMs: 0, intervalMs: 500 }),
    ]) expect((await on(session, 'replay_plan', { serialized_plan: plan })).body).toMatchObject({ status: 'error', code: 'plan_too_long', category: 'missing_information' });
    expect(adb.calls).toEqual([]);
    expect((await on(session, 'replay_plan', { serialized_plan: planOf(Array.from({ length: 100 }, () => back), { timeoutMs: 0, intervalMs: 500 }) })).body.verdict).toBe('PASS');
  }, SLOW);

  it('la reproducción se detiene al vencer su plazo', async () => {
    const adb = new FakeAdb();
    const session = await open(adb, { replayDeadlineMs: 300 });
    const plan = planOf([{ kind: 'back', hierarchyXml: LOGIN }], { timeoutMs: 60_000, intervalMs: 100 });
    adb.xml = screen();
    const { body, isError } = await on(session, 'replay_plan', { serialized_plan: plan });
    expect(isError).toBe(true);
    expect(body).toMatchObject({ status: 'error', code: 'replay_deadline_exceeded', retryable: false, steps: [{ verdict: 'ERROR' }, { code: 'not_executed' }] });
    expect(adb.calls.every((call) => call.includes('uiautomator'))).toBe(true);
    const launched = adb.calls.length;
    // La cola del dispositivo ya está libre: la siguiente orden es la única nueva.
    await on(session, 'press_back');
    expect(adb.calls).toHaveLength(launched + 1);
  }, SLOW);

  it('acota lo que cuesta compilar antes de hacerlo', async () => {
    const session = await open(new FakeAdb());
    const compileFrom = async (path: string, events = 1): Promise<Record<string, any>> =>
      (await use(session, 'compile_plan', { events: Array.from({ length: events }, () => ({ kind: 'type', hierarchy_path: path, text: 'x' })) })).body;
    expect(await compileFrom(hierarchy('grande.xml', `${LOGIN}${' '.repeat(1_048_576)}`))).toMatchObject({ status: 'error', code: 'file_too_large', category: 'missing_information' });
    expect(await compileFrom(hierarchy('nodos.xml', `<hierarchy rotation="0">${'<node/>'.repeat(5_001)}</hierarchy>`))).toMatchObject({ status: 'error', code: 'xml_too_many_nodes', category: 'technical_error' });
    expect(await compileFrom(hierarchy('roto.xml', '<hierarchy'))).toMatchObject({ code: 'xml_truncated' });
    const padded = hierarchy('pesado.xml', `${LOGIN}${' '.repeat(1_000_000)}`);
    expect(await compileFrom(padded, 17)).toMatchObject({ code: 'trace_too_large' });
    const focused = hierarchy('foco.xml', `<hierarchy rotation="0">${'<node focused="true"/>'.repeat(1_001)}</hierarchy>`);
    expect(await compileFrom(focused, 100)).toMatchObject({ status: 'error', code: 'trace_too_large', category: 'missing_information' });
    expect((await compileFrom(focused, 99)).code).not.toBe('trace_too_large');
  }, SLOW);

  it('la cuota de capturas se comprueba antes de usar adb', async () => {
    const adb = new FakeAdb();
    const byFiles = await open(adb, { captureQuota: { maxFiles: 2, maxBytes: 1024 ** 3 } });
    expect((await on(byFiles, 'capture_screen', { artifact_name: 'uno' })).body.status).toBe('success');
    // Queda una plaza y llegan dos a la vez.
    const replies = await Promise.all(['dos', 'tres'].map((name) => on(byFiles, 'capture_screen', { artifact_name: name })));
    expect(replies.map(({ body }) => (body.code ?? body.status) as string).sort()).toEqual(['artifact_quota_exceeded', 'success']);
    expect(adb.calls).toHaveLength(2);
    expect((await on(byFiles, 'capture_hierarchy', { artifact_name: 'cuatro' })).body)
      .toMatchObject({ status: 'blocked', category: 'technical_error', code: 'artifact_quota_exceeded', retryable: false, desbloquear_con: { mecanismo: 'local_host' } });
    expect(adb.calls).toHaveLength(2);
    expect(readdirSync(join(workspace, '.qa', 'evidence', 'mobile'))).toHaveLength(2);
  });

  it('la cuota de bytes cuenta lo que puede ocupar la captura en curso', async () => {
    const adb = new FakeAdb();
    const session = await open(adb, { captureQuota: { maxFiles: 10, maxBytes: 64 * 1024 * 1024 } });
    const directory = join(workspace, '.qa', 'evidence', 'mobile');
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'previo.xml'), 'x');
    expect((await on(session, 'capture_screen', { artifact_name: 'a' })).body.code).toBe('artifact_quota_exceeded');
    writeFileSync(join(directory, 'previo.xml'), '');
    expect((await on(session, 'capture_screen', { artifact_name: 'a' })).body.status).toBe('success');
    expect(adb.calls).toHaveLength(1);
  });
});

describe('qap_mobile: entrada hostil', () => {
  const point = { x: 1, y: 1 };
  const selector = { text: 'ENTRAR' };
  const back = { kind: 'back', hierarchy_path: 'a.xml' };
  it.each<[string, Record<string, unknown>]>([
    ['opción como dispositivo', { action: 'press_back', device_id: '-s' }], ['--help', { action: 'press_back', device_id: '--help' }],
    ['shell en el dispositivo', { action: 'press_back', device_id: 'a;rm' }], ['espacio', { action: 'press_back', device_id: 'a b' }],
    ['salto de línea', { action: 'press_back', device_id: `${DEVICE}\n` }], ['dispositivo largo', { action: 'press_back', device_id: 'a'.repeat(129) }],
    ['falta dispositivo', { action: 'press_back' }], ['acción desconocida', { action: 'shell', device_id: DEVICE }],
    ['dispositivo de más', { action: 'list_devices', device_id: DEVICE }], ['adb_path', { action: 'list_devices', adb_path: ADB }],
    ...['../x', 'a:b', 'a.png', '', 'a'.repeat(101)].map((name): [string, Record<string, unknown>] =>
      [`artefacto ${name.slice(0, 5)}`, { action: 'capture_screen', device_id: DEVICE, artifact_name: name }]),
    ['selector con clave extra', { action: 'find_node', device_id: DEVICE, selector: { ...selector, xpath: '//*' } }],
    ['selector con __proto__', { action: 'find_node', device_id: DEVICE, selector: JSON.parse('{"text":"ENTRAR","__proto__":{}}') as unknown }],
    ['selector enorme', { action: 'find_node', device_id: DEVICE, selector: { text: 'x'.repeat(4_097) } }],
    ['selector y punto', { action: 'tap', device_id: DEVICE, selector, point }], ['ni selector ni punto', { action: 'tap', device_id: DEVICE }],
    ['punto con clave extra', { action: 'tap', device_id: DEVICE, point: { ...point, z: 1 } }], ['coordenada negativa', { action: 'tap', device_id: DEVICE, point: { x: -1, y: 0 } }],
    ['coordenada excesiva', { action: 'tap', device_id: DEVICE, point: { x: 32_768, y: 0 } }], ['coordenada textual', { action: 'tap', device_id: DEVICE, point: { x: '1', y: 1 } }],
    ['gesto largo', { action: 'swipe', device_id: DEVICE, from: point, to: point, duration_ms: 10_001 }],
    ['espera larga', { action: 'wait_for_node', device_id: DEVICE, selector, timeout_ms: 60_001 }],
    ['sondeo rápido', { action: 'wait_for_node', device_id: DEVICE, selector, interval_ms: 99 }], ['sondeo lento', { action: 'wait_for_node', device_id: DEVICE, selector, interval_ms: 5_001 }],
    ['texto vacío', { action: 'type_text', device_id: DEVICE, text: '' }], ['texto largo', { action: 'type_text', device_id: DEVICE, text: 'x'.repeat(1_001) }],
    ['sin eventos', { action: 'compile_plan', events: [] }], ['demasiados eventos', { action: 'compile_plan', events: Array.from({ length: 101 }, () => back) }],
    ['evento con clave ajena', { action: 'compile_plan', events: [{ ...back, text: 'x' }] }], ['evento desconocido', { action: 'compile_plan', events: [{ ...back, kind: 'shell' }] }],
    ['tap con dos destinos', { action: 'compile_plan', events: [{ ...back, kind: 'tap', point, node_path: '/0' }] }], ['tap sin destino', { action: 'compile_plan', events: [{ ...back, kind: 'tap' }] }],
    ['ruta con NUL', { action: 'compile_plan', events: [{ kind: 'back', hierarchy_path: 'a\0.xml' }] }],
    ['ruta larga', { action: 'compile_plan', events: [{ kind: 'back', hierarchy_path: 'a'.repeat(1_025) }] }],
    ['plan enorme', { action: 'replay_plan', device_id: DEVICE, serialized_plan: 'x'.repeat(262_145) }],
  ])('rechaza: %s', async (_name, args) => {
    const adb = new FakeAdb();
    const session = await open(adb);
    expect(await session.call(TOOL, { targetPath: workspace, ...args })).toMatchObject({ isError: true, body: INVALID });
    expect(adb.calls).toEqual([]);
  });

  it('el texto llega al dispositivo como un único argumento entrecomillado', async () => {
    const adb = new FakeAdb();
    const session = await open(adb);
    expect((await on(session, 'type_text', { text: "'; rm -rf / #" })).body).toMatchObject({ status: 'success', typed_chars: 13 });
    // Lo que ve el `sh` del dispositivo: una sola palabra. `input` escribe %s como espacio.
    expect(adb.calls).toEqual([input('text', String.raw`''\'';%srm%s-rf%s/%s#'`)]);
  });

  it('lo que no se puede teclear o nombrar se explica sin usar adb', async () => {
    const adb = new FakeAdb();
    const session = await open(adb);
    for (const text of ['camión', 'a\nb', 'a%sb']) {
      expect((await on(session, 'type_text', { text })).body, text).toMatchObject({ status: 'error', code: 'text_unrepresentable', category: 'missing_information' });
    }
    expect((await on(session, 'capture_screen', { artifact_name: 'CON' })).body).toMatchObject({ status: 'error', code: 'artifact_invalid_name' });
    expect((await on(session, 'find_node', { selector: { instance: 0 } })).body).toMatchObject({ status: 'error', code: 'invalid_selector' });
    expect(adb.calls).toEqual([]);
  });
});

describe('qap_mobile: privacidad', () => {
  it('no devuelve el contenido de un campo de contraseña', async () => {
    const adb = new FakeAdb();
    adb.xml = screen(node({ 'resource-id': 'app:id/clave', text: TYPED, 'content-desc': TYPED, password: 'true' }));
    const session = await open(adb);
    for (const action of ['find_node', 'wait_for_node']) {
      const { body, text } = await on(session, action, { selector: { resourceId: 'app:id/clave' } });
      expect(body, action).toMatchObject({ status: 'success', node: { password: true, text: null, contentDesc: null, redacted: true } });
      expect(text).not.toContain(TYPED);
    }
  });

  it('el texto tecleado no aparece en la respuesta ni en la bitácora', async () => {
    const adb = new FakeAdb();
    const session = await open(adb, {}, true);
    await session.call('qap_start', { targetPath: workspace, base_url: 'http://127.0.0.1:9' });
    const { body, text } = await on(session, 'type_text', { text: TYPED });
    expect(body).toMatchObject({ status: 'success', typed_chars: TYPED.length });
    expect(text).not.toContain(TYPED);
    const log = eventLog(workspace);
    expect(log.events.filter(({ tool, result }) => tool === TOOL && result.status === 'success')).toHaveLength(1);
    expect(log.text).not.toContain(TYPED);
  }, SLOW);
});

describe('qap_mobile: cancelación', () => {
  const plan = planOf([{ kind: 'back', hierarchyXml: LOGIN }], { timeoutMs: 60_000, intervalMs: 100 });

  it('si el cliente cancela, adb no se vuelve a lanzar', async () => {
    const adb = new FakeAdb();
    const session = await open(adb);
    const { entered, release } = adb.hold();
    const controller = new AbortController();
    const call = session.call(TOOL, { targetPath: workspace, action: 'replay_plan', device_id: DEVICE, serialized_plan: plan }, { signal: controller.signal });
    const outcome = call.then(() => 'respondida', () => 'cancelada');
    await entered;
    controller.abort();
    expect(await outcome).toBe('cancelada');
    release();
    // El dispositivo queda libre cuando la reproducción cancelada ha terminado: su única orden fue la retenida.
    expect((await on(session, 'press_back')).body.status).toBe('success');
    expect(adb.calls).toEqual([DUMP, input('keyevent', '4')]);
  });

  it('retirar el workspace detiene la reproducción en curso', async () => {
    const adb = new FakeAdb();
    const runtime = new CapabilityRuntime(options(adb));
    onClose(() => runtime.close());
    const handler = new MobileHandler({ projectRoots: [workspace] }, runtime);
    const run = async (args: Record<string, unknown>, signal = new AbortController().signal): Promise<Reply> =>
      reply(await handler.execute({ targetPath: workspace, device_id: DEVICE, ...args }, { requestId: 1, signal }));
    const { entered, release } = adb.hold();
    const call = run({ action: 'replay_plan', serialized_plan: plan });
    await entered;
    runtime.forget(workspace);
    release();
    expect((await call).body).toMatchObject({ status: 'error', code: 'cancelled', retryable: false });
    expect(adb.calls).toEqual([DUMP]);
    expect((await run({ action: 'find_node', selector: { text: 'x' } }, AbortSignal.abort())).body).toMatchObject({ code: 'cancelled', retryable: true });
    expect(adb.calls).toEqual([DUMP]);
  });

  it('cerrar el servidor espera la orden en curso y no lanza otra', async () => {
    const adb = new FakeAdb();
    const session = await open(adb);
    const { entered, release } = adb.hold();
    const call = on(session, 'replay_plan', { serialized_plan: plan }).then(() => undefined, () => undefined);
    await entered;
    const closed = session.server.close();
    release();
    await closed;
    await call;
    expect(adb.calls).toEqual([DUMP]);
  });

  it('la novena llamada simultánea se rechaza', async () => {
    const adb = new FakeAdb();
    const session = await open(adb);
    const { entered, release } = adb.hold();
    const running = Array.from({ length: 8 }, () => on(session, 'press_back'));
    await entered;
    expect((await use(session, 'list_devices')).body).toMatchObject({ status: 'blocked', code: 'capability_busy', retryable: true });
    release();
    for (const { body } of await Promise.all(running)) expect(body.status).toBe('success');
  });
});
