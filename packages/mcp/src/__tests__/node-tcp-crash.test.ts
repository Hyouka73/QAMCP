import { readFileSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { hasTcpConnectCrash } from '../node-tcp-crash.js';

describe('Node que aborta en Windows al abrir conexiones TCP', () => {
  it.each(['22.16.0', '22.24.0', '23.11.0', '24.0.0', 'v24.15.0', '25.9.0', '26.0.0'])('%s está afectado, solo en Windows', (version) => {
    expect(hasTcpConnectCrash(version, 'win32')).toBe(true);
    expect(hasTcpConnectCrash(version, 'linux')).toBe(false);
    expect(hasTcpConnectCrash(version, 'darwin')).toBe(false);
  });

  it.each(['24.16.0', 'v24.22.1', '26.1.0', '27.0.0'])('%s está corregido', (version) => {
    expect(hasTcpConnectCrash(version, 'win32')).toBe(false);
  });

  // Con una versión afectada, un proceso de pruebas muere de vez en cuando con 0xc0000409.
  it('el CI usa una versión corregida en todos sus trabajos', () => {
    const workflow = readFileSync(new URL('../../../../.github/workflows/ci.yml', import.meta.url), 'utf8');
    const versions = [...workflow.matchAll(/^\s*node-version:\s*(\S+)\s*$/gm)].map((match) => match[1] ?? '');
    expect(versions.length).toBeGreaterThan(0);
    expect(versions.filter((version) => hasTcpConnectCrash(version, 'win32'))).toEqual([]);
  });

  describe('aviso', () => {
    // El estado «ya avisado» es del módulo: cada prueba lo carga de nuevo.
    let warnTcpConnectCrash: typeof import('../node-tcp-crash.js').warnTcpConnectCrash;
    beforeEach(async () => {
      vi.resetModules();
      ({ warnTcpConnectCrash } = await import('../node-tcp-crash.js'));
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it('sale una sola vez, por stderr, y dice a qué versión actualizar', () => {
      const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const stdout = vi.spyOn(process.stdout, 'write');
      warnTcpConnectCrash('24.15.0', 'win32');
      warnTcpConnectCrash('24.15.0', 'win32');
      expect(stderr.mock.calls).toEqual([[expect.stringMatching(/^\[QAP\] Aviso: Node 24\.15\.0 .* 24\.16\.0 .* 26\.1\.0 /)]]);
      expect(stdout).not.toHaveBeenCalled();
    });

    it('no sale con una versión corregida ni en otros sistemas', () => {
      const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      warnTcpConnectCrash('24.16.0', 'win32');
      warnTcpConnectCrash('22.24.0', 'linux');
      expect(stderr).not.toHaveBeenCalled();
    });
  });
});
