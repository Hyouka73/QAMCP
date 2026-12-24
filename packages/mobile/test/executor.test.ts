import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAdbExecutor, type AdbExecutor } from '../src/index.js';

import { errorCode, runnerWith, samplePng, unwrap } from './helpers.js';

const FAKE_ADB = fileURLToPath(new URL('./fixtures/fake-adb.mjs', import.meta.url));

function executor(mode: string, maxOutputBytes?: number): AdbExecutor {
  return unwrap(createAdbExecutor({ adbPath: process.execPath, baseArgs: [FAKE_ADB, mode], maxOutputBytes }));
}

/** Espera real y acotada: el proceso hijo es real. */
async function isGone(pid: number): Promise<boolean> {
  for (let i = 0; i < 100; i += 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

describe('ejecutor real contra un adb falso', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('entrega metacaracteres literales, sin shell en el host', async () => {
    const args = ['a b', '$(whoami)', '`id`', '%PATH%', '$HOME', '&& echo x', '| more', '> out', "'", '"', '\\', 'a\\"b', '^', '*', ''];
    const result = await executor('echo').run(args, { timeoutMs: 20_000 });
    if (result.kind !== 'exited') throw new Error(result.reason);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString('utf8'))).toEqual(args);
  });

  it('no altera la salida binaria', async () => {
    const result = await executor('binary').run([], { timeoutMs: 20_000 });
    if (result.kind !== 'exited') throw new Error(result.reason);
    expect(result.stdout).toEqual(Buffer.from(Array.from({ length: 1024 }, (_, i) => i % 256)));
  });

  it('captura un PNG íntegro de extremo a extremo', async () => {
    vi.stubEnv('FAKE_PNG_BASE64', samplePng().toString('base64'));
    expect(unwrap(await runnerWith(executor('png')).screenshot()).png).toEqual(samplePng());
  });

  it('propaga código de salida y stderr hasta un fallo tipado', async () => {
    expect(await runnerWith(executor('exit')).back()).toEqual({
      ok: false,
      error: { code: 'device_not_found', message: 'El dispositivo no está conectado.', details: { exitCode: 1 } },
    });
  });

  it('el timeout mata el proceso', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'qap-mobile-adb-'));
    try {
      const pidFile = path.join(directory, 'pid');
      expect(await executor('hang').run([pidFile], { timeoutMs: 3_000 })).toEqual({ kind: 'failed', reason: 'timeout' });
      const pid = Number(await readFile(pidFile, 'utf8'));
      expect(pid).toBeGreaterThan(0);
      expect(await isGone(pid)).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('tipa desbordamiento y binario inexistente', async () => {
    expect(await executor('flood', 1_000).run([], { timeoutMs: 20_000 })).toEqual({ kind: 'failed', reason: 'output_limit' });
    const missing = unwrap(createAdbExecutor({ adbPath: path.join(path.dirname(FAKE_ADB), 'no-existe') }));
    expect(await missing.run([], { timeoutMs: 1_000 })).toEqual({ kind: 'failed', reason: 'not_found' });
    expect(await executor('echo').run(['a\0b'], { timeoutMs: 1_000 })).toEqual({ kind: 'failed', reason: 'spawn_failed' });
  });

  it('valida la configuración', () => {
    for (const adbPath of ['adb', '', './adb', path.resolve('adb.cmd'), path.resolve('adb.BAT'), path.resolve('a\0')]) {
      expect(errorCode(createAdbExecutor({ adbPath }))).toBe('invalid_config');
    }
    expect(errorCode(createAdbExecutor({ adbPath: process.execPath, baseArgs: ['a\0'] }))).toBe('invalid_config');
    expect(errorCode(createAdbExecutor({ adbPath: process.execPath, maxOutputBytes: 0 }))).toBe('invalid_config');
  });
});
