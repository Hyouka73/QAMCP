import { CONTRACT_SCHEMA_VERSION, HTTP_METHODS, type HttpParam } from '../contracts.js';
import { UtcpError } from '../errors.js';
import { canonicalJson, isRecord } from '../json.js';
import { assertSupportedSchema } from '../schema-validator.js';

import { DiscoveryCollector, qualifiedId, type DiscoveryOptions, type DiscoveryResult, type OutputGap } from './discovery.js';

type Fields = Record<string, unknown>;

export interface OpenApiOptions extends DiscoveryOptions {
  /** Sustituye a `servers`. Necesaria si el documento no declara una URL absoluta. */
  readonly baseUrl?: string;
}

/** Límite de nodos por operación: impide la expansión exponencial de `$ref` anidadas. */
const MAX_NODES = 20_000;
const MAX_DEPTH = 64;
/** Límites por documento: las operaciones comparten `$ref`, así que uno pequeño puede expandirse sin medida. */
const MAX_OPERATIONS = 500;
const MAX_DOCUMENT_NODES = 100_000;
const MAX_DOCUMENT_CHARS = 16_777_216;
const PATH_ITEM_FIELDS = ['$ref', 'summary', 'description', 'servers', 'parameters'];

/** Documento OpenAPI 3.0–3.2 ya parseado. Cada operación produce un contrato HTTP o un rechazo explícito. */
export function parseOpenApi(document: unknown, options: OpenApiOptions = {}): DiscoveryResult {
  if (!isRecord(document)) throw new UtcpError('openapi_invalid', 'El documento OpenAPI debe ser un objeto', '#');
  if (typeof document.openapi !== 'string' || !/^3\.[012]\.\d+/.test(document.openapi)) {
    throw new UtcpError('openapi_unsupported_version', 'Solo se admite OpenAPI 3.0, 3.1 y 3.2', '#/openapi');
  }
  if (!isRecord(document.paths)) throw new UtcpError('openapi_invalid', 'paths es obligatorio', '#/paths');

  const collector = new DiscoveryCollector();
  const budget = new DocumentBudget();
  for (const [path, item] of Object.entries(document.paths)) {
    if (path.startsWith('x-')) continue;
    if (!path.startsWith('/') || !isRecord(item)) {
      throw new UtcpError('openapi_invalid', `Ruta inválida: ${path}`, `#/paths/${path}`);
    }
    for (const [key, operation] of Object.entries(item)) {
      if (PATH_ITEM_FIELDS.includes(key) || key.startsWith('x-')) continue;
      budget.operation(`#/paths/${path}/${key}`);
      const source = `${key.toUpperCase()} ${path}`;
      collector.add(source, (explainGap) => {
        const method = HTTP_METHODS.find((m) => m.toLowerCase() === key);
        if (!method || !isRecord(operation)) throw new UtcpError('openapi_invalid', `Operación no soportada: ${source}`, `#/paths/${path}/${key}`);
        return new OperationParser(document, options, budget).parse(path, method, item, operation, explainGap);
      });
      // El colector y `outputs()` convierten los `UtcpError` en rechazos parciales: el del documento se relanza.
      if (budget.exceeded) throw budget.exceeded;
    }
    if (item.$ref !== undefined) {
      collector.add(path, () => {
        throw new UtcpError('openapi_ref_invalid', '$ref en un path item no está soportado', `#/paths/${path}/$ref`);
      });
    }
  }
  return collector.result();
}

/** Gasto acumulado por todas las operaciones de un documento. Se cuenta durante la expansión, no después. */
class DocumentBudget {
  /** Tope superado. A diferencia del tope por operación, invalida el documento entero. */
  public exceeded: UtcpError | null = null;
  private operations = 0;
  private nodes = 0;
  private chars = 0;
  private readonly sizes = new WeakMap<object, number>();

  public operation(at: string): void {
    this.operations += 1;
    if (this.operations > MAX_OPERATIONS) this.exceed(`${MAX_OPERATIONS} operaciones`, at);
  }

  public node(at: string): void {
    this.nodes += 1;
    if (this.nodes > MAX_DOCUMENT_NODES) this.exceed(`${MAX_DOCUMENT_NODES} nodos expandidos`, at);
  }

  public text(length: number, at: string): void {
    this.chars += length;
    if (this.chars > MAX_DOCUMENT_CHARS) this.exceed(`${MAX_DOCUMENT_CHARS} caracteres expandidos`, at);
  }

  /** Valor que se copia sin recorrer. */
  public copy(value: unknown, at: string): void {
    this.text(typeof value === 'string' ? value.length : this.sizeOf(value), at);
  }

  private sizeOf(value: unknown): number {
    if (typeof value !== 'object' || value === null) return String(value).length;
    let size = this.sizes.get(value);
    if (size === undefined) {
      try {
        size = JSON.stringify(value).length;
      } catch {
        size = 0; // No es JSON o es demasiado profundo: `normalizeContract` rechaza la operación.
      }
      this.sizes.set(value, size);
    }
    return size;
  }

  private exceed(limit: string, at: string): never {
    this.exceeded = new UtcpError('openapi_too_complex', `El documento supera el máximo de ${limit}`, at);
    throw this.exceeded;
  }
}

class OperationParser {
  private nodes = 0;

  constructor(private readonly document: Fields, private readonly options: OpenApiOptions, private readonly budget: DocumentBudget) {}

  public parse(path: string, method: string, item: Fields, operation: Fields, explainGap: (gap: OutputGap) => void): unknown {
    const at = `#/paths/${path}/${method.toLowerCase()}`;
    const properties: Fields = {};
    const required: string[] = [];
    const params: HttpParam[] = [];

    for (const raw of this.mergeParameters(item.parameters, operation.parameters, at)) {
      const { name, in: location } = raw;
      this.budget.text(name.length, at);
      if (location !== 'path' && location !== 'query' && location !== 'header') {
        throw new UtcpError('openapi_parameter_unsupported', `Ubicación no soportada para ${name}: ${location}`, at);
      }
      const defaultStyle = location === 'query' ? 'form' : 'simple';
      const styled = (raw.fields.style ?? defaultStyle) !== defaultStyle
        || (location === 'query' && raw.fields.explode === false)
        || raw.fields.allowReserved === true
        || raw.fields.schema === undefined;
      if (styled) throw new UtcpError('openapi_parameter_unsupported', `Serialización no soportada para ${name}`, at);
      if (Object.hasOwn(properties, name)) {
        throw new UtcpError('openapi_parameter_conflict', `Parámetro ${name} repetido en ubicaciones distintas`, at);
      }
      properties[name] = this.schema(raw.fields.schema, at, []);
      if (raw.fields.required === true || location === 'path') required.push(name);
      params.push({ name, in: location, wireName: name });
    }

    let bodyParam: string | null = null;
    if (operation.requestBody !== undefined) {
      const body = this.deref(operation.requestBody, at);
      const media = isRecord(body.content) ? body.content['application/json'] : undefined;
      if (!isRecord(media)) {
        throw new UtcpError('contract_unsupported_content_type', 'Solo se admite requestBody application/json', `${at}/requestBody`);
      }
      if (Object.hasOwn(properties, 'body')) throw new UtcpError('openapi_parameter_conflict', 'Un parámetro ya se llama body', at);
      bodyParam = 'body';
      properties.body = this.schema(media.schema ?? {}, `${at}/requestBody`, []);
      if (body.required === true) required.push('body');
    }

    const id = typeof operation.operationId === 'string'
      ? operation.operationId
      : `${method.toLowerCase()}_${path.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}`;
    return {
      schemaVersion: CONTRACT_SCHEMA_VERSION,
      kind: 'http',
      contractId: qualifiedId(id, this.options),
      description: operation.summary ?? operation.description ?? '',
      inputs: { type: 'object', properties, required: required.sort(), additionalProperties: false },
      outputs: this.outputs(method, operation.responses, at, explainGap),
      tags: operation.tags ?? [],
      origin: { type: 'openapi', locator: `${method} ${path}` },
      invocation: {
        method,
        urlTemplate: this.baseUrl(item, operation, at).replace(/\/+$/, '') + path,
        params,
        bodyParam,
        headers: {},
        authSchemes: this.authSchemes(operation, at),
      },
    };
  }

  /**
   * Esquema común a todas las respuestas 2xx. Si no se puede garantizar uno, la operación sigue siendo
   * invocable, pero el contrato lo advierte: rechazarla impediría usar APIs válidas.
   */
  private outputs(method: string, responses: unknown, at: string, explainGap: (gap: OutputGap) => void): unknown {
    const gap = (reason: OutputGap['reason'], message: string): null => {
      explainGap({ reason, message: `${message}: la salida no se validará` });
      return null;
    };
    if (method === 'HEAD') return gap('no_body', 'HEAD no devuelve cuerpo');
    const success = Object.entries(isRecord(responses) ? responses : {}).filter(([status]) => /^2(?:\d\d|XX)$/i.test(status));
    if (success.length === 0) return gap('not_declared', 'No se declara ninguna respuesta 2xx');
    try {
      const schemas = success.map(([status, raw]) => {
        const where = `${at}/responses/${status}`;
        const { content } = this.deref(raw, where);
        const media = Object.entries(isRecord(content) ? content : {});
        const [type, json] = media[0] ?? [];
        if (media.length > 1) return 'mixed';
        if (type?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json' || !isRecord(json) || json.schema === undefined) return null;
        const schema = withoutWriteOnly(this.schema(json.schema, where, []));
        assertSupportedSchema(schema, where);
        return schema;
      });
      if (schemas.every((schema) => schema === null)) return gap('not_declared', 'Ninguna respuesta 2xx declara un esquema application/json');
      if (schemas.includes('mixed') || new Set(schemas.map(canonicalJson)).size > 1) {
        return gap('ambiguous', 'Las respuestas 2xx no comparten un único esquema application/json');
      }
      return schemas[0];
    } catch (error) {
      if (!(error instanceof UtcpError)) throw error;
      return gap('unsupported_schema', `Esquema de respuesta no soportado (${error.message}${error.location === null ? '' : `, en ${error.location}`})`);
    }
  }

  /** Los parámetros de la operación sustituyen a los del path item con igual nombre y ubicación. */
  private mergeParameters(shared: unknown, own: unknown, at: string): { name: string; in: string; fields: Fields }[] {
    const merged = new Map<string, { name: string; in: string; fields: Fields }>();
    for (const group of [shared ?? [], own ?? []]) {
      if (!Array.isArray(group)) throw new UtcpError('openapi_invalid', 'parameters debe ser una lista', at);
      for (const raw of group) {
        const fields = this.deref(raw, at);
        if (typeof fields.name !== 'string' || typeof fields.in !== 'string' || fields.name === '__proto__') {
          throw new UtcpError('openapi_invalid', 'Parámetro sin name o in válidos', at);
        }
        merged.set(`${fields.in}:${fields.name}`, { name: fields.name, in: fields.in, fields });
      }
    }
    return [...merged.values()];
  }

  private authSchemes(operation: Fields, at: string): string[] {
    const security = operation.security ?? this.document.security ?? [];
    if (!Array.isArray(security) || !security.every(isRecord)) throw new UtcpError('openapi_invalid', 'security inválido', at);
    const schemes = security.flatMap((requirement) => Object.keys(requirement));
    for (const scheme of schemes) this.budget.text(scheme.length, at);
    return schemes;
  }

  private baseUrl(item: Fields, operation: Fields, at: string): string {
    if (this.options.baseUrl !== undefined) return this.options.baseUrl;
    const servers = operation.servers ?? item.servers ?? this.document.servers;
    const server: unknown = Array.isArray(servers) ? servers[0] : undefined;
    if (!isRecord(server) || typeof server.url !== 'string') {
      throw new UtcpError('openapi_server_missing', 'No hay servers ni baseUrl', '#/servers');
    }
    this.budget.text(server.url.length, at);
    const variables = isRecord(server.variables) ? server.variables : {};
    const url = server.url.replace(/\{([^{}]+)\}/g, (whole, name: string) => {
      const variable = Object.hasOwn(variables, name) ? variables[name] : undefined;
      if (!isRecord(variable) || typeof variable.default !== 'string') return whole;
      this.budget.text(variable.default.length, at);
      return variable.default;
    });
    if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^{}]+$/.test(url)) {
      throw new UtcpError('openapi_server_missing', 'servers[0].url no es absoluta; indique baseUrl', '#/servers/0/url');
    }
    return url;
  }

  private deref(value: unknown, at: string): Fields {
    let current = value;
    const seen = new Set<string>();
    while (isRecord(current) && typeof current.$ref === 'string') {
      if (seen.has(current.$ref)) throw new UtcpError('openapi_ref_cycle', `Referencia cíclica: ${current.$ref}`, at);
      seen.add(current.$ref);
      current = this.pointer(current.$ref, at);
    }
    if (!isRecord(current)) throw new UtcpError('openapi_invalid', 'Se esperaba un objeto', at);
    return current;
  }

  private pointer(ref: string, at: string): unknown {
    if (!ref.startsWith('#/')) throw new UtcpError('openapi_ref_invalid', `Solo se admiten $ref locales: ${ref}`, at);
    this.budget.text(ref.length, at); // Recorrer la referencia también cuesta, aunque no se copie.
    let node: unknown = this.document;
    for (const part of ref.slice(2).split('/')) {
      const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
      if (typeof node !== 'object' || node === null || !Object.hasOwn(node, key)) {
        throw new UtcpError('openapi_ref_invalid', `$ref sin destino: ${ref}`, at);
      }
      node = (node as Fields)[key];
    }
    return node;
  }

  /** Incrusta `$ref` y traduce al subconjunto JSON Schema las particularidades de OpenAPI. */
  private schema(value: unknown, at: string, stack: readonly string[], depth = 0): unknown {
    this.budget.node(at);
    if (++this.nodes > MAX_NODES || depth > MAX_DEPTH) throw new UtcpError('openapi_too_complex', 'Esquema demasiado complejo', at);
    if (!isRecord(value)) {
      this.budget.copy(value, at);
      return value;
    }
    if (typeof value.$ref === 'string') {
      const sibling = Object.keys(value).find((key) => !['$ref', 'summary', 'description'].includes(key));
      if (sibling !== undefined) throw new UtcpError('openapi_ref_invalid', `${sibling} junto a $ref no está soportado`, at);
      if (stack.includes(value.$ref)) throw new UtcpError('openapi_ref_cycle', `Referencia cíclica: ${value.$ref}`, at);
      return this.schema(this.pointer(value.$ref, at), at, [...stack, value.$ref], depth + 1);
    }

    // Asignar `__proto__` alteraría el prototipo y el campo desaparecería en silencio.
    if (Object.hasOwn(value, '__proto__')) throw new UtcpError('openapi_invalid', 'Clave no permitida: __proto__', at);
    const out: Fields = {};
    for (const [key, child] of Object.entries(value)) {
      this.budget.text(key.length, at);
      // Anotaciones propias de OpenAPI, sin efecto de validación.
      if (key.startsWith('x-') || key === 'xml' || key === 'externalDocs' || key === 'example' || key === 'nullable') continue;
      if (key === 'properties' && isRecord(child)) {
        out.properties = Object.fromEntries(Object.entries(child).map(([name, s]) => {
          this.budget.text(name.length, at);
          return [name, this.schema(s, at, stack, depth + 1)];
        }));
      } else if (key === 'items' || key === 'additionalProperties') {
        out[key] = this.schema(child, at, stack, depth + 1);
      } else {
        this.budget.copy(child, at);
        out[key] = child;
      }
    }
    if (value.nullable === true && typeof out.type === 'string') out.type = [out.type, 'null'];
    for (const [exclusive, inclusive] of [['exclusiveMinimum', 'minimum'], ['exclusiveMaximum', 'maximum']] as const) {
      if (typeof out[exclusive] !== 'boolean') continue; // Forma booleana de OpenAPI 3.0.
      const strict = out[exclusive];
      delete out[exclusive];
      if (strict && out[inclusive] !== undefined) {
        out[exclusive] = out[inclusive];
        delete out[inclusive];
      }
    }
    return out;
  }
}

/** Una propiedad `writeOnly` no viaja en la respuesta aunque figure en `required`. */
function withoutWriteOnly(schema: unknown): unknown {
  if (!isRecord(schema)) return schema;
  const out: Fields = { ...schema };
  const properties = isRecord(schema.properties) ? schema.properties : {};
  if (Array.isArray(schema.required)) {
    out.required = schema.required.filter((name) => {
      const property = typeof name === 'string' && Object.hasOwn(properties, name) ? properties[name] : undefined;
      return !(isRecord(property) && property.writeOnly === true);
    });
  }
  if (isRecord(schema.properties)) out.properties = Object.fromEntries(Object.entries(properties).map(([name, child]) => [name, withoutWriteOnly(child)]));
  for (const key of ['items', 'additionalProperties']) {
    if (schema[key] !== undefined) out[key] = withoutWriteOnly(schema[key]);
  }
  return out;
}
