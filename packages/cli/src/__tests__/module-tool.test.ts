import { realpathSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CliError, DataError, ExitCode } from '../errors.js';
import { callModuleTool, MODULE_ERROR_CODES } from '../lib/module-tool.js';

const mcp = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('@qap/mcp', () => ({
  callLocalQapTool: mcp.call,
  withLocalQapClient: (run: (client: string) => Promise<unknown>) => run('local-mcp'),
}));

const root = realpathSync(process.cwd());
const answer = (payload: Record<string, unknown>, isError = true) => mcp.call.mockResolvedValue({ payload, isError });
const failure = (): Promise<unknown> =>
  callModuleTool('qap_project', { action: 'module_context', module_key: 'checkout' }).catch((error: unknown) => error);

describe('callModuleTool', () => {
  beforeEach(() => { mcp.call.mockReset(); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('envía los argumentos con la carpeta actual y devuelve la respuesta', async () => {
    answer({ status: 'success', module: 'checkout' }, false);

    await expect(callModuleTool('qap_prune', { dryRun: true })).resolves.toEqual({ status: 'success', module: 'checkout' });
    expect(mcp.call.mock.calls).toEqual([['local-mcp', 'qap_prune', { targetPath: root, dryRun: true }]]);
  });

  /** Escrita a mano: es el contrato, no una copia de la tabla del código. */
  it.each([
    ['module_context_not_found', 1], ['module_file_invalid', 1], ['module_file_too_large', 65], ['module_not_found', 65],
    ['module_not_discovered', 65], ['module_operation_failed', 1], ['confirmation_stale', 69], ['update_incomplete', 1],
    ['backups_not_found', 65], ['backup_not_found', 65], ['backup_integrity_failed', 65], ['module_locked', 1],
    ['rollback_incomplete', 1], ['prune_audit_busy', 1], ['prune_database_unreadable', 1], ['prune_runtime_invalid', 1],
    ['prune_history_invalid', 1], ['prune_incomplete', 1], ['prune_failed', 1], ['project_path_unsafe', 69],
  ])('%s termina con código %i y solo el texto del servidor', async (code, exitCode) => {
    answer({ status: 'error', code, mensaje: 'Texto del servidor.\nSegunda línea.' });

    const error = await failure();

    expect(error).toBeInstanceOf(exitCode === 65 ? DataError : CliError);
    expect(error).toMatchObject({ message: 'Texto del servidor.\nSegunda línea.', exitCode });
  });

  it('la lista de códigos está cerrada', () => { expect(Object.keys(MODULE_ERROR_CODES)).toHaveLength(20); });

  it('sin texto del servidor muestra el significado del código', async () => {
    answer({ status: 'error', code: 'module_locked' });
    await expect(failure()).resolves.toMatchObject({ message: 'otro proceso está usando el módulo', exitCode: ExitCode.GENERAL_ERROR });
  });

  it('quita los caracteres de control del texto, salvo los saltos de línea', async () => {
    answer({ status: 'error', code: 'module_not_found', mensaje: 'El \u001b[31mmódulo\u0007\nno existe' });
    await expect(failure()).resolves.toMatchObject({ message: 'El [31mmódulo\nno existe' });
  });

  it.each([
    [{ status: 'blocked', code: 'project_storage_busy', retryable: true }, 'project_storage_busy: otro proceso de QAP está usando el almacenamiento'],
    [{ status: 'error', code: 'invalid_arguments', message: 'Argumentos inválidos.' }, 'invalid_arguments: Argumentos inválidos.'],
    [{ status: 'blocked', code: 'workspace_persistent_authority_required', desbloquear_con: { descripcion: 'Autoriza.', comando: 'node a.mjs <workspace-absoluto>' } },
      `workspace_persistent_authority_required\nAutoriza.\nComando: node a.mjs "${root}"`],
    [{ status: 'error', code: 'inventado' }, 'mcp_tool_failed: qap_project terminó con un fallo no previsto (inventado).\n' +
      'El detalle está en los registros de QAP, en el directorio del host.'],
    [{ status: 'error' }, 'mcp_tool_failed: qap_project terminó con un fallo no previsto (sin código).\n' +
      'El detalle está en los registros de QAP, en el directorio del host.'],
    // Un nombre heredado de Object no es un código de la lista.
    [{ status: 'error', code: 'constructor' }, 'mcp_tool_failed: qap_project terminó con un fallo no previsto (constructor).\n' +
      'El detalle está en los registros de QAP, en el directorio del host.'],
  ])('un fallo del host lleva el código delante y termina en 69: %j', async (payload, message) => {
    answer(payload, payload.status === 'error');
    await expect(failure()).resolves.toMatchObject({ message, exitCode: ExitCode.UNAVAILABLE });
  });

  it('entrega la respuesta fallida antes de lanzar, y no la llama si todo va bien', async () => {
    const payload = { status: 'error', code: 'update_incomplete', mensaje: 'A medias.', backup_path: 'x' };
    const onFailure = vi.fn();
    answer(payload);
    await expect(callModuleTool('qap_project', {}, onFailure)).rejects.toThrow('A medias.');
    expect(onFailure.mock.calls).toEqual([[payload]]);

    answer({ status: 'success' }, false);
    await callModuleTool('qap_project', {}, onFailure);
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('repite una sola vez ante capability_access_revoked', async () => {
    answer({ status: 'blocked', code: 'capability_access_revoked' });
    await expect(failure()).resolves.toMatchObject({ exitCode: ExitCode.UNAVAILABLE });
    expect(mcp.call).toHaveBeenCalledTimes(2);
  });
});
