import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDirectoryArtifactSink, type AdbExecResult, type MobileResult } from '../src/index.js';

import {
  DEVICE,
  dump,
  DUMP_ARGV,
  DUMP_TRAILER,
  errorCode,
  exited,
  FakeClock,
  fixture,
  runnerWith,
  samplePng,
  ScriptedAdb,
  unwrap,
} from './helpers.js';

const R = 'com.example.shop:id/';
const input = (...args: string[]): string[] => ['-s', DEVICE, 'shell', 'input', ...args];

describe('listDevices', () => {
  it('parsea estados, propiedades, cabecera y líneas del daemon', async () => {
    const adb = new ScriptedAdb(
      exited(
        [
          "adb server version (41) doesn't match this client (39); killing...",
          '* daemon not running; starting now at tcp:5037',
          '* daemon started successfully',
          'List of devices attached',
          'emulator-5554          device product:sdk_gphone64 model:Pixel_7 device:emu64x transport_id:1',
          '192.168.1.20:5555      offline transport_id:2',
          'R58M123ABC             unauthorized usb:1-2 transport_id:3',
          '0123456789ABCDEF       no permissions (user in plugdev group; are your udev rules wrong?); see [http://developer.android.com/tools/device.html] usb:1-1 transport_id:4',
          'XYZ                    quantum transport_id:5',
          '',
        ].join('\r\n'),
      ),
    );
    expect(unwrap(await runnerWith(adb, { deviceId: undefined }).listDevices())).toEqual([
      { id: 'emulator-5554', state: 'device', product: 'sdk_gphone64', model: 'Pixel_7', device: 'emu64x', transportId: '1' },
      { id: '192.168.1.20:5555', state: 'offline', transportId: '2' },
      { id: 'R58M123ABC', state: 'unauthorized', usb: '1-2', transportId: '3' },
      { id: '0123456789ABCDEF', state: 'no permissions', usb: '1-1', transportId: '4' },
      { id: 'XYZ', state: 'unknown', rawState: 'quantum', transportId: '5' },
    ]);
    expect(adb.calls).toEqual([['devices', '-l']]);
  });

  it('distingue una lista vacía de una salida irreconocible', async () => {
    expect(unwrap(await runnerWith(new ScriptedAdb(exited('List of devices attached\n\n'))).listDevices())).toEqual([]);
    expect(errorCode(await runnerWith(new ScriptedAdb(exited(''))).listDevices())).toBe('devices_output_unrecognized');
  });
});

describe('deviceId', () => {
  it.each(['-s foo', '-e', 'a;b', '$(x)', 'a b', '', ' a', 'a\n', "a'b", '`id`', 'a|b', '../x', 'a'.repeat(129)])(
    'rechaza %j sin invocar adb',
    async (deviceId) => {
      const adb = new ScriptedAdb();
      expect(errorCode(await runnerWith(adb, { deviceId }).back())).toBe('invalid_device_id');
      expect(adb.calls).toEqual([]);
    },
  );

  it.each(['emulator-5554', '192.168.1.20:5555', 'R58M123ABC', 'usb:1-2.3', 'adb-R58M-ab12._adb-tls-connect._tcp', 'a'.repeat(128)])(
    'acepta %s',
    async (deviceId) => {
      const adb = new ScriptedAdb(exited());
      expect(errorCode(await runnerWith(adb, { deviceId }).back())).toBe('ok');
      expect(adb.calls).toEqual([['-s', deviceId, 'shell', 'input', 'keyevent', '4']]);
    },
  );

  it('exige un dispositivo para actuar', async () => {
    expect(errorCode(await runnerWith(new ScriptedAdb(), { deviceId: undefined }).back())).toBe('device_not_selected');
  });
});

describe('dumpHierarchy', () => {
  it('usa argv exacto y descarta el mensaje final', async () => {
    const adb = new ScriptedAdb(dump('login'));
    const value = unwrap(await runnerWith(adb).dumpHierarchy());
    expect(adb.calls).toEqual([DUMP_ARGV]);
    expect(value.xml).toBe(fixture('login'));
    expect(value.artifact).toBeUndefined();
  });

  it('no confunde texto de la app con un error de uiautomator', async () => {
    expect(errorCode(await runnerWith(new ScriptedAdb(dump('entities'))).dumpHierarchy())).toBe('ok');
  });

  it.each<[string, AdbExecResult, string]>([
    ['idle', exited('ERROR: could not get idle state.\n'), 'hierarchy_not_idle'],
    ['idle por stderr', exited('', 'ERROR: could not get idle state.\n'), 'hierarchy_not_idle'],
    ['raíz nula', exited('ERROR: null root node returned by UiTestAutomationBridge.\n'), 'hierarchy_null_root'],
    ['vacío', exited(''), 'hierarchy_dump_failed'],
    ['solo el mensaje', exited(DUMP_TRAILER), 'hierarchy_dump_failed'],
    ['truncado', exited(fixture('login').slice(0, 900)), 'xml_truncated'],
    ['UTF-8 roto', exited(Buffer.from([0x3c, 0xff, 0xfe])), 'xml_malformed'],
    ['timeout', { kind: 'failed', reason: 'timeout' }, 'adb_timeout'],
    ['sin binario', { kind: 'failed', reason: 'not_found' }, 'adb_not_found'],
    ['no arranca', { kind: 'failed', reason: 'spawn_failed' }, 'adb_spawn_failed'],
    ['terminado', { kind: 'failed', reason: 'killed' }, 'adb_killed'],
    ['desbordado', { kind: 'failed', reason: 'output_limit' }, 'adb_output_limit'],
    ['ausente', exited('', "error: device 'emulator-5554' not found", 1), 'device_not_found'],
    ['offline', exited('', 'error: device offline', 1), 'device_offline'],
    ['sin autorizar', exited('', 'error: device unauthorized.', 1), 'device_unauthorized'],
    ['sin permisos', exited('', 'error: insufficient permissions for device: no permissions', 1), 'device_no_permissions'],
    ['sin servidor', exited('', '* failed to start daemon\nerror: cannot connect to daemon', 1), 'adb_server_unavailable'],
    ['otro', exited('', 'error: closed', 1), 'adb_command_failed'],
  ])('fallo tipado: %s', async (_name, response, code) => {
    expect(errorCode(await runnerWith(new ScriptedAdb(response)).dumpHierarchy())).toBe(code);
  });

  it('una excepción del ejecutor no escapa del puerto', async () => {
    expect(await runnerWith(new ScriptedAdb()).dumpHierarchy()).toEqual({
      ok: false,
      error: { code: 'adb_spawn_failed', message: 'El ejecutor de adb lanzó una excepción.' },
    });
  });
});

describe('acciones', () => {
  it('tap, swipe y back emiten el argv exacto', async () => {
    const adb = new ScriptedAdb(exited(), exited(), exited());
    const runner = runnerWith(adb, { timeouts: { commandMs: 1_000 } });
    expect(await runner.tap({ x: 10, y: 20 })).toEqual({ ok: true, value: { point: { x: 10, y: 20 } } });
    unwrap(await runner.swipe({ from: { x: 1, y: 2 }, to: { x: 3, y: 4 }, durationMs: 5_000 }));
    unwrap(await runner.back());
    expect(adb.calls).toEqual([input('tap', '10', '20'), input('swipe', '1', '2', '3', '4', '5000'), input('keyevent', '4')]);
    // El plazo del swipe incluye su duración.
    expect(adb.timeouts).toEqual([1_000, 6_000, 1_000]);
  });

  it('tap por selector pulsa el centro', async () => {
    const adb = new ScriptedAdb(dump('login'), exited());
    const outcome = unwrap(await runnerWith(adb).tap({ selector: { resourceId: `${R}login` } }));
    expect(outcome.node?.path).toBe('/0/0/4');
    expect(adb.calls).toEqual([DUMP_ARGV, input('tap', '540', '970')]);
  });

  it.each([
    ['login', { resourceId: `${R}continue` }, 'node_disabled'],
    ['orders', { resourceId: `${R}collapsed` }, 'node_no_bounds'],
    ['orders', { resourceId: `${R}below` }, 'node_off_screen'],
    ['orders', { text: 'Pedido' }, 'ambiguous_selector'],
    ['orders', { text: 'Nada' }, 'not_found'],
  ] as const)('en %s, %j no se pulsa: %s', async (name, selector, code) => {
    const adb = new ScriptedAdb(dump(name));
    expect(errorCode(await runnerWith(adb).tap({ selector }))).toBe(code);
    expect(adb.calls).toEqual([DUMP_ARGV]);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5, 32_768, '5; reboot'])('rechaza la coordenada %s', async (x) => {
    const adb = new ScriptedAdb();
    const point = { x, y: 1 } as { x: number; y: number };
    expect(await runnerWith(adb).tap(point)).toEqual({
      ok: false,
      error: { code: 'invalid_argument', message: 'point.x debe ser un entero entre 0 y 32767.', details: { argument: 'point.x' } },
    });
    expect(errorCode(await runnerWith(adb).swipe({ from: point, to: { x: 1, y: 1 }, durationMs: 1 }))).toBe('invalid_argument');
    expect(adb.calls).toEqual([]);
  });

  it.each([0, 60_001, Number.NaN])('rechaza la duración %s', async (durationMs) => {
    const gesture = { from: { x: 1, y: 1 }, to: { x: 1, y: 1 }, durationMs };
    expect(errorCode(await runnerWith(new ScriptedAdb()).swipe(gesture))).toBe('invalid_argument');
  });

  it.each([
    'java.lang.SecurityException: Injecting to another application requires INJECT_EVENTS permission',
    'Error: Invalid arguments for command: tap',
    '/system/bin/sh: input: not found',
  ])('código 0 con error en la salida no es éxito: %s', async (stderr) => {
    expect(errorCode(await runnerWith(new ScriptedAdb(exited('', stderr))).back())).toBe('input_rejected');
  });
});

describe('type: escape para el shell del dispositivo', () => {
  it.each([
    ['hola mundo', "'hola%smundo'"],
    ["'; rm -rf /sdcard; '", "''\\'';%srm%s-rf%s/sdcard;%s'\\'''"],
    ['$(reboot)', "'$(reboot)'"],
    ['`reboot`', "'`reboot`'"],
    ['a && b || c | d > e', "'a%s&&%sb%s||%sc%s|%sd%s>%se'"],
    ['"doble"', "'\"doble\"'"],
    ['\\', "'\\'"],
    ['* ~ ${HOME} #', "'*%s~%s${HOME}%s#'"],
    ['-d', "'-d'"],
    ['100%', "'100%'"],
  ])('%j', async (text, encoded) => {
    const adb = new ScriptedAdb(exited());
    unwrap(await runnerWith(adb).type(text));
    expect(adb.calls).toEqual([input('text', encoded)]);
    expect(unquote(encoded)).toBe(text.replaceAll(' ', '%s'));
  });

  it.each([
    ['a\nreboot', 'text_unrepresentable', { reason: 'control_character', index: 1 }],
    ['a\rb', 'text_unrepresentable', { reason: 'control_character', index: 1 }],
    ['a\tb', 'text_unrepresentable', { reason: 'control_character', index: 1 }],
    ['a\0b', 'text_unrepresentable', { reason: 'control_character', index: 1 }],
    ['\x7f', 'text_unrepresentable', { reason: 'control_character', index: 0 }],
    ['año', 'text_unrepresentable', { reason: 'non_ascii', index: 1 }],
    ['50%s', 'text_unrepresentable', { reason: 'percent_s_sequence', index: 2 }],
    ['', 'invalid_text', undefined],
    ['a'.repeat(1_001), 'invalid_text', undefined],
  ])('rechaza %j sin invocar adb', async (text, code, details) => {
    const adb = new ScriptedAdb();
    const result = await runnerWith(adb).type(text);
    expect(result).toMatchObject({ ok: false, error: { code } });
    expect(result.ok ? undefined : result.error.details).toEqual(details);
    expect(adb.calls).toEqual([]);
  });

  /** Lector POSIX mínimo: falla si algún carácter queda fuera de comillas sin escapar. */
  function unquote(word: string): string {
    let output = '';
    let quoted = false;
    for (let i = 0; i < word.length; i += 1) {
      const char = word.charAt(i);
      if (char === "'") quoted = !quoted;
      else if (quoted) output += char;
      else if (char === '\\') output += word.charAt((i += 1));
      else throw new Error(`Carácter expuesto al shell: ${char}`);
    }
    if (quoted) throw new Error('Comilla sin cerrar');
    return output;
  }
});

describe('waitFor', () => {
  const login = { resourceId: `${R}login` };

  it('resuelve en el n-ésimo sondeo', async () => {
    const clock = new FakeClock();
    const adb = new ScriptedAdb(dump('orders'), exited('ERROR: could not get idle state.'), dump('login'));
    const outcome = unwrap(await runnerWith(adb, { clock }).waitFor(login, { timeoutMs: 1_000, intervalMs: 200 }));
    expect([outcome.node.path, outcome.attempts, outcome.elapsedMs]).toEqual(['/0/0/4', 3, 400]);
    expect(clock.sleeps).toEqual([200, 200]);
    adb.expectDrained();
  });

  it('vence exactamente en el plazo, con un último sondeo recortado', async () => {
    const clock = new FakeClock();
    const adb = new ScriptedAdb(...Array.from({ length: 4 }, () => dump('orders')));
    expect(await runnerWith(adb, { clock }).waitFor(login, { timeoutMs: 500, intervalMs: 200 })).toEqual({
      ok: false,
      error: { code: 'wait_timeout', message: 'El selector no apareció en 500 ms.', details: { attempts: 4, elapsedMs: 500 } },
    });
    expect(clock.sleeps).toEqual([200, 200, 100]);
    adb.expectDrained();
  });

  it.each<[string, AdbExecResult, string]>([
    ['ambigüedad persistente', dump('orders'), 'ambiguous_selector'],
    ['interfaz no observable', exited('ERROR: could not get idle state.'), 'hierarchy_not_idle'],
  ])('al vencer conserva la causa: %s', async (_name, response, code) => {
    const adb = new ScriptedAdb(response);
    expect(errorCode(await runnerWith(adb).waitFor({ text: 'Pedido' }, { timeoutMs: 0, intervalMs: 10 }))).toBe(code);
  });

  it('un fallo del dispositivo corta la espera', async () => {
    const adb = new ScriptedAdb(exited('', 'error: device offline', 1));
    expect(errorCode(await runnerWith(adb).waitFor(login, { timeoutMs: 5_000, intervalMs: 10 }))).toBe('device_offline');
    expect(adb.calls).toHaveLength(1);
  });

  it('valida opciones y selector antes de invocar adb', async () => {
    const adb = new ScriptedAdb();
    expect(errorCode(await runnerWith(adb).waitFor(login, { timeoutMs: -1, intervalMs: 10 }))).toBe('invalid_argument');
    expect(errorCode(await runnerWith(adb).waitFor(login, { timeoutMs: 1, intervalMs: 0 }))).toBe('invalid_argument');
    expect(errorCode(await runnerWith(adb).waitFor({}, { timeoutMs: 1, intervalMs: 10 }))).toBe('invalid_selector');
    expect(adb.calls).toEqual([]);
  });
});

describe('screenshot y artefactos', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'qap-mobile-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const failureMessage = (result: MobileResult<unknown>): string => (result.ok ? 'ok' : result.error.message);

  it('guarda PNG y XML con hash, tamaño y nombre deterministas', async () => {
    const png = samplePng();
    const adb = new ScriptedAdb(exited(png), dump('login'));
    const runner = runnerWith(adb, { artifactSink: unwrap(createDirectoryArtifactSink(directory)) });
    const shot = unwrap(await runner.screenshot({ artifactName: 'paso-1' }));
    expect([shot.width, shot.height]).toEqual([2, 1]);
    expect(shot.artifact).toEqual({
      kind: 'screenshot',
      fileName: 'paso-1.png',
      path: path.join(directory, 'paso-1.png'),
      mediaType: 'image/png',
      sha256: createHash('sha256').update(png).digest('hex'),
      sizeBytes: png.length,
    });
    const tree = unwrap(await runner.dumpHierarchy({ artifactName: 'paso-1' }));
    expect(tree.artifact?.sha256).toBe(createHash('sha256').update(fixture('login')).digest('hex'));
    expect(await readFile(path.join(directory, 'paso-1.png'))).toEqual(png);
    expect(await readFile(path.join(directory, 'paso-1.xml'), 'utf8')).toBe(fixture('login'));
    expect(adb.calls).toEqual([['-s', DEVICE, 'exec-out', 'screencap', '-p'], DUMP_ARGV]);
  });

  it.each(['../fuera', '..', 'a/b', 'a\\b', 'C:x', 'a:b', 'a.png', '', '-x', 'NUL', 'com1', 'a\0', 'a'.repeat(101)])(
    'rechaza el nombre %j sin capturar ni escribir',
    async (artifactName) => {
      const adb = new ScriptedAdb();
      const sink = unwrap(createDirectoryArtifactSink(directory));
      expect(errorCode(await runnerWith(adb, { artifactSink: sink }).screenshot({ artifactName }))).toBe('artifact_invalid_name');
      expect(errorCode(await sink.write({ name: artifactName, kind: 'screenshot', data: samplePng() }))).toBe('artifact_invalid_name');
      expect(adb.calls).toEqual([]);
      expect(await readdir(directory)).toEqual([]);
    },
  );

  it('no sobrescribe evidencia y tipa los fallos de escritura', async () => {
    const sink = unwrap(createDirectoryArtifactSink(directory));
    const first = { name: 'x', kind: 'hierarchy', data: Buffer.from('1') } as const;
    unwrap(await sink.write(first));
    expect(failureMessage(await sink.write({ ...first, data: Buffer.from('2') }))).toBe('Ya existe un artefacto llamado x.xml.');
    expect(await readFile(path.join(directory, 'x.xml'), 'utf8')).toBe('1');
    const missing = unwrap(createDirectoryArtifactSink(path.join(directory, 'no-existe')));
    expect(await missing.write(first)).toEqual({
      ok: false,
      error: { code: 'artifact_write_failed', message: 'No se pudo escribir el artefacto.', details: { cause: 'ENOENT' } },
    });
    expect(errorCode(createDirectoryArtifactSink('relativo'))).toBe('invalid_config');
  });

  it('rechaza capturas que no son un PNG completo', async () => {
    for (const bytes of [Buffer.alloc(0), Buffer.from('error'), samplePng().subarray(0, -1), Buffer.concat([Buffer.from('[Warning]'), samplePng()])]) {
      expect(await runnerWith(new ScriptedAdb(exited(bytes))).screenshot()).toEqual({
        ok: false,
        error: { code: 'screenshot_not_png', message: 'screencap no devolvió un PNG completo.', details: { sizeBytes: bytes.length } },
      });
    }
  });

  it('pedir un artefacto sin sink falla antes de capturar', async () => {
    const adb = new ScriptedAdb();
    expect(errorCode(await runnerWith(adb).screenshot({ artifactName: 'a' }))).toBe('artifact_sink_missing');
    expect(adb.calls).toEqual([]);
  });
});
