import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { QapApplicationService } from '../application/application-service.js';
import { callLocalQapTool, withLocalQapClient } from '../local-client.js';

import { authorizeRoot } from './fixtures/authorized-host.js';

/** Herramientas de proyecto que usan `test`/`run` y `discover`, con su respuesta una vez vinculadas. */
const PROJECT_TOOLS = [
  { name: 'qap_test', args: { module: 'checkout' }, bound: { status: 'blocked', code: 'module_not_found', module: 'checkout' } },
  { name: 'qap_project', args: { action: 'discovery_dossier', module_key: 'checkout' }, bound: { status: 'success', read_only: true } },
] as const;

describe('withLocalQapClient: raíz de workspace declarada', { timeout: 30_000 }, () => {
  let base: string;
  let a: string;
  let b: string;
  let registry: string;

  const withService = <T>(run: (service: QapApplicationService) => T): T => {
    const service = new QapApplicationService({
      hostRootDir: join(base, 'host', 'application'), projectOperationDirectory: join(base, 'host', 'workspaces'),
    });
    try { return run(service); } finally { service.close(); }
  };
  const authorize = (root: string): void => withService(service => authorizeRoot(service, registry, root));
  /** Raíz autorizada y con la URL de la aplicación registrada, como la deja `qap_start`. */
  const prepare = async (root: string): Promise<void> => {
    authorize(root);
    const { payload } = await withLocalQapClient(client =>
      callLocalQapTool(client, 'qap_start', { targetPath: root, base_url: 'http://127.0.0.1:4100/' }));
    expect(payload).not.toMatchObject({ status: 'blocked' });
  };
  const hasGrant = (root: string): boolean =>
    withService(service => service.getRootAuthorizationReference(root, () => true) != null);
  const call = async (targetPath: string, tool: { name: string; args: Record<string, unknown> }, workspaceRoot?: string) =>
    withLocalQapClient(client => callLocalQapTool(client, tool.name, { targetPath, ...tool.args }),
      ...(workspaceRoot === undefined ? [] : [{ workspaceRoot }]));

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'qap-local-client-')));
    a = join(base, 'A');
    b = join(base, 'B');
    registry = join(base, 'host', 'workspaces', 'authorized-roots.json');
    for (const directory of [a, b, join(base, 'host', 'workspaces')]) mkdirSync(directory, { recursive: true });
    vi.stubEnv('QAP_MCP_HOST_DATA_DIR', join(base, 'host'));
    vi.stubEnv('QAP_MCP_WORKSPACE_ROOT', undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(base, { recursive: true, force: true });
  });

  it.each(PROJECT_TOOLS)('sin la opción, $name sigue sin workspace aunque la raíz esté autorizada', async (tool) => {
    authorize(a);

    const { payload, isError } = await call(a, tool);

    expect(isError).toBe(true);
    expect(payload).toMatchObject({
      status: 'blocked', code: 'workspace_not_bound',
      mensaje: 'No hay un proyecto activo seleccionado en esta sesión; inicia o selecciona uno explícitamente con qap_start o qap_project.',
    });
  });

  it.each(PROJECT_TOOLS)('con la raíz autorizada, $name opera sobre ella', async (tool) => {
    await prepare(a);

    const { payload } = await call(a, tool, a);

    expect(payload).toMatchObject(tool.bound);
  });

  it.each(PROJECT_TOOLS)('sin autorización, $name responde el bloqueo habitual y no concede nada', async (tool) => {
    const { payload, isError } = await call(a, tool, a);

    expect(isError).toBe(true);
    expect(payload).toMatchObject({
      status: 'blocked', category: 'human_authorization', code: 'workspace_persistent_authority_required',
      desbloquear_con: { mecanismo: 'local_host', descripcion: 'Autoriza la raíz seleccionada desde el host.' },
    });
    expect(existsSync(registry)).toBe(false);
    expect(hasGrant(a)).toBe(false);
    expect(existsSync(join(a, '.qa'))).toBe(false);

    // Mismo código que la raíz fijada por el operador: la opción no crea una vía distinta.
    vi.stubEnv('QAP_MCP_WORKSPACE_ROOT', a);
    expect((await call(a, tool)).payload).toEqual(payload);
  });

  it('declarar una raíz autorizada no habilita otra carpeta', async () => {
    authorize(a);
    authorize(b);

    const { payload, isError } = await call(b, PROJECT_TOOLS[0], a);

    expect(isError).toBe(true);
    expect(payload).toMatchObject({
      status: 'blocked', code: 'workspace_outside_configured_root',
      mensaje: 'La ruta indicada está fuera de la única raíz autorizada por el host.',
    });
  });

  it('la raíz del operador prevalece: si contradice la pedida, el servidor rechaza', async () => {
    authorize(a);
    authorize(b);
    vi.stubEnv('QAP_MCP_WORKSPACE_ROOT', b);

    for (const targetPath of [a, b]) {
      const { payload, isError } = await call(targetPath, PROJECT_TOOLS[0], a);
      expect(isError).toBe(true);
      expect(payload).toMatchObject({
        status: 'blocked', code: 'workspace_host_root_mismatch',
        mensaje: 'La raíz configurada no coincide con las raíces anunciadas por el host.',
      });
    }
    expect(process.env.QAP_MCP_WORKSPACE_ROOT).toBe(b);
  });

  it('acepta la raíz del operador cuando coincide con la pedida', async () => {
    await prepare(a);
    vi.stubEnv('QAP_MCP_WORKSPACE_ROOT', a);

    expect((await call(a, PROJECT_TOOLS[0], a)).payload).toMatchObject(PROJECT_TOOLS[0].bound);
  });

  it('una raíz de operador inexistente sigue bloqueando', async () => {
    authorize(a);
    vi.stubEnv('QAP_MCP_WORKSPACE_ROOT', join(base, 'borrada'));

    expect((await call(a, PROJECT_TOOLS[0], a)).payload).toMatchObject({ status: 'blocked', code: 'workspace_root_unavailable' });
  });

  it('rechaza una raíz relativa sin abrir el servidor', async () => {
    const run = vi.fn();
    await expect(withLocalQapClient(run, { workspaceRoot: 'A' })).rejects.toThrow('workspaceRoot debe ser una ruta absoluta.');
    expect(run).not.toHaveBeenCalled();
  });

  it('no toca el entorno del proceso ni mezcla raíces entre clientes simultáneos', async () => {
    authorize(a);
    authorize(b);
    const before = { ...process.env };
    const announced = async (root: string) => withLocalQapClient(async (client) => {
      expect({ ...process.env }).toEqual(before);
      const own = await callLocalQapTool(client, 'qap_project', { action: 'list' });
      expect({ ...process.env }).toEqual(before);
      const foreign = await callLocalQapTool(client, 'qap_test', { targetPath: root === a ? b : a, module: 'checkout' });
      return { status: own.payload.status as unknown, foreign: foreign.payload.code as unknown };
    }, { workspaceRoot: root });

    expect(await Promise.all([announced(a), announced(b)])).toEqual([
      { status: 'success', foreign: 'workspace_outside_configured_root' },
      { status: 'success', foreign: 'workspace_outside_configured_root' },
    ]);
    expect({ ...process.env }).toEqual(before);

    await expect(withLocalQapClient(() => Promise.reject(new Error('fallo')), { workspaceRoot: a })).rejects.toThrow('fallo');
    expect({ ...process.env }).toEqual(before);
    expect((JSON.parse(readFileSync(registry, 'utf8')) as string[]).sort()).toEqual([a, b]);
  });
});
