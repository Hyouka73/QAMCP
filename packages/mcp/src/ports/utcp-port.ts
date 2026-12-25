import { createHash } from 'node:crypto';

import {
  createUtcpEngine,
  UtcpError,
  type CliEvidence,
  type ContractRef,
  type ContractRevision,
  type DiscoveryNotice,
  type DiscoverySource,
  type DnsResolver,
  type ExecutionRequest,
  type GuardVerdict,
  type HttpEvidence,
  type JsonObject,
  type SchemaViolation,
  type UnsafeInteger,
  type UtcpAccreditation,
  type UtcpContract,
  type UtcpEngine,
  type UtcpErrorCode,
  type UtcpExecutionResult,
  type UtcpPolicy,
  type WithheldCliEvidence,
  type WithheldHttpEvidence,
} from '@qap/utcp';

import { reject, succeed, unavailable, type CapabilityState, type PortResult } from './result.js';

/** Política del host. Nunca se construye con argumentos de herramienta ni con contenido generado. */
export interface UtcpHostConfig {
  /** Por defecto, los destinos privados, locales y de metadatos están bloqueados. */
  readonly http?: UtcpPolicy['http'];
  /** Sin esta sección no se admite ningún comando. `cwd` es explícito para no heredar el del servidor. */
  readonly cli?: NonNullable<UtcpPolicy['cli']> & { readonly cwd: string };
  /** Nombres propios del proyecto que deben ocultarse en la evidencia, además de los que ya reconoce la librería. */
  readonly sensitiveNames?: UtcpPolicy['sensitiveNames'];
}

export type UtcpFailureCode = UtcpErrorCode | 'internal_error';

export interface UtcpContractCandidate {
  readonly contractId: string;
  readonly kind: UtcpContract['kind'];
  readonly description: string;
  /** Contrato completo, para revisarlo y pasarlo a `registerContract`. */
  readonly contract: UtcpContract;
}

/** Herramienta que el origen ofrece y que no se admite. El llamador debe comunicarla. */
export interface UtcpRejectedTool {
  readonly source: string;
  readonly code: UtcpErrorCode;
  readonly message: string;
  readonly location: string | null;
}

export interface UtcpContractDiscovery {
  readonly candidates: readonly UtcpContractCandidate[];
  readonly rejected: readonly UtcpRejectedTool[];
  /** Candidatos admitidos cuya salida no se validará al invocarlos. El llamador debe comunicarlo. */
  readonly notices: readonly DiscoveryNotice[];
}

export interface UtcpRegisteredContract extends ContractRef {
  readonly previousSha256: string | null;
  readonly kind: UtcpContract['kind'];
  readonly description: string;
  readonly inputs: JsonObject;
}

export interface UtcpDestinationCheck {
  readonly allowed: boolean;
  readonly decisions: readonly GuardVerdict[];
}

/**
 * `argv` puede contener valores sensibles: la evidencia guarda solo su huella, y el puerto trata todos
 * los argumentos CLI como sensibles para que tampoco aparezcan si el programa los repite por su salida.
 */
export type UtcpPersistableEvidence =
  | HttpEvidence
  | (Omit<CliEvidence, 'argv'> & { readonly argv: { readonly count: number; readonly sha256: string } });

/** Lo que se puede entregar a quien no debe conocer la respuesta: nada depende de lo que escribió el destino. */
export type UtcpWithheldEvidence =
  | WithheldHttpEvidence
  | (Omit<WithheldCliEvidence, 'argv'> & { readonly argv: { readonly count: number; readonly sha256: string } });

/** Datos sin redactar, solo para el paso en curso. */
export interface UtcpImmediateData {
  /** Con `unsafeIntegers`, `json` contiene enteros que pueden estar redondeados; ahí figura su valor exacto. */
  readonly output: { readonly text: string; readonly json?: unknown; readonly unsafeIntegers?: readonly UnsafeInteger[] } | null;
  readonly cliArgv: readonly string[] | null;
}

/**
 * Resultado de una invocación. Carece a propósito de veredicto: acredita invocación y preparación
 * de datos, nunca la conformidad de un requisito de negocio.
 */
export interface UtcpInvocation {
  readonly status: UtcpExecutionResult['status'];
  readonly code: UtcpExecutionResult['code'];
  readonly message: string;
  readonly contract: ContractRef | null;
  /**
   * `true` en un fallo significa que el destino pudo recibir la petición: reintentar puede duplicar
   * efectos. `unknown` si el ejecutor falló sin dejar evidencia; trátese como `true`.
   */
  readonly dispatched: boolean | 'unknown';
  readonly accreditation: UtcpAccreditation;
  readonly violations: readonly SchemaViolation[];
  /** `true` si la invocación llevaba un valor sensible según su nombre, el contrato o el entorno: la salida podría repetirlo. */
  readonly sensitiveInputs: boolean;
  /**
   * Lo único de este resultado que se puede persistir como evidencia. No cita los textos del destino, salvo que
   * el llamador pida `evidenceExcerpts`: entonces puede contener secretos no reconocidos. El puerto nunca lo activa.
   */
  readonly evidence: UtcpPersistableEvidence | null;
  /** Presente solo si se retuvo la respuesta (`withholdResponse`), en lugar de `evidence` y de la salida. */
  readonly withheldEvidence?: UtcpWithheldEvidence;
  /** Es una función para que serializar el resultado no arrastre los datos sin redactar. */
  readonly readImmediateData: () => UtcpImmediateData;
}

export interface UtcpPort {
  discoverContracts(source: DiscoverySource): PortResult<UtcpContractDiscovery, UtcpFailureCode>;
  /** El registro vive en memoria: se pierde al reiniciar el servidor. */
  registerContract(contract: unknown): PortResult<UtcpRegisteredContract, UtcpFailureCode>;
  listContracts(): PortResult<readonly UtcpRegisteredContract[], UtcpFailureCode>;
  /** Consulta la política (con resolución DNS) sin conectar. */
  checkDestination(url: string): Promise<PortResult<UtcpDestinationCheck, UtcpFailureCode>>;
  /** Un rechazo de política o un fallo del destino es un `UtcpInvocation`, no un fallo del puerto. */
  invoke(request: ExecutionRequest): Promise<PortResult<UtcpInvocation, UtcpFailureCode>>;
}

export function createUtcpPort(config: UtcpHostConfig | undefined, resolver?: DnsResolver): { port: UtcpPort; state: CapabilityState<unknown> } {
  const state = compose(config, resolver);
  const withEngine = <T>(action: (engine: UtcpEngine) => T): PortResult<T, UtcpFailureCode> => {
    if (!state.ok) return state;
    try {
      return succeed(action(state.value));
    } catch (error) {
      return toFailure(error);
    }
  };
  const withEngineAsync = async <T>(action: (engine: UtcpEngine) => Promise<T>): Promise<PortResult<T, UtcpFailureCode>> => {
    if (!state.ok) return state;
    try {
      return succeed(await action(state.value));
    } catch (error) {
      return toFailure(error);
    }
  };
  return {
    state,
    port: {
      discoverContracts: (source) => withEngine((engine) => {
        const { contracts, rejected, notices } = engine.discover(source);
        return {
          candidates: contracts.map((contract) => ({
            contractId: contract.contractId, kind: contract.kind, description: contract.description, contract,
          })),
          rejected: rejected.map(({ source: tool, error }) => ({
            source: tool, code: error.code, message: error.message, location: error.location,
          })),
          notices,
        };
      }),
      registerContract: (contract) => withEngine((engine) => describeRevision(engine.register(contract))),
      listContracts: () => withEngine((engine) => engine.listContracts().map(describeRevision)),
      checkDestination: (url) => withEngineAsync(async (engine) => {
        const { verdicts } = await engine.checkDestination(url);
        return { allowed: verdicts.length > 0 && verdicts.every((verdict) => verdict.allowed), decisions: verdicts };
      }),
      invoke: (request) => withEngineAsync(async (engine) => toInvocation(await engine.execute(hideCliArguments(engine, request)))),
    },
  };
}

function compose(config: UtcpHostConfig | undefined, resolver: DnsResolver | undefined): CapabilityState<UtcpEngine> {
  if (config === undefined) return unavailable('utcp', 'not_configured', 'El host no ha configurado UTCP.');
  try {
    return succeed(createUtcpEngine({
      policy: {
        ...(config.http ? { http: config.http } : {}),
        ...(config.cli ? { cli: config.cli } : {}),
        ...(config.sensitiveNames ? { sensitiveNames: config.sensitiveNames } : {}),
      },
      ...(resolver ? { resolver } : {}),
    }));
  } catch (error) {
    const detail = error instanceof UtcpError ? error.message : 'la política no se pudo interpretar';
    return unavailable('utcp', 'invalid_configuration', `Configuración de UTCP inválida: ${detail}.`);
  }
}

function toFailure(error: unknown): PortResult<never, UtcpFailureCode> {
  if (!(error instanceof UtcpError)) return reject('internal_error', 'Fallo interno del puerto UTCP.');
  return reject(error.code, error.message, error.location === null ? undefined : { location: error.location });
}

function describeRevision({ contractId, revision, sha256, previousSha256, contract }: ContractRevision): UtcpRegisteredContract {
  const { kind, description, inputs } = contract;
  return { contractId, revision, sha256, previousSha256, kind, description, inputs };
}

function hideCliArguments(engine: UtcpEngine, request: ExecutionRequest): ExecutionRequest {
  const contract = engine.getContract(request.contractId)?.contract;
  const properties = contract?.kind === 'cli' ? contract.inputs.properties : undefined;
  if (typeof properties !== 'object' || properties === null) return request;
  // Lo que pida el llamador se conserva: el motor rechaza los nombres no declarados.
  return { ...request, sensitiveArgs: [...(request.sensitiveArgs ?? []), ...Object.keys(properties)] };
}

function toInvocation(result: UtcpExecutionResult): UtcpInvocation {
  const { status, code, message, contract, accreditation, sensitiveInputs, evidence, withheldEvidence } = result;
  const argv = fingerprint(result.unredactedArgv ?? []);
  const immediate: UtcpImmediateData = {
    output: 'output' in result ? result.output : null,
    cliArgv: result.unredactedArgv ?? null,
  };
  return {
    status,
    code,
    message,
    contract,
    dispatched: (evidence ?? withheldEvidence)?.dispatched ?? (status === 'error' ? 'unknown' : false),
    accreditation,
    violations: 'violations' in result ? result.violations : [],
    sensitiveInputs,
    evidence: evidence?.kind === 'cli' ? { ...evidence, argv } : evidence,
    ...(withheldEvidence ? { withheldEvidence: withheldEvidence.kind === 'cli' ? { ...withheldEvidence, argv } : withheldEvidence } : {}),
    readImmediateData: () => immediate,
  };
}

function fingerprint(argv: readonly string[]): { count: number; sha256: string } {
  return { count: argv.length, sha256: createHash('sha256').update(JSON.stringify(argv)).digest('hex') };
}
