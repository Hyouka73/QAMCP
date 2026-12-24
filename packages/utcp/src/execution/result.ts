import type { ContractRevision } from '../registry.js';
import type { GuardBlockCode, GuardVerdict } from '../guard/destination-guard.js';
import type { UnsafeInteger } from '../parsed-json.js';
import type { SchemaViolation } from '../schema-validator.js';

/**
 * Regla normativa: un contrato UTCP acredita invocación y preparación de datos, nunca un
 * requisito funcional de negocio. El tipo literal `false` impide construir lo contrario.
 */
export interface UtcpAccreditation {
  readonly scope: 'invocation_and_data_preparation';
  readonly accreditsBusinessRequirements: false;
  readonly notice: typeof ACCREDITATION_NOTICE;
}

export const ACCREDITATION_NOTICE =
  'Este resultado acredita la invocación del contrato UTCP y la preparación de datos. No acredita por sí solo requisitos funcionales de negocio.';

export const UTCP_ACCREDITATION: UtcpAccreditation = Object.freeze({
  scope: 'invocation_and_data_preparation',
  accreditsBusinessRequirements: false,
  notice: ACCREDITATION_NOTICE,
});

export interface ContractRef {
  readonly contractId: string;
  readonly revision: number;
  readonly sha256: string;
}

export interface Timing {
  readonly startedAt: string;
  readonly durationMs: number;
  readonly timeoutMs: number;
}

/** Texto que escribe el destino. Por defecto, la evidencia lo describe sin citarlo. */
export interface CapturedText {
  readonly sha256: string;
  readonly bytes: number;
  /** El declarado, si tiene una forma reconocible. Null en CLI. */
  readonly contentType: string | null;
  /** False si se cortó por tamaño, plazo o red: `sha256` y `bytes` cubren solo lo recibido. */
  readonly complete: boolean;
  /** Null salvo que la invocación pida `evidenceExcerpts`. Se redacta, pero puede contener secretos no reconocidos. */
  readonly excerpt: string | null;
  readonly excerptTruncated: boolean;
}

export interface RedactionSummary {
  /**
   * Valores sensibles demasiado cortos o comunes para buscarlos en los textos: se ocultan en la petición,
   * pero si el destino los repite pueden aparecer en la evidencia.
   */
  readonly valuesNotSearched: number;
}

export interface RedirectHop {
  readonly status: number;
  readonly from: string;
  readonly to: string;
  readonly followed: boolean;
  readonly strippedHeaders: readonly string[];
}

export interface HttpEvidence {
  readonly kind: 'http';
  readonly contract: ContractRef;
  /** True si llegó a abrirse conexión: el destino pudo recibir la petición, aunque el resultado sea un fallo. */
  readonly dispatched: boolean;
  /** Última petición preparada (tras redirecciones, si las hubo). */
  readonly request: {
    readonly method: string;
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly bodySha256: string | null;
    readonly bodyBytes: number;
  };
  readonly connectedAddress: string | null;
  readonly redirects: readonly RedirectHop[];
  readonly response: {
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    /** Null si no se leyó cuerpo (redirecciones). */
    readonly body: CapturedText | null;
    /** False si el cuerpo se cortó por tamaño, plazo o red: su hash cubre solo lo recibido. */
    readonly complete: boolean;
  } | null;
  readonly guardDecisions: readonly GuardVerdict[];
  readonly redaction: RedactionSummary;
  readonly timing: Timing;
}

export interface CliEvidence {
  readonly kind: 'cli';
  readonly contract: ContractRef;
  readonly dispatched: boolean;
  readonly command: string;
  readonly executable: string | null;
  /** Los argumentos sensibles aparecen redactados. El argv exacto está en `unredactedArgv`, fuera de la evidencia. */
  readonly argv: readonly string[];
  readonly cwd: string | null;
  /** Solo nombres, nunca valores. */
  readonly envNames: readonly string[];
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  /** Null si no hizo falta matar; false si no se pudo confirmar la terminación. */
  readonly killConfirmed: boolean | null;
  readonly stdout: CapturedText;
  readonly stderr: CapturedText;
  readonly redaction: RedactionSummary;
  readonly timing: Timing;
}

export type ExecutionEvidence = HttpEvidence | CliEvidence;

/** Salida íntegra para el consumidor. No está redactada: no debe persistirse como evidencia. */
export interface ExecutionOutput {
  readonly text: string;
  /** Presente solo si el texto es JSON válido. */
  readonly json?: unknown;
  /**
   * Presente solo si `json` contiene enteros fuera del rango seguro de `number`: ahí `json` puede llevar un valor
   * redondeado, y el exacto es `text`.
   */
  readonly unsafeIntegers?: readonly UnsafeInteger[];
}

export type ContractViolationCode =
  | 'contract_not_found'
  | 'contract_drift'
  | 'arguments_invalid'
  | 'argument_not_serializable'
  | 'path_segment_unsafe'
  | 'header_invalid'
  | 'cli_leading_dash'
  | 'execution_options_invalid'
  | 'output_schema_mismatch';
export type ExecutionErrorCode =
  | 'http_status_error'
  | 'http_network_error'
  | 'http_response_too_large'
  | 'cli_nonzero_exit'
  | 'cli_terminated_by_signal'
  | 'cli_spawn_failed'
  | 'cli_output_limit_exceeded'
  | 'internal_error';

interface ResultBase {
  readonly message: string;
  readonly accreditation: UtcpAccreditation;
  readonly contract: ContractRef | null;
  /** Null si se rechazó antes de preparar la invocación. */
  readonly evidence: ExecutionEvidence | null;
  /** Solo CLI: argv exacto. Como `output`, no debe persistirse. */
  readonly unredactedArgv?: readonly string[];
}
export type UtcpExecutionResult =
  | (ResultBase & { readonly status: 'ok'; readonly code: 'ok'; readonly output: ExecutionOutput })
  | (ResultBase & { readonly status: 'blocked'; readonly code: GuardBlockCode | 'cli_command_not_allowed' })
  | (ResultBase & { readonly status: 'contract_violation'; readonly code: ContractViolationCode; readonly violations: readonly SchemaViolation[] })
  | (ResultBase & { readonly status: 'timeout'; readonly code: 'http_timeout' | 'cli_timeout' })
  | (ResultBase & { readonly status: 'error'; readonly code: ExecutionErrorCode; readonly output: ExecutionOutput | null; readonly cause: string | null });

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type UnaccreditedResult = DistributiveOmit<UtcpExecutionResult, 'accreditation'>;

/** Único constructor de resultados: la acreditación no es un parámetro. */
export function createResult(result: UnaccreditedResult): UtcpExecutionResult {
  return Object.freeze({ ...result, accreditation: UTCP_ACCREDITATION });
}

export function contractRef(record: ContractRevision): ContractRef {
  return { contractId: record.contractId, revision: record.revision, sha256: record.sha256 };
}
