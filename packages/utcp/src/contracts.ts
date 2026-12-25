import { UtcpError } from './errors.js';
import { assertKnownKeys, canonicalJson, cloneJson, deepFreeze, isRecord, sha256Hex, type JsonObject } from './json.js';
import { isCredentialName } from './redaction.js';
import { assertSupportedSchema } from './schema-validator.js';

export const CONTRACT_SCHEMA_VERSION = '1';
export const HTTP_METHODS = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export interface HttpParam {
  /** Nombre del argumento en `inputs.properties`. */
  readonly name: string;
  readonly in: 'path' | 'query' | 'header';
  /** Nombre en la petición (marcador de ruta, clave de consulta o cabecera). */
  readonly wireName: string;
}

export interface HttpInvocation {
  readonly method: HttpMethod;
  /** Los marcadores `{x}` solo se admiten en la ruta, nunca en esquema, host, puerto ni consulta. */
  readonly urlTemplate: string;
  readonly params: readonly HttpParam[];
  /** Argumento enviado como cuerpo JSON, o null. */
  readonly bodyParam: string | null;
  readonly headers: Readonly<Record<string, string>>;
  /** Esquemas de seguridad declarados por el origen. Informativo: las credenciales las aporta el llamador. */
  readonly authSchemes: readonly string[];
}

export type CliArgToken =
  | { readonly type: 'literal'; readonly value: string }
  | { readonly type: 'param'; readonly name: string; readonly allowLeadingDash: boolean }
  | { readonly type: 'option'; readonly option: string; readonly name: string; readonly style: 'separate' | 'equals' }
  | { readonly type: 'flag'; readonly flag: string; readonly name: string };

export interface CliInvocation {
  /** Clave de la allowlist de comandos de la política; no es una ruta ni una línea de shell. */
  readonly command: string;
  readonly args: readonly CliArgToken[];
}

export interface ContractOrigin {
  readonly type: 'utcp_manual' | 'openapi' | 'cli_definition';
  readonly locator: string;
}

interface ContractBase {
  readonly schemaVersion: typeof CONTRACT_SCHEMA_VERSION;
  readonly contractId: string;
  readonly description: string;
  readonly inputs: JsonObject;
  /** Si existe, la salida satisfactoria se valida contra este esquema. */
  readonly outputs: JsonObject | null;
  readonly tags: readonly string[];
  readonly origin: ContractOrigin;
}
export interface HttpContract extends ContractBase {
  readonly kind: 'http';
  readonly invocation: HttpInvocation;
}
export interface CliContract extends ContractBase {
  readonly kind: 'cli';
  readonly invocation: CliInvocation;
}
export type UtcpContract = HttpContract | CliContract;

/** Cabeceras de encuadre, enrutado o proxy: controlarlas permitiría request smuggling o suplantar el host. */
const FORBIDDEN_HEADERS = [
  'host', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'upgrade', 'te', 'trailer', 'expect',
  'accept-encoding', 'content-type',
];
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;
export const PLACEHOLDER = /\{([^{}]+)\}/g;

export function isAllowedHeaderName(name: string): boolean {
  const lower = name.toLowerCase();
  return HEADER_NAME.test(name) && !FORBIDDEN_HEADERS.includes(lower) && !lower.startsWith('proxy-');
}
export function isValidHeaderValue(value: string): boolean {
  return HEADER_VALUE.test(value);
}

/** SHA-256 de la forma canónica. Dos contratos con las claves en otro orden producen el mismo hash. */
export function hashContract(contract: UtcpContract): string {
  return sha256Hex(canonicalJson(contract));
}

/**
 * Única puerta de entrada al tipo canónico: valida una estructura desconocida, rechaza campos
 * extra y devuelve una copia inmutable. Los parsers y el registro pasan todos por aquí.
 */
export function normalizeContract(input: unknown): UtcpContract {
  const value: unknown = cloneJson(input);
  if (!isRecord(value)) throw invalid('El contrato debe ser un objeto', '#');
  assertKnownKeys(
    value,
    ['schemaVersion', 'kind', 'contractId', 'description', 'inputs', 'outputs', 'tags', 'origin', 'invocation'],
    'contract_unknown_field',
    '#',
  );
  if (value.schemaVersion !== CONTRACT_SCHEMA_VERSION) throw invalid('schemaVersion no soportada', '#/schemaVersion');
  const contractId = text(value.contractId, '#/contractId');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/.test(contractId)) throw invalid('contractId con formato inválido', '#/contractId');
  if (typeof value.description !== 'string') throw invalid('description debe ser una cadena', '#/description');

  assertSupportedSchema(value.inputs, '#/inputs');
  const inputs = value.inputs as JsonObject;
  if (inputs.type !== 'object') throw invalid('inputs debe declarar type: object', '#/inputs/type');
  if (value.outputs !== null) assertSupportedSchema(value.outputs, '#/outputs');

  const tags = [...new Set(list(value.tags, '#/tags').map((tag, i) => text(tag, `#/tags/${i}`)))].sort();
  const origin = record(value.origin, '#/origin');
  assertKnownKeys(origin, ['type', 'locator'], 'contract_unknown_field', '#/origin');
  if (origin.type !== 'utcp_manual' && origin.type !== 'openapi' && origin.type !== 'cli_definition') {
    throw invalid('origin.type desconocido', '#/origin/type');
  }
  const base: ContractBase = {
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    contractId,
    description: value.description,
    inputs,
    outputs: value.outputs as JsonObject | null,
    tags,
    origin: { type: origin.type, locator: text(origin.locator, '#/origin/locator') },
  };
  const invocation = record(value.invocation, '#/invocation');
  if (value.kind === 'http') return deepFreeze({ ...base, kind: 'http', invocation: normalizeHttp(invocation, inputs) });
  if (value.kind === 'cli') return deepFreeze({ ...base, kind: 'cli', invocation: normalizeCli(invocation, inputs) });
  throw invalid('kind debe ser http o cli', '#/kind');
}

function normalizeHttp(value: Record<string, unknown>, inputs: JsonObject): HttpInvocation {
  const at = '#/invocation';
  assertKnownKeys(value, ['method', 'urlTemplate', 'params', 'bodyParam', 'headers', 'authSchemes'], 'contract_unknown_field', at);
  const method = HTTP_METHODS.find((m) => m === value.method);
  if (!method) throw invalid('Método HTTP no soportado', `${at}/method`);
  const urlTemplate = text(value.urlTemplate, `${at}/urlTemplate`);
  const placeholders = assertUrlTemplate(urlTemplate, `${at}/urlTemplate`);

  const params = list(value.params, `${at}/params`).map((raw, i): HttpParam => {
    const where = `${at}/params/${i}`;
    const param = record(raw, where);
    assertKnownKeys(param, ['name', 'in', 'wireName'], 'contract_unknown_field', where);
    if (param.in !== 'path' && param.in !== 'query' && param.in !== 'header') throw invalid('Ubicación de parámetro no soportada', `${where}/in`);
    const wireName = text(param.wireName, `${where}/wireName`);
    if (param.in === 'header' && !isAllowedHeaderName(wireName)) {
      throw new UtcpError('contract_header_forbidden', `Cabecera no permitida: ${wireName}`, `${where}/wireName`);
    }
    return { name: text(param.name, `${where}/name`), in: param.in, wireName };
  });
  // El orden de declaración no cambia la petición lógica: se ordena para estabilizar el hash.
  params.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const wirePaths = params.filter((p) => p.in === 'path');
  const required = (inputs.required ?? []) as readonly string[];
  if (wirePaths.length !== placeholders.size || wirePaths.some((p) => !placeholders.has(p.wireName))) {
    throw new UtcpError('contract_param_unmapped', 'Los marcadores de la URL y los parámetros de ruta no coinciden', `${at}/urlTemplate`);
  }
  for (const param of wirePaths) {
    if (!required.includes(param.name)) throw invalid(`El parámetro de ruta ${param.name} debe ser required`, '#/inputs/required');
  }

  const bodyParam = value.bodyParam === null ? null : text(value.bodyParam, `${at}/bodyParam`);
  if (bodyParam !== null && (method === 'GET' || method === 'HEAD' || method === 'OPTIONS')) {
    throw new UtcpError('contract_body_not_allowed', `${method} no admite cuerpo`, `${at}/bodyParam`);
  }
  assertMapping(inputs, [...params.map((p) => p.name), ...(bodyParam === null ? [] : [bodyParam])], true);

  const headers: [string, string][] = [];
  for (const [rawName, rawValue] of Object.entries(record(value.headers, `${at}/headers`))) {
    const name = rawName.toLowerCase();
    const where = `${at}/headers/${rawName}`;
    if (!isAllowedHeaderName(rawName)) throw new UtcpError('contract_header_forbidden', `Cabecera no permitida: ${rawName}`, where);
    // Un contrato se versiona y se audita: no puede transportar credenciales.
    if (isCredentialName(name)) throw new UtcpError('contract_embedded_secret', `Cabecera sensible fija en el contrato: ${rawName}`, where);
    if (typeof rawValue !== 'string' || !isValidHeaderValue(rawValue)) throw invalid('Valor de cabecera inválido', where);
    headers.push([name, rawValue]);
  }
  const wireHeaders = [...headers.map(([name]) => name), ...params.filter((p) => p.in === 'header').map((p) => p.wireName.toLowerCase())];
  if (new Set(wireHeaders).size !== wireHeaders.length) throw invalid('Cabecera duplicada', `${at}/headers`);

  const authSchemes = [...new Set(list(value.authSchemes, `${at}/authSchemes`).map((s, i) => text(s, `${at}/authSchemes/${i}`)))].sort();
  return { method, urlTemplate, params, bodyParam, headers: Object.fromEntries(headers), authSchemes };
}

/** Con `charCodeAt` y no con una expresión regular: `no-control-regex` es un error de lint en este repositorio. */
function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Devuelve los marcadores de ruta tras garantizar que el origen de la URL es fijo.
 *
 * Solo se admite lo que el analizador de URL lee igual que estas comprobaciones: él elimina TAB, LF y CR, trata `\` como `/`
 * y se salta las barras de más, de modo que `https://<TAB>/api.test{x}/` tendría el marcador en el host y no en la ruta.
 */
function assertUrlTemplate(template: string, location: string): Set<string> {
  const fail = (message: string): UtcpError => new UtcpError('contract_url_template_invalid', message, location);
  const names = [...template.matchAll(PLACEHOLDER)].map((match) => match[1] ?? '');
  const placeholders = new Set(names);
  if (placeholders.size !== names.length) throw fail('Marcador repetido en la URL');
  if (/[{}]/.test(template.replace(PLACEHOLDER, ''))) throw fail('Llaves desbalanceadas en la URL');
  if (hasControlOrSpace(template) || template.includes('\\')) throw fail('No se admiten espacios, caracteres de control ni barras invertidas en la URL');
  if (names.length > 0) {
    if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#{}]+\//.test(template)) throw fail('Solo se admiten marcadores en la ruta, no en esquema, host ni puerto');
    if (/[?#][^]*\{/.test(template)) throw fail('No se admiten marcadores en consulta ni fragmento');
  }
  let url: URL;
  let other: URL;
  try {
    url = new URL(template.replace(PLACEHOLDER, 'x'));
    other = new URL(template.replace(PLACEHOLDER, '0.y'));
  } catch {
    throw fail('URL inválida');
  }
  if (url.protocol !== other.protocol || url.host !== other.host) throw fail('El origen no puede depender de un marcador');
  if (/^https?:$/.test(url.protocol) && !/^[^:]+:\/\/[^/]/.test(template)) throw fail('La URL debe tener la forma esquema://host/ruta');
  if (url.hash) throw fail('No se admite fragmento en la URL');
  // También sin nombre (`https://@host`), que el analizador descarta en silencio.
  let embedsSecret = /^[^:]+:\/\/[^/?#]*@/.test(template);
  url.searchParams.forEach((_value, name) => {
    embedsSecret ||= isCredentialName(name);
  });
  if (embedsSecret) {
    throw new UtcpError('contract_embedded_secret', 'La URL del contrato contiene credenciales', location);
  }
  return placeholders;
}

function normalizeCli(value: Record<string, unknown>, inputs: JsonObject): CliInvocation {
  const at = '#/invocation';
  assertKnownKeys(value, ['command', 'args'], 'contract_unknown_field', at);
  const args = list(value.args, `${at}/args`).map((raw, i): CliArgToken => {
    const where = `${at}/args/${i}`;
    const token = record(raw, where);
    const known = (keys: string[]): void => assertKnownKeys(token, ['type', ...keys], 'contract_unknown_field', where);
    switch (token.type) {
      case 'literal':
        known(['value']);
        if (typeof token.value !== 'string' || token.value.includes('\0')) throw invalid('Literal inválido', `${where}/value`);
        return { type: 'literal', value: token.value };
      case 'param':
        known(['name', 'allowLeadingDash']);
        if (typeof token.allowLeadingDash !== 'boolean') throw invalid('allowLeadingDash debe ser booleano', where);
        return { type: 'param', name: text(token.name, `${where}/name`), allowLeadingDash: token.allowLeadingDash };
      case 'option':
        known(['option', 'name', 'style']);
        if (token.style !== 'separate' && token.style !== 'equals') throw invalid('style debe ser separate o equals', `${where}/style`);
        return { type: 'option', option: optionName(token.option, where), name: text(token.name, `${where}/name`), style: token.style };
      case 'flag':
        known(['flag', 'name']);
        return { type: 'flag', flag: optionName(token.flag, where), name: text(token.name, `${where}/name`) };
      default:
        throw invalid('Tipo de argumento CLI desconocido', `${where}/type`);
    }
  });
  assertMapping(inputs, args.flatMap((token) => (token.type === 'literal' ? [] : [token.name])), false);
  return { command: text(value.command, `${at}/command`), args };
}

function optionName(value: unknown, location: string): string {
  if (typeof value !== 'string' || !/^--?[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value)) throw invalid('Nombre de opción inválido', location);
  return value;
}

/** Biyección entre entradas declaradas y su destino: un argumento sin destino se perdería en silencio. */
function assertMapping(inputs: JsonObject, mapped: readonly string[], unique: boolean): void {
  const declared = Object.keys(isRecord(inputs.properties) ? inputs.properties : {});
  const missing = declared.find((name) => !mapped.includes(name)) ?? mapped.find((name) => !declared.includes(name));
  if (missing !== undefined) {
    throw new UtcpError('contract_param_unmapped', `Parámetro sin correspondencia entre inputs e invocación: ${missing}`, '#/inputs/properties');
  }
  if (unique && new Set(mapped).size !== mapped.length) throw invalid('Un argumento tiene más de un destino', '#/invocation/params');
}

function invalid(message: string, location: string): UtcpError {
  return new UtcpError('contract_invalid', message, location);
}
function text(value: unknown, location: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) throw invalid('Se esperaba una cadena no vacía', location);
  return value;
}
function list(value: unknown, location: string): unknown[] {
  if (!Array.isArray(value)) throw invalid('Se esperaba una lista', location);
  return value;
}
function record(value: unknown, location: string): Record<string, unknown> {
  if (!isRecord(value)) throw invalid('Se esperaba un objeto', location);
  return value;
}
