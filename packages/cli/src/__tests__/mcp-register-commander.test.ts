import * as os from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { registerMcpProject } from '@qap/mcp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createProgram } from '../program.js';

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
const fixture = vi.hoisted(() => ({ moduleUrl: undefined as string | undefined }));

// El programa y el registro son los reales. Solo se fija desde dónde se localiza el CLI compilado,
// para que el resultado no dependa de si este repositorio tiene `dist/`.
vi.mock('../commands/mcp.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../commands/mcp.js')>();
  return {
    ...actual,
    handleMcpRegister: (options: Parameters<typeof actual.handleMcpRegister>[0]) =>
      actual.handleMcpRegister(options, fixture.moduleUrl),
  };
});
vi.mock('@qap/mcp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@qap/mcp')>();
  return { ...actual, registerMcpProject: vi.fn(actual.registerMcpProject) };
});

describe('qap mcp register a través de commander', () => {
  const register = vi.mocked(registerMcpProject);
  let root: string;
  let home: string;
  let original: string;
  let previousExitCode: typeof process.exitCode;

  const parse = (...args: string[]) => {
    // Guarda: sin home aislado no se registra nada.
    expect(os.homedir()).toBe(home);
    return createProgram().parseAsync(['mcp', 'register', '--client', 'cursor', ...args], { from: 'user' });
  };
  const servers = (): unknown => JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8'));

  beforeEach(() => {
    previousExitCode = process.exitCode;
    process.exitCode = undefined;
    original = process.cwd();
    root = mkdtempSync(join(os.tmpdir(), 'mcp-commander-'));
    home = join(root, 'home');
    mkdirSync(home);
    mkdirSync(join(root, 'proyecto'));
    process.chdir(join(root, 'proyecto'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    fixture.moduleUrl = undefined;
    register.mockClear();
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

  it('con --local registra node con el entrypoint compilado', async () => {
    const pkg = join(root, 'cli');
    const entrypoint = join(pkg, 'dist', 'entrypoint.js');
    mkdirSync(join(pkg, 'dist'), { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@hyouka73/qap-cli' }));
    writeFileSync(entrypoint, '');
    fixture.moduleUrl = pathToFileURL(entrypoint).href;

    await parse('--local');

    expect(process.exitCode).toBeUndefined();
    expect(servers()).toStrictEqual({ mcpServers: {
      [`qap:${basename(process.cwd())}`]: { command: 'node', args: [entrypoint, 'mcp', '--project', process.cwd()] },
    } });
  });

  it('sin --local registra npx con la versión exacta de este CLI', async () => {
    await parse();

    expect(process.exitCode).toBeUndefined();
    expect(servers()).toStrictEqual({ mcpServers: {
      [`qap:${basename(process.cwd())}`]: {
        command: 'npx', args: ['-y', `@hyouka73/qap-cli@${version}`, 'mcp', '--project', process.cwd()],
      },
    } });
  });

  it('con --local usa por defecto el dist/entrypoint.js de este repositorio', async () => {
    register.mockResolvedValueOnce(undefined);

    await parse('--local');

    expect(register.mock.calls).toStrictEqual([[{
      client: 'cursor', dryRun: false, local: true,
      cliEntrypoint: fileURLToPath(new URL('../../dist/entrypoint.js', import.meta.url)),
    }]]);
    expect(readdirSync(home)).toEqual([]);
  });
});
