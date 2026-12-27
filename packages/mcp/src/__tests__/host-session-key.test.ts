import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { resolveOrProvisionHostSessionKey } from '../host-session-key.js';
import { acquireProjectOperation } from '../project-reset.js';

const WORKER = fileURLToPath(new URL('./fixtures/host-session-key-worker.mjs', import.meta.url));
const PROCESSES = 4;

let dir: string;
let host: string;
let keyFile: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'host-session-key-')));
  host = join(dir, 'host');
  keyFile = join(host, 'host-session.key');
});
afterEach(() => { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

it('gives every simultaneous first start the one persisted key', async () => {
  const barrier = join(dir, 'barrier');
  mkdirSync(barrier);
  const outputs = await Promise.all(Array.from({ length: PROCESSES }, (_, id) => promisify(execFile)(process.execPath,
    [WORKER, resolve('dist/index.js'), host, barrier, String(id), String(PROCESSES)], { windowsHide: true })));

  const persisted = readFileSync(keyFile, 'utf8').trim();
  expect(/^[0-9a-f]{64}$/.test(persisted)).toBe(true);
  const digest = createHash('sha256').update(persisted).digest('hex');
  expect(outputs.map(({ stdout }) => stdout)).toEqual(Array.from({ length: PROCESSES }, () => digest));
  expect(outputs.map(({ stderr }) => stderr).filter(text => text.includes(persisted))).toEqual([]);
  expect(readdirSync(host).filter(name => name.endsWith('.tmp'))).toEqual([]);
});

it.each(['a'.repeat(64), `${'B'.repeat(64)}\n`])('keeps an existing key byte for byte, even while another process holds the gate', content => {
  mkdirSync(host);
  writeFileSync(keyFile, content);
  const release = acquireProjectOperation(host);
  try { expect(resolveOrProvisionHostSessionKey(host, {}) === content.trim()).toBe(true); } finally { release(); }
  expect(readFileSync(keyFile, 'utf8') === content).toBe(true);
});

it('replaces an unusable key file and returns what it persisted', () => {
  mkdirSync(host);
  writeFileSync(keyFile, 'truncated');
  const key = resolveOrProvisionHostSessionKey(host, {});
  expect(readFileSync(keyFile, 'utf8') === `${key}\n`).toBe(true);
  expect(resolveOrProvisionHostSessionKey(host, {}) === key).toBe(true);
});

it('returns no key, rather than one that is not persisted, when the gate stays busy', () => {
  const release = acquireProjectOperation(host);
  try { expect(resolveOrProvisionHostSessionKey(host, {})).toBeUndefined(); } finally { release(); }
  expect(existsSync(keyFile)).toBe(false);
});
