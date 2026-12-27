import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ensurePrivateDir } from '../application/safe-storage.js';

// Otro proceso QAP crea la ruta entre la comprobación y el mkdir: `race` la crea justo antes.
const hook = vi.hoisted(() => ({ race: undefined as ((path: string) => void) | undefined }));
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, mkdirSync: (path: string, options?: { mode?: number }) => { hook.race?.(path); return fs.mkdirSync(path, options); } };
});

let dir: string;
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'safe-storage-'))); });
afterEach(() => { hook.race = undefined; rmSync(dir, { recursive: true, force: true }); });

function racing(create: (path: string) => void): void {
  hook.race = path => { hook.race = undefined; create(path); };
}

it('accepts a directory that another process creates at the same time', () => {
  racing(path => mkdirSync(path));
  expect(ensurePrivateDir(join(dir, 'host', 'app'))).toBe(join(dir, 'host', 'app'));
  expect(statSync(join(dir, 'host', 'app')).isDirectory()).toBe(true);
});

it('still rejects a file that appears in place of the directory', () => {
  racing(path => writeFileSync(path, ''));
  expect(() => ensurePrivateDir(join(dir, 'host'))).toThrow('Unsafe storage directory');
});

it('propagates any other mkdir failure', () => {
  racing(() => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); });
  expect(() => ensurePrivateDir(join(dir, 'host'))).toThrow('denied');
});
