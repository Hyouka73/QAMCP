import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';

import { SessionStore, readProfile } from '@qap/auth';
import { FileSystemStorage } from '@qap/knowledge';
import { SchemaValidator, blockedByPriorStep, onlyBlocked, stoppedAfterChanges, type ExecutionResult, type PermissionScope, type TCCase } from '@qap/shared';
import type { IRunner, ProcessingLimits } from '@qap/engine';
import {
  PlaywrightRunner,
  RULE_IN_DOUBT,
  isUrlAllowedByPolicy,
  publishProvisionalExecution,
  discardProvisionalExecution,
  stageProvisionalMcpFinalization,
  completeProvisionalPublication,
  markProvisionalPublicationInterrupted,
  isPostCommitPublicationError,
  type ProvisionalExecution,
  type ProvisionalMcpFinalization,
  type CoveredImages,
  type PlaywrightRunnerOptions,
} from '@qap/playwright-runner';
import { CoveredCamera } from '@qap/playwright-adapter';
import type { Page } from 'playwright-core';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import {
  McpToolError,
  type IMcpToolHandler,
  type McpInvocationContext,
} from '../dispatcher.js';
import { atomicRecordTestAuthorization, type ITestAuthorizer } from '../test-authorizer.js';
import { ACTION_ADDRESS_MESSAGE, notedActionPathnames, refusesAddress } from '../application/action-addresses.js';
import { observePendingCases, type Revisit } from '../application/observe-pending.js';
import { canonicalizeCaseId } from '../application/block3-execution-repo.js';
import { LineagedCaseError } from '../application/lineaged-case.js';

import { verifyCaseApproval } from './case-workflow.js';
import {
  binding,
  definition,
  isObject,
  projectRoot,
  result as toolResult,
  validateBase,
  type StateDependencies,
} from './state-services.js';
import { planBudget, verifyPlanIntegrity, type PlanVigenciaCheck } from './plan.handler.js';
import { keepDiscoveryOutOfGit } from '../application/discovery-images.js';
import { projectRedaction } from '../chat-access.js';
import { runsWithSession, sessionForOrigin } from '../application/session-run.js';
import { evaluateFixtureEffect, hasPhysicalVerdictEvidence, isInternallyConsistentExecution } from './execution-evidence.js';

function result(value: unknown, isError = false): CallToolResult {
  if (isObject(value) && !value.functional_verdict && (value.status === 'blocked' || value.status === 'error')) {
    return toolResult({ ...value, functional_verdict: value.status }, isError);
  }
  return toolResult(value, isError);
}

/** Blocked, not failed: nothing was proved about the system. `qap_start` renews the access, once. */
const endedSession = (module: string, environment: string, profile: string, targetPath: string): CallToolResult => result({
  status: 'blocked', code: 'auth_session_expired', module, environment, profile, downgraded_to_anonymous: false,
  message: 'La sesión guardada caducó. La prueba queda bloqueada, no fallida, y no se guardó ningún resultado.',
  desbloquear_con: 'qap_start', siguiente_accion: { tipo: 'trabajo', tool: 'qap_start', parametros: { targetPath },
    descripcion: 'QAP renueva el acceso una sola vez con la contraseña guardada. Después repite la prueba una vez.' } }, true);

/** How many screens have their covered image, and how many could not be covered. */
function coveredImages(execution: ExecutionResult): Record<string, unknown> {
  const steps = execution.cases.flatMap(item => item.steps ?? []);
  const guardadas = steps.filter(step => step.screenshot).length;
  return { capture: guardadas ? 'covered' : 'suppressed', imagenes: { guardadas, sin_guardar: steps.filter(step => step.artifact_error).length } };
}

const STRUCTURAL_ASSERTIONS = new Set(['visible', 'not_visible', 'exists', 'not_exists']);
const READ_ONLY_STEPS = new Set(['navigate', 'waitFor', 'assert', 'screenshot', 'capture']);
const EXECUTE_RECOVERY = {
  tipo: 'decision',
  tool: 'qap_test',
  descripcion: 'Falta el permiso de la persona para ejecutar pruebas en este sistema. QAP lo pide en el chat al ejecutar qap_test; si el cliente no puede mostrar la pregunta, no se ejecuta nada.',
};
const ORACLE_RECOVERY = {
  tipo: 'decision',
  tool: 'qap_plan',
  descripcion: 'Recupera el caso con case_workflow.action=review, confirma un oráculo comprobable, aprueba el caso y regenera el plan.',
};

export interface TestNavigationAuthorization {
  readonly projectId?: string;
  readonly projectRoot?: string;
  readonly allowedOrigins: readonly string[]; // e.g. ['http://localhost:*', 'http://127.0.0.1:*']
  readonly allowRedirectsToAllowedOnly?: boolean;
  readonly authorizedProfiles?: readonly string[];
}

// Only the trusted host can pin a previously approved, non-persistent fixture assertion.
export interface SyntheticFixture {
  projectId: string;
  confirmationDigest: string;
  url: string;
}

export interface TestHandlerOptions {
  readonly reservedAttemptId?: string;
  readonly syntheticFixture?: SyntheticFixture;
  readonly fixtureVideo?: boolean;
  readonly requireCanonicalExecution?: boolean;
  readonly restrictPublicExecution?: boolean;
  readonly testAuthorizations?: readonly TestNavigationAuthorization[];
  readonly testAuthorizer?: ITestAuthorizer;
  readonly hostTestRegistryPath?: string;
  readonly storageResolver?: (moduleName: string, caseId: string) => Promise<TCCase>;
  readonly runner?: IRunner;
  /** Limits of the check of the plan: the same ones `qap_plan` has. */
  readonly planLimits?: ProcessingLimits;
  /** Opens again sections already explored, to look at the cases without a business rule. */
  readonly revisit?: Revisit;
}

export interface TestArguments {
  observar?: boolean;
  targetPath?: string;
  module?: string;
  environment?: string;
  profile?: string;
  headed?: boolean;
  case_ids?: string[];
}

/**
 * Declarative MCP handler for `qap_test`.
 * Executes preflight-verified test plans via PlaywrightRunner with strict TOCTOU snapshot isolation,
 * host-controlled navigation security, and authentic execution result persistence.
 */
export class TestHandler implements IMcpToolHandler {
  readonly definition = definition('qap_test');
  private readonly options: TestHandlerOptions;

  constructor(
    private readonly dependencies: StateDependencies,
    options?: TestHandlerOptions | readonly TestNavigationAuthorization[]
  ) {
    if (!options) {
      this.options = {};
    } else if (Array.isArray(options)) {
      this.options = { testAuthorizations: options };
    } else {
      this.options = options as TestHandlerOptions;
    }
    planBudget(this.options.planLimits); // A wrong configuration fails here, not in the first call.
  }

  validateArguments(args: unknown): boolean {
    if (!isObject(args)) return false;
    // Strict validation against public schema: targetPath, module, environment, profile, headed, case_ids, observar
    if (!validateBase(args, ['targetPath', 'module', 'environment', 'profile', 'headed', 'case_ids', 'observar'])) {
      return false;
    }
    // Looking uses the environment, the access and the cases of the plan: nothing else is chosen here.
    if (args.observar !== undefined && (typeof args.observar !== 'boolean' ||
        (args.observar && ['environment', 'profile', 'headed', 'case_ids'].some(key => args[key] !== undefined)))) {
      return false;
    }

    if (args.module !== undefined && typeof args.module === 'string') {
      if (
        args.module.length > 128 ||
        [...args.module].some(c => c.charCodeAt(0) < 32) ||
        /[\\/:]/.test(args.module) ||
        args.module === '.' ||
        args.module === '..'
      ) {
        return false;
      }
    }

    if (
      args.environment !== undefined &&
      (typeof args.environment !== 'string' || !args.environment.trim() || args.environment.length > 64)
    ) {
      return false;
    }

    if (
      args.profile !== undefined &&
      (typeof args.profile !== 'string' || !args.profile.trim() || args.profile.length > 64)
    ) {
      return false;
    }

    if (args.headed !== undefined && typeof args.headed !== 'boolean') {
      return false;
    }

    if (args.case_ids !== undefined) {
      if (!Array.isArray(args.case_ids) || args.case_ids.length > 500) {
        return false;
      }
      for (const item of args.case_ids) {
        if (
          typeof item !== 'string' ||
          !item.trim() ||
          item.length > 128 ||
          /[\\/:]/.test(item) ||
          [...item].some(c => c.charCodeAt(0) < 32)
        ) {
          return false;
        }
      }
    }

    return true;
  }

  async execute(raw: unknown, context: McpInvocationContext): Promise<CallToolResult> {
    if (!this.validateArguments(raw) || !isObject(raw)) {
      throw new McpToolError('invalid_arguments');
    }

    if (context?.signal?.aborted) {
      throw new McpToolError('cancelled');
    }

    const args = raw as TestArguments;

    // 1. Enforce explicit module requirement (R2)
    if (!args.module || typeof args.module !== 'string' || !args.module.trim()) {
      return result(
        {
          status: 'blocked',
          code: 'module_required',
          message:
            "Se requiere especificar un 'module' explícito para la ejecución de pruebas. La ejecución de la suite completa sin módulo está reservada para fases posteriores.",
          desbloquear_con: 'qap_plan',
        },
        true
      );
    }

    const moduleName = args.module.trim();
    const environment =
      typeof args.environment === 'string' && args.environment.trim()
        ? args.environment.trim()
        : 'local';

    // The public server runs with the saved session of a person only through this path. Without an access it never does.
    const withSession = Boolean(this.options.restrictPublicExecution && args.profile && !args.headed);
    const structuralOnly = Boolean(this.options.restrictPublicExecution) && !withSession;

    // 2. Path resolution and strict containment via projectRoot (R2)
    let rootDir: string;
    try {
      rootDir = projectRoot(args, this.dependencies, true);
    } catch (err) {
      if (err instanceof McpToolError) throw err;
      throw new McpToolError('invalid_arguments');
    }

    if (args.observar) {
      if (!this.options.revisit) return result({ status: 'blocked', code: 'observation_unavailable', module: moduleName, desbloquear_con: 'qap_status' }, true);
      return observePendingCases(rootDir, moduleName, this.dependencies, this.options.revisit, context);
    }

    const admitted = binding(rootDir, this.dependencies);
    const protectedAction = <T>(action: () => T): T => {
      const run = () => {
        if (this.dependencies.validateKnowledgeBinding && (!admitted || !this.dependencies.validateKnowledgeBinding(admitted))) throw new Error('workspace_persistent_authority_required');
        return action();
      };
      return this.dependencies.applicationService && this.dependencies.validateKnowledgeBinding ? this.dependencies.applicationService.withProjectOperation(run) : run();
    };
    const storage = new FileSystemStorage({ rootDir });

    // 3. Module existence verification
    const moduleExists = await storage.hasModule(moduleName);
    if (!moduleExists) {
      return result(
        {
          status: 'blocked',
          code: 'module_not_found',
          module: moduleName,
          environment,
          message: `El módulo '${moduleName}' no existe en .qa/modules/. Verifique los módulos disponibles con 'qap_status'.`,
          desbloquear_con: 'qap_status',
        },
        true
      );
    }

    const appService = this.dependencies.applicationService;
    const appProject = appService?.findActiveProjectByRoot(rootDir) ?? null;
    const appSnapshot = appProject && appService ? appService.resumeProject(appProject.project_id) : null;

    // 4. Host Navigation Policy Authorization (R2) + ApplicationService Execute Authority
    let yamlEnvUrl: string | undefined;
    let isProductionEnv = environment === 'production';
    try {
      const envConfig = await storage.getEnvironments();
      const envRecord = envConfig?.environments?.[environment] as Record<string, unknown> | undefined;
      yamlEnvUrl = typeof envRecord?.url === 'string' ? envRecord.url : undefined;
      if (envRecord?.is_production === true) {
        isProductionEnv = true;
      }
    } catch {
      yamlEnvUrl = undefined;
    }
    const canonicalEnvUrl = appSnapshot?.environment?.base_url;
    const envUrl = canonicalEnvUrl ?? yamlEnvUrl;
    if (appSnapshot?.environment?.is_production === true) {
      isProductionEnv = true;
    }
    const hasDiscrepantYamlUrl = Boolean(
      yamlEnvUrl &&
      canonicalEnvUrl &&
      (() => {
        try {
          return new URL(yamlEnvUrl).origin !== new URL(canonicalEnvUrl).origin;
        } catch {
          return yamlEnvUrl !== canonicalEnvUrl;
        }
      })(),
    );

    let envOrigin: string | undefined;
    if (envUrl) {
      try {
        envOrigin = new URL(envUrl).origin;
      } catch {
        envOrigin = undefined;
      }
    }

    const activeEnvironment = appSnapshot?.environment;
    if (appProject && (!activeEnvironment || !envOrigin || environment !== activeEnvironment.name ||
        hasDiscrepantYamlUrl || isProductionEnv)) {
      return result({
        status: 'blocked', code: 'execution_environment_not_allowed', module: moduleName, environment,
        message: 'Selecciona el entorno canónico no productivo y sincroniza su URL con la configuración del proyecto.',
        desbloquear_con: 'qap_status',
      }, true);
    }
    const activeModule = appSnapshot?.modules.find(module => module.key === moduleName || module.title === moduleName);
    const executeScope = {
      root_path: rootDir,
      ...(activeModule ? { module_id: activeModule.module_id } : {}),
      ...(envOrigin ? { origin: envOrigin } : {}),
      ...(activeEnvironment ? { env_id: activeEnvironment.env_id } : {}),
      ...(args.profile ? { profile_id: args.profile } : {}),
    };
    // Login grants are scoped to the tenant of the stored profile, as in qap_auth_add, qap_discover and qap_status.
    const loginProfile = args.profile && appProject && appService
      ? appService.resolveProfileAlias(appProject.project_id, args.profile, activeEnvironment?.env_id) : undefined;
    const loginTenant = loginProfile?.status === 'matched' ? loginProfile.profile.tenant_id : undefined;
    const loginScope: PermissionScope = {
      ...(envOrigin ? { origin: envOrigin } : {}),
      ...(args.profile ? { profile_id: args.profile } : {}),
      ...(loginTenant ? { tenant_id: loginTenant } : {}),
    };
    const isExplicitExecuteScope = (scope: PermissionScope) =>
      Boolean(scope.root_path && scope.origin === envOrigin && scope.env_id === activeEnvironment?.env_id &&
        (!scope.module_id || scope.module_id === activeModule?.module_id) && !scope.tenant_id &&
        // The person has to have seen which access is used.
        (!withSession || scope.profile_id === args.profile));

    let admittedAccessId: string | undefined;
    let admittedExecuteId: string | undefined;
    let admittedLoginId: string | undefined;
    if (appProject && appService) {
      const accessCheck = appService.authority.check(appProject.project_id, 'access', {
        root_path: rootDir,
      });
      admittedAccessId = accessCheck.allowed ? accessCheck.grant.grant_id : undefined;
      if (!accessCheck.allowed && (accessCheck.reason === 'revoked' || accessCheck.reason === 'expired')) {
        return result(
          {
            status: 'blocked',
            code: accessCheck.code,
            module: moduleName,
            environment,
            message: 'El acceso al proyecto fue revocado o expiró. No se puede ejecutar pruebas.',
            desbloquear_con: 'qap_status',
          },
          true,
        );
      }

      const executeCheck = appService.authority.check(appProject.project_id, 'execute', executeScope);
      admittedExecuteId = executeCheck.allowed && isExplicitExecuteScope(executeCheck.grant.scope) &&
        executeCheck.grant.granted_by !== 'host_bound_scope' ? executeCheck.grant.grant_id : undefined;
      if (!executeCheck.allowed && (executeCheck.reason === 'revoked' || executeCheck.reason === 'expired')) {
        return result(
          {
            status: 'blocked',
            code: executeCheck.code,
            module: moduleName,
            environment,
            message:
              'La autorización de ejecución para este proyecto fue revocada o expiró. Autoriza nuevamente antes de ejecutar.',
            desbloquear_con: 'qap_status',
          },
          true,
        );
      }

      if (args.profile) {
        const loginCheck = appService.authority.check(appProject.project_id, 'login', loginScope);
        admittedLoginId = loginCheck.allowed ? loginCheck.grant.grant_id : undefined;
        if (!loginCheck.allowed && (loginCheck.reason === 'revoked' || loginCheck.reason === 'expired')) {
          return result(
            {
              status: 'blocked',
              code: loginCheck.reason === 'revoked' ? 'auth_session_revoked' : 'auth_session_expired',
              module: moduleName,
              environment,
              profile: args.profile,
              message:
                loginCheck.reason === 'revoked'
                  ? `La autorización de inicio de sesión para '${args.profile}' fue revocada. Nunca se degradará a anónimo.`
                  : `La autorización de inicio de sesión para '${args.profile}' expiró. Revalida con 'qap_auth_add'.`,
              desbloquear_con: 'qap_auth_add',
            },
            true,
          );
        }
      }
    }

    // 4a. Early Global Lineaged Case & Verified Plan Preflight (P0.3b-01A-R1)
    // Runs BEFORE any silent/interactive authorization, SQLite grant, host registry write,
    // module/attempt creation, or browser runner invocation (even on unregistered legacy roots).
    if (appService && args.case_ids && args.case_ids.length > 0) {
      try {
        appService.assertNoLineagedCaseIds(args.case_ids, 'test_handler');
      } catch (err) {
        if (err instanceof LineagedCaseError) {
          return result({ status: 'blocked', code: err.code, ...err.details }, true);
        }
        throw err;
      }
    }

    if (appService && appProject && args.case_ids?.length) {
      const requested = new Set(args.case_ids.map(canonicalizeCaseId));
      if (appService.listServiceCases(appProject.project_id, moduleName).some(tc =>
        requested.has(canonicalizeCaseId(tc.case_id)) && tc.oracle_status === 'missing_oracle')) {
        return result({ status: 'blocked', code: 'executable_oracle_required', functional_verdict: 'indeterminate', module: moduleName,
          desbloquear_con: 'qap_plan', siguiente_accion: { ...ORACLE_RECOVERY, module: moduleName } }, true);
      }
    }

    const planCheck: PlanVigenciaCheck = await verifyPlanIntegrity(storage, moduleName, {
      environment,
      limits: this.options.planLimits,
    });

    if (planCheck.validity !== 'valid') {
      return result(
        {
          status: 'blocked',
          code: planCheck.code ?? 'plan_invalid',
          module: moduleName,
          environment,
          message:
            planCheck.reason ??
            `El plan de pruebas para el módulo '${moduleName}' no es válido o está obsoleto (validity: '${planCheck.validity}'). Debe regenerarse con 'qap_plan'.`,
          desbloquear_con: planCheck.desbloquear_con ?? 'qap_plan',
          vigencia: planCheck,
        },
        true
      );
    }

    const verifiedPlan = planCheck.plan;
    if (!verifiedPlan || !verifiedPlan.matrix || !Array.isArray(verifiedPlan.matrix.cases)) {
      return result(
        {
          status: 'blocked',
          code: 'corrupt_plan',
          module: moduleName,
          environment,
          message: 'La estructura del plan verificado en memoria es inválida.',
          desbloquear_con: 'qap_plan',
        },
        true
      );
    }

    if (appService) {
      try {
        appService.assertNoLineagedCaseIds(
          [
            ...(args.case_ids ?? []),
            ...verifiedPlan.matrix.cases,
            ...(planCheck.verified_cases ?? []).map(c => c.id),
          ],
          'test_handler',
        );
      } catch (err) {
        if (err instanceof LineagedCaseError) {
          return result({ status: 'blocked', code: err.code, ...err.details }, true);
        }
        throw err;
      }
    }

    if (this.options.requireCanonicalExecution && !appProject) {
      return result({ status: 'blocked', code: 'execution_project_required', module: moduleName,
        desbloquear_con: 'qap_start',
        siguiente_accion: { tipo: 'trabajo', tool: 'qap_start',
          descripcion: 'Abre o retoma el proyecto en QAP antes de ejecutar el caso.' } }, true);
    }

    // TOCTOU Snapshot Protection (R1.6 / R2)
    // Populate an in-memory snapshot map of verified cases so PlaywrightRunner NEVER reads YAMLs from disk
    const snapshotMap = new Map<string, TCCase>();
    const snapshotByCanonical = new Map<string, TCCase>();
    for (const tc of planCheck.verified_cases ?? []) {
      const cloned = structuredClone(tc);
      snapshotMap.set(tc.id, cloned);
      snapshotByCanonical.set(canonicalizeCaseId(tc.id), cloned);
    }

    let selectedPlanCaseIds = verifiedPlan.matrix.cases;
    if (args.case_ids && args.case_ids.length > 0) {
      const requestedCanonical = new Set(args.case_ids.map(id => canonicalizeCaseId(id)));
      const missingFromPlan = args.case_ids
        .map(id => id.trim())
        .filter(id => !snapshotByCanonical.has(canonicalizeCaseId(id)));
      if (missingFromPlan.length > 0) {
        return result(
          {
            status: 'blocked',
            code: 'unknown_case_in_batch',
            module: moduleName,
            environment,
            missing_case_ids: missingFromPlan,
            message: `Algunos casos del lote solicitado no forman parte del plan vigente para '${moduleName}'.`,
            desbloquear_con: 'qap_plan',
          },
          true,
        );
      }
      selectedPlanCaseIds = verifiedPlan.matrix.cases.filter(id =>
        requestedCanonical.has(canonicalizeCaseId(id)),
      );
      for (const [id, tc] of [...snapshotMap.entries()]) {
        if (!requestedCanonical.has(canonicalizeCaseId(tc.id))) {
          snapshotMap.delete(id);
        }
      }
    }

    let approval;
    try { approval = await verifyCaseApproval(rootDir, moduleName, [...snapshotMap.values()], this.dependencies,
      { structuralOnly }); }
    catch { return result({ status: 'blocked', code: 'case_approval_unavailable', desbloquear_con: 'qap_plan' }, true); }
    if (!approval.allowed) return result({ status: 'blocked', ...approval, ...(approval.code === 'executable_oracle_required' ? { functional_verdict: 'indeterminate' } : {}), desbloquear_con: 'qap_plan',
      siguiente_accion: { ...ORACLE_RECOVERY, module: moduleName } }, true);

    if (appProject && [...snapshotMap.values()].some(tc => tc.steps.some(step => !READ_ONLY_STEPS.has(step.type)))) {
      return result({
        status: 'blocked', code: 'mutation_scope_unavailable', module: moduleName, environment,
        message: 'La ejecución canónica de este host admite pasos de lectura. La operación solicitada requiere una política de escritura específica del entorno y la operación.',
        desbloquear_con: 'qap_plan',
        siguiente_accion: { tipo: 'trabajo', tool: 'qap_plan', module: moduleName,
          descripcion: 'Revisa el caso y selecciona un flujo de solo lectura. Mantén pendiente la operación de escritura hasta que el host pueda autorizar su alcance.' },
      }, true);
    }

    // A confirmed case does not make an action address safe to open.
    const actionPathnames = appProject && appService && envOrigin
      ? notedActionPathnames(appService, appProject.project_id, appProject.active_env_id ?? undefined, envOrigin) : [];
    if ([...snapshotMap.values()].some(tc => tc.steps.some(step => step.type === 'navigate' && step.url && refusesAddress(step.url, actionPathnames)))) {
      return result({ status: 'blocked', code: 'action_address_not_opened', reason: 'ACTION_LINK_NOT_VISITED', module: moduleName, environment,
        functional_verdict: 'blocked', message: `${ACTION_ADDRESS_MESSAGE}. QAP no la abre aunque el caso esté confirmado.`, desbloquear_con: 'qap_plan' }, true);
    }

    let canonicalRoot: string;
    try {
      canonicalRoot = realpathSync(rootDir);
    } catch {
      canonicalRoot = rootDir;
    }

    // The person is not asked for a run that cannot start.
    const accesses = appSnapshot?.profiles.filter(profile => profile.env_id === activeEnvironment?.env_id) ?? [];
    const withoutSession = (): CallToolResult => {
      const usable = accesses.filter(profile => profile.status !== 'revoked').map(profile => profile.label);
      return result({ status: 'blocked', code: 'structural_session_unavailable', downgraded_to_anonymous: false, module: moduleName,
        message: args.headed ? 'Las pruebas con una sesión guardada no se ejecutan con la ventana del navegador a la vista.'
          : args.profile ? 'No hay una sesión guardada de ese acceso para la dirección exacta de este sistema.'
            : 'Este sistema pide acceso. Indica en profile con cuál se ejecuta la prueba.',
        ...(usable.length && !args.profile ? { accesos: usable } : {}), desbloquear_con: args.profile && !args.headed ? 'qap_start' : 'qap_test' }, true);
    };
    if (this.options.restrictPublicExecution && appProject && appService && envOrigin) {
      if (withSession) {
        const saved = appService.readProfileSession(appProject.project_id, args.profile!);
        if (!saved) return withoutSession();
        const usable = !saved.revoked && saved.session && activeEnvironment ? sessionForOrigin(rootDir, saved, activeEnvironment, envOrigin) : undefined;
        if (saved.expired || (!saved.revoked && !saved.session) || (usable && !usable.signal)) {
          // A session saved without its sign cannot be confirmed later, so it is renewed.
          try { protectedAction(() => appService.expireProfileSession(appProject.project_id, args.profile!)); } catch { /* qap_start checks it again. */ }
          return endedSession(moduleName, environment, args.profile!, rootDir);
        }
        if (!saved.revoked && !usable) return withoutSession();
      } else if (args.headed || accesses.length > 0) return withoutSession();
    }

    const staticAuths = this.options.testAuthorizations ?? [];
    let authorizations: TestNavigationAuthorization[] = [...staticAuths];

    let matchingAuths = authorizations.filter(auth => {
      if (auth.projectRoot) {
        try {
          return realpathSync(auth.projectRoot) === canonicalRoot;
        } catch {
          return false;
        }
      }
      return true; // global policy if no specific projectRoot
    });

    if (appProject && appService) {
      if (admittedExecuteId) {
        const grantedAuth: TestNavigationAuthorization = {
          projectRoot: canonicalRoot,
          allowedOrigins: [envOrigin!],
          allowRedirectsToAllowedOnly: true,
          ...(args.profile && args.profile !== 'admin-user' && args.profile !== 'admin'
            ? { authorizedProfiles: [args.profile] } : {}),
        };
        authorizations = [...authorizations, grantedAuth];
        matchingAuths = [...matchingAuths, grantedAuth];
      } else if (this.options.testAuthorizer && this.options.testAuthorizer.isAvailable?.() !== false && activeModule) {
        const requestedOrigin = envOrigin!;
        const authRes = await this.options.testAuthorizer.requestAuthorization(
          {
            projectRoot: canonicalRoot,
            projectName: appProject.name,
            origin: requestedOrigin,
            moduleName,
            caseCount: snapshotMap.size,
            profileLabel: args.profile,
          },
          context?.signal,
        );
        if (authRes.decision === 'rejected') {
          return result(
            {
              status: 'blocked',
              code: 'test_authorization_rejected',
              module: moduleName,
              environment,
              message: authRes.reason ?? 'Autorización de ejecución rechazada por el usuario.',
              desbloquear_con: 'qap_status',
            },
            true,
          );
        }
        if (authRes.decision === 'cancelled') {
          return result(
            {
              status: 'blocked',
              code: authRes.code ?? 'test_authorization_cancelled',
              module: moduleName,
              environment,
              message: authRes.reason ?? 'Autorización de ejecución cancelada o expirada.',
              desbloquear_con: 'qap_status',
            },
            true,
          );
        }
        if (authRes.decision === 'unavailable') {
          return result(
            {
              status: 'blocked',
              code: 'navigation_not_authorized',
              diagnostic_code: authRes.code,
              module: moduleName,
              environment,
              message: authRes.reason,
              desbloquear_con: 'qap_test', siguiente_accion: EXECUTE_RECOVERY,
            },
            true,
          );
        }

        if (!authRes.allowedOrigins.includes(requestedOrigin) ||
            (args.profile && !authRes.authorizedProfiles?.includes(args.profile))) {
          return result({ status: 'blocked', code: 'test_authorization_scope_mismatch', module: moduleName,
            siguiente_accion: EXECUTE_RECOVERY }, true);
        }
        const approvedOrigins = [requestedOrigin];
        admittedExecuteId = protectedAction(() => appService.authority.grant({
          project_id: appProject.project_id,
          capability: 'execute',
          scope: executeScope,
          granted_by: 'interactive_test_authorizer',
          policy_hash: createHash('sha256').update(approvedOrigins.join('|')).digest('hex'),
        })).grant_id;

        const approvedAuth: TestNavigationAuthorization = {
          projectRoot: canonicalRoot,
          allowedOrigins: approvedOrigins,
          allowRedirectsToAllowedOnly: true,
          ...(authRes.authorizedProfiles ? { authorizedProfiles: authRes.authorizedProfiles } : {}),
        };
        if (this.options.hostTestRegistryPath) {
          protectedAction(() => atomicRecordTestAuthorization(this.options.hostTestRegistryPath!, approvedAuth));
        }
        authorizations = [...authorizations, approvedAuth];
        matchingAuths = [...matchingAuths, approvedAuth];
      }
    }

    if (appProject && !admittedExecuteId) {
      return result({
        status: 'blocked', code: 'execution_authorization_required', module: moduleName, environment,
        message: 'Se requiere permiso explícito de ejecución para el workspace y el entorno activos.',
        desbloquear_con: 'qap_test', siguiente_accion: { ...EXECUTE_RECOVERY, module: moduleName },
      }, true);
    }

    if (authorizations.length === 0) {
      return result(
        {
          status: 'blocked',
          code: 'navigation_not_authorized',
          module: moduleName,
          environment,
          message:
            'No existe una política confiable del host configurada para autorizar la navegación. La ejecución de pruebas sobre la red requiere autorización previa del host.',
          desbloquear_con: 'qap_context_set',
        },
        true
      );
    }

    if (matchingAuths.length === 0) {
      return result(
        {
          status: 'blocked',
          code: 'navigation_not_authorized',
          module: moduleName,
          environment,
          message: `El proyecto en '${rootDir}' no cuenta con autorización de navegación en la política del host.`,
          desbloquear_con: 'qap_context_set',
        },
        true
      );
    }

    const allowedOrigins = Array.from(
      new Set(matchingAuths.flatMap(a => Array.from(a.allowedOrigins ?? [])))
    );

    if (allowedOrigins.length === 0) {
      return result(
        {
          status: 'blocked',
          code: 'navigation_not_authorized',
          module: moduleName,
          environment,
          message: 'La política de navegación del host no contiene orígenes autorizados permitidos.',
          desbloquear_con: 'qap_context_set',
        },
        true
      );
    }

    if (envUrl && !isUrlAllowedByPolicy(envUrl, allowedOrigins)) {
      return result(
        {
          status: 'blocked',
          code: 'navigation_not_authorized',
          module: moduleName,
          environment,
          target_url: envUrl,
          message: `La URL base '${envUrl}' configurada para el entorno '${environment}' no está autorizada por la política de navegación del host.`,
          desbloquear_con: 'qap_context_set',
        },
        true
      );
    }

    // 5. Authentication Security (R2)
    // Absolute ban on admin-user.json
    if (args.profile === 'admin-user' || args.profile === 'admin') {
      // Check if specifically authorized in host policy
      const authorizedProfiles = Array.from(
        new Set(matchingAuths.flatMap(a => Array.from(a.authorizedProfiles ?? [])))
      );
      if (!authorizedProfiles.includes(args.profile)) {
        return result(
          {
            status: 'blocked',
            code: 'unauthorized_profile',
            module: moduleName,
            profile: args.profile,
            message: `El perfil de autenticación '${args.profile}' está restringido o no está autorizado por la política del host.`,
            desbloquear_con: 'qap_status',
          },
          true
        );
      }
    } else if (args.profile) {
      const authorizedProfiles = Array.from(
        new Set(matchingAuths.flatMap(a => Array.from(a.authorizedProfiles ?? [])))
      );
      if (authorizedProfiles.length > 0 && !authorizedProfiles.includes(args.profile)) {
        return result(
          {
            status: 'blocked',
            code: 'unauthorized_profile',
            module: moduleName,
            profile: args.profile,
            message: `El perfil de autenticación '${args.profile}' no está autorizado por la política del host.`,
            desbloquear_con: 'qap_status',
          },
          true
        );
      }
    }

    // Pin the grants admitted for this operation. Never select replacements after navigation.
    const accessScope = { root_path: rootDir };

    const grants = appProject && appService ? {
      access: appService.authority.check(appProject.project_id, 'access', accessScope),
      execute: appService.authority.check(appProject.project_id, 'execute', executeScope),
      login: args.profile ? appService.authority.check(appProject.project_id, 'login', loginScope) : undefined,
    } : undefined;
    const authorityValid = () => {
      if (this.dependencies.validateKnowledgeBinding && (!admitted || !this.dependencies.validateKnowledgeBinding(admitted))) return false;
      if (!grants || !appProject || !appService) return !this.dependencies.validateKnowledgeBinding;
      const currentEnvironment = appService.resumeProject(appProject.project_id, { readOnly: true }).environment;
      if (currentEnvironment?.env_id !== activeEnvironment?.env_id ||
          currentEnvironment?.base_url !== activeEnvironment?.base_url || currentEnvironment?.is_production) return false;
      const valid = (cap: 'access' | 'execute' | 'login', grant: typeof grants.access | undefined, scope: PermissionScope) =>
        !!grant?.allowed && appService.authority.isGrantValid(appProject.project_id, cap, grant.grant.grant_id, scope);
      return grants.access.allowed && grants.access.grant.grant_id === admittedAccessId &&
        grants.execute.allowed && grants.execute.grant.grant_id === admittedExecuteId &&
        (!args.profile || (grants.login?.allowed && grants.login.grant.grant_id === admittedLoginId)) &&
        valid('access', grants.access, accessScope) && valid('execute', grants.execute, executeScope) &&
        (!args.profile || valid('login', grants.login, loginScope));
    };
    if (appService && appProject && !appService.withProjectOperation(authorityValid))
      return result({ status: 'blocked', code: 'operation_grant_revoked' }, true);

    const lifecycle = await storage.getLifecycleState();
    const bound = binding(rootDir, this.dependencies);
    const activeEnvName = appProject && appService ? appService.resumeProject(appProject.project_id).environment?.name : undefined;
    const boundEnvMatches = bound ? (environment === bound.environmentId || activeEnvName === environment) : true;
    if (bound && (!boundEnvMatches || (lifecycle.session?.auth?.profile && lifecycle.session.auth.profile !== args.profile))) return result({ status: 'blocked', code: 'auth_context_mismatch' }, true);
    if (bound && lifecycle.session?.auth?.required && !args.profile) return result({ status: 'blocked', code: 'auth_profile_required' }, true);
    let runnerStorageState: PlaywrightRunnerOptions['storageState'];
    let runnerExtraHeaders: Record<string, string> | undefined;
    let resolvedProfileId: string | undefined = args.profile;

    if (args.profile && appProject && appService) {
      const svcSession = appService.readProfileSession<{
        cookies?: Array<Record<string, unknown>>;
        origins?: Array<Record<string, unknown>>;
      }>(appProject.project_id, args.profile);
      if (svcSession) {
        if (svcSession.revoked) {
          return result(
            {
              status: 'blocked',
              code: 'auth_session_revoked',
              module: moduleName,
              environment,
              profile: args.profile,
              message: `La sesión del perfil '${args.profile}' fue revocada. Nunca se degradará a anónimo; reautentica con 'qap_auth_add'.`,
              desbloquear_con: 'qap_auth_add',
            },
            true,
          );
        }
        if (svcSession.expired || !svcSession.session) {
          if (withSession) return endedSession(moduleName, environment, args.profile, rootDir);
          return result(
            {
              status: 'blocked',
              code: 'auth_session_expired',
              module: moduleName,
              environment,
              profile: args.profile,
              message: `La sesión del perfil '${args.profile}' expiró o no está vigente. Nunca se degradará a anónimo; revalida con 'qap_auth_add'.`,
              desbloquear_con: 'qap_auth_add',
            },
            true,
          );
        }
        const tenantCheck = appService.validateTenantScope(
          appProject.project_id,
          svcSession.profile.tenant_id,
          svcSession.profile.profile_id,
        );
        if (!tenantCheck.ok) {
          return result(
            {
              status: 'blocked',
              code: tenantCheck.code,
              module: moduleName,
              environment,
              profile: args.profile,
              message: tenantCheck.reason,
              desbloquear_con: 'qap_auth_add',
            },
            true,
          );
        }
        if (bound && matchingAuths.some(a => a.authorizedProfiles && a.authorizedProfiles.length > 0)) {
          if (!matchingAuths.some(a => a.authorizedProfiles?.includes(args.profile!))) {
            return result({ status: 'blocked', code: 'unauthorized_profile' }, true);
          }
        }
        resolvedProfileId = svcSession.profile.profile_id;
        runnerStorageState = svcSession.session as PlaywrightRunnerOptions['storageState'];
        if (tenantCheck.tenant_id) {
          runnerExtraHeaders = { 'X-Tenant-Id': tenantCheck.tenant_id };
        }
      } else if (bound) {
        if (!matchingAuths.some(a => a.authorizedProfiles?.includes(args.profile!))) return result({ status: 'blocked', code: 'unauthorized_profile' }, true);
        const profile = await readProfile(args.profile, rootDir);
        const session = new SessionStore(undefined, rootDir).getValidSession(args.profile);
        if (!profile?.verified || profile.application_id !== bound.applicationId || profile.env !== environment || !session) return result({ status: 'blocked', code: 'auth_session_expired' }, true);
      }
    } else if (args.profile && bound) {
      if (!matchingAuths.some(a => a.authorizedProfiles?.includes(args.profile!))) return result({ status: 'blocked', code: 'unauthorized_profile' }, true);
      const profile = await readProfile(args.profile, rootDir);
      const session = new SessionStore(undefined, rootDir).getValidSession(args.profile);
      if (!profile?.verified || profile.application_id !== bound.applicationId || profile.env !== environment || !session) return result({ status: 'blocked', code: 'auth_session_expired' }, true);
    }

    // 6. TOCTOU Snapshot Resolver & Case Approval Gate (R1.6 / R2)
    // Snapshot was preflight-verified and checked against lineaged cases in Step 4a.
    const storageResolver =
      this.options.storageResolver ??
      ((_mod: string, caseId: string) => {
        const tc = snapshotMap.get(caseId) ?? snapshotByCanonical.get(canonicalizeCaseId(caseId));
        if (!tc) {
          return Promise.reject(
            new Error(`El caso de prueba '${caseId}' no forma parte del snapshot verificado.`)
          );
        }
        return Promise.resolve(structuredClone(tc));
      });

    let structuralUrls: string[] | undefined;
    let session: ReturnType<typeof sessionForOrigin>;
    let fixture: { url: string; selector: string; expected: string; caseId: string } | undefined;
    if (this.options.restrictPublicExecution) {
      if (!envOrigin || !appProject || !appService || !bound || !admitted) {
        return result({ status: 'blocked', code: 'execution_authorization_required' }, true);
      }
      if (withSession) {
        const saved = appService.readProfileSession(appProject.project_id, args.profile!);
        session = saved && activeEnvironment && admittedLoginId ? sessionForOrigin(rootDir, saved, activeEnvironment, envOrigin) : undefined;
      }
      if ((!session?.signal) && (args.headed || args.profile || lifecycle.session?.auth?.required || accesses.length > 0)) return withoutSession();
      if (session) {
        if (![...snapshotMap.values()].every(testCase => runsWithSession(testCase, envOrigin))) {
          return result({ status: 'blocked', code: 'session_case_not_allowed', module: moduleName, desbloquear_con: 'qap_plan',
            message: 'Con una sesión guardada, un caso solo puede abrir pantallas de este sistema, esperar y comprobar. No puede leer valores ni ir a otra dirección.' }, true);
        }
        if (!context || context.signal.aborted || !appService.withProjectOperation(authorityValid)) {
          return result({ status: 'blocked', code: 'operation_grant_revoked' }, true);
        }
      } else {
        const pin = this.options.syntheticFixture;
        const [tc] = snapshotMap.values();
        if (pin && pin.projectId === appProject.project_id && environment === 'local' &&
            new URL(envOrigin).hostname === '127.0.0.1' && snapshotMap.size === 1 && tc?.steps.length === 2) {
          const [nav, assertion] = tc.steps;
          const reviewed = appService.listServiceCases(appProject.project_id, moduleName).find(c => c.case_id === tc.id);
          const expected = reviewed?.expectation.expected_outcome;
          if (reviewed?.confirmation_digest && reviewed.confirmation_digest === pin.confirmationDigest &&
              reviewed.oracle_status === 'accredited' && reviewed.expectation.source === 'user' &&
              expected?.trim() && nav?.type === 'navigate' && nav.url && nav.url === pin.url &&
              assertion?.type === 'assert' && assertion.assertion_type === 'contains' &&
              assertion.selector?.trim() && assertion.expected === expected) {
            fixture = { url: nav.url, selector: assertion.selector, expected, caseId: tc.id };
          }
        }
        const navigationUrls = new Set<string>();
        if ([...snapshotMap.values()].some(testCase => {
          if (testCase.steps[0]?.type !== 'navigate' || !testCase.steps.some(step => step.type === 'assert')) return true;
          return testCase.steps.some(step => {
            if (step.type === 'screenshot') return false;
            if (step.type === 'assert') return !step.selector?.trim() ||
              (!fixture && !STRUCTURAL_ASSERTIONS.has(step.assertion_type ?? 'visible'));
            if (step.type !== 'navigate' || !step.url) return true;
            try {
              const url = new URL(step.url);
              if (url.origin !== envOrigin || url.username || url.password || url.search || url.hash || /[{}]/.test(step.url)) return true;
              navigationUrls.add(url.href);
              return false;
            } catch { return true; }
          });
        })) {
          return result({ status: 'blocked', code: 'structural_case_required',
            functional_verdict: 'blocked', capture: 'suppressed' }, true);
        }
        if (!context || context.signal.aborted || !appService.withProjectOperation(authorityValid)) {
          return result({ status: 'blocked', code: 'operation_grant_revoked' }, true);
        }
        if (!fixture) structuralUrls = [...navigationUrls];
      }
    }

    const serviceCasesById = new Map(
      appProject && appService
        ? appService
            .listServiceCases(appProject.project_id, moduleName)
            .map(c => [canonicalizeCaseId(c.case_id), c])
        : [],
    );
    const attemptId = appProject && appService ? this.options.reservedAttemptId ?? `att_${randomUUID().replace(/-/g, '').slice(0, 16)}` : undefined;
    let attemptRecord: ReturnType<NonNullable<typeof appService>['createExecutionAttempt']> | null = null;

    // 8. Safe Runner Execution (R2 / F7 / F8)
    const runner = structuralUrls || session ? new PlaywrightRunner() : this.options.runner ?? new PlaywrightRunner();
    const browserMode = args.headed === true ? 'headed' : 'headless';
    let unevaluatedScript = false;
    let sessionEnded = false;
    // Without the list of passwords to hide there are no images.
    const redact = session && appService && appProject ? await projectRedaction(appService, appProject.project_id, rootDir).catch(() => undefined) : undefined;
    const camera = (page: Page): CoveredImages => redact ? new CoveredCamera(page, envOrigin!, redact) : { opened: () => undefined, take: () => Promise.resolve(undefined) };
    if (session) keepDiscoveryOutOfGit(rootDir);
    const runnerOptions: PlaywrightRunnerOptions = {
      projectRoot: rootDir,
      environment,
      headless: browserMode === 'headless',
      fail_fast: false,
      registerSignalHandlers: false,
      signal: context?.signal,
      allowImplicitAuth: false,
      profile: args.profile,
      storageState: session?.state ?? runnerStorageState,
      extraHTTPHeaders: runnerExtraHeaders,
      storageResolver: structuralUrls || session ? async (mod, id) => {
        const testCase = await storageResolver(mod, id);
        return { ...testCase, steps: testCase.steps.filter(step => step.type !== 'screenshot') };
      } : storageResolver,
      allowedOrigins: (fixture || structuralUrls || session) && envOrigin ? [envOrigin] : allowedOrigins,
      ...(fixture && envOrigin ? {
        interactiveReadOnly: true, structuralNavigationUrls: [fixture.url],
        onUnevaluatedScript: () => { unevaluatedScript = true; },
        recordVideo: this.options.fixtureVideo === true, recordTrace: false, captureFocusedOnAssert: false,
      } : structuralUrls ? {
        // Only the sanitized steps are kept: no image, video, trace or page text.
        interactiveReadOnly: true, structuralNavigationUrls: structuralUrls, structuralScope: true,
        recordVideo: false, recordTrace: false, captureFocusedOnAssert: false,
      } : session?.signal && envOrigin ? {
        readOnlyOrigin: envOrigin, privateSession: { signal: session.signal, onEnded: () => { sessionEnded = true; }, camera },
        recordVideo: false, recordTrace: false, captureFocusedOnAssert: false,
      } : appProject && envOrigin ? { readOnlyOrigin: envOrigin } : {}),
      ...(attemptId ? { attemptId } : {}),
      actionPathnames,
    };

    let executionResult: ExecutionResult;
    let provisional: ProvisionalExecution | undefined;
    try {
      if (appService && appProject && !appService.withProjectOperation(authorityValid))
        return result({ status: 'blocked', code: 'operation_grant_revoked' }, true);
      const plan = { modules: [moduleName], cases: selectedPlanCaseIds, environment };
      if (runner instanceof PlaywrightRunner) {
        provisional = await runner.prepare(plan, runnerOptions);
        executionResult = provisional.result;
      } else {
        // Never run a non-provisional injected implementation for an authorized project.
        if (appService || this.dependencies.validateKnowledgeBinding) return result({ status: 'blocked', code: 'provisional_runner_required' }, true);
        executionResult = await runner.execute(plan, runnerOptions);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return result({ status: 'error', code: 'execution_failed', module: moduleName, environment,
        message: session ? 'QAP no pudo completar la ejecución. No se guardó ningún resultado.' : `Fallo crítico durante la ejecución del runner: ${msg}` }, true);
    }

    if (session && context?.signal?.aborted) {
      if (provisional) discardProvisionalExecution(provisional);
      return result({ status: 'blocked', code: 'operation_grant_revoked' }, true);
    }
    if (session && sessionEnded) {
      // Nothing of this run is kept. The password is never sent from here.
      if (provisional) discardProvisionalExecution(provisional);
      if (session.recent) {
        return result({ status: 'blocked', code: 'auth_session_not_kept', module: moduleName, environment, profile: args.profile, downgraded_to_anonymous: false,
          message: 'El sistema pidió acceso otra vez justo después de entrar. Volver a entrar no lo arregla, así que QAP no reenvía la contraseña. La prueba queda bloqueada, no fallida.',
          desbloquear_con: 'qap_status', siguiente_accion: { tipo: 'decision', tool: 'qap_status',
            descripcion: 'Cuéntale a la persona que el sistema no mantiene la sesión y no repitas la prueba ni el acceso hasta que lo revise.' } }, true);
      }
      try { protectedAction(() => appService!.expireProfileSession(appProject!.project_id, args.profile!)); } catch { /* qap_start checks it again. */ }
      return endedSession(moduleName, environment, args.profile!, rootDir);
    }

    if (structuralUrls && context?.signal?.aborted) {
      if (provisional) discardProvisionalExecution(provisional);
      return result({ status: 'blocked', code: 'operation_grant_revoked' }, true);
    }
    if (structuralUrls && (executionResult.result === 'error' || executionResult.summary.total === 0 ||
        executionResult.summary.not_run === executionResult.summary.total)) {
      if (provisional) discardProvisionalExecution(provisional);
      return result({
        status: 'error', code: 'structural_execution_unavailable', structural_result: 'indeterminate',
        functional_verdict: 'error', capture: 'suppressed',
        cases: executionResult.cases.map(({ id, result }) => ({ id, structural_result: result })),
      }, true);
    }

    const publishExecution = async (): Promise<CallToolResult> => {
    if (appService && appProject && !authorityValid()) {
      if (provisional) { discardProvisionalExecution(provisional); provisional = undefined; }
      return result({ status: 'blocked', code: 'operation_grant_revoked' }, true);
    }
    if (appProject) {
      const actualIds = new Set(executionResult.cases.map(testCase => canonicalizeCaseId(testCase.id)));
      if (actualIds.size !== snapshotMap.size || [...snapshotMap.keys()].some(id => !actualIds.has(canonicalizeCaseId(id)))) {
        return result({ status: 'error', code: 'execution_case_set_mismatch', module: moduleName, environment,
          desbloquear_con: 'qap_plan' }, true);
      }
      const reviewed = await verifyCaseApproval(rootDir, moduleName, [...snapshotMap.values()], this.dependencies,
        { structuralOnly });
      if (!reviewed.allowed || reviewed.request_digest !== approval.request_digest) {
        return result({ status: 'blocked', code: reviewed.allowed ? 'case_approval_changed' : reviewed.code,
          module: moduleName, environment, desbloquear_con: 'qap_plan',
          siguiente_accion: { ...ORACLE_RECOVERY, module: moduleName } }, true);
      }
      if (!authorityValid()) return result({ status: 'blocked', code: 'operation_grant_revoked' }, true);
    }
    if (appService) {
      try {
        appService.assertNoLineagedCaseIds(
          executionResult.cases.map(c => c.id),
          'test_handler',
        );
      } catch (err) {
        if (err instanceof LineagedCaseError) {
          if (attemptRecord) {
            appService.finalizeExecutionAttempt({
              attemptId: attemptRecord.attempt_id,
              technicalError: {
                code: err.code,
                message: 'El runner devolvió un caso protegido por linaje.',
              },
            });
          }
          return result({ status: 'blocked', code: err.code, ...err.details }, true);
        }
        throw err;
      }
    }

    // 9. Honest Infrastructure Error Isolation (R2 / R4)
    if (
      executionResult.result === 'error' &&
      executionResult.cases.some(
        c => c.result === 'not_run' && c.not_run_reason?.toLowerCase().includes('infraestructura')
      )
    ) {
      if (attemptRecord && appService) {
        appService.finalizeExecutionAttempt({
          attemptId: attemptRecord.attempt_id,
          executionResult,
          technicalError: {
            code: 'browser_not_available',
            message:
              executionResult.cases[0]?.not_run_reason ??
              'Error de infraestructura: el navegador Chromium no está disponible.',
          },
        });
      }
      return result(
        {
          status: 'blocked',
          code: 'browser_not_available',
          module: moduleName,
          environment,
          ...(attemptRecord ? { attempt_id: attemptRecord.attempt_id } : {}),
          message:
            executionResult.cases[0]?.not_run_reason ??
            'Error de infraestructura: el navegador Chromium no está disponible.',
          desbloquear_con: 'qap_status',
          execution: executionResult,
        },
        true
      );
    }

    // 10. Authentic Result Schema Validation and Persistence (R2 / F9)
    // Strictly validate against execution-result.schema.json
    const validator = new SchemaValidator();
    const schemaValidation = validator.validateExecutionResult(executionResult);
    if (!schemaValidation.valid) {
      // Never persist or report an execution that violates the canonical schema.
      // In particular, an invalid execution_id must never reach filesystem paths.
      if (attemptRecord && appService) {
        appService.finalizeExecutionAttempt({
          attemptId: attemptRecord.attempt_id,
          technicalError: {
            code: 'invalid_execution_result',
            message: 'El runner devolvió un resultado incompatible con el esquema canónico.',
          },
        });
      }
      return result(
        {
          status: 'error',
          code: 'invalid_execution_result',
          module: moduleName,
          environment,
          ...(attemptRecord ? { attempt_id: attemptRecord.attempt_id } : {}),
          message: 'El runner devolvió un resultado incompatible con el esquema canónico. No se guardó ninguna ejecución.',
          desbloquear_con: 'qap_status',
        },
        true
      );
    }

    if (!isInternallyConsistentExecution(executionResult, { module: moduleName, environment })) {
      if (attemptRecord && appService) {
        appService.finalizeExecutionAttempt({
          attemptId: attemptRecord.attempt_id,
          technicalError: {
            code: 'inconsistent_execution_result',
            message: 'El resultado devuelto por el runner es internamente inconsistente.',
          },
        });
      }
      return result(
        {
          status: 'error',
          code: 'inconsistent_execution_result',
          module: moduleName,
          environment,
          ...(attemptRecord ? { attempt_id: attemptRecord.attempt_id } : {}),
          message: 'El resultado devuelto por el runner no corresponde al módulo/entorno o sus conteos y estados son inconsistentes. No se guardó evidencia.',
          desbloquear_con: 'qap_status',
        },
        true
      );
    }

    if (fixture && attemptId) {
      const verdict = evaluateFixtureEffect(fixture, attemptId, executionResult);
      if (unevaluatedScript) {
        return result({ status: 'blocked', code: 'javascript_not_evaluated',
          functional_verdict: 'indeterminate' }, true);
      }
      if (verdict !== 'passed' && verdict !== 'failed') {
        return result({ status: verdict === 'error' ? 'error' : 'blocked',
          code: verdict === 'error' ? 'fixture_execution_error' : 'execution_evidence_missing',
          functional_verdict: verdict }, true);
      }
    }
    const inDoubt = executionResult.cases.filter(item => item.not_run_reason === RULE_IN_DOUBT);
    const confirmRules = inDoubt.length ? { reglas_por_confirmar: inDoubt.map(item => ({ case_id: item.id, titulo: item.title })),
      siguiente_accion: { tipo: 'decision', tool: 'qap_plan', module: moduleName,
        descripcion: 'Estos casos no tienen veredicto: lo esperado solo aparece como parte de otro texto, o está escondido. No los cuentes como aprobados ni como fallos del sistema. ' +
          'Pregunta a la persona qué debe leerse en esa pantalla y regístralo con case_workflow decide_oracles. No lo respondas tú. Después aprueba el caso y repítelo.' } } : {};
    if (attemptId && executionResult.summary.passed + executionResult.summary.failed === 0) {
      return result({ status: 'blocked', code: 'no_cases_executed', module: moduleName, environment,
        cases: executionResult.cases, desbloquear_con: 'qap_plan',
        siguiente_accion: { tipo: 'trabajo', tool: 'qap_plan', module: moduleName,
          descripcion: 'Revisa los motivos de bloqueo de cada caso y recupera un plan ejecutable.' }, ...confirmRules }, true);
    }
    if (attemptId && (
      !provisional ||
      !fixture && !structuralUrls && !session && !hasPhysicalVerdictEvidence(provisional.provisionalRoot, attemptId, executionResult)
    )) {
      return result({
        status: 'blocked', code: 'execution_evidence_missing', module: moduleName, environment,
        message: 'No se publicó un veredicto. Revisa la captura de la traza Chromium del intento y vuelve a ejecutar mediante qap_test.',
        desbloquear_con: 'qap_status',
        siguiente_accion: { tipo: 'trabajo', tool: 'qap_status',
          descripcion: 'Revisa la disponibilidad de Chromium y de la captura de evidencia antes de reintentar.' },
      }, true);
    }

    const executionId = executionResult.execution_id;
    // Schema v1 declares execution_id as a free-form string. Storage uses it in a
    // filesystem path; enforce a safe basename before any persistence attempt.
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(executionId)) {
      if (attemptRecord && appService) {
        appService.finalizeExecutionAttempt({
          attemptId: attemptRecord.attempt_id,
          technicalError: {
            code: 'invalid_execution_id',
            message: 'El identificador de ejecución no es seguro para persistencia.',
          },
        });
      }
      return result(
        {
          status: 'error',
          code: 'invalid_execution_id',
          module: moduleName,
          environment,
          ...(attemptRecord ? { attempt_id: attemptRecord.attempt_id } : {}),
          message: 'El identificador de ejecución no es seguro para persistencia. No se guardó ninguna ejecución.',
        },
        true
      );
    }

    const usedProvisional = Boolean(provisional);
    const runtimeRunId = attemptId ?? executionId;

    if (appProject && appService) {
      appService.reconcileCommittedProjectExecutions(appProject.project_id, canonicalRoot);
    }

    const stagedCases = [...snapshotMap.values()].map(c => {
      const svc = serviceCasesById.get(canonicalizeCaseId(c.id));
      return {
        case_id: c.id,
        version: svc?.version ?? 1,
        requirement_id: svc?.requirement_id ?? c.source_rule_id ?? null,
        requirement_revision: svc?.requirement_revision ?? 1,
        title: c.name ?? svc?.title ?? c.id,
      };
    });

    const mcpFinalization: ProvisionalMcpFinalization = {
      executionId,
      ...(attemptId ? { attemptId } : {}),
      moduleName,
      environment,
      ...(appProject ? { projectId: appProject.project_id } : {}),
      envId: appSnapshot?.environment?.env_id ?? environment,
      profileId: resolvedProfileId ?? null,
      cases: stagedCases,
      ...(approval.request_digest
        ? {
            trace: {
              case_approval_digest: approval.request_digest,
              requirements: approval.requirements,
              cases: [...snapshotMap.values()].map(c => ({ id: c.id, source_rule_id: c.source_rule_id })),
            },
          }
        : {}),
    };

    if (provisional) {
      provisional = stageProvisionalMcpFinalization(provisional, mcpFinalization);
    }

    if (appProject && appService && attemptId) {
      attemptRecord = appService.createExecutionAttempt({
        projectId: appProject.project_id,
        moduleKey: moduleName,
        envId: appSnapshot?.environment?.env_id ?? environment,
        profileId: resolvedProfileId ?? null,
        attemptId,
        executionId,
        cases: stagedCases,
      });
      appService.markAttemptRunning(attemptRecord.attempt_id);
    }

    if (attemptRecord && !executionResult.attempt_id) {
      executionResult = {
        ...executionResult,
        attempt_id: attemptRecord.attempt_id,
      };
    }

    if (provisional) {
      try {
        executionResult = publishProvisionalExecution(provisional, {
          deferPendingCleanup: true,
          mcp: mcpFinalization,
        });
      } catch (err) {
        if (!isPostCommitPublicationError(err)) {
          if (attemptRecord && appService) {
            appService.discardUncommittedAttempt(attemptRecord.attempt_id);
          }
          if (provisional) {
            discardProvisionalExecution(provisional);
            provisional = undefined;
          }
          return result({ status: 'error', code: 'execution_not_persisted', message: String(err) }, true);
        }

        const postCommitResult = err.executionResult;
        provisional = undefined;
        try {
          await storage.saveExecutionResult(executionId, postCommitResult);
        } catch {
          // Best-effort; recovery will repair from pending marker
        }
        if (approval.request_digest) {
          try {
            await storage.writeJson(`.qa/executions/${executionId}.trace.json`, {
              execution_id: executionId,
              ...(attemptRecord ? { attempt_id: attemptRecord.attempt_id } : {}),
              case_approval_digest: approval.request_digest,
              requirements: approval.requirements,
              cases: [...snapshotMap.values()].map(c => ({ id: c.id, source_rule_id: c.source_rule_id })),
              ...(postCommitResult.artifacts ? { artifacts: postCommitResult.artifacts } : {}),
              ...(postCommitResult.timeline ? { timeline: postCommitResult.timeline } : {}),
            });
          } catch {
            // Best-effort
          }
        }
        try {
          await storage.appendHistory(moduleName, {
            execution_id: executionId,
            timestamp: postCommitResult.finished_at,
            result: postCommitResult.result,
            summary: postCommitResult.summary,
            ...(postCommitResult.scope ? { scope: postCommitResult.scope } : {}),
          });
        } catch {
          // Best-effort
        }
        if (attemptRecord && appService) {
          appService.markAttemptFinalizationPending(
            attemptRecord.attempt_id,
            executionId,
            err instanceof Error ? err.message : String(err),
          );
        }
        return result(
          {
            status: 'partial',
            code: 'execution_finalization_pending',
            module: moduleName,
            environment,
            execution_id: executionId,
            ...(attemptId ? { attempt_id: attemptId } : {}),
            execution_saved: true,
            committed: true,
            finalization_pending: true,
            result: postCommitResult.result,
            summary: postCommitResult.summary,
            message:
              'La ejecución quedó confirmada en SQLite; la finalización de comprobantes o metadatos quedó pendiente de recuperación sin relanzar el navegador.',
            desbloquear_con: 'qap_status',
          },
          true,
        );
      }
    }

    try {
      await storage.saveExecutionResult(executionId, executionResult);

    } catch {
      if (usedProvisional) {
        markProvisionalPublicationInterrupted(rootDir, runtimeRunId, 'execution_not_persisted');
        provisional = undefined;
        if (attemptRecord && appService) {
          appService.markAttemptFinalizationPending(
            attemptRecord.attempt_id,
            executionId,
            'Fallo al guardar el resultado de ejecución en disco tras confirmar SQLite.',
          );
        }
        return result(
          {
            status: 'partial',
            code: 'execution_finalization_pending',
            module: moduleName,
            environment,
            execution_id: executionId,
            ...(attemptRecord ? { attempt_id: attemptRecord.attempt_id } : {}),
            execution_saved: false,
            committed: true,
            finalization_pending: true,
            result: executionResult.result,
            summary: executionResult.summary,
            message:
              'La ejecución quedó confirmada en SQLite; falló la escritura de metadatos en disco y quedó pendiente de recuperación.',
            desbloquear_con: 'qap_status',
          },
          true,
        );
      }
      if (attemptRecord && appService) {
        appService.finalizeExecutionAttempt({
          attemptId: attemptRecord.attempt_id,
          technicalError: {
            code: 'execution_not_persisted',
            message: 'Fallo al guardar el resultado de ejecución en disco.',
          },
        });
      }
      return result(
        {
          status: 'error',
          code: 'execution_not_persisted',
          module: moduleName,
          environment,
          ...(attemptRecord ? { attempt_id: attemptRecord.attempt_id } : {}),
          message: 'La ejecución terminó, pero no se pudo guardar su resultado. No se acreditó como ejecución persistida.',
          desbloquear_con: 'qap_status',
        },
        true
      );
    }

    let traceRelPath: string | null = null;
    if (approval.request_digest) {
      traceRelPath = '.qa/executions/' + executionId + '.trace.json';
      try {
        await storage.writeJson(traceRelPath, {
          execution_id: executionId,
          ...(attemptRecord ? { attempt_id: attemptRecord.attempt_id } : {}),
          browser_mode: browserMode,
          case_approval_digest: approval.request_digest,
          requirements: approval.requirements,
          cases: [...snapshotMap.values()].map(c => ({ id: c.id, source_rule_id: c.source_rule_id })),
          ...(executionResult.artifacts ? { artifacts: executionResult.artifacts } : {}),
          ...(executionResult.timeline ? { timeline: executionResult.timeline } : {}),
        });
      } catch {
        if (usedProvisional) {
          markProvisionalPublicationInterrupted(rootDir, runtimeRunId, 'execution_trace_not_persisted');
          provisional = undefined;
          if (attemptRecord && appService) {
            appService.markAttemptFinalizationPending(
              attemptRecord.attempt_id,
              executionId,
              'Fallo al persistir la trazabilidad tras confirmar SQLite.',
            );
          }
        } else if (attemptRecord && appService) {
          appService.finalizeExecutionAttempt({
            attemptId: attemptRecord.attempt_id,
            executionResult,
            rawExecutionPath: `.qa/executions/${executionId}.json`,
            tracePath: null,
          });
        }
        return result(
          {
            status: 'partial',
            code: 'execution_trace_not_persisted',
            execution_id: executionId,
            ...(attemptRecord ? { attempt_id: attemptRecord.attempt_id } : {}),
            execution_saved: true,
            trace_saved: false,
            summary: executionResult.summary,
            message:
              'La ejecución está guardada; falta persistir su trazabilidad. No reejecutar el navegador implícitamente.',
            desbloquear_con: 'qap_report',
          },
          true,
        );
      }
    }

    if (attemptRecord && appService) {
      appService.finalizeExecutionAttempt({
        attemptId: attemptRecord.attempt_id,
        executionResult,
        rawExecutionPath: `.qa/executions/${executionId}.json`,
        tracePath: traceRelPath,
      });
    }

    try {
      await storage.appendHistory(moduleName, {
        execution_id: executionId,
        timestamp: executionResult.finished_at,
        result: executionResult.result,
        summary: executionResult.summary,
        ...(executionResult.scope ? { scope: executionResult.scope } : {}),
      });
    } catch {
      if (usedProvisional) {
        markProvisionalPublicationInterrupted(rootDir, runtimeRunId, 'execution_history_not_persisted');
        provisional = undefined;
      }
      // A report can use the saved execution, but the history is incomplete.
      // Do not claim full success or retry the browser execution implicitly.
      return result(
        {
          status: 'partial',
          code: 'execution_history_not_persisted',
          module: moduleName,
          environment,
          execution_id: executionId,
          ...(attemptRecord ? { attempt_id: attemptRecord.attempt_id } : {}),
          execution_saved: true,
          history_saved: false,
          result: executionResult.result,
          summary: executionResult.summary,
          message: 'El resultado se guardó, pero falló la actualización del historial.',
          desbloquear_con: 'qap_status',
        },
        true
      );
    }

    if (provisional) {
      completeProvisionalPublication(provisional, runtimeRunId);
      provisional = undefined;
    }

    const canonicalExecutionSummary =
      appProject && appService ? appService.getExecutionSummary(appProject.project_id, moduleName, attemptId) : undefined;

    // Note: NEVER create automated ConformityAssessment in SQLite (enforced by design).

    if (executionResult.result === 'error') {
      // Unlike a failed product assertion, a critical runner error is not
      // a completed functional evaluation. Keep its persisted evidence visible
      // while marking the MCP call as unsuccessful.
      return result(
        {
          status: 'error',
          code: 'runner_execution_error',
          module: moduleName,
          environment,
          execution_id: executionId,
          ...(attemptRecord ? { attempt_id: attemptRecord.attempt_id } : {}),
          ...(canonicalExecutionSummary ? { canonical_execution_summary: canonicalExecutionSummary } : {}),
          summary: executionResult.summary,
          message: 'La ejecución se interrumpió. El resultado y los casos no ejecutados quedaron registrados sin acreditar conformidad.',
          desbloquear_con: 'qap_status',
        },
        true
      );
    }

    if (structuralUrls) {
      return result({
        status: 'completed',
        code: 'structural_observation',
        structural_result: executionResult.result,
        functional_verdict: 'indeterminate',
        capture: 'suppressed',
        module: moduleName,
        environment,
        execution_id: executionId,
        ...(attemptRecord ? { attempt_id: attemptRecord.attempt_id } : {}),
        cases: executionResult.cases.map(({ id, result }) => ({ id, structural_result: result })),
        siguiente_accion: { tipo: 'trabajo', tool: 'qap_report', executionId,
          descripcion: 'Genera el informe de esta comprobación de estructura. No acredita un veredicto funcional.' },
      });
    }

    // 11. Final Structured MCP Response (Distinguishing PASS, FAIL, PARTIAL)
    return result({
      status: executionResult.result === 'passed' ? 'success' : 'completed',
      ...(session ? coveredImages(executionResult) : {}),
      ...(fixture ? { functional_verdict: executionResult.result === 'passed' ? 'pass' : 'fail',
        scope: 'functional_effect', evidence: 'assertion_timeline' } : {}),
      result: executionResult.result,
      browser_mode: browserMode,
      module: moduleName,
      environment,
      execution_id: executionId,
      ...(attemptRecord ? { attempt_id: attemptRecord.attempt_id } : {}),
      ...(canonicalExecutionSummary ? { canonical_execution_summary: canonicalExecutionSummary } : {}),
      ...(executionResult.artifacts ? { artifacts: executionResult.artifacts } : {}),
      ...(executionResult.timeline ? { timeline: executionResult.timeline } : {}),
      summary: executionResult.summary,
      ...(executionResult.cases.some(stoppedAfterChanges) ? { code: 'stopped_after_changes',
        message: 'Una prueba se detuvo en un paso previo después de pasos que pueden haber cambiado datos. Cuéntalo así y revisa el sistema antes de repetirla: no digas que no se ejecutó nada.' }
        : executionResult.cases.some(blockedByPriorStep) ? { code: 'previous_step_blocked',
        ...(onlyBlocked(executionResult) ? { status: 'blocked', result: 'blocked' } : {}), desbloquear_con: 'qap_discover',
        message: 'Un paso previo no se completó. Los casos que dependían de él quedan bloqueados, no fallidos. Revisa si esa pantalla cambió; si cambió, explora solo esa y corrige el caso del que salió el paso.' } : {}),
      cases: executionResult.cases,
      ...(attemptRecord ? { siguiente_accion: { tipo: 'trabajo', tool: 'qap_report', executionId,
        descripcion: 'Genera el informe de esta ejecución registrada con QAP.' } } : {}),
      ...confirmRules,
      started_at: executionResult.started_at,
      finished_at: executionResult.finished_at,
    });
    };
    try { return await (appService && appProject ? appService.withProjectOperation(publishExecution) : publishExecution()); }
    finally { if (provisional) discardProvisionalExecution(provisional); }
  }
}
