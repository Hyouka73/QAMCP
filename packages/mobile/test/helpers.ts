import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

import { expect } from 'vitest';

import {
  AdbUiAutomator2Runner,
  parseHierarchyXml,
  type AdbExecResult,
  type AdbExecutor,
  type AdbUiAutomator2RunnerOptions,
  type Clock,
  type MobileResult,
  type UiHierarchy,
} from '../src/index.js';

export const DEVICE = 'emulator-5554';
export const DUMP_ARGV = ['-s', DEVICE, 'exec-out', 'uiautomator', 'dump', '/dev/tty'];
export const DUMP_TRAILER = 'UI hierchary dumped to: /dev/tty\n';

export type FixtureName = 'login' | 'orders' | 'webview-landscape' | 'entities';

export function fixture(name: FixtureName): string {
  return readFileSync(new URL(`./fixtures/${name}.xml`, import.meta.url), 'utf8');
}

export function screen(name: FixtureName): UiHierarchy {
  return unwrap(parseHierarchyXml(fixture(name)));
}

export function unwrap<T>(result: MobileResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}

export function errorCode(result: MobileResult<unknown>): string {
  return result.ok ? 'ok' : result.error.code;
}

export function exited(stdout: string | Buffer = '', stderr = '', exitCode = 0): AdbExecResult {
  return { kind: 'exited', exitCode, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) };
}

export function dump(name: FixtureName): AdbExecResult {
  return exited(fixture(name) + DUMP_TRAILER);
}

/** adb guionizado: una respuesta por llamada, en orden; una llamada de más es un error. */
export class ScriptedAdb implements AdbExecutor {
  readonly calls: string[][] = [];
  readonly timeouts: number[] = [];
  private readonly responses: AdbExecResult[];

  constructor(...responses: AdbExecResult[]) {
    this.responses = responses;
  }

  async run(args: readonly string[], options: { timeoutMs: number }): Promise<AdbExecResult> {
    this.calls.push([...args]);
    this.timeouts.push(options.timeoutMs);
    const next = this.responses.shift();
    if (!next) throw new Error(`Llamada adb no guionizada: ${args.join(' ')}`);
    return next;
  }

  expectDrained(): void {
    expect(this.responses).toHaveLength(0);
  }
}

export class FakeClock implements Clock {
  time = 0;
  readonly sleeps: number[] = [];

  now(): number {
    return this.time;
  }

  async sleep(ms: number): Promise<void> {
    this.sleeps.push(ms);
    this.time += ms;
  }
}

export function runnerWith(adb: AdbExecutor, options: Partial<AdbUiAutomator2RunnerOptions> = {}): AdbUiAutomator2Runner {
  return new AdbUiAutomator2Runner({ executor: adb, deviceId: DEVICE, clock: new FakeClock(), ...options });
}

/** PNG real de 2x1 en escala de grises. Los CRC de IHDR/IDAT no se validan. */
export function samplePng(): Buffer {
  const chunk = (type: string, data: Buffer, crc: number): Buffer => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc);
    return Buffer.concat([head, Buffer.from(type, 'latin1'), data, tail]);
  };
  const ihdr = Buffer.from([0, 0, 0, 2, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr, 0),
    chunk('IDAT', deflateSync(Buffer.from([0, 0x0d, 0x0a])), 0),
    chunk('IEND', Buffer.alloc(0), 0xae426082),
  ]);
}
