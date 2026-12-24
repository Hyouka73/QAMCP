import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import type { AdbExecResult, AdbExecutor } from '@qap/mobile';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createCapabilityPorts, type MobileAutomationPort, type PortResult } from '../ports/index.js';

const ADB = resolve('no-existe', 'adb');
const FLAGS = 'package="app" content-desc="" checkable="false" checked="false" enabled="true" focusable="true" focused="false" '
  + 'scrollable="false" long-clickable="false" password="false" selected="false"';
const XML = `<hierarchy rotation="0"><node index="0" text="" resource-id="" class="android.widget.FrameLayout" clickable="false" ${FLAGS} bounds="[0,0][1080,2340]">`
  + `<node index="0" text="ENTRAR" resource-id="app:id/login" class="android.widget.Button" clickable="true" ${FLAGS} bounds="[0,0][100,40]" /></node></hierarchy>`;

let base: string;
let workspace: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'qap-ports-mobile-'));
  workspace = join(base, 'workspace');
  mkdirSync(workspace);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const exited = (stdout = ''): AdbExecResult => ({ kind: 'exited', exitCode: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });

/** adb falso: registra inicio y fin de cada llamada y puede retener la primera de un dispositivo. */
class FakeAdb implements AdbExecutor {
  readonly events: string[] = [];
  private readonly gates = new Map<string, Promise<void>>();

  hold(deviceId: string): () => void {
    let release = (): void => undefined;
    this.gates.set(deviceId, new Promise((done) => {
      release = done;
    }));
    return release;
  }

  async run(args: readonly string[]): Promise<AdbExecResult> {
    const label = args.join(' ');
    this.events.push(`inicio ${label}`);
    const gate = this.gates.get(args[1] ?? '');
    this.gates.delete(args[1] ?? '');
    await gate;
    await new Promise((done) => setImmediate(done));
    this.events.push(`fin ${label}`);
    if (args[0] === 'devices') return exited('List of devices attached\nemulator-5554 device model:Pixel\n');
    return exited(args.includes('uiautomator') ? XML : '');
  }
}

function compose(adb: AdbExecutor, artifactDirectory: string | undefined = 'evidencia/movil'): MobileAutomationPort {
  return createCapabilityPorts({ workspaceRoot: workspace, mobile: { adbPath: ADB, artifactDirectory } }, { adbExecutor: adb }).mobile;
}

function unwrap<T>(result: PortResult<T, string>): T {
  if (!result.ok) throw new Error(`${result.failure.code}: ${result.failure.message}`);
  return result.value;
}

/** Cada inicio va seguido de su propio fin. */
function expectNoOverlap(events: readonly string[]): void {
  for (let i = 0; i < events.length; i += 2) expect(events[i + 1]).toBe(events[i]?.replace('inicio', 'fin'));
}

describe('MobileAutomationPort', () => {
  it('lista dispositivos, busca y pulsa', async () => {
    const adb = new FakeAdb();
    const port = compose(adb);
    expect(unwrap(await port.listDevices())).toEqual([{ id: 'emulator-5554', state: 'device', model: 'Pixel' }]);
    expect(unwrap(await port.findNode('emulator-5554', { resourceId: 'app:id/login' }))).toMatchObject({ text: 'ENTRAR', enabled: true });
    expect(unwrap(await port.tap('emulator-5554', { selector: { text: 'ENTRAR' } }))).toEqual({ point: { x: 50, y: 20 } });
    expect(adb.events.at(-1)).toBe('fin -s emulator-5554 shell input tap 50 20');
  });

  it('serializa las llamadas al mismo dispositivo, incluso entre composiciones distintas', async () => {
    const adb = new FakeAdb();
    const release = adb.hold('dev-1');
    const first = compose(adb).tap('dev-1', { selector: { text: 'ENTRAR' } });
    const second = compose(adb).pressBack('dev-1');
    await new Promise((done) => setTimeout(done, 20));
    expect(adb.events).toEqual(['inicio -s dev-1 exec-out uiautomator dump /dev/tty']);
    release();
    unwrap(await first);
    unwrap(await second);
    expectNoOverlap(adb.events);
    expect(adb.events.filter((event) => event.startsWith('inicio'))).toEqual([
      'inicio -s dev-1 exec-out uiautomator dump /dev/tty',
      'inicio -s dev-1 shell input tap 50 20',
      'inicio -s dev-1 shell input keyevent 4',
    ]);
  });

  it('un dispositivo ocupado no bloquea a otro y un fallo no atasca la cola', async () => {
    const adb = new FakeAdb();
    const port = compose(adb);
    const release = adb.hold('dev-1');
    const failing = port.findNode('dev-1', { text: 'NO EXISTE' });
    const next = port.pressBack('dev-1');
    unwrap(await port.pressBack('dev-2'));
    expect(adb.events).toContain('fin -s dev-2 shell input keyevent 4');
    expect(adb.events).not.toContain('inicio -s dev-1 shell input keyevent 4');
    release();
    expect(await failing).toMatchObject({ ok: false, failure: { code: 'not_found' } });
    unwrap(await next);
  });

  it('reproduce un plan reteniendo el dispositivo hasta el final', async () => {
    const adb = new FakeAdb();
    const port = compose(adb);
    const plan = unwrap(port.compilePlan({ schemaVersion: 1, events: [{ kind: 'tap', hierarchyXml: XML, target: { x: 50, y: 20 } }] }));
    expect(plan).toMatchObject({ stepCount: 2, fragileStepIds: [] });
    const [report] = await Promise.all([port.replayPlan('dev-1', plan.serializedPlan), port.pressBack('dev-1')]);
    expect(unwrap(report).verdict).toBe('PASS');
    expectNoOverlap(adb.events);
    expect(adb.events.at(-1)).toBe('fin -s dev-1 shell input keyevent 4');
  });

  it('rechaza un plan alterado sin tocar el dispositivo', async () => {
    const adb = new FakeAdb();
    const port = compose(adb);
    const { serializedPlan } = unwrap(port.compilePlan({ schemaVersion: 1, events: [{ kind: 'back', hierarchyXml: XML }] }));
    const altered = serializedPlan.replace(/"sha256":"[0-9a-f]{64}"/, `"sha256":"${'0'.repeat(64)}"`);
    expect(await port.replayPlan('dev-1', altered)).toMatchObject({ ok: false, failure: { code: 'plan_hash_mismatch' } });
    expect(adb.events).toEqual([]);
  });

  it('crea el directorio de artefactos solo al usarlo y guarda dentro del workspace', async () => {
    const port = compose(new FakeAdb());
    unwrap(await port.captureHierarchy('dev-1'));
    expect(readdirSync(workspace)).toEqual([]);
    const capture = unwrap(await port.captureHierarchy('dev-1', { artifactName: 'inicio' }));
    expect(capture.nodeCount).toBe(2);
    expect(capture.artifact).toMatchObject({ workspacePath: 'evidencia/movil/inicio.xml', mediaType: 'application/xml' });
    expect(readFileSync(join(workspace, 'evidencia', 'movil', 'inicio.xml'), 'utf8')).toBe(XML);
    expect(await port.captureHierarchy('dev-1', { artifactName: '../fuera' }))
      .toMatchObject({ ok: false, failure: { code: 'artifact_invalid_name' } });
  });

  it('un enlace que escapa del workspace se rechaza sin crear nada fuera ni usar adb', async () => {
    const outside = join(base, 'fuera');
    mkdirSync(outside);
    symlinkSync(outside, join(workspace, 'evidencia'), 'junction');
    const adb = new FakeAdb();
    expect(await compose(adb).captureHierarchy('dev-1', { artifactName: 'inicio' })).toEqual({
      ok: false, failure: { code: 'path_outside_workspace', message: 'La ruta queda fuera de la raíz del workspace.' },
    });
    expect(readdirSync(outside)).toEqual([]);
    expect(adb.events).toEqual([]);
  });

  it('sin directorio de artefactos no se guarda ninguna captura', async () => {
    const adb = new FakeAdb();
    const { mobile } = createCapabilityPorts({ mobile: { adbPath: ADB } }, { adbExecutor: adb });
    expect(await mobile.captureScreen('dev-1', { artifactName: 'x' })).toMatchObject({ ok: false, failure: { code: 'artifact_sink_missing' } });
    expect(adb.events).toEqual([]);
  });

  it.each([
    ['adbPath relativa', { adbPath: 'adb' }, 'Configuración móvil inválida: adbPath debe ser una ruta absoluta.'],
    ['traversal en artefactos', { adbPath: ADB, artifactDirectory: '../fuera' },
      'Configuración móvil inválida: artifactDirectory debe quedar dentro de la raíz del workspace.'],
  ])('configuración inválida: %s', async (_name, mobile, message) => {
    const ports = createCapabilityPorts({ workspaceRoot: workspace, mobile });
    expect(await ports.mobile.listDevices()).toEqual({
      ok: false, failure: { code: 'capability_unavailable', capability: 'mobile_automation', reason: 'invalid_configuration', message },
    });
    expect(existsSync(join(base, 'fuera'))).toBe(false);
  });

  it('sin configurar, todas las operaciones devuelven capability_unavailable', async () => {
    const { mobile } = createCapabilityPorts({ workspaceRoot: workspace });
    const selector = { text: 'x' };
    const point = { x: 1, y: 1 };
    const results = [
      await mobile.listDevices(), await mobile.captureHierarchy('d'), await mobile.captureScreen('d'), await mobile.findNode('d', selector),
      await mobile.waitForNode('d', selector, { timeoutMs: 0, intervalMs: 10 }), await mobile.tap('d', point), await mobile.typeText('d', 'x'),
      await mobile.swipe('d', { from: point, to: point, durationMs: 1 }), await mobile.pressBack('d'),
      mobile.compilePlan({ schemaVersion: 1, events: [] }), await mobile.replayPlan('d', '{}'),
    ];
    for (const result of results) {
      expect(result).toEqual({
        ok: false,
        failure: {
          code: 'capability_unavailable', capability: 'mobile_automation', reason: 'not_configured',
          message: 'El host no ha configurado la automatización móvil.',
        },
      });
    }
  });
});
