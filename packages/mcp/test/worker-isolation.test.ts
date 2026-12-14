import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { it, expect } from 'vitest';

it('isolates diagnostics and resolves only the synthetic keychain in workers and Node children', () => {
  const home = process.env.QAP_TEST_WORKER_HOME!;
  expect(realpathSync(homedir())).toBe(realpathSync(home));
  expect(process.env.QAP_MCP_HOST_DATA_DIR).toBe(join(home, '.qap'));
  expect(existsSync(join(home, '.qap'))).toBe(true);
  const backend = createRequire(import.meta.url).resolve('keytar');
  expect(backend).toMatch(/test-profile\.mjs$/);
  const check = `const {homedir}=require('node:os'); console.log(JSON.stringify([homedir(),require.resolve("keytar"),process.env.QAP_MCP_HOST_DATA_DIR]))`;
  const child = execFileSync(process.execPath, ['-e', check], { encoding: 'utf8', windowsHide: true });
  expect(JSON.parse(child)).toEqual([homedir(), backend, join(home, '.qap')]);
});
