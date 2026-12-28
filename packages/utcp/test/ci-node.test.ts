import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

/** Primera versión de cada rama de Node con libuv corregido; las ramas que faltan no lo tienen. */
const FIXED: Readonly<Record<number, number>> = { 24: 16, 26: 1 };

const isFixed = (version: string): boolean => {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return minor >= (FIXED[major] ?? Infinity);
};

describe('el Node del CI no aborta al abrir conexiones TCP en Windows', () => {
  it('distingue las versiones afectadas de las corregidas', () => {
    expect(['22.24.0', '24.15.0', '26.0.0'].map(isFixed)).toEqual([false, false, false]);
    expect(['24.16.0', '24.22.1', '26.1.0'].map(isFixed)).toEqual([true, true, true]);
  });

  // Véase docs/caida-connect-windows.md: con una versión anterior, un proceso de pruebas muere de vez en cuando con 0xc0000409.
  it('todos los trabajos usan una versión corregida', () => {
    const workflow = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8');
    const versions = [...workflow.matchAll(/^\s*node-version:\s*(\S+)\s*$/gm)].map((match) => match[1] ?? '');
    expect(versions.length).toBeGreaterThan(0);
    expect(versions.filter((version) => !isFixed(version))).toEqual([]);
  });
});
