import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { QapApplicationService, callLocalQapTool, withLocalQapClient } from '@qap/mcp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createProgram } from '../program.js';

import { authorizeProject, makeProject } from './helpers/authorized-project.js';

type Snapshot = Map<string, string>;

/** Rutas con su huella; en el host, los identificadores generados se sustituyen por un nombre fijo. */
function snapshot(directory: string): Snapshot {
  const entries: Snapshot = new Map();
  if (!existsSync(directory)) return entries;
  for (const name of readdirSync(directory, { recursive: true }) as string[]) {
    const path = join(directory, name);
    entries.set(name.replaceAll('\\', '/'),
      statSync(path).isDirectory() ? 'carpeta' : createHash('sha256').update(readFileSync(path)).digest('hex'));
  }
  return entries;
}
const generic = (path: string): string => path
  .replace(/^workspaces\/[0-9a-f]{64}/, 'workspaces/<raiz>')
  .replace(/^application\/projects\/proj-[0-9a-f-]+/, 'application/projects/<proyecto>')
  .replace(/^diagnostics\/\d+-[0-9a-f-]+/, 'diagnostics/<proceso>');
function changes(before: Snapshot, after: Snapshot): { created: string[]; modified: string[]; removed: string[] } {
  const list = (paths: string[]): string[] => paths.map(generic).sort();
  return {
    created: list([...after.keys()].filter((path) => !before.has(path))),
    modified: list([...after.keys()].filter((path) => before.has(path) && before.get(path) !== after.get(path))),
    removed: list([...before.keys()].filter((path) => !after.has(path))),
  };
}

const NOTHING = { created: [], modified: [], removed: [] };
const RUNTIME = ['.qa/runtime', '.qa/runtime/qap-version-diagnostics.jsonl'];
const PROJECT_HOST = [
  'application/projects/<proyecto>', 'application/projects/<proyecto>/artifacts', 'application/projects/<proyecto>/sessions',
  'workspaces/<raiz>', 'workspaces/<raiz>/knowledge.sqlite',
];

/** Fija el contrato de escrituras de `qap status` descrito en docs/mcp-unification.md. */
describe('escrituras de qap status', () => {
  const original = process.cwd();
  let root: string;
  let host: string;
  let log: ReturnType<typeof vi.spyOn>;

  const write = (name: string, content: string): void => {
    mkdirSync(join(root, '.qa', 'project'), { recursive: true });
    writeFileSync(join(root, '.qa', 'project', name), content);
  };
  const writeContext = (): void => write('context.yaml',
    "_version: '1'\nproject_name: Tienda\ndescription: d\ntech_stack: []\nbase_url: http://localhost:3000\n");
  const writeEnvironments = (): void => write('environments.yaml',
    "_version: '1'\ndefault: staging\nenvironments:\n  staging:\n    url: http://localhost:4000\n");
  const writeConfig = (): void => write('qa.config.json', JSON.stringify({ name: 'Historico', defaultEnv: 'qa' }));
  const run = (...args: string[]) => createProgram().parseAsync(args, { from: 'user' });
  const output = (): string => log.mock.calls.map((entry: unknown[]) => entry.join(' ')).join('\n');

  /** Ejecuta `qap status` y devuelve lo que cambió en el workspace y en el host. */
  const observe = async () => {
    const before = [snapshot(root), snapshot(host)] as const;
    log.mockClear();
    const error: unknown = await run('status').then(() => undefined, (reason: unknown) => reason);
    return { error, workspace: changes(before[0], snapshot(root)), host: changes(before[1], snapshot(host)) };
  };
  const project = () => {
    const service = new QapApplicationService({
      hostRootDir: join(host, 'application'), projectOperationDirectory: join(host, 'workspaces'),
    });
    try {
      const found = service.findActiveProjectByRoot(root);
      return found && { name: found.name,
        access: service.authority.check(found.project_id, 'access', { root_path: root }, undefined, Date.now(), false).allowed };
    } finally { service.close(); }
  };

  beforeEach(() => {
    host = process.env.QAP_MCP_HOST_DATA_DIR ?? '';
    expect(host.startsWith(process.env.QAP_TEST_WORKER_HOME ?? '-')).toBe(true);
    root = makeProject('qap-status-writes-');
    process.chdir(root);
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    process.chdir(original);
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it('carpeta sin inicializar: no escribe nada, aunque esté autorizada', async () => {
    authorizeProject(root);
    expect(await observe()).toEqual({ error: undefined, workspace: NOTHING, host: NOTHING });
    expect(project()).toBeNull();
  });

  it.each([false, true])('qa.config.json sin context.yaml: no escribe y muestra su nombre (environments.yaml: %s)', async (withYaml) => {
    writeConfig();
    if (withYaml) writeEnvironments();
    authorizeProject(root);

    expect(await observe()).toEqual({ error: undefined, workspace: NOTHING, host: NOTHING });
    expect(output()).toContain('Proyecto: Historico');
    expect(output()).toContain('Entorno por defecto: qa');
    expect(project()).toBeNull();
  });

  it('raíz autorizada sin proyecto registrado, recién creada con qap init: completa .qa/ y registra el proyecto', async () => {
    writeFileSync(join(root, 'init.json'), JSON.stringify({ _version: '1', projectName: 'Tienda', environments: ['local'] }));
    await run('init', '--config', 'init.json');
    authorizeProject(root);
    expect(project()).toBeNull();

    const first = await observe();
    expect(first.error).toBeUndefined();
    expect(first.workspace).toEqual({ created: ['.qa/plans', ...RUNTIME], modified: [], removed: [] });
    expect(first.host.created.filter((path) => !path.startsWith('diagnostics'))
      .filter((path) => path !== 'application/projects')).toEqual(PROJECT_HOST);
    expect(first.host.modified).toContain('application/app-service.sqlite');
    expect(first.host.removed).toEqual([]);
    // El proyecto del host toma el nombre de la carpeta, no el de context.yaml.
    expect(project()).toEqual({ name: root.split(/[\\/]/).at(-1), access: true });
    expect(output()).toContain('Proyecto: Tienda');

    const second = await observe();
    expect(second.workspace).toEqual(NOTHING);
    expect(second.host).toEqual({ created: [], modified: ['diagnostics/<proceso>/authorization.jsonl'], removed: [] });
  }, 30_000);

  it('repone solo lo que falta de un proyecto registrado y no toca el resto', async () => {
    writeEnvironments();
    authorizeProject(root);
    // Sin context.yaml ni lifecycle.json crea ambos: es el único caso en que aparece lifecycle.json.
    expect((await observe()).workspace.created).toEqual(['.qa/.gitignore', '.qa/cache', '.qa/executions', '.qa/modules',
      '.qa/plans', '.qa/project/context.yaml', '.qa/project/lifecycle.json', ...RUNTIME]);
    expect(output()).toContain(`Proyecto: ${root.split(/[\\/]/).at(-1)}`);

    const cases: Array<[missing: string, created: string[]]> = [
      ['.qa/project/context.yaml', ['.qa/project/context.yaml']],
      ['.qa/project/environments.yaml', ['.qa/project/environments.yaml']],
      // Con context.yaml presente se considera un proyecto anterior y lifecycle.json no se repone.
      ['.qa/project/lifecycle.json', []],
      ['.qa/.gitignore', ['.qa/.gitignore']],
      ['.qa/modules', ['.qa/modules']],
      ['.qa/cache', ['.qa/cache']],
      ['.qa/executions', ['.qa/executions']],
      ['.qa/plans', ['.qa/plans']],
      ['.qa/runtime', RUNTIME],
    ];
    for (const [missing, created] of cases) {
      rmSync(join(root, ...missing.split('/')), { recursive: true });
      const { error, workspace, host: hostChanges } = await observe();
      expect(error, missing).toBeUndefined();
      expect(workspace, missing).toEqual({ created, modified: [], removed: [] });
      expect(hostChanges.created, missing).toEqual([]);
      expect(hostChanges.modified, missing).toEqual(['diagnostics/<proceso>/authorization.jsonl']);
    }
  }, 60_000);

  it('con la ubicación de la aplicación registrada añade cada consulta al registro de eventos', async () => {
    authorizeProject(root);
    const start = await withLocalQapClient((client) =>
      callLocalQapTool(client, 'qap_start', { targetPath: root, base_url: 'http://localhost:3000' }), { workspaceRoot: root });
    expect(start.isError).toBe(false);
    await observe();

    const { workspace, host: hostChanges } = await observe();
    expect(workspace).toEqual({ created: [], removed: [],
      modified: ['.qa/logs/QAP_PRUEBA_USUARIO.md', '.qa/logs/qap-events.jsonl'] });
    expect(hostChanges.created).toEqual([]);
  }, 60_000);

  it('raíz sin autorizar: no escribe en el workspace y registra el bloqueo en el host', async () => {
    writeContext();
    const { error, workspace, host: hostChanges } = await observe();

    expect(String(error)).toContain('workspace_persistent_authority_required');
    expect(workspace).toEqual(NOTHING);
    expect([...hostChanges.created, ...hostChanges.modified])
      .toEqual(expect.arrayContaining(['workspaces/logs/QAP_PRUEBA_USUARIO.md', 'workspaces/logs/qap-events.jsonl']));
    expect(hostChanges.created.some((path) => path.includes('<raiz>') || path.includes('<proyecto>'))).toBe(false);
  }, 30_000);
});
