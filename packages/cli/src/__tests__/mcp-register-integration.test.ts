import * as os from 'node:os';
import { mkdtempSync, readdirSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { handleMcpRegister } from '../commands/mcp.js';

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
let root: string;
let tmpHome: string;
let project: string;
let original: string;
let previousExitCode: typeof process.exitCode;

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf-8'));

const claudeDesktopPath = (): string => {
  if (process.platform === 'win32') {
    return join(tmpHome, 'AppData', 'Roaming', 'Claude', 'claude_desktop_config.json');
  }
  if (process.platform === 'darwin') {
    return join(tmpHome, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  }
  return join(tmpHome, '.config', 'Claude', 'claude_desktop_config.json');
};

// Guarda de seguridad: sin home aislado no se invoca nunca el registro real.
const registerIsolated = async (...args: Parameters<typeof handleMcpRegister>): Promise<void> => {
  expect(os.homedir()).toBe(tmpHome);
  await handleMcpRegister(...args);
};

/** Paquete del CLI propio de la prueba: que haya o no `dist/` no depende de este repositorio. */
const fakeCli = (compiled: boolean): { moduleUrl: string; entrypoint: string } => {
  const pkg = join(root, 'cli');
  const entrypoint = join(pkg, 'dist', 'entrypoint.js');
  mkdirSync(join(pkg, 'src', 'commands'), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@hyouka73/qap-cli' }));
  if (compiled) {
    mkdirSync(join(pkg, 'dist'));
    writeFileSync(entrypoint, '');
  }
  return { moduleUrl: pathToFileURL(join(pkg, 'src', 'commands', 'mcp.ts')).href, entrypoint };
};

const npxEntry = () => ({
  command: 'npx',
  args: ['-y', `@hyouka73/qap-cli@${version}`, 'mcp', '--project', process.cwd()],
});

describe('handleMcpRegister (integración aislada con @qap/mcp)', () => {
  beforeEach(() => {
    previousExitCode = process.exitCode;
    process.exitCode = undefined;
    original = process.cwd();
    root = mkdtempSync(join(os.tmpdir(), 'mcp-register-'));
    tmpHome = join(root, 'home');
    project = join(root, 'proyecto');
    mkdirSync(tmpHome);
    mkdirSync(project);
    process.chdir(project);
    vi.stubEnv('HOME', tmpHome);
    vi.stubEnv('USERPROFILE', tmpHome);
    vi.stubEnv('APPDATA', join(tmpHome, 'AppData', 'Roaming'));
    vi.stubEnv('LOCALAPPDATA', join(tmpHome, 'AppData', 'Local'));
    vi.stubEnv('XDG_CONFIG_HOME', join(tmpHome, '.config'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    process.chdir(original);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    process.exitCode = previousExitCode;
    rmSync(root, { recursive: true, force: true });
  });

  it('registra en Cursor con npx y --project', async () => {
    await registerIsolated({ client: 'cursor' });

    expect(process.exitCode).toBeUndefined();
    expect(readJson(join(tmpHome, '.cursor', 'mcp.json'))).toStrictEqual({
      mcpServers: { [`qap:${basename(project)}`]: npxEntry() },
    });
  });

  it('con dryRun no crea ningún archivo', async () => {
    await registerIsolated({ client: 'cursor', dryRun: true });

    expect(process.exitCode).toBeUndefined();
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('[DRY RUN]'));
    expect(readdirSync(tmpHome)).toEqual([]);
    expect(readdirSync(project)).toEqual([]);
  });

  it('con local y el CLI compilado registra node con su entrypoint', async () => {
    const { moduleUrl, entrypoint } = fakeCli(true);

    await registerIsolated({ client: 'cursor', local: true }, moduleUrl);

    expect(process.exitCode).toBeUndefined();
    expect(readJson(join(tmpHome, '.cursor', 'mcp.json'))).toStrictEqual({
      mcpServers: {
        [`qap:${basename(project)}`]: { command: 'node', args: [entrypoint, 'mcp', '--project', process.cwd()] },
      },
    });
  });

  it('con local y sin compilar falla con el motivo y no escribe nada', async () => {
    const { moduleUrl, entrypoint } = fakeCli(false);

    await registerIsolated({ client: 'cursor', local: true }, moduleUrl);

    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('No se encontró el CLI compilado'));
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(entrypoint));
    expect(readdirSync(tmpHome)).toEqual([]);
  });

  it('con all escribe los cuatro destinos dentro del home temporal', async () => {
    await registerIsolated({ client: 'all' });

    expect(process.exitCode).toBeUndefined();
    const key = `qap:${basename(project)}`;
    const targets = [
      { file: join(tmpHome, '.claude.json'), entry: { type: 'stdio', ...npxEntry() } },
      { file: join(tmpHome, '.gemini', 'antigravity', 'mcp_config.json'), entry: npxEntry() },
      { file: join(tmpHome, '.cursor', 'mcp.json'), entry: npxEntry() },
      { file: claudeDesktopPath(), entry: npxEntry() },
    ];
    for (const { file, entry } of targets) {
      expect(readJson(file)).toStrictEqual({ mcpServers: { [key]: entry } });
    }

    // Cada ruta que el registro reporta como escrita es una de las cuatro anteriores.
    const messages = vi.mocked(console.log).mock.calls.map((call) => String(call[0]));
    expect(messages).toHaveLength(targets.length);
    for (const { file } of targets) {
      expect(messages.some((message) => message.includes(`(${file})`))).toBe(true);
    }
  });
});
