import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { assertSafeHostPath, UnsafeStoragePathError } from '../application/safe-storage.js';

const calls = vi.hoisted(() => ({ realpath: 0 }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, default: actual, realpathSync: (path: string) => { calls.realpath += 1; return actual.realpathSync(path); } };
});

describe('assertSafeHostPath', () => {
  let root: string;
  beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'qap-safe-path-'))); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('accepts real and not yet existing paths', () => {
    const file = join(root, 'a', 'b', 'file.json');
    expect(assertSafeHostPath(file)).toBe(file);
    mkdirSync(join(root, 'a', 'b'), { recursive: true });
    writeFileSync(file, '{}');
    expect(assertSafeHostPath(file)).toBe(file);
  });

  it('rejects a link as the target, as an ancestor and above a missing leaf', () => {
    mkdirSync(join(root, 'real', 'child'), { recursive: true });
    const link = join(root, 'link');
    symlinkSync(join(root, 'real'), link, 'junction');
    for (const path of [link, join(link, 'child'), join(link, 'missing', 'leaf')]) {
      expect(() => assertSafeHostPath(path)).toThrow(UnsafeStoragePathError);
      expect(() => assertSafeHostPath(path)).toThrow('Symbolic link rejected');
    }
  });

  it('rejects a dangling link instead of treating it as a missing path', () => {
    const target = join(root, 'gone'), link = join(root, 'dangling');
    mkdirSync(target);
    symlinkSync(target, link, 'junction');
    rmSync(target, { recursive: true });
    expect(() => assertSafeHostPath(join(link, 'leaf'))).toThrow('Dangling symbolic link rejected');
  });

  it('rejects files with more than one hard link', () => {
    writeFileSync(join(root, 'one'), 'x');
    linkSync(join(root, 'one'), join(root, 'two'));
    expect(() => assertSafeHostPath(join(root, 'two'))).toThrow('Multi-hardlink file rejected');
  });

  it('resolves the path once, whatever its depth', () => {
    const deep = join(root, ...Array.from({ length: 12 }, (_, index) => `d${index}`));
    mkdirSync(deep, { recursive: true });
    calls.realpath = 0;
    assertSafeHostPath(deep);
    expect(calls.realpath).toBe(1);
  });
});
