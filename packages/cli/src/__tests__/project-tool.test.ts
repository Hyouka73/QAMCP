import { realpathSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DataError, ExitCode } from '../errors.js';
import { closeProjectGate, openProjectGate } from '../lib/project-gate.js';
import { callProjectTool } from '../lib/project-tool.js';

const mcp = vi.hoisted(() => ({ call: vi.fn(), connect: vi.fn() }));
vi.mock('@qap/mcp', () => ({ callLocalQapTool: mcp.call, withLocalQapClient: mcp.connect }));

const root = realpathSync(process.cwd());

describe('callProjectTool', () => {
  beforeEach(() => {
    vi.stubEnv('QAP_MCP_WORKSPACE_ROOT', undefined);
    mcp.call.mockReset().mockResolvedValue({ payload: { status: 'success' }, isError: false });
    mcp.connect.mockReset().mockImplementation((run: (client: string) => Promise<unknown>) => run('local-mcp'));
  });

  afterEach(() => {
    closeProjectGate();
    vi.unstubAllEnvs();
  });

  it('declara el directorio actual como raíz del cliente sin tocar el entorno', async () => {
    mcp.connect.mockImplementation((run: (client: string) => Promise<unknown>) => {
      expect(process.env.QAP_MCP_WORKSPACE_ROOT).toBeUndefined();
      return run('local-mcp');
    });

    await expect(callProjectTool('qap_plan', { module: 'checkout' })).resolves.toEqual({ status: 'success' });

    expect(mcp.call.mock.calls).toEqual([['local-mcp', 'qap_plan', { targetPath: root, module: 'checkout' }]]);
    expect(mcp.connect.mock.calls).toEqual([[expect.any(Function), { workspaceRoot: root }]]);
    expect(process.env.QAP_MCP_WORKSPACE_ROOT).toBeUndefined();
  });

  it('deja el entorno intacto si la conexión falla', async () => {
    mcp.connect.mockRejectedValue(new Error('sin conexión'));

    await expect(callProjectTool('qap_status')).rejects.toThrow('sin conexión');
    expect(process.env.QAP_MCP_WORKSPACE_ROOT).toBeUndefined();
  });

  it('respeta la raíz que ya configuró el operador', async () => {
    vi.stubEnv('QAP_MCP_WORKSPACE_ROOT', '/raiz/del/operador');
    mcp.connect.mockImplementation((run: (client: string) => Promise<unknown>) => {
      expect(process.env.QAP_MCP_WORKSPACE_ROOT).toBe('/raiz/del/operador');
      return run('local-mcp');
    });

    await callProjectTool('qap_status');

    expect(mcp.connect.mock.calls).toEqual([[expect.any(Function), { workspaceRoot: root }]]);
    expect(process.env.QAP_MCP_WORKSPACE_ROOT).toBe('/raiz/del/operador');
  });

  it('explica a la persona que un texto con una contraseña no se ha guardado', async () => {
    mcp.call.mockResolvedValue({ isError: true, payload: { status: 'blocked', code: 'sensitive_text_rejected', mensaje: 'Sigue con lo demás.' } });

    const error: unknown = await callProjectTool('qap_plan', { module: 'checkout' }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(DataError);
    expect(String(error)).toContain('sensitive_text_rejected: el texto parece contener una contraseña, un código o un acceso, y QAP no ha guardado nada; quítalo y repite el comando');
    expect(String(error)).not.toContain('Sigue con lo demás');
  });

  it('convierte un bloqueo sin isError en UNAVAILABLE e indica cómo desbloquearlo', async () => {
    mcp.call.mockResolvedValue({ isError: false, payload: {
      status: 'blocked', code: 'workspace_persistent_authority_required',
      desbloquear_con: { descripcion: 'Autoriza la raíz.', comando: 'node autorizar.mjs <workspace-absoluto>' },
    } });

    await expect(callProjectTool('qap_status')).rejects.toMatchObject({
      exitCode: ExitCode.UNAVAILABLE,
      message: `workspace_persistent_authority_required\nAutoriza la raíz.\nComando: node autorizar.mjs "${root}"`,
    });
  });

  it('convierte un error de datos en DataError y conserva el código', async () => {
    mcp.call.mockResolvedValue({ isError: true, payload: { status: 'error', code: 'cyclic_dependency', message: 'Hay un ciclo.' } });

    const failure = callProjectTool('qap_plan');
    await expect(failure).rejects.toBeInstanceOf(DataError);
    await expect(failure).rejects.toThrow('cyclic_dependency: Hay un ciclo.');
  });

  it('cede el bloqueo del proyecto durante la llamada y lo recupera después', async () => {
    const events: string[] = [];
    openProjectGate(() => {
      events.push('tomar');
      return () => { events.push('ceder'); };
    });
    mcp.call.mockImplementation(() => {
      events.push('mcp');
      return Promise.resolve({ payload: { status: 'success' }, isError: false });
    });

    await callProjectTool('qap_status');
    expect(events).toEqual(['tomar', 'ceder', 'mcp', 'tomar']);

    closeProjectGate();
    closeProjectGate();
    expect(events).toEqual(['tomar', 'ceder', 'mcp', 'tomar', 'ceder']);
  });

  it('no retiene el bloqueo si la llamada falla', async () => {
    const events: string[] = [];
    openProjectGate(() => {
      events.push('tomar');
      return () => { events.push('ceder'); };
    });
    mcp.call.mockRejectedValue(new Error('caída'));

    await expect(callProjectTool('qap_status')).rejects.toThrow('caída');
    closeProjectGate();
    expect(events).toEqual(['tomar', 'ceder']);
  });
});
