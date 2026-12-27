import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { registerMcpProject } from '@qap/mcp';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { handleMcpRegister, resolveLocalCliEntrypoint } from '../commands/mcp.js';
import { CLI_VERSION } from '../version.js';

vi.mock('@qap/mcp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@qap/mcp')>()),
  registerMcpProject: vi.fn(),
}));

describe('resolveLocalCliEntrypoint', () => {
  let root: string;
  let pkg: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'mcp-resolve-'));
    pkg = join(root, 'pkg');
    mkdirSync(pkg, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const moduleUrl = (...segments: string[]): string => {
    const dir = join(pkg, ...segments);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'x.js');
    writeFileSync(file, '', 'utf-8');
    return pathToFileURL(file).href;
  };

  const writeManifest = (dir: string, content: string): void => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), content, 'utf-8');
  };

  it.each([
    ['dist', 'chunk'],
    ['src', 'commands'],
  ])('resuelve dist/entrypoint.js desde %s/%s', (first, second) => {
    writeManifest(pkg, JSON.stringify({ name: '@hyouka73/qap-cli' }));

    expect(resolveLocalCliEntrypoint(moduleUrl(first, second))).toBe(join(pkg, 'dist', 'entrypoint.js'));
  });

  it('salta package.json intermedios con otro nombre o con JSON inválido', () => {
    writeManifest(pkg, JSON.stringify({ name: '@hyouka73/qap-cli' }));
    writeManifest(join(pkg, 'src'), JSON.stringify({ name: 'otro-paquete' }));
    writeManifest(join(pkg, 'src', 'commands'), '{ esto no es JSON');

    expect(resolveLocalCliEntrypoint(moduleUrl('src', 'commands'))).toBe(join(pkg, 'dist', 'entrypoint.js'));
  });

  it('lanza si ningún package.json hasta la raíz corresponde al CLI', () => {
    writeManifest(pkg, JSON.stringify({ name: 'otro-paquete' }));

    expect(() => resolveLocalCliEntrypoint(moduleUrl('src', 'commands'))).toThrow(
      'No se pudo localizar el paquete @hyouka73/qap-cli para resolver --local.'
    );
  });

  it('por defecto resuelve el dist/entrypoint.js del CLI de este repositorio', () => {
    const expected = fileURLToPath(new URL('../../dist/entrypoint.js', import.meta.url));

    expect(resolveLocalCliEntrypoint()).toBe(expected);
  });
});

describe('handleMcpRegister (delegación en @qap/mcp)', () => {
  const register = vi.mocked(registerMcpProject);
  let previousExitCode: typeof process.exitCode;

  beforeEach(() => {
    previousExitCode = process.exitCode;
    process.exitCode = undefined;
    register.mockReset();
    register.mockResolvedValue(undefined);
  });

  afterEach(() => {
    process.exitCode = previousExitCode;
    vi.restoreAllMocks();
  });

  it('usa los valores por defecto y no envía cliEntrypoint', async () => {
    await handleMcpRegister({});

    expect(register).toHaveBeenCalledTimes(1);
    expect(register.mock.calls[0][0]).toStrictEqual({ client: 'all', dryRun: false, local: false, cliVersion: CLI_VERSION });
    expect(process.exitCode).toBeUndefined();
  });

  it('con local envía el entrypoint resuelto', async () => {
    await handleMcpRegister({ local: true });

    expect(register).toHaveBeenCalledTimes(1);
    expect(register.mock.calls[0][0]).toStrictEqual({
      client: 'all',
      dryRun: false,
      local: true,
      cliEntrypoint: resolveLocalCliEntrypoint(),
    });
  });

  it('rechaza un cliente inválido sin registrar', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await handleMcpRegister({ client: 'vscode' });

    expect(register).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("Cliente inválido 'vscode'"));
  });

  it('reporta el error de registro sin propagarlo', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    register.mockRejectedValue(new Error('fallo de registro'));

    await expect(handleMcpRegister({ client: 'cursor' })).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalledWith('fallo de registro');
    expect(process.exitCode).toBe(1);
  });
});
