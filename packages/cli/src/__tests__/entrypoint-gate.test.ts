import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { acquireProjectOperation, resetHostDirectory } from '@qap/mcp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { authorizeProject, makeProject } from './helpers/authorized-project.js';

const entrypoint = fileURLToPath(new URL('../entrypoint.ts', import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

/** Proceso real: solo entrypoint.ts toma el bloqueo que el servidor MCP también necesita. */
describe('entrypoint: bloqueo de proyecto y herramientas MCP', () => {
  let root: string;
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--import', tsx, entrypoint, ...args], { cwd: root, encoding: 'utf8', timeout: 60_000 });

  beforeEach(() => {
    root = makeProject('qap-entrypoint-');
    mkdirSync(join(root, '.qa', 'project'), { recursive: true });
    mkdirSync(join(root, '.qa', 'modules', 'checkout'), { recursive: true });
    writeFileSync(join(root, '.qa', 'project', 'context.yaml'),
      "_version: '1'\nproject_name: Tienda\ndescription: d\ntech_stack: []\nbase_url: http://localhost:3000\n");
    writeFileSync(join(root, '.qa', 'modules', 'checkout', 'context.yaml'), 'objective: pagar\nroutes:\n  - /checkout\n');
    authorizeProject(root);
  });

  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it('plan y status terminan sin chocar con el bloqueo del servidor', () => {
    const plan = run('plan', 'checkout');
    expect(plan.stderr).not.toContain('qap: error');
    expect(plan.status).toBe(0);
    expect(plan.stdout).toContain("[Plan] Módulo 'checkout' planificado con 1 caso(s).");
    expect(existsSync(join(root, '.qa', 'modules', 'checkout', 'tests', 'plan.json'))).toBe(true);

    const status = run('status');
    expect(status.stderr).not.toContain('qap: error');
    expect(status.status).toBe(0);
    expect(status.stdout).toContain('Proyecto: Tienda');
  }, 120_000);

  it('si otro proceso opera el proyecto, plan falla antes de escribir casos', () => {
    const release = acquireProjectOperation(resetHostDirectory());
    try {
      const plan = run('plan', 'checkout');
      expect(plan.status).toBe(1);
      expect(plan.stderr).toContain('project_storage_busy');
      expect(existsSync(join(root, '.qa', 'modules', 'checkout', 'tests'))).toBe(false);
    } finally {
      release();
    }
  }, 120_000);
});
