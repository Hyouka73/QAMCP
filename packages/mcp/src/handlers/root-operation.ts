import { relative } from 'node:path';

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import { ApplicationServiceError } from '../application/application-service.js';
import { assertSafeHostPath, isPathWithin, UnsafeStoragePathError } from '../application/safe-storage.js';
import { ProjectOperationError } from '../project-reset.js';
import { logTechnicalDiagnostic } from '../technical-diagnostics.js';

import { redactedResult as result, type StateDependencies } from './state-services.js';

/** Raíz autorizada, válida mientras dura la operación, y la concesión que la autorizó. */
export interface ModuleScope {
  readonly root: string;
  readonly authority: { readonly generation: string; readonly grant_id: string };
}

/** Fallo previsto de una operación sobre `.qa/`. `message` se publica: no cita contenido de archivos ni rutas absolutas. */
export class ModuleOperationError extends Error {
  constructor(readonly code: string, message: string, readonly extra: Record<string, unknown> = {}, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ModuleOperationError';
  }
}

const unavailable = (code: string): CallToolResult => result({ status: 'blocked', code }, true);

/** Código del sistema (EPERM, EBUSY…) del error o de su causa, y la ruta afectada si está dentro del proyecto. */
export function systemFailure(error: unknown, root: string): { reason: string; path?: string } {
  if (!(error instanceof Error)) return { reason: 'error interno' };
  const { code, path }: NodeJS.ErrnoException = error;
  if (typeof code !== 'string' || !/^E[A-Z0-9]+$/.test(code)) return systemFailure(error.cause, root);
  return { reason: code, ...(typeof path === 'string' && isPathWithin(root, path) ? { path: relative(root, path).replaceAll('\\', '/') } : {}) };
}

export function operationFailure(error: unknown, root: string, fallbackCode: string): CallToolResult {
  if (error instanceof ProjectOperationError) return result({ status: 'blocked', code: error.code, retryable: true }, true);
  if (error instanceof ApplicationServiceError) return unavailable(error.code);
  const failed = (code: string, mensaje: string, extra: Record<string, unknown> = {}) =>
    result({ status: 'error', code, mensaje, ...extra }, true);
  if (error instanceof ModuleOperationError) return failed(error.code, error.message, error.extra);
  if (error instanceof UnsafeStoragePathError) {
    return failed('project_path_unsafe', 'Una carpeta de .qa es un enlace o una unión; QAP no la sigue.');
  }
  const { reason, path } = systemFailure(error, root);
  // El mensaje de la excepción puede citar datos del proyecto: al registro solo van el tipo y dónde ocurrió.
  logTechnicalDiagnostic({ event: fallbackCode, reason, error: error instanceof Error
    ? { name: error.name, stack: error.stack?.split('\n').filter(line => /^\s+at /.test(line)).join('\n') } : typeof error });
  return failed(fallbackCode, `No se pudo completar la operación (${reason}${path ? ` en ${path}` : ''}).${
    fallbackCode === 'prune_failed' ? ' No se eliminó nada.' : ''}`);
}

/**
 * Ejecuta `run` sobre una carpeta con concesión vigente, bajo el bloqueo del host y también si solo lee. La concesión y el
 * permiso del proyecto se comprueban con el bloqueo tomado, porque pueden revocarse mientras se espera por él. No exige que
 * la carpeta esté registrada como proyecto ni la registra. Nunca lanza.
 */
export async function withAuthorizedRoot(
  dependencies: StateDependencies,
  root: string,
  fallbackCode: 'module_operation_failed' | 'prune_failed',
  run: (scope: ModuleScope) => Record<string, unknown> | Promise<Record<string, unknown>>,
): Promise<CallToolResult> {
  const { applicationService: service, isRegisteredProjectRoot: registered } = dependencies;
  if (!service || !registered) return unavailable('workspace_persistent_authority_required');
  try {
    const safeRoot = assertSafeHostPath(root);
    const reference = service.getRootAuthorizationReference(safeRoot, registered);
    if (!reference) return unavailable('workspace_persistent_authority_required');
    return await service.withProjectOperation(async context => {
      if (!service.validateRootAuthorizationReference(reference, registered, context)) {
        return unavailable('workspace_persistent_authority_required');
      }
      const project = service.findActiveProjectByRoot(safeRoot);
      const access = project && service.authority.check(project.project_id, 'access', { root_path: safeRoot }, undefined, Date.now(), false);
      if (access && !access.allowed) return unavailable(access.code);
      return result(await run({ root: safeRoot, authority: { generation: reference.generation, grant_id: reference.grant_id } }));
    });
  } catch (error) {
    return operationFailure(error, root, fallbackCode);
  }
}
