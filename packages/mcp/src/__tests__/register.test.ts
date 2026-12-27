import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Blindaje: si algún camino de register.ts cayera en os.homedir(), la prueba
// falla en lugar de tocar la configuración real del usuario.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  const homedir = (): string => {
    throw new Error('register.test: os.homedir() real prohibido; inyecta homeDir');
  };
  return { ...actual, homedir, default: { ...actual, homedir } };
});

import { registerMcpProject, type RegisterMcpOptions } from '../register.js';

const SECRET = 'SENTINEL-SECRET-7f3a9c1e-no-debe-filtrarse';
const PROJECT_NAME = 'demo-proj';
const SERVER_KEY = `qap:${PROJECT_NAME}`;
const VERSION = '9.8.7';
const PACKAGE = `@hyouka73/qap-cli@${VERSION}`;

describe('registerMcpProject (qap mcp register)', () => {
  let sandbox: string;
  let homeDir: string;
  let projectDir: string;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  const claudeCodePath = (): string => join(homeDir, '.claude.json');
  const antigravityPath = (): string => join(homeDir, '.gemini', 'antigravity', 'mcp_config.json');
  const cursorPath = (): string => join(homeDir, '.cursor', 'mcp.json');
  // Con env vacío y plataforma fija, la ruta de Claude Desktop es determinista.
  const claudeDesktopPath = (): string => join(homeDir, '.config', 'Claude', 'claude_desktop_config.json');
  const allPaths = (): string[] => [claudeCodePath(), antigravityPath(), cursorPath(), claudeDesktopPath()];

  const logged = (): string => logSpy.mock.calls.map((call: unknown[]) => call.join(' ')).join('\n');
  const readJson = (file: string): Record<string, any> => JSON.parse(readFileSync(file, 'utf8'));
  const writeJson = (file: string, value: unknown): void => {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
  };
  const run = (options: Partial<RegisterMcpOptions>): Promise<void> =>
    registerMcpProject({ homeDir, env: {}, platform: 'linux', projectDir, cliVersion: VERSION, ...options });

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'qap-register-test-'));
    homeDir = join(sandbox, 'home');
    projectDir = join(sandbox, 'project');
    mkdirSync(homeDir, { recursive: true });
    mkdirSync(join(projectDir, '.qa', 'project'), { recursive: true });
    writeFileSync(join(projectDir, '.qa', 'project', 'context.yaml'), `project_name: ${PROJECT_NAME}\n`, 'utf8');
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    rmSync(sandbox, { recursive: true, force: true });
  });

  it('claude-code: preserva claves raíz y servidores ajenos y escribe type "stdio"', async () => {
    const original = {
      numStartups: 42,
      oauthAccount: { accessToken: SECRET, emailAddress: 'x@example.test' },
      projects: { 'C:/algo': { allowedTools: ['Bash'], mcpServers: { inner: { command: 'x', args: [] } } } },
      mcpServers: {
        github: { type: 'stdio', command: 'npx', args: ['gh-mcp'], env: { GITHUB_TOKEN: SECRET } },
        remote: { type: 'http', url: 'https://example.test/mcp', headers: { Authorization: `Bearer ${SECRET}` } },
      },
    };
    writeJson(claudeCodePath(), original);

    await run({ client: 'claude-code' });

    const after = readJson(claudeCodePath());
    const { mcpServers: afterServers, ...afterRest } = after;
    const { mcpServers: originalServers, ...originalRest } = original;
    expect(afterRest).toEqual(originalRest);
    expect(afterServers.github).toEqual(originalServers.github);
    expect(afterServers.remote).toEqual(originalServers.remote);
    expect(Object.keys(afterServers).sort()).toEqual(['github', 'remote', SERVER_KEY].sort());
    expect(afterServers[SERVER_KEY]).toEqual({
      type: 'stdio',
      command: 'npx',
      args: ['-y', PACKAGE, 'mcp', '--project', projectDir],
    });
    // Solo se escribió en el destino pedido.
    for (const other of [antigravityPath(), cursorPath(), claudeDesktopPath()]) expect(existsSync(other)).toBe(false);
  });

  it('antigravity: crea directorio/archivo si no existen y la entrada no lleva type', async () => {
    expect(existsSync(join(homeDir, '.gemini'))).toBe(false);

    await run({ client: 'antigravity' });

    const after = readJson(antigravityPath());
    expect(after).toEqual({
      mcpServers: { [SERVER_KEY]: { command: 'npx', args: ['-y', PACKAGE, 'mcp', '--project', projectDir] } },
    });
    expect(after.mcpServers[SERVER_KEY]).not.toHaveProperty('type');
  });

  it('antigravity: preserva servidores existentes y otras claves', async () => {
    const original = {
      someSetting: true,
      mcpServers: { other: { command: 'node', args: ['other.js'], env: { API_KEY: SECRET } } },
    };
    writeJson(antigravityPath(), original);

    await run({ client: 'antigravity' });

    const after = readJson(antigravityPath());
    expect(after.someSetting).toBe(true);
    expect(after.mcpServers.other).toEqual(original.mcpServers.other);
    expect(after.mcpServers[SERVER_KEY]).not.toHaveProperty('type');
  });

  it('cursor y claude conservan su comportamiento (sin type) y re-registrar sustituye solo la entrada propia', async () => {
    writeJson(cursorPath(), { mcpServers: { [SERVER_KEY]: { command: 'viejo', args: [] }, keep: { command: 'k', args: [] } } });

    await run({ client: 'cursor' });
    await run({ client: 'claude' });

    const cursor = readJson(cursorPath());
    expect(cursor.mcpServers.keep).toEqual({ command: 'k', args: [] });
    expect(cursor.mcpServers[SERVER_KEY]).toEqual({
      command: 'npx',
      args: ['-y', PACKAGE, 'mcp', '--project', projectDir],
    });
    const claude = readJson(claudeDesktopPath());
    expect(claude.mcpServers[SERVER_KEY]).not.toHaveProperty('type');
    expect(existsSync(claudeCodePath())).toBe(false);
    expect(existsSync(antigravityPath())).toBe(false);
  });

  it.each([
    ['sin versión', '@hyouka73/qap-cli'],
    ['con otra versión', '@hyouka73/qap-cli@3.0.0'],
  ])('all: un registro anterior %s se actualiza en su sitio y conserva el resto', async (_case, registered) => {
    const env = { QAP_MCP_WORKSPACE_ROOT: projectDir, TOKEN: SECRET };
    const args = (name: string): string[] => ['-y', name, 'mcp', '--project', projectDir];
    const config = (type: object, name: string): Record<string, any> => ({
      otraClave: { a: 1 },
      mcpServers: {
        antes: { command: 'a', args: [], env: { TOKEN: SECRET } },
        [SERVER_KEY]: { ...type, command: 'npx', args: args(name), env, disabled: true },
        despues: { command: 'd', args: [] },
      },
    });
    const typeOf = (file: string): object => (file === claudeCodePath() ? { type: 'stdio' } : {});
    for (const file of allPaths()) writeJson(file, config(typeOf(file), registered));

    await run({ client: 'all' });

    for (const file of allPaths()) {
      expect(readJson(file)).toEqual(config(typeOf(file), PACKAGE));
      expect(Object.keys(readJson(file).mcpServers)).toEqual(['antes', SERVER_KEY, 'despues']);
    }
    expect(logged()).not.toContain(SECRET);
  });

  it('--dry-run sobre un registro anterior nombra lo que conserva sin mostrar su valor', async () => {
    writeJson(cursorPath(), { mcpServers: { [SERVER_KEY]: { command: 'npx', args: [], env: { TOKEN: SECRET } } } });

    await run({ client: 'cursor', dryRun: true });

    expect(logged()).toContain(PACKAGE);
    expect(logged()).toContain('Se conservan de la entrada actual, sin mostrar su valor: env.');
    expect(logged()).not.toContain(SECRET);
  });

  it.each([undefined, '', 'latest', '3.0', '3.0.0 && otra'])('sin una versión exacta del CLI (%s) falla y no escribe nada', async (cliVersion) => {
    await expect(run({ client: 'all', cliVersion })).rejects.toThrow(/No se conoce la versión del CLI/);
    for (const file of allPaths()) expect(existsSync(file)).toBe(false);
  });

  it('claude (win32): respeta APPDATA inyectado', async () => {
    const appData = join(sandbox, 'appdata');
    await run({ client: 'claude', platform: 'win32', env: { APPDATA: appData } });
    expect(existsSync(join(appData, 'Claude', 'claude_desktop_config.json'))).toBe(true);
  });

  it('all: registra en los cuatro clientes y type "stdio" solo en claude-code', async () => {
    await run({ client: 'all' });

    for (const file of allPaths()) expect(existsSync(file)).toBe(true);
    expect(readJson(claudeCodePath()).mcpServers[SERVER_KEY].type).toBe('stdio');
    for (const file of [antigravityPath(), cursorPath(), claudeDesktopPath()]) {
      expect(readJson(file).mcpServers[SERVER_KEY]).not.toHaveProperty('type');
    }
  });

  it('cliente por defecto es all', async () => {
    await registerMcpProject({ homeDir, env: {}, platform: 'linux', projectDir, cliVersion: VERSION });
    for (const file of allPaths()) expect(existsSync(file)).toBe(true);
  });

  it('--local: usa node + ruta absoluta al entrypoint compilado', async () => {
    const entrypoint = join(sandbox, 'cli', 'dist', 'entrypoint.js');
    mkdirSync(join(entrypoint, '..'), { recursive: true });
    writeFileSync(entrypoint, '// fake', 'utf8');

    await run({ client: 'all', local: true, cliEntrypoint: entrypoint, cliVersion: undefined });

    expect(readJson(claudeCodePath()).mcpServers[SERVER_KEY]).toEqual({
      type: 'stdio',
      command: 'node',
      args: [entrypoint, 'mcp', '--project', projectDir],
    });
    expect(readJson(antigravityPath()).mcpServers[SERVER_KEY]).toEqual({
      command: 'node',
      args: [entrypoint, 'mcp', '--project', projectDir],
    });
  });

  it('--local: falla con error claro si falta dist/entrypoint.js y no escribe nada', async () => {
    const missing = join(sandbox, 'cli', 'dist', 'entrypoint.js');
    writeJson(claudeCodePath(), { keep: 1 });
    const before = readFileSync(claudeCodePath(), 'utf8');

    await expect(run({ client: 'all', local: true, cliEntrypoint: missing })).rejects.toThrow(
      /No se encontró el CLI compilado.*entrypoint\.js.*Compílalo/s,
    );
    expect(readFileSync(claudeCodePath(), 'utf8')).toBe(before);
    for (const file of [antigravityPath(), cursorPath(), claudeDesktopPath()]) expect(existsSync(file)).toBe(false);
  });

  it('--local sin cliEntrypoint falla con error claro', async () => {
    await expect(run({ client: 'cursor', local: true })).rejects.toThrow(/--local requiere/);
    expect(existsSync(cursorPath())).toBe(false);
  });

  it('--dry-run: no escribe, no crea archivos y solo imprime { serverKey: serverConfig } sin filtrar secretos', async () => {
    const original = {
      oauthAccount: { accessToken: SECRET },
      mcpServers: { github: { command: 'npx', args: [], env: { GITHUB_TOKEN: SECRET } } },
    };
    writeJson(claudeCodePath(), original);
    const beforeContent = readFileSync(claudeCodePath(), 'utf8');
    const beforeMtime = statSync(claudeCodePath()).mtimeMs;

    await run({ client: 'all', dryRun: true });

    expect(readFileSync(claudeCodePath(), 'utf8')).toBe(beforeContent);
    expect(statSync(claudeCodePath()).mtimeMs).toBe(beforeMtime);
    for (const file of [antigravityPath(), cursorPath(), claudeDesktopPath()]) expect(existsSync(file)).toBe(false);
    expect(existsSync(join(homeDir, '.gemini'))).toBe(false);

    const output = logged();
    expect(output).not.toContain(SECRET);
    expect(output).not.toContain('github');
    expect(output).not.toContain('oauthAccount');
    expect(output).not.toContain('mcpServers');

    // Cada bloque JSON impreso es exactamente { [serverKey]: serverConfig }.
    const jsonBlocks = logSpy.mock.calls
      .map((call: unknown[]) => String(call[0]))
      .filter((line: string) => line.trimStart().startsWith('{'))
      .map((line: string) => JSON.parse(line));
    expect(jsonBlocks).toHaveLength(4);
    for (const block of jsonBlocks) expect(Object.keys(block)).toEqual([SERVER_KEY]);
    expect(jsonBlocks.filter((block: any) => block[SERVER_KEY].type === 'stdio')).toHaveLength(1);
  });

  it('JSON inválido: falla con error claro y no sobrescribe el archivo', async () => {
    const corrupt = `{ "mcpServers": { "x": ${SECRET} `;
    mkdirSync(homeDir, { recursive: true });
    writeFileSync(claudeCodePath(), corrupt, 'utf8');

    await expect(run({ client: 'claude-code' })).rejects.toThrow(/No se pudo interpretar la configuración de Claude Code/);
    expect(readFileSync(claudeCodePath(), 'utf8')).toBe(corrupt);
  });

  it('all con un archivo inválido: aborta antes de escribir en ningún cliente', async () => {
    writeJson(cursorPath(), { mcpServers: {} });
    const cursorBefore = readFileSync(cursorPath(), 'utf8');
    writeJson(antigravityPath(), { mcpServers: [] }); // forma inválida

    await expect(run({ client: 'all' })).rejects.toThrow(/no tiene la forma esperada/);
    expect(existsSync(claudeCodePath())).toBe(false);
    expect(readFileSync(cursorPath(), 'utf8')).toBe(cursorBefore);
    expect(existsSync(claudeDesktopPath())).toBe(false);
  });

  it('blindaje: sin homeDir inyectado se resolvería os.homedir() (bloqueado en pruebas)', async () => {
    await expect(registerMcpProject({ client: 'cursor', dryRun: true, projectDir, cliVersion: VERSION })).rejects.toThrow(
      /os\.homedir\(\) real prohibido/,
    );
  });

  it('cliente inválido: falla con error claro', async () => {
    await expect(run({ client: 'vscode' as RegisterMcpOptions['client'] })).rejects.toThrow(/Cliente inválido 'vscode'/);
    for (const file of allPaths()) expect(existsSync(file)).toBe(false);
  });
});
