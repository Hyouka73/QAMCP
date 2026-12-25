import { CONTRACT_SCHEMA_VERSION, PLACEHOLDER, type HttpParam } from '../contracts.js';
import { UtcpError } from '../errors.js';
import { assertKnownKeys, isRecord } from '../json.js';

import { parseCliArgs } from './cli-definition.js';
import { DiscoveryCollector, qualifiedId, type DiscoveryOptions, type DiscoveryResult } from './discovery.js';

type Fields = Record<string, unknown>;

const MAX_TOOLS = 500;

/** Manual UTCP en JSON. Admite la nomenclatura 0.x (`tool_provider`) y 1.x (`tool_call_template`). */
export function parseUtcpManual(document: unknown, options: DiscoveryOptions = {}): DiscoveryResult {
  if (!isRecord(document)) throw new UtcpError('manual_invalid', 'El manual debe ser un objeto', '#');
  assertKnownKeys(document, ['utcp_version', 'manual_version', 'version', 'info', 'name', 'description', 'tools'], 'manual_unknown_field', '#');
  if (!Array.isArray(document.tools)) throw new UtcpError('manual_invalid', 'tools debe ser una lista', '#/tools');
  if (document.tools.length > MAX_TOOLS) throw new UtcpError('manual_invalid', `tools admite ${MAX_TOOLS} elementos como máximo`, '#/tools');

  const collector = new DiscoveryCollector();
  document.tools.forEach((tool: unknown, i) => {
    const at = `#/tools/${i}`;
    const source = isRecord(tool) && typeof tool.name === 'string' ? tool.name : at;
    collector.add(source, () => parseTool(tool, at, options));
  });
  return collector.result();
}

function parseTool(tool: unknown, at: string, options: DiscoveryOptions): unknown {
  if (!isRecord(tool)) throw new UtcpError('manual_invalid', 'La herramienta debe ser un objeto', at);
  assertKnownKeys(
    tool,
    ['name', 'description', 'inputs', 'outputs', 'tags', 'average_response_size', 'tool_call_template', 'tool_provider'],
    'manual_unknown_field',
    at,
  );
  if (typeof tool.name !== 'string' || tool.name.length === 0) throw new UtcpError('manual_invalid', 'name es obligatorio', `${at}/name`);
  const template = alias(tool, 'tool_call_template', 'tool_provider', at);
  if (!isRecord(template)) throw new UtcpError('manual_invalid', 'Falta tool_call_template o tool_provider', at);
  const protocol = alias(template, 'call_template_type', 'provider_type', at);
  const inputs = tool.inputs ?? { type: 'object', properties: {}, additionalProperties: false };
  if (!isRecord(inputs)) throw new UtcpError('manual_invalid', 'inputs debe ser un JSON Schema', `${at}/inputs`);

  let invocation: unknown;
  if (protocol === 'http') invocation = parseHttpTemplate(template, inputs, at);
  else if (protocol === 'cli') invocation = parseCliTemplate(template, at);
  else throw new UtcpError('manual_unsupported_protocol', `Protocolo no soportado: ${String(protocol)}`, at);

  return {
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    kind: protocol,
    contractId: qualifiedId(tool.name, options),
    description: tool.description ?? '',
    inputs,
    outputs: tool.outputs ?? null,
    tags: tool.tags ?? [],
    origin: { type: 'utcp_manual', locator: tool.name },
    invocation,
  };
}

function parseHttpTemplate(template: Fields, inputs: Fields, at: string): unknown {
  assertKnownKeys(
    template,
    ['name', 'call_template_type', 'provider_type', 'url', 'http_method', 'content_type', 'headers', 'header_fields', 'body_field', 'auth'],
    'manual_unknown_field',
    at,
  );
  rejectAuth(template, at);
  const { url } = template;
  if (typeof url !== 'string') throw new UtcpError('manual_invalid', 'url es obligatoria', `${at}/url`);
  const method = template.http_method ?? 'GET';
  if (typeof method !== 'string') throw new UtcpError('manual_invalid', 'http_method inválido', `${at}/http_method`);
  const contentType = template.content_type ?? 'application/json';
  if (contentType !== 'application/json') {
    throw new UtcpError('contract_unsupported_content_type', 'Solo se admite content_type application/json', `${at}/content_type`);
  }
  const headers = template.headers ?? {};
  const headerFields: unknown = template.header_fields ?? [];
  if (!isRecord(headers) || !Array.isArray(headerFields) || headerFields.some((f) => typeof f !== 'string')) {
    throw new UtcpError('manual_invalid', 'headers o header_fields inválido', at);
  }
  // Enviar "$API_KEY" literal sería un fallo silencioso: las variables UTCP no se resuelven aquí.
  if ([url, ...Object.values(headers)].some((v) => typeof v === 'string' && /\$\{?[A-Za-z_]/.test(v))) {
    throw new UtcpError('manual_variable_unsupported', 'Las variables UTCP ($VAR) no están soportadas', at);
  }

  const names = Object.keys(isRecord(inputs.properties) ? inputs.properties : {});
  const upper = method.toUpperCase();
  let bodyParam: unknown = template.body_field ?? null;
  const defaultBody = bodyParam === null || bodyParam === 'body';
  // `body` es el valor por defecto de UTCP y los SDK lo emiten aunque la herramienta no tenga cuerpo.
  if (defaultBody) bodyParam = names.includes('body') && upper !== 'GET' && upper !== 'HEAD' ? 'body' : null;
  const placeholders = [...url.matchAll(PLACEHOLDER)].map((match) => match[1] ?? '');
  const params = names
    .filter((name) => name !== bodyParam)
    .map((name): HttpParam => ({
      name,
      in: placeholders.includes(name) ? 'path' : headerFields.includes(name) ? 'header' : 'query',
      wireName: name,
    }));
  const unknownHeader = headerFields.find((name) => !names.includes(name as string)) as string | undefined;
  if (unknownHeader !== undefined) {
    throw new UtcpError('contract_param_unmapped', `header_fields cita una entrada inexistente: ${unknownHeader}`, `${at}/header_fields`);
  }
  return { method: upper, urlTemplate: url, params, bodyParam, headers, authSchemes: [] };
}

function parseCliTemplate(template: Fields, at: string): unknown {
  assertKnownKeys(
    template,
    ['name', 'call_template_type', 'provider_type', 'command', 'command_name', 'args', 'auth'],
    'manual_unknown_field',
    at,
  );
  rejectAuth(template, at);
  const command = alias(template, 'command', 'command_name', at);
  if (typeof command !== 'string') throw new UtcpError('manual_invalid', 'command es obligatorio', at);
  return { command, args: parseCliArgs(template.args ?? [], `${at}/args`) };
}

function rejectAuth(template: Fields, at: string): void {
  if (template.auth !== undefined && template.auth !== null) {
    throw new UtcpError('manual_auth_unsupported', 'auth no se admite en el contrato: las credenciales se aportan al ejecutar', `${at}/auth`);
  }
}

function alias(value: Fields, current: string, legacy: string, at: string): unknown {
  if (value[current] !== undefined && value[legacy] !== undefined) {
    throw new UtcpError('manual_ambiguous_field', `${current} y ${legacy} son excluyentes`, at);
  }
  return value[current] ?? value[legacy];
}
