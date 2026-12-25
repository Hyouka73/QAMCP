import { createHash } from 'node:crypto';
import { isIP } from 'node:net';

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { isCredentialName, normalizeContract, UtcpError, type CliInvocation, type DiscoverySource, type HttpInvocation, type UtcpContract } from '@qap/utcp';

import type { CapabilityRuntime, UtcpToolPolicy } from '../capability-runtime.js';
import type { IMcpToolHandler, McpInvocationContext } from '../dispatcher.js';
import type { CapabilityUnavailable, PortFailure, UtcpInvocation, UtcpPort } from '../ports/index.js';

import { boundedText, integerIn, jsonWithin, matchesAction, onlyKeys, type ActionKeys } from './capability-arguments.js';
import {
  BAD_REQUEST, busy, cancelled, failed, notAvailable, operator, orOmittedInList, success, TECHNICAL_ERROR, tool, type FailureClass,
} from './capability-response.js';
import { definition, isObject, projectRoot, type StateDependencies } from './state-services.js';

const CAPABILITY = 'utcp';
const ACTIONS: ActionKeys = {
  discover_contracts: { required: ['source'], optional: ['contract_id'] },
  register_contract: { required: ['contract'] },
  list_contracts: { required: [] },
  check_destination: { required: ['url'] },
  invoke: { required: ['contract_id', 'expected_sha256'], optional: ['args', 'sensitive_args', 'timeout_ms'] },
};
const CONTRACT_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/;
const SHA256 = /^[0-9a-f]{64}$/;
/** Con ellas, un método permitido actuaría como otro que no lo está. */
const METHOD_OVERRIDES = ['x-http-method-override', 'x-http-method', 'x-method-override'];
/** El destino las contesta comparando con el contenido, y el agente ve la respuesta en el código de estado. */
const CONTENT_PROBES = ['if-match', 'if-none-match', 'if-range', 'range', 'if-modified-since', 'if-unmodified-since'];
const MAX_OUTPUT_CHARS = 65_536;
/** El texto se escapa al serializarlo: así cabe en la respuesta aunque sea casi todo caracteres de control. */
const MAX_ESCAPED_OUTPUT_CHARS = 200_000;

/** Datos de la llamada, ya validados. */
interface UtcpArguments {
  readonly action: string;
  readonly source?: { readonly type: string; readonly document: Record<string, unknown>; readonly namespace?: string; readonly base_url?: string };
  readonly contract?: Record<string, unknown>;
  readonly contract_id?: string;
  readonly expected_sha256?: string;
  readonly args?: Record<string, unknown>;
  readonly sensitive_args?: readonly string[];
  readonly timeout_ms?: number;
  readonly url?: string;
}

const matches = (value: unknown, pattern: RegExp): boolean => typeof value === 'string' && pattern.test(value);
const smallObject = (value: unknown, maxChars: number): boolean => isObject(value) && jsonWithin(value, maxChars);

const FIELDS: Readonly<Record<string, (value: unknown) => boolean>> = {
  source: isSource,
  contract: (value) => smallObject(value, 262_144),
  contract_id: (value) => matches(value, CONTRACT_ID),
  expected_sha256: (value) => matches(value, SHA256),
  args: (value) => smallObject(value, 65_536),
  sensitive_args: (value) => Array.isArray(value) && value.length <= 64 && value.every((name) => boundedText(name, 200)) && new Set(value).size === value.length,
  timeout_ms: (value) => integerIn(value, 1, 60_000),
  url: (value) => boundedText(value, 2_048),
};

export function validateUtcpArguments(args: unknown): boolean {
  return matchesAction(args, ACTIONS) && Object.entries(FIELDS).every(([key, accepts]) => args[key] === undefined || accepts(args[key]));
}

function isSource(value: unknown): boolean {
  if (!onlyKeys(value, ['type', 'document', 'namespace', 'base_url'])) return false;
  const { type, document, namespace, base_url: baseUrl } = value;
  return (type === 'utcp_manual' || type === 'openapi' || type === 'cli') && smallObject(document, 1_048_576) &&
    (namespace === undefined || boundedText(namespace, 64)) &&
    (baseUrl === undefined || (type === 'openapi' && boundedText(baseUrl, 2_048)));
}

export class UtcpHandler implements IMcpToolHandler {
  readonly definition = definition('qap_utcp');

  constructor(private readonly dependencies: StateDependencies, private readonly runtime: CapabilityRuntime) {}

  validateArguments(args: unknown): boolean {
    return validateUtcpArguments(args);
  }

  async execute(raw: unknown, { signal }: McpInvocationContext): Promise<CallToolResult> {
    const root = projectRoot(raw, this.dependencies, true);
    const availability = this.runtime.availability(root, CAPABILITY);
    const policy = this.runtime.utcpPolicy;
    if (availability !== 'available') return notAvailable(CAPABILITY, availability);
    if (!policy) return notAvailable(CAPABILITY, 'not_configured');
    const { utcp } = this.runtime.ports(root);
    const scope = this.runtime.signalFor(root, signal);
    const release = this.runtime.enter(root, CAPABILITY);
    if (!release) return busy(CAPABILITY);
    try {
      const args = raw as UtcpArguments;
      if (args.action === 'invoke') return await this.invoke(root, utcp, policy, args, scope);
      const response = scope.aborted ? null : await this.consult(root, utcp, policy, args);
      return response === null || scope.aborted ? cancelled(CAPABILITY, true) : response;
    } finally {
      release();
    }
  }

  /** Acciones que no tocan ningún destino. `check_destination` solo resuelve DNS. */
  private async consult(root: string, port: UtcpPort, policy: UtcpToolPolicy, args: UtcpArguments): Promise<CallToolResult> {
    switch (args.action) {
      case 'discover_contracts': {
        const found = port.discoverContracts(toSource(args.source!));
        if (!found.ok) return this.reject(root, found.failure);
        const { candidates, rejected, notices } = found.value;
        const { contract_id: only } = args;
        return success(args.action, {
          candidates: only === undefined ? candidates : candidates.filter(({ contractId }) => contractId === only),
          rejected, notices, total: candidates.length,
        }, ['candidates', 'rejected', 'notices']);
      }
      case 'register_contract':
        return this.register(root, port, policy, args.contract);
      case 'list_contracts': {
        const listed = port.listContracts();
        if (!listed.ok) return this.reject(root, listed.failure);
        const contracts = listed.value.map((contract) => ({ ...contract, inputs: orOmittedInList(contract.inputs) }));
        return success(args.action, { contracts, total: contracts.length }, ['contracts']);
      }
      default:
        return this.checkDestination(root, port, policy, args.url!);
    }
  }

  /** Las políticas se aplican a la forma normalizada, que es también la que se registra. */
  private register(root: string, port: UtcpPort, policy: UtcpToolPolicy, input: unknown): CallToolResult {
    let contract: UtcpContract;
    try {
      contract = normalizeContract(input);
    } catch (error) {
      if (!(error instanceof UtcpError)) throw error;
      const { code, message, location } = error;
      return this.reject(root, { code, message, ...(location === null ? {} : { details: { location } }) });
    }
    const refusal = contract.kind === 'http' ? refuseHttp(contract.invocation, policy) : refuseCli(contract.invocation, policy);
    if (refusal) return this.reject(root, refusal);
    if (!this.runtime.countRegistration(root)) {
      return this.reject(root, { code: 'contract_limit_reached', message: 'El workspace agotó las altas de contrato de esta sesión del servidor.' });
    }
    const registered = port.registerContract(contract);
    return registered.ok ? success('register_contract', { contract: registered.value }) : this.reject(root, registered.failure);
  }

  private async checkDestination(root: string, port: UtcpPort, policy: UtcpToolPolicy, url: string): Promise<CallToolResult> {
    const target = URL.canParse(url) ? new URL(url) : null;
    const permitted = target !== null && policy.allowedOrigins.includes(target.origin);
    // Resolver un nombre arbitrario ya filtraría datos por DNS. Una IP literal o una URL inválida se deciden sin red.
    if (target && !permitted && isIP(target.hostname.replace(/^\[|\]$/g, '')) === 0) return this.reject(root, ORIGIN_NOT_ALLOWED);
    const checked = await port.checkDestination(url);
    if (!checked.ok) return this.reject(root, checked.failure);
    const { allowed, decisions } = checked.value;
    const blocked = decisions.find((decision) => !decision.allowed);
    if (blocked && blocked.code !== 'blocked_origin_not_allowed') return this.reject(root, blocked, { decisions });
    if (!allowed || !permitted) return this.reject(root, ORIGIN_NOT_ALLOWED, { decisions });
    return success('check_destination', { allowed, decisions });
  }

  private async invoke(root: string, port: UtcpPort, policy: UtcpToolPolicy, args: UtcpArguments, signal: AbortSignal): Promise<CallToolResult> {
    const { contract_id: contractId, expected_sha256: expectedSha256, args: inputs, sensitive_args: sensitiveArgs, timeout_ms: timeoutMs } = args;
    // Solo el argumento que viaja como cuerpo puede ser un objeto.
    if (Object.values(inputs ?? {}).some((value) => isObject(value) && Object.keys(value).some(isMethodOverride))) {
      return this.reject(root, METHOD_OVERRIDE, { dispatched: false });
    }
    const withholds = !policy.exposeOutput || (sensitiveArgs?.length ?? 0) > 0;
    const invoked = await port.invoke({
      contractId: contractId!, expectedSha256: expectedSha256!, signal,
      // El motor descarta la respuesta: aquí no llega nada de ella que se pueda publicar por descuido.
      withholdResponse: withholds ? 'always' : 'when_sensitive',
      ...(inputs === undefined ? {} : { args: inputs }),
      ...(sensitiveArgs === undefined ? {} : { sensitiveArgs }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    if (!invoked.ok) return this.reject(root, invoked.failure);
    const invocation = invoked.value;
    const { message, contract, dispatched, accreditation, violations } = invocation;
    const withheld = !policy.exposeOutput ? 'host_policy' : withholds || invocation.sensitiveInputs ? 'sensitive_inputs' : null;
    const outcome = {
      contract, dispatched, violations: violations.slice(0, 100), evidence: withheld ? invocation.withheldEvidence ?? null : publicEvidence(invocation),
    };
    // También si terminó bien justo antes: quien canceló ya no espera ese resultado.
    if (signal.aborted || invocation.code === 'cancelled') return cancelled(CAPABILITY, dispatched === false, outcome);
    if (invocation.status !== 'ok') return this.reject(root, { code: invocation.code, message }, outcome, dispatched);
    const { evidence } = outcome;
    return success('invoke', {
      code: invocation.code, contract, dispatched, accreditation, evidence,
      output: withheld ? { withheld: true, reason: withheld, contract_check: 'not_reported' } : describeOutput(invocation),
    });
  }

  private reject(
    root: string,
    failure: PortFailure<string> | CapabilityUnavailable,
    extra?: Record<string, unknown>,
    dispatched?: UtcpInvocation['dispatched'],
  ): CallToolResult {
    if ('reason' in failure) return notAvailable(CAPABILITY, failure.reason);
    const { code, message, details } = failure;
    return failed(classify(code, dispatched), {
      capability: CAPABILITY, code, message, details, hidden: [root, ...this.runtime.hostPaths], extra,
    }, ['violations', 'decisions']);
  }
}

function toSource({ type, document, namespace, base_url: baseUrl }: NonNullable<UtcpArguments['source']>): DiscoverySource {
  const scope = namespace === undefined ? {} : { namespace };
  if (type === 'cli') return { type, definition: document, ...scope };
  if (type === 'openapi') return { type, document, ...scope, ...(baseUrl === undefined ? {} : { baseUrl }) };
  return { type: 'utcp_manual', document, ...scope };
}

type Refusal = PortFailure<string>;
const ORIGIN_NOT_ALLOWED: Refusal = { code: 'destination_origin_not_allowed', message: 'El origen no está entre los que autorizó el operador del host.' };
const METHOD_OVERRIDE: Refusal = { code: 'method_override_not_allowed', message: 'El parámetro _method cambiaría el método que autorizó el operador del host.' };
const isMethodOverride = (name: string): boolean => name.toLowerCase() === '_method';

/**
 * El guard de la librería admite cualquier destino público: quien redacta el contrato podría enviar datos a un servidor ajeno.
 * El motor repite la comprobación del origen sobre la URL ya expandida (`allowedOrigins` en `capability-runtime.ts`).
 */
function refuseHttp({ urlTemplate, method, params, headers }: HttpInvocation, policy: UtcpToolPolicy): Refusal | null {
  // `normalizeContract` garantiza que los marcadores no cambian el origen.
  const raw = urlTemplate.replace(/\{[^{}]+\}/g, 'x');
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (!url || !policy.allowedOrigins.includes(url.origin)) return ORIGIN_NOT_ALLOWED;
  if (!policy.allowedMethods.includes(method)) {
    return { code: 'method_not_allowed', message: `El operador del host no autorizó el método ${method}.` };
  }
  const query = params.filter((param) => param.in === 'query').map(({ wireName }) => wireName);
  url.searchParams.forEach((_value, name) => query.push(name));
  if (query.some(isMethodOverride)) return METHOD_OVERRIDE;
  const mapped = params.filter((param) => param.in === 'header').map(({ wireName }) => wireName);
  const refused = policy.exposeOutput ? METHOD_OVERRIDES : [...METHOD_OVERRIDES, ...CONTENT_PROBES];
  const forbidden = mapped.find(isCredentialName) ??
    [...mapped, ...Object.keys(headers)].find((name) => refused.includes(name.toLowerCase()));
  return forbidden === undefined ? null : {
    code: 'contract_header_not_allowed', details: { header: forbidden },
    message: 'El contrato usa una cabecera de credencial, que cambia el método o que consulta el contenido de una salida retenida.',
  };
}

/** Quien redacta el contrato elige los argumentos: ni el hash ni el control de guion lo limitan. */
function refuseCli({ command, args }: CliInvocation, policy: UtcpToolPolicy): Refusal | null {
  const refuse = (message: string, details?: Refusal['details']): Refusal => ({ code: 'cli_contract_not_allowed', message, ...(details ? { details } : {}) });
  const commands = policy.port.cli?.commands ?? {};
  if (!Object.hasOwn(commands, command)) return refuse('El comando no está entre los autorizados.');
  const prefix = commands[command].argsPrefix ?? [];
  const prefixed = prefix.every((expected, index) => {
    const token = args.at(index);
    return token?.type === 'literal' && token.value === expected;
  });
  if (!prefixed) return refuse('Los primeros argumentos deben ser literales iguales a args_prefix.');
  if (args.some((token) => token.type === 'param' && token.allowLeadingDash)) return refuse('No se admite allowLeadingDash en ningún argumento.');
  const allowed = Object.hasOwn(policy.allowedCliOptions, command) ? policy.allowedCliOptions[command] : [];
  for (const token of args.slice(prefix.length)) {
    const option = token.type === 'option' ? token.option : token.type === 'flag' ? token.flag
      : token.type === 'literal' && token.value.startsWith('-') ? token.value : null;
    if (option !== null && !allowed.includes(option)) return refuse('El contrato usa una opción que no figura en allowed_options.', { option });
  }
  return null;
}

/** Sin las rutas del host. */
function publicEvidence({ evidence }: UtcpInvocation): unknown {
  if (evidence?.kind !== 'cli') return evidence;
  return Object.fromEntries(Object.entries(evidence).filter(([key]) => key !== 'executable' && key !== 'cwd'));
}

/** La salida no está redactada y podría repetir los valores de entrada: solo se entrega si el operador lo permite y no hay ninguno sensible. */
function describeOutput(invocation: UtcpInvocation): Record<string, unknown> {
  const text = invocation.readImmediateData().output?.text ?? '';
  const size = { chars: text.length, sha256: createHash('sha256').update(text).digest('hex') };
  let shown = text.slice(0, MAX_OUTPUT_CHARS);
  while (JSON.stringify(shown).length > MAX_ESCAPED_OUTPUT_CHARS) shown = shown.slice(0, Math.floor(shown.length / 2));
  return { withheld: false, text: shown, truncated: shown.length < text.length, ...size };
}

function classify(code: string, dispatched: UtcpInvocation['dispatched'] = 'unknown'): FailureClass {
  const byOperator = (descripcion: string): FailureClass =>
    ({ status: 'blocked', category: 'human_authorization', retryable: false, unlock: operator(descripcion) });
  switch (code) {
    case 'destination_origin_not_allowed':
    case 'blocked_origin_not_allowed':
      return byOperator('Añade el origen a utcp.http.allowed_origins en capabilities.json y reinicia el servidor MCP.');
    case 'method_not_allowed':
      return byOperator('Añade el método a utcp.http.allowed_methods en capabilities.json y reinicia el servidor MCP.');
    case 'cli_contract_not_allowed':
      return byOperator('Revisa args_prefix y allowed_options del comando en capabilities.json y reinicia el servidor MCP.');
    case 'cli_command_not_allowed':
      return byOperator('El comando no está en utcp.cli.commands o los argumentos no empiezan por su args_prefix.');
    case 'contract_limit_reached':
      return { status: 'blocked', category: 'technical_error', retryable: false, unlock: operator('Reinicia el servidor MCP: el registro de contratos vive en memoria.') };
    case 'contract_header_not_allowed':
    case 'method_override_not_allowed':
    case 'blocked_metadata':
    case 'blocked_scheme':
    case 'blocked_credentials':
    case 'blocked_invalid_url':
    case 'blocked_invalid_address':
      return { status: 'blocked', category: 'missing_information', retryable: false };
    case 'blocked_dns_failure':
    case 'blocked_dns_empty':
      return { status: 'blocked', category: 'technical_error', retryable: true };
    case 'contract_not_found':
      return { ...BAD_REQUEST, unlock: tool('qap_utcp', 'Registra el contrato con register_contract: el registro se pierde al reiniciar el servidor.') };
    case 'contract_drift':
      return { ...BAD_REQUEST, unlock: tool('qap_utcp', 'Revisa el contrato vigente con list_contracts antes de usar su nuevo hash.') };
    case 'arguments_invalid':
    case 'argument_not_serializable':
    case 'path_segment_unsafe':
    case 'header_invalid':
    case 'cli_leading_dash':
    case 'execution_options_invalid':
    case 'cli_definition_invalid':
    case 'canonical_unsupported_value':
      return BAD_REQUEST;
    case 'http_timeout':
    case 'cli_timeout':
    case 'http_network_error':
      // Si el destino pudo recibirla, repetir puede duplicar efectos.
      return { ...TECHNICAL_ERROR, retryable: dispatched === false };
    case 'cli_spawn_failed':
      return { ...TECHNICAL_ERROR, unlock: operator('Revisa el ejecutable del comando en capabilities.json.') };
    default:
      if (code.startsWith('blocked_redirect_')) return { status: 'blocked', category: 'missing_information', retryable: false };
      if (code.startsWith('blocked_')) return byOperator('Añade el destino a utcp.http.allow_private solo si pertenece al entorno de QA, y reinicia el servidor MCP.');
      return /^(?:manual|openapi|contract|schema)_/.test(code) ? BAD_REQUEST : TECHNICAL_ERROR;
  }
}
