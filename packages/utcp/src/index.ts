// @qap/utcp - Librería interna de invocación tipada. No expone servidor MCP ni binario.
export { UtcpError, type UtcpErrorCode } from './errors.js';
export { canonicalJson, sha256Hex, type JsonObject, type JsonValue } from './json.js';
export { assertSupportedSchema, validateAgainstSchema, type SchemaViolation, type ValidationOptions } from './schema-validator.js';
export { isCredentialName } from './sensitive-names.js';
export type { ParsedJson, UnsafeInteger } from './parsed-json.js';
export {
  CONTRACT_SCHEMA_VERSION,
  hashContract,
  normalizeContract,
  type CliArgToken,
  type CliContract,
  type CliInvocation,
  type ContractOrigin,
  type HttpContract,
  type HttpInvocation,
  type HttpMethod,
  type HttpParam,
  type UtcpContract,
} from './contracts.js';
export { ContractRegistry, type ContractLookup, type ContractRevision } from './registry.js';
export type { DiscoveryNotice, DiscoveryOptions, DiscoveryResult, OutputNotValidatedReason, RejectedContract } from './parsers/discovery.js';
export { parseUtcpManual } from './parsers/utcp-manual.js';
export { parseOpenApi, type OpenApiOptions } from './parsers/openapi.js';
export { parseCliDefinition, type CliArgTemplate, type CliDefinition } from './parsers/cli-definition.js';
export {
  compileDestinationPolicy,
  evaluateAddresses,
  evaluateDestination,
  evaluateRedirect,
  evaluateUrl,
  type DestinationDecision,
  type DestinationPolicy,
  type DestinationPolicyInput,
  type DnsResolver,
  type GuardAllowCode,
  type GuardBlockCode,
  type GuardVerdict,
  type RedirectContext,
  type RedirectDecision,
} from './guard/destination-guard.js';
export { classifyAddress, type AddressClass } from './guard/ip.js';
export {
  ACCREDITATION_NOTICE,
  UTCP_ACCREDITATION,
  type CapturedText,
  type CliEvidence,
  type ContractRef,
  type ContractViolationCode,
  type ExecutionErrorCode,
  type ExecutionEvidence,
  type ExecutionOutput,
  type HttpEvidence,
  type RedactionSummary,
  type RedirectHop,
  type Timing,
  type UtcpAccreditation,
  type UtcpExecutionResult,
  type WithheldCliEvidence,
  type WithheldEvidence,
  type WithheldHttpEvidence,
} from './execution/result.js';
export { systemClock, type UtcpClock } from './execution/support.js';
export type { CliCommand } from './execution/cli-executor.js';
export {
  createUtcpEngine,
  type DiscoverySource,
  type ExecutionRequest,
  type OutputValidation,
  type UtcpEngine,
  type UtcpEngineOptions,
  type UtcpPolicy,
  type WithholdResponse,
} from './engine.js';
