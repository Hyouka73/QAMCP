// @qap/mcp - MCP Server & Tool Provider
export * from './server.js';
export * from './dispatcher.js';
export { callLocalQapTool, withLocalQapClient } from './local-client.js';
export type { StateDependencies, ProjectKnowledgeBinding } from './handlers/state-services.js';
export { registerMcpProject } from './register.js';
export { MCP_REGISTER_CLIENTS, isMcpRegisterClient } from './register.js';
export type { RegisterMcpOptions, McpRegisterClient } from './register.js';
export { handleInterviewTools } from './tools/interview-tools.js';
export { handleGapReportTools } from './tools/gap-report-tools.js';

export { DiscoveryHandler, type DiscoveryAuthorization } from './handlers/discovery.handler.js';
export { ModuleObservationBridge, type ModuleBinding, type AssociationReceipt } from './handlers/module-observation-bridge.js';
export { CanonicalInterviewService, INTERVIEW_CATEGORY_MAPPING, type IHumanReviewGateway,
  type HumanReviewRequest, type HumanReviewDecision, type RequirementProposal } from './handlers/canonical-interview-service.js';
export { SqliteInterviewDraftStore, InterviewDraftError, type IInterviewDraftStore,
  type SqliteInterviewDraftOptions, type InterviewScope, type InterviewDraftSnapshot } from './handlers/interview-draft-store.js';

export { HostReviewQueue } from './host-review.js';

export { SqliteModuleClosureStore } from './handlers/module-closure-store.js';

export * from './workspace-authorizer.js';
export * from './discovery-authorizer.js';
export * from './application/index.js';
export { ProjectHandler } from './handlers/project.handler.js';
export { computeModuleSemanticHash } from './handlers/module-operations.js';
export { isSensitiveModuleVariableName, REDACTED_MODULE_VARIABLE, redactModuleVariableValue } from '@qap/shared';
export { resolveOrProvisionHostSessionKey } from './host-session-key.js';
export { acknowledgeProjectInitialization, acquireProjectOperation, assertProjectOperation, withProjectOperation, ProjectOperationError, localProjectResetOptions, ProjectReset, readProjectResetState, resetHostDirectory } from './project-reset.js';
export { windowsProjectResetAuthorizer } from './project-reset-dialog.js';

export type { ProjectOperationContext, ProjectOperationRelease } from './project-reset.js';
export { warnTcpConnectCrash } from './node-tcp-crash.js';
export { WorkspaceBootstrap } from './workspace-bootstrap.js';
export {
  WorkspaceContextManager,
  type AvailableWorkspaceOption,
  type HostRootsSnapshot,
  type InteractionContext,
  type WorkspaceResolutionResult,
} from './workspace-context-manager.js';

export * from './ports/index.js';
export { PermissionStore, type PermissionDecision, type PermissionScope } from './roles/permission-store.js';
export { authorizeEffect, type EffectAction, type EffectDecision } from './roles/effect-gate.js';
export { projectDirectory, registeredScope, type ProjectDirectory } from './roles/project-directory.js';
export { EFFECTS, QAP_ROLES, parseRole, type Effect, type QapRole } from './roles/policy.js';
