import { execSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import YAML from 'yaml';

import { executionExitCode, handleTest } from '../commands/test.js';

const mcp = vi.hoisted(() => ({ call: vi.fn(), connect: vi.fn() }));
vi.mock('@qap/mcp', () => ({
  callLocalQapTool: mcp.call,
  withLocalQapClient: mcp.connect,
}));

/**
 * Crea un repo Git real y aislado con dos módulos QAP registrados
 * (checkout y auth), cada uno con su repo-map.json, un commit base,
 * y luego modifica solo el archivo de 'checkout' sin commitear.
 */
function setupRepoWithTwoModules(): string {
  const rootDir = mkdtempSync(join(tmpdir(), 'qap-from-diff-test-'));

  execSync('git init -b main', { cwd: rootDir });
  execSync('git config user.email "test@qap.local"', { cwd: rootDir });
  execSync('git config user.name "QAP Test"', { cwd: rootDir });

  mkdirSync(join(rootDir, 'src', 'checkout'), { recursive: true });
  writeFileSync(join(rootDir, 'src', 'checkout', 'cart.ts'), 'export const cart = 1;\n');
  mkdirSync(join(rootDir, 'src', 'auth'), { recursive: true });
  writeFileSync(join(rootDir, 'src', 'auth', 'login.ts'), 'export const login = 1;\n');

  mkdirSync(join(rootDir, '.qa', 'modules', 'checkout', 'tests'), { recursive: true });
  writeFileSync(
    join(rootDir, '.qa', 'modules', 'checkout', 'context.yaml'),
    YAML.stringify({ _version: '2', module: 'checkout' })
  );
  writeFileSync(
    join(rootDir, '.qa', 'modules', 'checkout', 'repo-map.json'),
    JSON.stringify({ _version: '1', module: 'checkout', files: ['src/checkout/cart.ts'] })
  );

  mkdirSync(join(rootDir, '.qa', 'modules', 'auth', 'tests'), { recursive: true });
  writeFileSync(
    join(rootDir, '.qa', 'modules', 'auth', 'context.yaml'),
    YAML.stringify({ _version: '2', module: 'auth' })
  );
  writeFileSync(
    join(rootDir, '.qa', 'modules', 'auth', 'repo-map.json'),
    JSON.stringify({ _version: '1', module: 'auth', files: ['src/auth/login.ts'] })
  );

  execSync('git add .', { cwd: rootDir });
  execSync('git commit -m "base"', { cwd: rootDir });

  // Modifica solo 'checkout' sin commitear: solo ese módulo debe quedar afectado.
  writeFileSync(join(rootDir, 'src', 'checkout', 'cart.ts'), 'export const cart = 2;\n');

  return rootDir;
}

describe('qap test --from-diff (S75-002)', () => {
  let rootDir: string;
  let originalCwd: string;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    rootDir = setupRepoWithTwoModules();
    originalCwd = process.cwd();
    process.chdir(rootDir);
    process.exitCode = undefined;
    mcp.call.mockReset().mockResolvedValue({ payload: { status: 'completed', code: 'structural_observation', structural_result: 'passed', functional_verdict: 'indeterminate' } });
    mcp.connect.mockReset().mockImplementation((run: (client: string) => Promise<void>) => run('local-mcp'));
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    process.exitCode = undefined;
    process.chdir(originalCwd);
    rmSync(rootDir, { recursive: true, force: true });
    logSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it('acota la ejecución solo al módulo afectado por el cambio de Git', async () => {
    await handleTest(undefined, { fromDiff: true });

    expect(mcp.call).toHaveBeenCalledTimes(1);
    expect(mcp.call).toHaveBeenCalledWith('local-mcp', 'qap_test', {
      targetPath: realpathSync(rootDir), module: 'checkout',
    });
    expect(process.exitCode).toBe(16);
  });

  it('informa que no hubo ejecución si ningún módulo fue afectado', async () => {
    // Revertimos el cambio sin commitear: ya no hay nada afectado.
    execSync('git checkout -- .', { cwd: rootDir });

    await handleTest(undefined, { fromDiff: true });

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('empty_selection'));
    expect(process.exitCode).toBe(17);
    expect(mcp.connect).not.toHaveBeenCalled();
  });

  it('con un módulo explícito, solo corre si está entre los afectados (intersección)', async () => {
    // 'auth' no fue modificado, así que pedirlo explícitamente con --from-diff
    // debe dar como resultado "nada que ejecutar", no forzar su ejecución.
    await handleTest('auth', { fromDiff: true });

    const logs: string[] = logSpy.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(logs.map((line) => JSON.parse(line) as unknown)).toEqual([
      { code: 'empty_selection', count: 0, message: 'Nada que ejecutar.' },
    ]);
    expect(mcp.connect).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(17);
  });
  it('propaga un fallo real de Git sin invocar MCP', async () => {
    writeFileSync(join(rootDir, '.git', 'index'), 'synthetic invalid index');
    await expect(handleTest(undefined, { fromDiff: true })).rejects.toThrow('Git no pudo completar diff');
    expect(mcp.connect).not.toHaveBeenCalled();
  });
});
it('AR-52 conserva vetos, errores y selección vacía', () => {
  expect(executionExitCode([10, 14])).toBe(11);
  expect(executionExitCode([10, 12])).toBe(11);
  expect(executionExitCode([18, 10])).toBe(18);
  expect(executionExitCode([12, 14])).toBe(12);
  expect(executionExitCode([0, 16])).toBe(15);
  expect(executionExitCode([0, 0])).toBe(0);
  expect(executionExitCode([])).toBe(17);
});
