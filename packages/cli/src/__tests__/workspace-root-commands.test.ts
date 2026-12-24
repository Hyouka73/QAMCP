import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { input } from '@inquirer/prompts';
import { callLocalQapTool, QapApplicationService, withLocalQapClient } from '@qap/mcp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createProgram } from '../program.js';

import { authorizeProject, makeProject } from './helpers/authorized-project.js';

// Solo se simulan las respuestas del usuario: las herramientas corren en el servidor de @qap/mcp.
vi.mock('@inquirer/prompts', () => ({ input: vi.fn() }));

const DISCOVER = [
  { title: 'discover --amend', args: ['discover', 'checkout', '--amend'] },
  { title: 'discover --phase repo-map', args: ['discover', 'checkout', '--phase', 'repo-map'] },
];

describe('comandos que operan sobre el proyecto actual mediante @qap/mcp', () => {
  let root: string;
  let original: string;
  let log: ReturnType<typeof vi.spyOn>;

  const cli = (args: string[]) => createProgram().parseAsync(args, { from: 'user' });
  const results = (): unknown[] => log.mock.calls.map((entry: unknown[]) => JSON.parse(String(entry[0])) as unknown);
  const cached = (file: string): unknown =>
    JSON.parse(readFileSync(join(root, '.qa', 'cache', 'discover', file), 'utf8')) as unknown;

  /** Proyecto autorizado cuya aplicación ya registró `qap_start` en una sesión anterior. */
  async function prepareProject(): Promise<void> {
    authorizeProject(root);
    const { payload } = await withLocalQapClient(client =>
      callLocalQapTool(client, 'qap_start', { targetPath: root, base_url: 'http://127.0.0.1:4100/' }));
    expect(payload).not.toMatchObject({ status: 'blocked' });
  }

  function publishDossier(): string {
    const home = process.env.QAP_MCP_HOST_DATA_DIR!;
    const service = new QapApplicationService({
      hostRootDir: join(home, 'application'), projectOperationDirectory: join(home, 'workspaces'),
    });
    try {
      const project = service.findActiveProjectByRoot(root)!;
      const environment = service.resumeProject(project.project_id).environment!;
      return service.saveDiscoveryRevision({
        targetUrl: 'http://127.0.0.1:4100/checkout',
        executionId: 'exec-1',
        dossier: {
          schema_version: '1',
          scope: {
            project_id: project.project_id, application_id: 'app', environment_id: environment.env_id,
            environment_name: environment.name, tenant_id: null, profile_id: null, role: null,
            module_key: 'checkout', module_title: 'Pago',
          },
          target_pathname: '/checkout', mode: 'investigate_and_test', acquisition_status: 'complete',
          routes: [], route_counts: { visited: 0, candidate: 0, blocked: 0 },
          views: [], source_refs: [], gaps: [], limitations: [],
        },
      }).revision.revision_id;
    } finally {
      service.close();
    }
  }

  beforeEach(() => {
    original = process.cwd();
    root = makeProject('qap-raiz-');
    process.chdir(root);
    process.exitCode = undefined;
    vi.stubEnv('QAP_MCP_WORKSPACE_ROOT', undefined);
    vi.mocked(input).mockReset();
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    process.exitCode = undefined;
    process.chdir(original);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it.each(['test', 'run'])('%s llega a qap_test con el proyecto actual vinculado', async (command) => {
    await prepareProject();

    await cli([command, 'checkout']);

    expect(results()).toEqual([expect.objectContaining({
      status: 'blocked', code: 'module_not_found', module: 'checkout', exit_code: 14,
    })]);
    expect(process.exitCode).toBe(14);
    expect(process.env.QAP_MCP_WORKSPACE_ROOT).toBeUndefined();
  }, 30_000);

  it.each(['test', 'run'])('%s sin autorización conserva el bloqueo y no escribe en el proyecto', async (command) => {
    await cli([command, 'checkout']);

    expect(results()).toEqual([expect.objectContaining({
      status: 'blocked', code: 'workspace_persistent_authority_required', exit_code: 14,
    })]);
    expect(process.exitCode).toBe(14);
    expect(existsSync(join(root, '.qa'))).toBe(false);
  }, 30_000);

  it('test respeta la raíz del operador y falla si es otra carpeta', async () => {
    const other = makeProject('qap-operador-');
    try {
      authorizeProject(root);
      authorizeProject(other);
      vi.stubEnv('QAP_MCP_WORKSPACE_ROOT', other);

      await cli(['test', 'checkout']);

      expect(results()).toEqual([expect.objectContaining({ status: 'blocked', code: 'workspace_host_root_mismatch', exit_code: 14 })]);
      expect(process.exitCode).toBe(14);
      expect(process.env.QAP_MCP_WORKSPACE_ROOT).toBe(other);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  }, 30_000);

  it('discover --amend corrige el módulo documentado en el servidor', async () => {
    await prepareProject();
    const revision = publishDossier();
    vi.mocked(input).mockResolvedValueOnce('Pago corregido').mockResolvedValueOnce('critico, pago');

    await cli(DISCOVER[0].args);

    expect(cached('checkout.module.json')).toEqual({
      name: 'checkout', path: '/checkout', cases: [], description: 'Pago corregido', tags: ['critico', 'pago'],
      context: { revision_id: revision },
    });
  }, 30_000);

  it('discover --phase repo-map guarda las rutas del módulo documentado en el servidor', async () => {
    await prepareProject();
    publishDossier();
    vi.mocked(input).mockResolvedValueOnce('src\\pago\\Carrito.tsx');

    await cli(DISCOVER[1].args);

    expect(cached('checkout.repo-map.json')).toEqual({ _version: '1', module: 'checkout', files: ['src/pago/Carrito.tsx'] });
  }, 30_000);

  it.each(DISCOVER)('$title sin autorización falla antes de preguntar y no escribe', async ({ args }) => {
    await expect(cli(args)).rejects.toThrow(/^workspace_persistent_authority_required$/);

    expect(input).not.toHaveBeenCalled();
    expect(existsSync(join(root, '.qa'))).toBe(false);
  }, 30_000);
});
