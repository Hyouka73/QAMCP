export {
  createCapabilityPorts,
  type CapabilityAvailability,
  type CapabilityPorts,
  type CapabilityPortsConfig,
  type CapabilityPortsDependencies,
} from './capability-ports.js';
export type { CapabilityName, CapabilityUnavailable, PortFailure, PortResult } from './result.js';
export type { ConfinedReadCode, ConfinementCode } from './workspace-confinement.js';
export { DEFAULT_ISOLATION_LIMITS, type DocumentIsolationLimits, type IsolationFailureCode } from './document-isolation.js';
export type {
  UtcpContractCandidate,
  UtcpContractDiscovery,
  UtcpDestinationCheck,
  UtcpFailureCode,
  UtcpHostConfig,
  UtcpImmediateData,
  UtcpInvocation,
  UtcpPersistableEvidence,
  UtcpPort,
  UtcpRegisteredContract,
  UtcpRejectedTool,
} from './utcp-port.js';
export type {
  MobileArtifact,
  MobileAutomationPort,
  MobileCompiledPlan,
  MobileFailureCode,
  MobileHierarchyCapture,
  MobileHostConfig,
  MobileNode,
  MobileScreenCapture,
} from './mobile-automation-port.js';
export type {
  DocumentAssertionOutcome,
  DocumentValidation,
  DocumentValidationFailureCode,
  DocumentValidationHostConfig,
  DocumentValidationInput,
  DocumentValidationPort,
  UnresolvedAssertion,
} from './document-validation-port.js';
