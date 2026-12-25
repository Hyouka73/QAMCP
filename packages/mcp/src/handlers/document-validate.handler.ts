import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import type { CapabilityRuntime } from '../capability-runtime.js';
import type { IMcpToolHandler, McpInvocationContext } from '../dispatcher.js';
import type { DocumentValidation, DocumentValidationInput } from '../ports/index.js';

import { boundedText, jsonWithin, matchesAction, onlyKeys } from './capability-arguments.js';
import {
  BAD_REQUEST, cancelled, classifyFileFailure, failed, notAvailable, operator, orOmitted, success, TECHNICAL_ERROR, type FailureClass,
} from './capability-response.js';
import { definition, isObject, projectRoot, type StateDependencies } from './state-services.js';

const CAPABILITY = 'document_validation';
const KINDS = ['pdf', 'xlsx', 'csv'];
const ASSERTION_TYPES = [
  'pdf.textContains', 'pdf.textAbsent', 'pdf.textOrder', 'pdf.textMatches', 'pdf.pageCount', 'pdf.metadata',
  'sheet.names', 'sheet.dimensions', 'sheet.headers', 'sheet.cell', 'sheet.number', 'sheet.noFormulaErrors', 'sheet.schema', 'csv.wellFormed',
];
const CSV_VALUES: Readonly<Record<string, (value: unknown) => boolean>> = {
  delimiter: (value) => typeof value === 'string' && value.length === 1, // puede ser un tabulador
  encoding: (value) => value === 'utf-8' || value === 'windows-1252' || value === 'utf-16le',
  decimalSeparator: (value) => value === '.' || value === ',',
  thousandsSeparator: (value) => value === '.' || value === ',' || value === ' ',
};

export function validateDocumentArguments(args: unknown): boolean {
  if (!matchesAction(args, { validate: { required: ['path', 'kind', 'assertions'], optional: ['csv'] } })) return false;
  const { path, kind, assertions, csv } = args;
  if (!boundedText(path, 1_024) || typeof kind !== 'string' || !KINDS.includes(kind)) return false;
  if (!Array.isArray(assertions) || assertions.length < 1 || assertions.length > 1_000) return false;
  if (!assertions.every(isAssertion) || !jsonWithin(assertions, 262_144)) return false;
  return csv === undefined || (kind === 'csv' && onlyKeys(csv, Object.keys(CSV_VALUES)) &&
    Object.entries(csv).every(([key, value]) => CSV_VALUES[key](value)));
}

/** Los campos propios de cada tipo los valida el evaluador (`ASSERTION_INVALID`). */
function isAssertion(value: unknown): boolean {
  return isObject(value) && typeof value.type === 'string' && ASSERTION_TYPES.includes(value.type) &&
    (value.id === undefined || boundedText(value.id, 200));
}

export class DocumentValidateHandler implements IMcpToolHandler {
  readonly definition = definition('qap_document_validate');

  constructor(private readonly dependencies: StateDependencies, private readonly runtime: CapabilityRuntime) {}

  validateArguments(args: unknown): boolean {
    return validateDocumentArguments(args);
  }

  async execute(raw: unknown, { signal }: McpInvocationContext): Promise<CallToolResult> {
    const root = projectRoot(raw, this.dependencies, true);
    const availability = this.runtime.availability(root, CAPABILITY);
    if (availability !== 'available') return notAvailable(CAPABILITY, availability);
    const { documentValidation } = this.runtime.ports(root);
    const scope = this.runtime.signalFor(root, signal);
    const turn = await this.runtime.enterDocuments(scope);
    if (turn === 'cancelled') return cancelled(CAPABILITY, true);
    if (turn === 'queue_full') {
      return failed(classify('document_evaluation_queue_full'),
        { capability: CAPABILITY, code: 'document_evaluation_queue_full', message: 'Hay demasiadas evaluaciones de documentos en curso.' });
    }
    try {
      const { path, kind, assertions, csv } = raw as Record<string, unknown>;
      const validated = await documentValidation.validate(
        { path, kind, assertions, ...(csv === undefined ? {} : { csv }) } as DocumentValidationInput);
      if (scope.aborted) return cancelled(CAPABILITY, true);
      if (validated.ok) return describe(validated.value);
      const { failure } = validated;
      if (failure.code === 'capability_unavailable') return notAvailable(CAPABILITY, failure.reason);
      if (failure.code === 'document_evaluation_closed') return cancelled(CAPABILITY, true);
      return failed(classify(failure.code), { capability: CAPABILITY, ...failure, hidden: [root] });
    } finally {
      turn();
    }
  }
}

function describe(validation: DocumentValidation): CallToolResult {
  const { workspacePath, verdict, code, reason, counts, qap, assertions, unresolved, evidence } = validation;
  const body = {
    workspace_path: workspacePath, verdict, verdict_code: code, reason, counts, qap,
    assertions: assertions.map((assertion) => ({
      ...assertion, expected: orOmitted(assertion.expected), actual: orOmitted(assertion.actual), location: orOmitted(assertion.location),
    })),
    unresolved,
    // Sin el JSON: es determinista, así que repetir la llamada sobre el mismo archivo da el mismo hash.
    evidence: { sha256: evidence.sha256 },
  };
  const lists = ['assertions', 'unresolved'];
  if (verdict !== 'ERROR') return success('validate', body, lists);
  return failed(TECHNICAL_ERROR, {
    capability: CAPABILITY, code: 'document_not_evaluable', message: reason ?? 'El documento no se pudo evaluar.', extra: { action: 'validate', ...body },
  }, lists);
}

function classify(code: string): FailureClass {
  switch (code) {
    case 'document_request_invalid':
      return BAD_REQUEST;
    case 'document_evaluation_queue_full':
      return { status: 'blocked', category: 'technical_error', retryable: true };
    case 'document_isolation_unavailable':
      return { status: 'blocked', category: 'technical_error', retryable: false, unlock: operator('Reinstala o recompila @qap/mcp: falta el proceso que evalúa documentos.') };
    default:
      return classifyFileFailure(code) ?? TECHNICAL_ERROR;
  }
}
