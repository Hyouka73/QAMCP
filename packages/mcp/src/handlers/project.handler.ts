import { ProjectOperationError } from '../project-reset.js';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  QAP_CAPABILITIES,
  type CampaignMode,
  type QapCapability,
} from '@qap/shared';

import {
  existingDiscoveryArtifact,
  existingDiscoveryDocument,
  renderDiscoveryIndexMarkdown,
  renderModuleDossierMarkdown,
  type DiscoveryRevisionRecord,
} from '../application/discovery-dossier.js';
import { assertSafeHostPath, isPathWithin, normalizePathKey } from '../application/safe-storage.js';
import { ApplicationServiceError, type ImportReadReference, type QapApplicationService } from '../application/application-service.js';
import type { IMcpToolHandler, McpInvocationContext } from '../dispatcher.js';

import { MODULE_ACTIONS, runModuleAction } from './module-operations.js';
import { withAuthorizedRoot } from './root-operation.js';
import { definition, isObject, result, type StateDependencies } from './state-services.js';

const PROJECT_ACTIONS = [
  'create',
  'list',
  'select',
  'resume',
  'delete_preview',
  'delete_confirm',
  'recover',
  'import_qa',
  'verify_import',
  'permissions',
  'revoke_permission',
  'candidates',
  'review_candidate',
  'promote_candidates',
  'discrepancies',
  'resolve_discrepancy',
  'continuity',
  'discovery_dossier',
  'discovery_dossier_regenerate',
  'module_context',
  'search_selectors',
  'module_update_preview',
  'module_update_apply',
  'module_backups',
  'module_rollback',
] as const;

type ProjectAction = (typeof PROJECT_ACTIONS)[number];

const ALLOWED_KEYS = new Set([
  'action',
  'targetPath',
  'project_id',
  'name',
  'canonical_root',
  'objective',
  'base_url',
  'env_name',
  'tenant_mode',
  'default_tenant',
  'mode',
  'allow_recreate_deleted',
  'include_deleted',
  'confirmation_token',
  'decision',
  'purge_workspace_qa',
  'source_root',
  'import_id',
  'grant_id',
  'capabilities',
  'reason',
  'candidate_id',
  'candidate_decision',
  'selected_candidates',
  'discrepancy_id',
  'discrepancy_choice',
  'module_key',
  'revision_id',
  'section', 'cursor', 'limit', 'expected_revision', 'proposal',
  'query', 'include_protected', 'backup_id',
]);

/** Claves admitidas por cada acción sobre módulos, además de `action` y `targetPath`: cualquier otra se rechaza. */
const MODULE_ARGUMENTS: Readonly<Record<string, { readonly required: readonly string[]; readonly optional: readonly string[] }>> = {
  module_context: { required: ['module_key'], optional: [] },
  search_selectors: { required: ['query'], optional: ['module_key'] },
  module_update_preview: { required: ['module_key'], optional: ['include_protected'] },
  module_update_apply: { required: ['module_key', 'confirmation_token'], optional: ['include_protected'] },
  module_backups: { required: [], optional: ['module_key', 'backup_id'] },
  module_rollback: { required: ['module_key', 'backup_id', 'confirmation_token'], optional: [] },
};
const isName = (value: unknown): boolean => typeof value === 'string' && value.length > 0;
/** La forma del nombre no se juzga aquí: uno que no puede existir recibe la misma respuesta que uno que no existe. */
const MODULE_FIELDS: Readonly<Record<string, (value: unknown) => boolean>> = {
  module_key: isName,
  backup_id: isName,
  query: value => typeof value === 'string' && value.length <= 4096,
  include_protected: value => typeof value === 'boolean',
  confirmation_token: value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value),
};

function validModuleArguments(args: Record<string, unknown>): boolean {
  const { required, optional } = MODULE_ARGUMENTS[String(args.action)];
  return isNonEmptyString(args.targetPath, 1024) && required.every(key => key in args) &&
    Object.keys(args).every(key => key === 'action' || key === 'targetPath' || ([...required, ...optional].includes(key) && MODULE_FIELDS[key](args[key]))) &&
    (args.action !== 'module_backups' || 'module_key' in args || 'backup_id' in args);
}

const VALID_MODES = new Set<CampaignMode>([
  'investigate',
  'investigate_and_test',
  'investigate_bug',
  'continue',
]);

function isOptionalString(value: unknown, maxLen = 1024): value is string | undefined {
  return value === undefined || (typeof value === 'string' && value.length <= maxLen);
}

function isNonEmptyString(value: unknown, maxLen = 512): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen;
}

function blocked(code: string, message: string, unlock: string, extra: Record<string, unknown> = {}): CallToolResult {
  return result(
    {
      status: 'blocked',
      category: 'human_authorization',
      code,
      mensaje: message,
      desbloquear_con: {
        mecanismo: 'qap_project',
        tool: 'qap_project',
        descripcion: unlock,
      },
      ...extra,
    },
    true,
  );
}

/**
 * MCP adapter handler for durable project identity, lifecycle, permissions,
 * versioned .qa import, safe explicit deletion, and recovery.
 */
export class ProjectHandler implements IMcpToolHandler {
  readonly definition = definition('qap_project');

  constructor(private readonly dependencies: StateDependencies) {}

  validateArguments(args: unknown): boolean {
    if (!isObject(args)) return false;
    for (const key of Object.keys(args)) {
      if (!ALLOWED_KEYS.has(key)) return false;
    }
    const action = args.action;
    if (action !== 'continuity' && ['section', 'cursor', 'limit', 'expected_revision', 'proposal'].some(k => k in args)) return false;
    if (typeof action !== 'string' || !(PROJECT_ACTIONS as readonly string[]).includes(action)) {
      return false;
    }
    if (MODULE_ACTIONS.has(action)) return validModuleArguments(args);
    if (['query', 'include_protected', 'backup_id'].some(k => k in args)) return false;

    if (
      !isOptionalString(args.targetPath, 1024) ||
      !isOptionalString(args.project_id, 128) ||
      !isOptionalString(args.name, 200) ||
      !isOptionalString(args.canonical_root, 1024) ||
      !isOptionalString(args.objective, 2000) ||
      !isOptionalString(args.base_url, 1024) ||
      !isOptionalString(args.env_name, 100) ||
      !isOptionalString(args.default_tenant, 128) ||
      !isOptionalString(args.confirmation_token, 256) ||
      !isOptionalString(args.decision, 64) ||
      !isOptionalString(args.source_root, 1024) ||
      !isOptionalString(args.import_id, 128) ||
      !isOptionalString(args.grant_id, 128) ||
      !isOptionalString(args.reason, 500)
    ) {
      return false;
    }

    if (args.tenant_mode !== undefined && args.tenant_mode !== 'single' && args.tenant_mode !== 'multi_tenant') {
      return false;
    }
    if (args.mode !== undefined && (typeof args.mode !== 'string' || !VALID_MODES.has(args.mode as CampaignMode))) {
      return false;
    }
    for (const flag of ['allow_recreate_deleted', 'include_deleted', 'purge_workspace_qa'] as const) {
      if (args[flag] !== undefined && typeof args[flag] !== 'boolean') return false;
    }
    if (args.capabilities !== undefined) {
      if (!Array.isArray(args.capabilities) || args.capabilities.length > 10) return false;
      if (args.capabilities.some((c) => typeof c !== 'string' || !(QAP_CAPABILITIES as readonly string[]).includes(c))) {
        return false;
      }
    }
    if (
      !isOptionalString(args.candidate_id, 128) ||
      !isOptionalString(args.discrepancy_id, 128)
    ) {
      return false;
    }
    if (args.candidate_decision !== undefined && args.candidate_decision !== 'approved' && args.candidate_decision !== 'rejected') {
      return false;
    }
    if (
      args.discrepancy_choice !== undefined &&
      (typeof args.discrepancy_choice !== 'string' || !['kept_source_a', 'kept_source_b', 'dismissed'].includes(args.discrepancy_choice))
    ) {
      return false;
    }
    if (args.selected_candidates !== undefined) {
      if (!Array.isArray(args.selected_candidates) || args.selected_candidates.length > 64) return false;
      if (args.selected_candidates.some((c) => !isNonEmptyString(c, 128))) return false;
    }

    switch (action as ProjectAction) {
      case 'create':
        return isNonEmptyString(args.canonical_root ?? args.targetPath, 1024);
      case 'list':
        return true;
      case 'select':
      case 'resume':
      case 'delete_preview':
      case 'recover':
      case 'import_qa':
      case 'permissions':
      case 'revoke_permission':
      case 'candidates':
      case 'discrepancies':
        return isNonEmptyString(args.project_id, 128);
      case 'continuity':
        return Object.keys(args).every(k => ['targetPath', 'action', 'section', 'limit', 'cursor', 'expected_revision', 'proposal'].includes(k)) &&
          isNonEmptyString(args.targetPath) && isOptionalString(args.cursor, 2048) &&
          (args.limit === undefined || Number.isInteger(args.limit) && Number(args.limit) >= 1 && Number(args.limit) <= 10) &&
          (args.section === undefined || ['history', 'observation', 'inference', 'requirement', 'module'].includes(String(args.section)) && typeof args.section === 'string') &&
          (args.section !== undefined || args.cursor === undefined) &&
          (args.proposal === undefined ? args.expected_revision === undefined :
            (args.proposal === 'review_scope' || args.proposal === 'review_evidence') &&
            args.section === undefined && Number.isSafeInteger(args.expected_revision));
      case 'discovery_dossier':
        return (
          isOptionalString(args.project_id, 128) &&
          isOptionalString(args.module_key, 128) &&
          isOptionalString(args.revision_id, 128)
        );
      case 'discovery_dossier_regenerate':
        return isOptionalString(args.project_id, 128);
      case 'review_candidate':
        return (
          isNonEmptyString(args.project_id, 128) &&
          isNonEmptyString(args.candidate_id, 128) &&
          (args.candidate_decision === 'approved' || args.candidate_decision === 'rejected')
        );
      case 'promote_candidates':
        return (
          isNonEmptyString(args.project_id, 128) &&
          Array.isArray(args.selected_candidates) &&
          args.selected_candidates.length > 0
        );
      case 'resolve_discrepancy':
        return (
          isNonEmptyString(args.project_id, 128) &&
          isNonEmptyString(args.discrepancy_id, 128) &&
          ['kept_source_a', 'kept_source_b', 'dismissed'].includes(String(args.discrepancy_choice))
        );
      case 'delete_confirm':
        return (
          isNonEmptyString(args.project_id, 128) &&
          isNonEmptyString(args.confirmation_token, 256) &&
          isNonEmptyString(args.decision, 64)
        );
      case 'verify_import':
        return isNonEmptyString(args.import_id, 128);
      default:
        return false;
    }
  }

  private requireService(): QapApplicationService | null {
    return this.dependencies.applicationService ?? null;
  }

  private assertAuthorizedWorkspace(candidatePath: string): boolean {
    if (this.dependencies.isRootAllowedForCall) {
      return this.dependencies.isRootAllowedForCall(candidatePath);
    }
    const roots = this.dependencies.projectRoots;
    if (!roots || roots.length === 0) return false;
    const target = normalizePathKey(resolve(candidatePath));
    return roots.some((root) => normalizePathKey(resolve(root)) === target);
  }

  /** Admit by trusted identity, then fence the exact grant and identity under the host coordinator. */
  private withAuthorizedProject<T>(
    service: QapApplicationService,
    projectId: string,
    action: (context: import('../project-reset.js').ProjectOperationContext, binding: { reference: NonNullable<ReturnType<QapApplicationService['getRootAuthorizationReference']>>; access_grant_id: string }) => T,
    rootHint?: string,
    allowWorkspace?: (candidateRoot: string) => boolean,
  ): T | null {
    const registered = this.dependencies.isRegisteredProjectRoot;
    if (!registered) return null;
    const isAllowed = allowWorkspace ?? ((candidate: string) => this.assertAuthorizedWorkspace(candidate));
    const identity = service.listProjects({ includeDeleted: true }).projects.find(p => p.project_id === projectId);
    if (!identity || !isAllowed(identity.canonical_root) ||
        (rootHint && normalizePathKey(resolve(rootHint)) !== normalizePathKey(identity.canonical_root))) return null;
    let reference;
    try { reference = service.getRootAuthorizationReference(identity.canonical_root, registered); } catch { return null; }
    if (!reference) return null;
    const access = service.authority.check(projectId, 'access', { root_path: identity.canonical_root }, undefined, Date.now(), false);
    if (!access.allowed || !access.grant) return null;
    return service.withProjectOperation(context => {
      const current = service.listProjects({ includeDeleted: true }).projects.find(p => p.project_id === projectId);
      const currentAccess = current && service.authority.check(projectId, 'access', { root_path: current.canonical_root }, undefined, Date.now(), false);
      let validReference = false;
      try { validReference = service.validateRootAuthorizationReference(reference, registered, context); } catch { return null; }
      if (!current || normalizePathKey(current.canonical_root) !== normalizePathKey(identity.canonical_root) ||
          !isAllowed(current.canonical_root) ||
          !currentAccess || !currentAccess.allowed || currentAccess.grant?.grant_id !== access.grant!.grant_id ||
          !validReference) return null;
      return action(context, { reference, access_grant_id: access.grant!.grant_id });
    });
  }

  private unavailableProject(): CallToolResult {
    return blocked('project_not_found', 'El proyecto solicitado no está disponible.',
      'Indica un proyecto disponible dentro de un workspace autorizado.');
  }

  private withAuthorizedImportSource<T>(service: QapApplicationService, sourceRoot: string, action: (reference?: ImportReadReference) => T, binding?: ImportReadReference | null): T | null {
    const projects = service.listProjects({ includeDeleted: true }).projects;
    let safeRoot: string;
    try { safeRoot = assertSafeHostPath(sourceRoot); } catch { return null; }
    const key = normalizePathKey(safeRoot);
    const source = projects.find(p => normalizePathKey(p.canonical_root) === key);
    // A recursive .qa scan must never cross into another project's workspace.
    if (source) {
      if (binding || projects.some(p => p.project_id !== source.project_id && isPathWithin(join(safeRoot, '.qa'), p.canonical_root))) return null;
      return this.withAuthorizedProject(service, source.project_id, () => action(), safeRoot);
    }
    // Never classify a project, its descendants, or a containing directory as external.
    if (projects.some(p => isPathWithin(p.canonical_root, safeRoot) || isPathWithin(safeRoot, p.canonical_root))) return null;
    let ref: ImportReadReference | null;
    try { ref = binding === undefined ? service.getImportReadReference(safeRoot) : binding; } catch { return null; }
    if (!ref || normalizePathKey(ref.canonical_root) !== key || !service.validateImportReadReference(ref)) return null;
    return service.withProjectOperation(() => {
      if (!service.validateImportReadReference(ref!) || normalizePathKey(assertSafeHostPath(sourceRoot)) !== key ||
          service.listProjects({ includeDeleted: true }).projects.some(p =>
            isPathWithin(p.canonical_root, safeRoot) || isPathWithin(safeRoot, p.canonical_root))) return null;
      return action(ref!);
    });
  }

  private resolveAuthorizedDossierProject(
    service: QapApplicationService,
    args: Record<string, unknown>,
  ):
    | { readonly ok: true; readonly project: ReturnType<QapApplicationService['resumeProject']>['project'] }
    | { readonly ok: false; readonly response: CallToolResult } {
    const explicitProjectId = isNonEmptyString(args.project_id, 128) ? args.project_id.trim() : undefined;
    const rootHint = isNonEmptyString(args.targetPath, 1024) ? args.targetPath.trim() : undefined;
    const authorizedRoots = this.dependencies.projectRoots;
    const hasRootPolicy = Boolean(this.dependencies.isRootAllowedForCall || authorizedRoots);

    if (rootHint && hasRootPolicy && !this.assertAuthorizedWorkspace(rootHint)) {
      return {
        ok: false,
        response: blocked(
          'workspace_authorization_required',
          'La carpeta seleccionada no está autorizada por el host.',
          'Autoriza el workspace mediante el host o indica una raíz autorizada.',
        ),
      };
    }

    if (explicitProjectId && rootHint) {
      const targetNorm = normalizePathKey(resolve(rootHint));
      const projectById = service.resumeProject(explicitProjectId).project;
      const projectRootNorm = normalizePathKey(resolve(projectById.canonical_root));
      const projectByRoot = service.findActiveProjectByRoot(rootHint);
      if (projectRootNorm !== targetNorm || (projectByRoot && projectByRoot.project_id !== projectById.project_id)) {
        return {
          ok: false,
          response: blocked(
            'project_root_mismatch',
            `La ruta '${rootHint}' no coincide con la raíz autorizada del proyecto '${explicitProjectId}'.`,
            'Envía targetPath y project_id del mismo proyecto antes de consultar o regenerar el expediente.',
            { project_id: explicitProjectId, targetPath: rootHint },
          ),
        };
      }
      if (hasRootPolicy && !this.assertAuthorizedWorkspace(projectById.canonical_root)) {
        return {
          ok: false,
          response: blocked(
            'workspace_authorization_required',
            'El proyecto solicitado no pertenece a la raíz autorizada por el host.',
            'Autoriza el workspace antes de operar sobre el expediente.',
          ),
        };
      }
      return { ok: true, project: projectById };
    }

    if (explicitProjectId) {
      const projectById = service.resumeProject(explicitProjectId).project;
      if (hasRootPolicy && !this.assertAuthorizedWorkspace(projectById.canonical_root)) {
        return {
          ok: false,
          response: blocked(
            'workspace_authorization_required',
            `El proyecto '${explicitProjectId}' no pertenece a la raíz efectiva autorizada por el host.`,
            'Selecciona un proyecto dentro del workspace autorizado.',
          ),
        };
      }
      return { ok: true, project: projectById };
    }

    if (rootHint) {
      const projectByRoot = service.findActiveProjectByRoot(rootHint);
      if (!projectByRoot) {
        return {
          ok: false,
          response: blocked(
            'project_not_found',
            `No existe un proyecto activo registrado para la ruta '${rootHint}'.`,
            'Crea o selecciona el proyecto para esa ruta antes de consultar el expediente.',
          ),
        };
      }
      return { ok: true, project: projectByRoot };
    }

    if (this.dependencies.multiProjectRuntime || this.dependencies.enforceSessionWorkspace) {
      const scopedRoot = this.dependencies.getCallWorkspaceRoot?.() ?? this.dependencies.getActiveContext?.()?.canonicalRoot;
      if (scopedRoot) {
        const matched = service.findActiveProjectByRoot(scopedRoot);
        if (matched) return { ok: true, project: matched };
      }
      return {
        ok: false,
        response: blocked(
          'workspace_not_bound',
          'No hay un proyecto activo seleccionado para consultar el expediente de Discovery.',
          'Selecciona un proyecto con qap_start o qap_project, o indica project_id / targetPath.',
        ),
      };
    }

    if (authorizedRoots && authorizedRoots.length > 0) {
      if (authorizedRoots.length === 1) {
        const matched = service.findActiveProjectByRoot(authorizedRoots[0]);
        if (!matched) {
          return {
            ok: false,
            response: blocked(
              'project_not_found',
              'No se encontró un proyecto activo para la raíz autorizada por el host.',
              'Crea o registra el proyecto antes de consultar el expediente de Discovery.',
            ),
          };
        }
        return { ok: true, project: matched };
      }
      const listed = service.listProjects();
      const active = listed.active_project_id
        ? listed.projects.find((p) => p.project_id === listed.active_project_id)
        : undefined;
      if (active && this.assertAuthorizedWorkspace(active.canonical_root)) {
        return { ok: true, project: active };
      }
      return {
        ok: false,
        response: blocked(
          'ambiguous_workspace_root',
          'Hay múltiples raíces autorizadas; indica targetPath o project_id explícitamente.',
          'Especifica targetPath del proyecto a consultar o regenerar.',
        ),
      };
    }

    const listed = service.listProjects();
    const fallbackProject =
      (listed.active_project_id ? listed.projects.find((p) => p.project_id === listed.active_project_id) : undefined) ??
      listed.projects[0] ??
      null;
    if (!fallbackProject) {
      return {
        ok: false,
        response: blocked(
          'project_not_found',
          'No se encontró un proyecto activo para consultar el expediente de Discovery.',
          'Indica project_id o targetPath de un proyecto registrado.',
        ),
      };
    }
    return { ok: true, project: fallbackProject };
  }

  async execute(rawArgs: unknown, invocation?: Pick<McpInvocationContext, 'signal'>): Promise<CallToolResult> {
    if (!this.validateArguments(rawArgs)) {
      return result({ status: 'error', code: 'invalid_arguments', message: 'Argumentos inválidos para qap_project.' }, true);
    }
    const args = rawArgs as Record<string, unknown>;
    if ((args.action === 'import_qa' || args.action === 'verify_import' || args.action === 'delete_preview' || args.action === 'delete_confirm') &&
        typeof args.targetPath === 'string' && typeof args.canonical_root === 'string' &&
        normalizePathKey(args.targetPath) !== normalizePathKey(args.canonical_root)) return this.unavailableProject();
    const workspaceCandidate =
      typeof args.canonical_root === 'string'
        ? args.canonical_root
        : (typeof args.targetPath === 'string' ? args.targetPath : undefined);
    const hasRootPolicy = Boolean(this.dependencies.isRootAllowedForCall || this.dependencies.projectRoots);
    // Las acciones sobre módulos exigen una raíz anunciada: sin política de raíces no hay ninguna.
    if (workspaceCandidate && args.action !== 'list' && (hasRootPolicy || MODULE_ACTIONS.has(String(args.action))) && !this.assertAuthorizedWorkspace(workspaceCandidate)) {
      return blocked(
        'workspace_authorization_required',
        'La carpeta seleccionada no está autorizada por el host.',
        'Autoriza el workspace mediante el host o indica una raíz autorizada.',
      );
    }

    const service = this.requireService();
    if (!service) {
      return blocked(
        'application_service_unavailable',
        'El servicio duradero de aplicación no está configurado en este host.',
        'Configura el almacenamiento administrado del host antes de gestionar proyectos por ID.',
      );
    }

    const action = args.action as ProjectAction;
    try {
      switch (action) {
        case 'continuity':
          return this.dependencies.continuity?.read(args, this.dependencies) ?? this.unavailableProject();
        case 'list': {
          return service.withProjectOperation(() => {
            const listing = service.listProjects({ includeDeleted: args.include_deleted === true });
            const visibleRoots = this.dependencies.listHostAuthorizedRoots?.();
            const visibleSet = visibleRoots ? new Set(visibleRoots.map(r => normalizePathKey(resolve(r)))) : undefined;
            if (workspaceCandidate && visibleSet && !visibleSet.has(normalizePathKey(resolve(workspaceCandidate)))) {
              return blocked(
                'workspace_authorization_required',
                'La carpeta seleccionada no está autorizada por el host.',
                'Autoriza el workspace mediante el host o indica una raíz autorizada.',
              );
            }
            const allowForList = visibleSet
              ? (candidate: string) => {
                  const key = normalizePathKey(resolve(candidate));
                  if (workspaceCandidate && key !== normalizePathKey(resolve(workspaceCandidate))) return false;
                  return visibleSet.has(key);
                }
              : undefined;
            const projects = listing.projects.filter(project =>
              this.withAuthorizedProject(service, project.project_id, () => true, undefined, allowForList) === true);
            const allowed = new Set(projects.map(project => project.project_id));
            const tombstones = listing.tombstones?.filter(item => allowed.has(item.project_id));
            const activeContext = this.dependencies.getActiveContext?.();
            const connectionScoped = Boolean(this.dependencies.multiProjectRuntime || this.dependencies.enforceSessionWorkspace);
            const activeProjectId = connectionScoped
              ? (activeContext?.projectId && allowed.has(activeContext.projectId)
                  ? activeContext.projectId
                  : activeContext
                    ? projects.find(p => normalizePathKey(p.canonical_root) === normalizePathKey(activeContext.canonicalRoot))?.project_id ?? null
                    : null)
              : (listing.active_project_id && allowed.has(listing.active_project_id) ? listing.active_project_id : null);
            const activeWorkspaceVisible = activeContext &&
              (!visibleSet || visibleSet.has(normalizePathKey(resolve(activeContext.canonicalRoot)))) &&
              existsSync(activeContext.canonicalRoot);
            return result({
              status: 'success',
              projects,
              active_project_id: activeProjectId,
              ...(connectionScoped
                ? {
                    active_workspace: activeWorkspaceVisible ? activeContext.canonicalRoot : null,
                    ...(visibleRoots ? { available_roots: [...visibleRoots] } : {}),
                  }
                : {}),
              ...(tombstones ? { tombstones } : {}),
            });
          });
        }

        case 'create': {
          const root = String(args.canonical_root ?? args.targetPath);
          if (!this.assertAuthorizedWorkspace(root) || !this.dependencies.isRegisteredProjectRoot ||
              (typeof args.targetPath === 'string' && typeof args.canonical_root === 'string' &&
               normalizePathKey(resolve(args.targetPath)) !== normalizePathKey(resolve(args.canonical_root)))) {
            return blocked(
              'workspace_authorization_required',
              'La carpeta seleccionada no está autorizada por el host.',
              'Autoriza el workspace mediante el host o indica una raíz autorizada.',
            );
          }
          const registered = this.dependencies.isRegisteredProjectRoot;
          const safeRoot = assertSafeHostPath(root);
          const reference = service.getRootAuthorizationReference(safeRoot, registered);
          if (!reference) return this.unavailableProject();
          return service.withProjectOperation(context => {
          if (!service.validateRootAuthorizationReference(reference, registered, context) ||
              normalizePathKey(assertSafeHostPath(root)) !== normalizePathKey(reference.canonical_root) ||
              service.listProjects({ includeDeleted: true }).projects.some(project =>
                !(args.allow_recreate_deleted === true && project.status === 'deleted' &&
                  normalizePathKey(project.canonical_root) === normalizePathKey(safeRoot)) &&
                (isPathWithin(project.canonical_root, safeRoot) || isPathWithin(safeRoot, project.canonical_root)))) return this.unavailableProject();
          const name = isNonEmptyString(args.name, 200)
            ? args.name.trim()
            : resolve(root).split(/[\\/]/).filter(Boolean).pop() || 'proyecto';
          const snapshot = service.createProject({
            name,
            canonicalRoot: root,
            objective: typeof args.objective === 'string' ? args.objective : undefined,
            baseUrl: typeof args.base_url === 'string' ? args.base_url : undefined,
            envName: typeof args.env_name === 'string' ? args.env_name : undefined,
            tenantMode: args.tenant_mode as 'single' | 'multi_tenant' | undefined,
            defaultTenant: typeof args.default_tenant === 'string' ? args.default_tenant : undefined,
            mode: args.mode as CampaignMode | undefined,
            allowRecreateDeleted: args.allow_recreate_deleted === true,
          }, { reference, isRegistered: registered });
          return result({ status: 'success', ...snapshot });
          });
        }

        case 'select': {
          return this.withAuthorizedProject(service, String(args.project_id), () =>
            result({ status: 'success', ...service.selectProject(String(args.project_id), { readOnly: true }) }), workspaceCandidate) ?? this.unavailableProject();
        }

        case 'resume': {
          return this.withAuthorizedProject(service, String(args.project_id), () =>
            result({ status: 'success', ...service.resumeProject(String(args.project_id), { readOnly: true }) }), workspaceCandidate) ?? this.unavailableProject();
        }

        case 'delete_preview': {
          return this.withAuthorizedProject(service, String(args.project_id), (_context, binding) => {
            const preview = service.previewDelete(String(args.project_id), { binding: { ...binding, purge_workspace_qa: args.purge_workspace_qa === true } });
            return result({
            status: 'confirmation_required',
            decision_required: 'confirm_delete',
            pregunta: '¿Confirmas el borrado del proyecto y los recursos indicados en esta vista previa?',
            purge_workspace_qa: args.purge_workspace_qa === true,
            preview,
            });
          }, workspaceCandidate) ?? this.unavailableProject();
        }

        case 'delete_confirm': {
          const project = this.withAuthorizedProject(service, String(args.project_id), () =>
            service.listProjects({ includeDeleted: true }).projects.find(item => item.project_id === String(args.project_id)), workspaceCandidate);
          if (!project) return this.unavailableProject();
          if (args.decision === 'confirm_delete') {
            // La persona contesta fuera del bloqueo del proyecto; después se vuelve a comprobar todo.
            const ask = this.dependencies.confirmProjectDeletion;
            if (!ask) return blocked('project_delete_unconfirmed', 'QAP no puede preguntar a la persona, así que no ha borrado nada.', 'Usa un programa que muestre preguntas en el chat.');
            const refused = await ask({ folder: project.canonical_root, purgeFiles: args.purge_workspace_qa === true },
              invocation?.signal ?? new AbortController().signal);
            if (refused) return refused;
          }
          const operation = this.withAuthorizedProject(service, String(args.project_id), (context, binding) =>
            service.confirmDelete(String(args.project_id), String(args.confirmation_token), String(args.decision), {
              context, binding: { ...binding, purge_workspace_qa: args.purge_workspace_qa === true },
              purgeWorkspaceQa: args.purge_workspace_qa === true,
            }), workspaceCandidate);
          return operation ? result(await operation) : this.unavailableProject();
        }

        case 'recover': {
          return blocked('administrative_recovery_unavailable', 'El canal MCP no acredita autoridad administrativa para recuperar proyectos.',
            'Usa un canal administrativo autorizado.');
        }

        case 'import_qa': {
          const projectId = String(args.project_id);
          return this.withAuthorizedProject(service, projectId, () => {
            const destination = service.listProjects().projects.find(p => p.project_id === projectId);
            if (!destination) return this.unavailableProject();
            const sourceRoot = typeof args.source_root === 'string' ? args.source_root : destination.canonical_root;
            return this.withAuthorizedImportSource(service, sourceRoot, reference => {
              if (!existsSync(join(sourceRoot, '.qa'))) return blocked(
                'legacy_qa_not_found', 'No existe una carpeta .qa verificable en la ruta especificada.',
                'Selecciona un workspace que contenga archivos .qa existentes para importar.');
              const receipt = service.importLegacyQa(projectId, sourceRoot, reference);
              if (reference && receipt.status === 'already_imported') {
                const previous = service.getImportReadBinding(receipt.import_id);
                if (!previous || previous.grant_id !== reference.grant_id || previous.generation !== reference.generation ||
                    !service.validateImportReadReference(previous)) return this.unavailableProject();
              }
              return result({ status: 'success', receipt });
            }) ?? this.unavailableProject();
          }, workspaceCandidate) ?? this.unavailableProject();
        }

        case 'verify_import': {
          const importId = String(args.import_id);
          const identity = service.getLegacyImportIdentity(importId);
          if (!identity || (typeof args.project_id === 'string' && args.project_id !== identity.project_id) ||
              (typeof args.source_root === 'string' && normalizePathKey(args.source_root) !== normalizePathKey(identity.source_root))) return this.unavailableProject();
          return this.withAuthorizedProject(service, identity.project_id, () => {
            const current = service.getLegacyImportIdentity(importId);
            if (!current || current.project_id !== identity.project_id || normalizePathKey(current.source_root) !== normalizePathKey(identity.source_root)) return this.unavailableProject();
            const binding = service.getImportReadBinding(importId);
            return this.withAuthorizedImportSource(service, current.source_root, () =>
              result({ status: 'success', verification: service.verifyLegacyImport(importId, current.source_root) }), binding) ?? this.unavailableProject();
          }, workspaceCandidate) ?? this.unavailableProject();
        }

        case 'permissions': {
          const projectId = String(args.project_id);
          return this.withAuthorizedProject(service, projectId, () => {
          const snapshot = service.resumeProject(projectId, { readOnly: true });
          const grants = service.authority.listGrants(projectId, true);
          return result({
            status: 'success',
            project_id: projectId,
            capabilities: snapshot.capabilities,
            grants,
          });
          }, workspaceCandidate) ?? this.unavailableProject();
        }

        case 'revoke_permission': {
          const projectId = String(args.project_id);
          return this.withAuthorizedProject(service, projectId, () => {
          const reason = typeof args.reason === 'string' && args.reason.trim()
            ? args.reason.trim()
            : 'user_or_operator_revocation';
          if (typeof args.grant_id === 'string') {
            const revoked = service.authority.revokeGrant(projectId, args.grant_id, reason);
            if (!revoked) {
              return blocked(
                'grant_not_found',
                'El permiso indicado no existe para este proyecto.',
                'Consulta primero las concesiones del proyecto con action="permissions".',
              );
            }
            return result({ status: 'success', project_id: projectId, revoked_grant: revoked });
          }
          const caps = Array.isArray(args.capabilities) ? (args.capabilities as QapCapability[]) : undefined;
          const revokedCount = service.authority.revokeProjectAccess(projectId, reason, caps);
          return result({
            status: 'success',
            project_id: projectId,
            revoked_count: revokedCount,
            capabilities: service.authority.evaluateAll(projectId, undefined, false),
          });
          }, workspaceCandidate) ?? this.unavailableProject();
        }

        case 'candidates': {
          const projectId = String(args.project_id);
          return this.withAuthorizedProject(service, projectId, () => {
          const snap = service.resumeProject(projectId, { readOnly: true });
          return result({
            status: 'success',
            project_id: projectId,
            candidates: snap.module_candidates ?? service.listModuleCandidates(projectId),
          });
          }, workspaceCandidate) ?? this.unavailableProject();
        }

        case 'review_candidate': {
          const projectId = String(args.project_id);
          return this.withAuthorizedProject(service, projectId, () => {
          const candidate = service.reviewModuleCandidate(
            projectId,
            String(args.candidate_id),
            args.candidate_decision as 'approved' | 'rejected',
          );
          return result({ status: 'success', project_id: projectId, candidate });
          }, workspaceCandidate) ?? this.unavailableProject();
        }

        case 'promote_candidates': {
          const projectId = String(args.project_id);
          return this.withAuthorizedProject(service, projectId, () => {
          const selected = (args.selected_candidates as string[]).map((candidateKeyOrId) => ({ candidateKeyOrId }));
          const promoted = service.promoteCandidatesToModules(projectId, selected);
          return result({
            status: 'success',
            project_id: projectId,
            promoted_modules: promoted,
            snapshot: service.resumeProject(projectId, { readOnly: true }),
          });
          }, workspaceCandidate) ?? this.unavailableProject();
        }

        case 'discrepancies': {
          const projectId = String(args.project_id);
          return this.withAuthorizedProject(service, projectId, () => {
          const snap = service.resumeProject(projectId, { readOnly: true });
          return result({
            status: 'success',
            project_id: projectId,
            discrepancies: snap.discrepancies ?? service.listDiscrepancies(projectId),
          });
          }, workspaceCandidate) ?? this.unavailableProject();
        }

        case 'resolve_discrepancy': {
          const projectId = String(args.project_id);
          return this.withAuthorizedProject(service, projectId, () => {
          const resolved = service.resolveDiscrepancy(
            projectId,
            String(args.discrepancy_id),
            args.discrepancy_choice as 'kept_source_a' | 'kept_source_b' | 'dismissed',
          );
          return result({
            status: 'success',
            project_id: projectId,
            discrepancy: resolved,
          });
          }, workspaceCandidate) ?? this.unavailableProject();
        }

        case 'discovery_dossier': {
          if (typeof args.project_id === 'string' &&
              this.withAuthorizedProject(service, args.project_id, () => true, workspaceCandidate) !== true) return this.unavailableProject();
          const resolved = this.resolveAuthorizedDossierProject(service, args);
          if (!resolved.ok) return resolved.response;

          const projectId = resolved.project.project_id;
          return this.withAuthorizedProject(service, projectId, () => {
          const moduleKey = isNonEmptyString(args.module_key, 128) ? args.module_key.trim() : undefined;
          const revisionId = isNonEmptyString(args.revision_id, 128) ? args.revision_id.trim() : undefined;

          let selectedRevision: DiscoveryRevisionRecord | undefined;
          if (revisionId) {
            const scopeCheck = service.validateDiscoveryRevisionScope(revisionId, {
              projectId,
              ...(moduleKey ? { moduleKey } : {}),
            });
            if (!scopeCheck.ok) {
              return blocked(
                scopeCheck.code,
                scopeCheck.reason,
                'Selecciona una revisión que pertenezca al proyecto y módulo vigentes.',
                { project_id: projectId, revision_id: revisionId },
              );
            }
            selectedRevision = scopeCheck.revision;
          }

          const revisions = service.listDiscoveryRevisions(projectId, moduleKey);
          const latestByScope = service.listLatestDiscoveryRevisionsByScope(projectId);
          if (!selectedRevision) {
            selectedRevision = revisions[0];
          }

          const root = resolved.project.canonical_root;
          const indexMarkdown = renderDiscoveryIndexMarkdown(projectId, latestByScope, root);
          const moduleMarkdown = selectedRevision ? renderModuleDossierMarkdown(selectedRevision) : undefined;
          const indexPath = existingDiscoveryArtifact(root, '.qa/discovery/INDEX.md');
          const moduleDocPath = selectedRevision ? existingDiscoveryDocument(root, selectedRevision) : undefined;

          return result({
            status: 'success',
            read_only: true,
            project_id: projectId,
            ...(indexPath ? { index_path: indexPath } : {}),
            index_markdown: indexMarkdown,
            published_revisions: latestByScope.map((r) => {
              const docPath = existingDiscoveryDocument(root, r);
              return {
                revision_id: r.revision_id,
                module_key: r.module_key,
                module_title: r.module_title,
                environment_name: r.environment_name,
                tenant_id: r.tenant_id,
                profile_id: r.profile_id,
                role: r.role,
                ...(docPath ? { doc_path: docPath } : {}),
                created_at: r.created_at,
              };
            }),
            ...(selectedRevision ? { selected_revision: selectedRevision, module_markdown: moduleMarkdown } : {}),
            ...(moduleDocPath ? { module_doc_path: moduleDocPath } : {}),
            revisions: revisions.map((r) => ({
              revision_id: r.revision_id,
              module_key: r.module_key,
              module_title: r.module_title,
              environment_name: r.environment_name,
              tenant_id: r.tenant_id,
              profile_id: r.profile_id,
              role: r.role,
              created_at: r.created_at,
            })),
          });
          }, workspaceCandidate) ?? this.unavailableProject();
        }

        case 'module_context':
        case 'search_selectors':
        case 'module_update_preview':
        case 'module_update_apply':
        case 'module_backups':
        case 'module_rollback':
          return await withAuthorizedRoot(this.dependencies, workspaceCandidate!, 'module_operation_failed', scope => runModuleAction(scope, args));

        case 'discovery_dossier_regenerate': {
          return blocked('operation_disabled', 'La regeneración del expediente está deshabilitada en este corte.', 'Usa la consulta de expediente disponible.');
        }
      }
    } catch (error) {
      if (error instanceof ProjectOperationError) return result({ status: 'blocked', code: error.code, retryable: true }, true);
      if (error instanceof ApplicationServiceError) {
        return blocked(error.code, error.message, 'Revisa el estado del proyecto o solicita una nueva decisión explícita.', error.details ?? {});
      }
      return result({ status: 'error', code: 'project_operation_failed', message: 'Error interno al procesar la operación de proyecto.' }, true);
    }
  }
}
