import { promises as dns } from 'node:dns';
import path from 'node:path';

import { UtcpError } from './errors.js';
import { executeCli, type CliCommand } from './execution/cli-executor.js';
import { executeHttp, executeHttpWithheld } from './execution/http-executor.js';
import { contractRef, createResult, type ContractRef, type ContractViolationCode, type UtcpExecutionResult } from './execution/result.js';
import { collectSensitiveArguments } from './execution/sensitive-args.js';
import { InvocationRejected, systemClock, type UtcpClock } from './execution/support.js';
import { compileDestinationPolicy, evaluateDestination, type DestinationDecision, type DestinationPolicyInput, type DnsResolver } from './guard/destination-guard.js';
import { canonicalJson, isRecord } from './json.js';
import { parseCliDefinition } from './parsers/cli-definition.js';
import { DiscoveryCollector, type DiscoveryResult } from './parsers/discovery.js';
import { parseOpenApi } from './parsers/openapi.js';
import { parseUtcpManual } from './parsers/utcp-manual.js';
import { createNameMatcher, redactUrl, SecretValues } from './redaction.js';
import { ContractRegistry, type ContractRevision } from './registry.js';
import { MAX_VIOLATIONS, validateAgainstSchema, type SchemaViolation } from './schema-validator.js';

export interface UtcpPolicy {
  readonly http?: DestinationPolicyInput & {
    /** Por defecto false: una redirección termina en `blocked_redirect_not_followed`. */
    readonly followRedirects?: boolean;
    readonly maxRedirects?: number;
    readonly timeoutMs?: number;
    readonly maxResponseBytes?: number;
    /** CA adicional en PEM para entornos con PKI propia. */
    readonly ca?: string;
  };
  /** Sin esta sección no se permite ningún comando. */
  readonly cli?: {
    readonly commands: Readonly<Record<string, CliCommand>>;
    /** Variables que se copian del entorno del proceso. Ninguna por defecto. */
    readonly inheritEnv?: readonly string[];
    readonly env?: Readonly<Record<string, string>>;
    /** Directorio de trabajo absoluto. Por defecto, el del proceso. */
    readonly cwd?: string;
    readonly timeoutMs?: number;
    /** Tope por flujo (stdout y stderr por separado). */
    readonly maxOutputBytes?: number;
  };
  /** Longitud de los extractos cuando una invocación los pide con `evidenceExcerpts`. No los activa. */
  readonly excerptChars?: number;
  /** Nombres de campo, parámetro o cabecera que se ocultan en la evidencia, además de los que ya se reconocen. */
  readonly sensitiveNames?: readonly string[];
}

export interface UtcpEngineOptions {
  readonly policy?: UtcpPolicy;
  readonly resolver?: DnsResolver;
  readonly clock?: UtcpClock;
  readonly registry?: ContractRegistry;
}

export type DiscoverySource =
  | { readonly type: 'utcp_manual'; readonly document: unknown; readonly namespace?: string }
  | { readonly type: 'openapi'; readonly document: unknown; readonly namespace?: string; readonly baseUrl?: string }
  | { readonly type: 'cli'; readonly definition: unknown; readonly namespace?: string };

const OUTPUT_VALIDATION = ['always', 'unless_sensitive', 'never'] as const;
export type OutputValidation = (typeof OUTPUT_VALIDATION)[number];

const WITHHOLD_RESPONSE = ['never', 'when_sensitive', 'always'] as const;
export type WithholdResponse = (typeof WITHHOLD_RESPONSE)[number];

export interface ExecutionRequest {
  readonly contractId: string;
  /** Hash que el llamador revisó. Obligatorio: ejecutar "lo último" ocultaría la deriva. */
  readonly expectedSha256: string;
  readonly args?: unknown;
  /** Credenciales por invocación (solo HTTP). No se almacenan y siempre se redactan. */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * Argumentos cuyo valor no debe aparecer en la evidencia, además de los que ya delata su nombre o
   * `format: password` en el contrato. No cambia la petición, salvo que una cabecera marcada se retira
   * al redirigir a otro origen, como cualquier credencial.
   */
  readonly sensitiveArgs?: readonly string[];
  /**
   * Incluye en la evidencia un extracto redactado del cuerpo, stdout y stderr. Por defecto, false. La redacción
   * es el mejor esfuerzo sobre un texto ajeno: el extracto PUEDE contener secretos que nadie reconoció.
   */
  readonly evidenceExcerpts?: boolean;
  /**
   * Cuándo se comprueba `outputs`. Por defecto, `always`. El resultado de esa comprobación (y lo que tarda) describe la salida:
   * quien vaya a ocultársela a quien redactó el contrato debe pedir `never`, o `unless_sensitive` si solo la oculta cuando
   * el resultado lleva `sensitiveInputs: true`. Sin comprobar, una salida que no cumple termina en `ok`.
   */
  readonly outputValidation?: OutputValidation;
  /**
   * Cuándo se retiene la respuesta, para entregar el resultado a quien no debe conocerla. Por defecto, `never`; con
   * `when_sensitive`, si el resultado lleva `sensitiveInputs: true`. Al retenerla no se analiza ni se comprueba `outputs`, no se
   * sigue ninguna redirección, y el resultado lleva `withheldEvidence` en lugar de `evidence` y `output`.
   */
  readonly withholdResponse?: WithholdResponse;
  /** Solo puede reducir el plazo de la política. */
  readonly timeoutMs?: number;
  /** Al abortarse, corta la petición o mata el árbol de procesos: el resultado es `error` con código `cancelled`. */
  readonly signal?: AbortSignal;
}

/** Fachada para envolver en un puerto interno de `@qap/mcp`. No expone servidor ni guarda credenciales. */
export interface UtcpEngine {
  /** Lanza `UtcpError` si el documento es inválido; no registra nada. */
  discover(source: DiscoverySource): DiscoveryResult;
  /** Lanza `UtcpError` si el contrato es inválido. */
  register(contract: unknown): ContractRevision;
  getContract(contractId: string): ContractRevision | null;
  listContracts(): readonly ContractRevision[];
  contractHistory(contractId: string): readonly ContractRevision[];
  /** Consulta el guard (con resolución DNS) sin conectar. */
  checkDestination(url: string): Promise<DestinationDecision>;
  /** Nunca lanza ni rechaza: todo desenlace es un resultado discriminado. */
  execute(request: ExecutionRequest): Promise<UtcpExecutionResult>;
}

const systemResolver: DnsResolver = async (hostname) =>
  (await dns.lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);

export function createUtcpEngine(options: UtcpEngineOptions = {}): UtcpEngine {
  const { http = {}, cli, excerptChars = 2_048, sensitiveNames = [] } = options.policy ?? {};
  const clock = options.clock ?? systemClock;
  const resolver = options.resolver ?? systemResolver;
  const registry = options.registry ?? new ContractRegistry();
  const destination = compileDestinationPolicy(http);
  const excerpt = bounded(excerptChars, 0, 1_000_000, 'excerptChars');
  const isSensitiveName = createNameMatcher(sensitiveNames);
  if (isSensitiveName === null) throw new UtcpError('policy_invalid', 'sensitiveNames solo admite nombres con alguna letra', '#/sensitiveNames');

  const httpTimeout = bounded(http.timeoutMs ?? 30_000, 1, 3_600_000, 'http/timeoutMs');
  const httpConfig = {
    destination,
    followRedirects: http.followRedirects ?? false,
    maxRedirects: bounded(http.maxRedirects ?? 5, 0, 20, 'http/maxRedirects'),
    maxResponseBytes: bounded(http.maxResponseBytes ?? 1_048_576, 0, 268_435_456, 'http/maxResponseBytes'),
    isSensitiveName,
    ca: http.ca ?? null,
    resolver,
    clock,
  };

  const cliTimeout = bounded(cli?.timeoutMs ?? 30_000, 1, 3_600_000, 'cli/timeoutMs');
  const cliConfig = {
    commands: compileCommands(cli?.commands ?? {}),
    env: compileEnv(cli?.inheritEnv ?? [], cli?.env ?? {}),
    cwd: cli?.cwd ?? process.cwd(),
    maxOutputBytes: bounded(cli?.maxOutputBytes ?? 1_048_576, 0, 268_435_456, 'cli/maxOutputBytes'),
    isSensitiveName,
    clock,
  };
  if (!path.isAbsolute(cliConfig.cwd)) throw new UtcpError('policy_invalid', 'cwd debe ser una ruta absoluta', '#/cli/cwd');

  const execute = async (request: ExecutionRequest): Promise<UtcpExecutionResult> => {
    let ref: ContractRef | null = null;
    let sensitiveInputs = false;
    const violation = (code: ContractViolationCode, message: string, violations: readonly SchemaViolation[] = []): UtcpExecutionResult =>
      createResult({ status: 'contract_violation', code, message, violations, contract: ref, sensitiveInputs, evidence: null });
    try {
      const lookup = registry.resolve(request.contractId, request.expectedSha256);
      if (!lookup.ok) {
        ref = lookup.current && contractRef(lookup.current);
        return lookup.code === 'contract_not_found'
          ? violation(lookup.code, `Contrato no registrado: ${String(request.contractId)}`)
          : violation(lookup.code, 'El hash esperado no coincide con la revisión vigente');
      }
      const { contract } = lookup.record;
      ref = contractRef(lookup.record);

      const args = request.args ?? {};
      try {
        canonicalJson(args);
      } catch (error) {
        if (error instanceof UtcpError) return violation('arguments_invalid', `Los argumentos no son JSON: ${error.message}`);
        throw error;
      }
      if (!isRecord(args)) return violation('arguments_invalid', 'Los argumentos deben ser un objeto');
      const violations = validateAgainstSchema(contract.inputs, args);
      // Aunque el esquema tolere extras, un argumento sin destino en la invocación se perdería.
      const declared = contract.inputs.properties;
      for (const name of Object.keys(args)) {
        if (violations.length >= MAX_VIOLATIONS) break;
        if (isRecord(declared) && Object.hasOwn(declared, name)) continue;
        if (violations.some((v) => v.keyword === 'additionalProperties' && v.path === `#/${name}`)) continue;
        violations.push({ path: `#/${name}`, keyword: 'additionalProperties', message: `Argumento no declarado: ${name}` });
      }
      if (violations.length > 0) return violation('arguments_invalid', 'Los argumentos no cumplen el contrato', violations);

      const limit = contract.kind === 'http' ? httpTimeout : cliTimeout;
      const timeoutMs = request.timeoutMs ?? limit;
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > limit) {
        return violation('execution_options_invalid', `timeoutMs debe ser un entero entre 1 y ${limit}`);
      }
      const callerHeaders = request.headers ?? {};
      if (!isRecord(callerHeaders) || Object.values(callerHeaders).some((value) => typeof value !== 'string')) {
        return violation('execution_options_invalid', 'headers debe ser un objeto de cadenas');
      }
      const requested: unknown = request.sensitiveArgs ?? [];
      // Un nombre mal escrito dejaría el secreto a la vista sin que nadie lo notara.
      if (!Array.isArray(requested) || !requested.every((name) => typeof name === 'string' && isRecord(declared) && Object.hasOwn(declared, name))) {
        return violation('execution_options_invalid', 'sensitiveArgs debe ser una lista de argumentos declarados en el contrato');
      }
      const { evidenceExcerpts = false } = request;
      if (typeof evidenceExcerpts !== 'boolean') return violation('execution_options_invalid', 'evidenceExcerpts debe ser booleano');
      const { outputValidation = 'always' } = request;
      if (!OUTPUT_VALIDATION.includes(outputValidation)) return violation('execution_options_invalid', 'outputValidation no reconocida');
      const { withholdResponse = 'never' } = request;
      if (!WITHHOLD_RESPONSE.includes(withholdResponse)) return violation('execution_options_invalid', 'withholdResponse no reconocida');
      // Sin `request.sensitiveArgs`: aquí cuenta lo que delatan el contrato y la política, no lo que declare el llamador.
      sensitiveInputs = collectSensitiveArguments(contract, args, [], isSensitiveName).values.length > 0
        || (contract.kind === 'cli' && Object.entries(cliConfig.env).some(([name, value]) => value !== '' && isSensitiveName(name)));
      const withhold = withholdResponse === 'always' || (withholdResponse === 'when_sensitive' && sensitiveInputs);
      const checksOutput = outputValidation === 'always' || (outputValidation === 'unless_sensitive' && !sensitiveInputs);
      const options = { outputs: checksOutput ? contract.outputs : null, timeoutMs, excerptChars: evidenceExcerpts ? excerpt : null, sensitiveInputs, signal: request.signal };
      const sensitive = collectSensitiveArguments(contract, args, requested as string[], isSensitiveName);
      if (contract.kind === 'cli') {
        if (Object.keys(callerHeaders).length > 0) return violation('execution_options_invalid', 'headers solo se admite en contratos HTTP');
        return await executeCli({ contract, ref, args, sensitive, withhold, ...options }, cliConfig);
      }
      const execution = { contract, ref, args, sensitive, callerHeaders, ...options };
      return await (withhold ? executeHttpWithheld(execution, httpConfig) : executeHttp(execution, httpConfig));
    } catch (error) {
      if (error instanceof InvocationRejected) {
        return violation(error.code, error.message, error.argument === null ? [] : [{ path: `#/${error.argument}`, keyword: error.code, message: error.message }]);
      }
      return createResult({
        status: 'error', code: 'internal_error', message: 'Fallo interno del ejecutor', output: null,
        cause: error instanceof Error ? error.name : 'UNKNOWN', contract: ref, sensitiveInputs, evidence: null,
      });
    }
  };

  return {
    discover(source) {
      if (source.type === 'utcp_manual') return parseUtcpManual(source.document, source);
      if (source.type === 'openapi') return parseOpenApi(source.document, source);
      const contract = parseCliDefinition(source.definition, source);
      const collector = new DiscoveryCollector();
      collector.add(contract.origin.locator, () => contract);
      return collector.result();
    },
    register: (contract) => registry.register(contract),
    getContract: (contractId) => registry.current(contractId),
    listContracts: () => registry.list(),
    contractHistory: (contractId) => registry.history(contractId),
    async checkDestination(url) {
      const { verdicts, addresses } = await evaluateDestination(url, destination, resolver);
      const shown = redactUrl(url, new SecretValues([], isSensitiveName));
      return { verdicts: verdicts.map((verdict) => ({ ...verdict, url: shown })), addresses };
    },
    execute,
  };
}

function bounded(value: number, min: number, max: number, field: string): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new UtcpError('policy_invalid', `${field} debe ser un entero entre ${min} y ${max}`, `#/${field}`);
  }
  return value;
}

function compileCommands(commands: Readonly<Record<string, CliCommand>>): Record<string, CliCommand> {
  return Object.fromEntries(Object.entries(commands).map(([name, command]) => {
    const at = `#/cli/commands/${name}`;
    if (!path.isAbsolute(command.executable)) throw new UtcpError('policy_invalid', 'executable debe ser una ruta absoluta', at);
    // cmd.exe reinterpreta los argumentos de los scripts por lotes: equivaldría a usar un shell.
    if (/\.(?:bat|cmd)[. ]*$/i.test(command.executable)) throw new UtcpError('policy_invalid', 'No se admiten scripts .bat ni .cmd', at);
    return [name, { executable: command.executable, argsPrefix: [...(command.argsPrefix ?? [])] }];
  }));
}

function compileEnv(inherit: readonly string[], explicit: Readonly<Record<string, string>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of inherit) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return { ...env, ...explicit };
}
