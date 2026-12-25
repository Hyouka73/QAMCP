import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createUtcpEngine, sha256Hex, type CliArgTemplate, type UtcpPolicy } from '../src/index.js';

import { cliEvidence, errorOf } from './helpers/contracts.js';

const PRINT_ARGS = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))';
let dir = '';
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'qap-utcp-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(args: CliArgTemplate[], values: Record<string, unknown> = {}, cli: Partial<NonNullable<UtcpPolicy['cli']>> = {}, command = 'node', evidenceExcerpts = false, signal?: AbortSignal) {
  const engine = createUtcpEngine({ policy: { cli: { commands: { node: { executable: process.execPath } }, cwd: dir, ...cli } } });
  const properties = Object.fromEntries(Object.keys(values).map((name) => [name, {}]));
  const [contract] = engine.discover({ type: 'cli', definition: { name: 'c', command, args, inputs: { type: 'object', properties } } }).contracts;
  const record = engine.register(contract);
  return engine.execute({ contractId: record.contractId, expectedSha256: record.sha256, args: values, evidenceExcerpts, ...(signal ? { signal } : {}) });
}

describe('invocación CLI', () => {
  it.each([
    ['; echo x'], ['& calc.exe'], ['| more'], ['$(id)'], ['`id`'], ['> salida.txt'], ['"'], ["'"], ['a "b" c\\'], ['%PATH%'], ['^&'], ['a\nb'], ['*'], [''], ['ñ 😀'],
  ])('el metacarácter %j llega literal como un único argumento', async (value) => {
    const result = await run(['-e', PRINT_ARGS, '--', { param: 'v' }, 'fin'], { v: value });
    expect(result).toMatchObject({ status: 'ok', output: { json: [value, 'fin'] } });
    expect(cliEvidence(result).argv).toEqual(['-e', PRINT_ARGS, '--', value, 'fin']);
  });

  it('expande opciones y flags en elementos propios y captura evidencia', async () => {
    const template: CliArgTemplate[] = ['-e', PRINT_ARGS, '--', { param: 'n', option: '--n' }, { param: 'k', option: '--k', style: 'equals' }, { param: 'si', flag: '--si' }, { param: 'no', flag: '--no' }];
    const result = await run(template, { n: 5, k: '-x', si: true, no: false }, { env: { QAP_X: 'valor-env' } });
    const expected = ['--n', '5', '--k=-x', '--si'];
    expect(result).toMatchObject({ status: 'ok', output: { json: expected } });
    expect(cliEvidence(result)).toMatchObject({
      dispatched: true, command: 'node', executable: process.execPath, cwd: dir, envNames: ['QAP_X'], exitCode: 0, signal: null, timedOut: false,
      killConfirmed: null, stdout: { sha256: sha256Hex(JSON.stringify(expected)) }, stderr: { bytes: 0 },
    });
    expect(JSON.stringify(result)).not.toContain('valor-env');
  });

  it.each([['always', 'output_schema_mismatch'], ['never', 'ok']] as const)('outputValidation %s → %s', async (outputValidation, code) => {
    const engine = createUtcpEngine({ policy: { cli: { commands: { node: { executable: process.execPath } }, cwd: dir } } });
    const [contract] = engine.discover({ type: 'cli', definition: { name: 'c', command: 'node', args: ['-e', 'process.stdout.write("7")'], outputs: { type: 'boolean' } } }).contracts;
    const { contractId, sha256 } = engine.register(contract);
    expect((await engine.execute({ contractId, expectedSha256: sha256, outputValidation })).code).toBe(code);
  });

  it('rechaza valores que empiezan por "-" salvo declaración expresa', async () => {
    expect(await run([{ param: 'v' }], { v: '--eval=1' })).toMatchObject({ status: 'contract_violation', code: 'cli_leading_dash' });
    expect(await run([{ param: 'v', option: '--o' }], { v: '-x' })).toMatchObject({ status: 'contract_violation', code: 'cli_leading_dash' });
    expect(await run(['-e', PRINT_ARGS, '--', { param: 'v', allowLeadingDash: true }], { v: '-1' })).toMatchObject({ status: 'ok', output: { json: ['-1'] } });
  });

  it.each([[{ a: 1 }], [[1]], [null], ['a\0b']])('rechaza el valor no serializable %j', async (v) => {
    expect(await run([{ param: 'v' }], { v })).toMatchObject({ status: 'contract_violation', code: 'argument_not_serializable' });
  });

  it.each([['otro'], ['constructor'], [process.execPath]])('deniega el comando %s fuera de la allowlist', async (command) => {
    const result = await run(['-e', '1'], {}, {}, command);
    expect(result).toMatchObject({ status: 'blocked', code: 'cli_command_not_allowed', evidence: { dispatched: false, executable: null } });
  });

  it('sin política CLI se deniega todo', async () => {
    const engine = createUtcpEngine();
    const record = engine.register(engine.discover({ type: 'cli', definition: { name: 'c', command: 'node' } }).contracts[0]);
    expect(await engine.execute({ contractId: 'c', expectedSha256: record.sha256 })).toMatchObject({ status: 'blocked', code: 'cli_command_not_allowed' });
  });

  it('argsPrefix impide que un contrato cambie el script autorizado', async () => {
    const commands = { node: { executable: process.execPath, argsPrefix: ['-e', PRINT_ARGS] } };
    expect(await run(['-e', PRINT_ARGS], {}, { commands })).toMatchObject({ status: 'ok' });
    expect(await run(['-e', 'process.exit(9)'], {}, { commands })).toMatchObject({ status: 'blocked', code: 'cli_command_not_allowed' });
  });

  it('no hereda el entorno salvo allowlist', async () => {
    process.env.QAP_UTCP_SECRETO = 'no-heredar';
    process.env.QAP_UTCP_VISIBLE = 'heredar';
    try {
      const code = 'process.stdout.write(JSON.stringify([process.env.QAP_UTCP_SECRETO ?? null, process.env.QAP_UTCP_VISIBLE ?? null]))';
      expect(await run(['-e', code], {}, { inheritEnv: ['QAP_UTCP_VISIBLE'] })).toMatchObject({ status: 'ok', output: { json: [null, 'heredar'] } });
    } finally {
      delete process.env.QAP_UTCP_SECRETO;
      delete process.env.QAP_UTCP_VISIBLE;
    }
  });

  it('el timeout mata el proceso y sus descendientes', async () => {
    const marker = path.join(dir, 'descendiente-vivo.txt');
    const grandchild = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'x'), 2500)`;
    // En Windows un hijo normal de node muere con su padre; `detached` obliga a matar el árbol de verdad.
    const parent = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'inherit', detached: process.platform === 'win32' }); process.stdout.write('listo'); setInterval(() => {}, 1000)`;
    const result = await run(['-e', parent], {}, { timeoutMs: 1_000 }, 'node', true);
    expect(result).toMatchObject({ status: 'timeout', code: 'cli_timeout' });
    expect(cliEvidence(result)).toMatchObject({ timedOut: true, killConfirmed: true, stdout: { excerpt: 'listo' } });
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(existsSync(marker)).toBe(false);
  }, 15_000);

  it('con la señal ya abortada no lanza ningún proceso', async () => {
    const marker = path.join(dir, 'no-lanzado.txt');
    const result = await run(['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`], {}, {}, 'node', false, AbortSignal.abort());
    expect(result).toMatchObject({
      status: 'error', code: 'cancelled', output: null, cause: null, evidence: { dispatched: false, timedOut: false, killConfirmed: null, exitCode: null },
    });
    expect(existsSync(marker)).toBe(false);
  });

  it('un comando no autorizado sigue bloqueado aunque la señal esté abortada', async () => {
    expect(await run([], {}, {}, 'otro', false, AbortSignal.abort())).toMatchObject({ status: 'blocked', code: 'cli_command_not_allowed' });
  });

  it('abortar mata el proceso y sus descendientes', async () => {
    const pidFile = path.join(dir, 'pid-descendiente.txt');
    const grandchild = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, process.pid + ';'); setInterval(() => {}, 1000)`;
    const parent = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'inherit', detached: process.platform === 'win32' }); setInterval(() => {}, 1000)`;
    const controller = new AbortController();
    const pending = run(['-e', parent], {}, {}, 'node', false, controller.signal);
    await expect.poll(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').endsWith(';'), { timeout: 20_000 }).toBe(true);
    const pid = Number.parseInt(readFileSync(pidFile, 'utf8'), 10);
    const alive = (): boolean => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    expect(alive()).toBe(true);
    controller.abort();
    expect(await pending).toMatchObject({ status: 'error', code: 'cancelled', output: null, evidence: { dispatched: true, timedOut: false, killConfirmed: true } });
    await expect.poll(alive, { timeout: 10_000 }).toBe(false);
  }, 30_000);

  it('una señal que no se aborta no altera el resultado ni conserva escuchadores', async () => {
    const { signal } = new AbortController();
    const added = vi.spyOn(signal, 'addEventListener');
    const removed = vi.spyOn(signal, 'removeEventListener');
    expect(await run(['-e', '1'], {}, {}, 'node', false, signal)).toMatchObject({ status: 'ok' });
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed.mock.calls).toEqual([['abort', added.mock.calls[0]?.[1]]]);
  });

  it.each([['stdout'], ['stderr']])('corta al superar el tope de %s', async (stream) => {
    const result = await run(['-e', `setInterval(() => process.${stream}.write('x'.repeat(1000)), 1)`], {}, { maxOutputBytes: 5_000 });
    expect(result).toMatchObject({ status: 'error', code: 'cli_output_limit_exceeded', evidence: { killConfirmed: true, timedOut: false, [stream]: { bytes: 5_000 } } });
  });

  it('código de salida distinto de cero y ejecutable ausente son errores tipados', async () => {
    expect(await run(['-e', 'console.error("password=hunter22"); process.exit(3)'], {}, {}, 'node', true)).toMatchObject({
      status: 'error', code: 'cli_nonzero_exit', cause: '3', evidence: { exitCode: 3, stderr: { excerpt: 'password=[REDACTED]\n' } },
    });
    expect(await run([], {}, { commands: { node: { executable: path.join(dir, 'no-existe') } } })).toMatchObject({
      status: 'error', code: 'cli_spawn_failed', cause: 'ENOENT', evidence: { dispatched: false },
    });
  });

  it.each([
    [{ commands: { x: { executable: 'node' } } }], [{ commands: { x: { executable: path.resolve('x.CMD') } } }],
    [{ commands: { x: { executable: path.resolve('x.bat ') } } }], [{ commands: {}, cwd: 'relativo' }], [{ commands: {}, timeoutMs: 0 }],
  ])('rechaza la política insegura %#', (cli) => {
    expect(errorOf(() => createUtcpEngine({ policy: { cli } })).code).toBe('policy_invalid');
  });
});
