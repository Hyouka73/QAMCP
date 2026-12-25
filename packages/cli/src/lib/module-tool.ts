import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { CliError, DataError, ExitCode } from '../errors.js';

import { requestProjectTool, toolError, toolMessage, type ToolPayload } from './project-tool.js';

/**
 * Lista cerrada de los fallos propios de `context`, `search`, `update`, `rollback` y `prune`, cada uno con su código de salida
 * y lo que significa. Es distinta de `ERROR_CODES` porque estos comandos muestran solo el texto, sin el código delante.
 * `docs/mcp-unification.md` la reproduce y una prueba comprueba que coinciden.
 */
export const MODULE_ERROR_CODES: Readonly<Record<string, readonly [exitCode: ExitCode, meaning: string]>> = {
  module_context_not_found: [ExitCode.GENERAL_ERROR, 'el módulo no tiene contexto'],
  module_file_invalid: [ExitCode.GENERAL_ERROR, 'un archivo del módulo no se puede interpretar'],
  module_file_too_large: [ExitCode.DATA_ERROR, 'un archivo del módulo supera los límites de lectura'],
  module_not_found: [ExitCode.DATA_ERROR, 'el módulo no existe'],
  module_not_discovered: [ExitCode.DATA_ERROR, 'no hay datos descubiertos del módulo'],
  module_operation_failed: [ExitCode.GENERAL_ERROR, 'no se pudo completar la operación'],
  confirmation_stale: [ExitCode.UNAVAILABLE, 'los archivos cambiaron después de la vista previa'],
  update_incomplete: [ExitCode.GENERAL_ERROR, 'la actualización quedó incompleta'],
  backups_not_found: [ExitCode.DATA_ERROR, 'no hay respaldos'],
  backup_not_found: [ExitCode.DATA_ERROR, 'el respaldo no existe'],
  backup_integrity_failed: [ExitCode.DATA_ERROR, 'el respaldo está dañado'],
  module_locked: [ExitCode.GENERAL_ERROR, 'otro proceso está usando el módulo'],
  rollback_incomplete: [ExitCode.GENERAL_ERROR, 'la restauración quedó incompleta'],
  prune_audit_busy: [ExitCode.GENERAL_ERROR, 'la base de datos cambió durante la auditoría'],
  prune_database_unreadable: [ExitCode.GENERAL_ERROR, 'la base de datos no se puede leer'],
  prune_runtime_invalid: [ExitCode.GENERAL_ERROR, 'una corrida tiene un identificador no válido'],
  prune_history_invalid: [ExitCode.GENERAL_ERROR, 'un historial no se puede interpretar'],
  prune_incomplete: [ExitCode.GENERAL_ERROR, 'la poda quedó incompleta'],
  prune_failed: [ExitCode.GENERAL_ERROR, 'no se pudo preparar la poda'],
  project_path_unsafe: [ExitCode.UNAVAILABLE, 'una carpeta de .qa es un enlace'],
};

/** Sin `.qa` no hay nada que consultar: responder aquí evita pedir que se autorice una carpeta equivocada. */
export const hasQaDirectory = (): boolean => existsSync(join(process.cwd(), '.qa'));

/**
 * Invoca una herramienta de `@qap/mcp` para uno de esos comandos; todo resultado no exitoso lanza. `onFailure` recibe antes la
 * respuesta, por si trae algo que mostrar además del error.
 */
export async function callModuleTool(
  name: 'qap_project' | 'qap_prune', args: ToolPayload, onFailure?: (payload: ToolPayload) => void,
): Promise<ToolPayload> {
  const { payload, failed, root } = await requestProjectTool(name, args);
  if (!failed) return payload;
  onFailure?.(payload);
  const { code } = payload;
  if (typeof code !== 'string' || !Object.hasOwn(MODULE_ERROR_CODES, code)) throw toolError(payload, root, name);
  const [exitCode, meaning] = MODULE_ERROR_CODES[code];
  const message = toolMessage(payload) ?? meaning;
  throw exitCode === ExitCode.DATA_ERROR ? new DataError(message) : new CliError(message, { exitCode });
}
