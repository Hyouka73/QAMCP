import { isAbsolute } from 'node:path';

import type { CapabilitySection, HostCapabilities, MobileToolConfig, UtcpToolConfig } from './capability-runtime.js';
import { boundedText, integerIn, onlyKeys } from './handlers/capability-arguments.js';
import { DEFAULT_ISOLATION_LIMITS, type DocumentValidationHostConfig, type UtcpHostConfig } from './ports/index.js';

const MAX_CONFIG_CHARS = 262_144;
const MAX_PATH_CHARS = 4_096;
const MAX_TIMEOUT_MS = 60_000;
const MAX_TRANSFER_BYTES = 8 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;
/** El mismo mínimo que exige el puerto: así el aviso de arranque también cubre este error. */
const MIN_HEAP_MB = 32;
const HTTP_METHODS = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'];
/** Solo lectura si el operador no dice otra cosa. */
const DEFAULT_METHODS = ['GET', 'HEAD'];
const DEVICE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** Configuración con la que ninguna de las tres capacidades se puede usar. */
export const INVALID_CAPABILITIES: HostCapabilities = Object.freeze({ utcp: 'invalid', mobile: 'invalid', documentValidation: 'invalid' });

/** Nunca sale de este módulo: una sección que no se entiende queda como `'invalid'`. */
class InvalidSection extends Error {}

/**
 * Lee `capabilities.json`, que solo escribe el operador del host. Un error dentro de una sección invalida esa sección;
 * si no se entiende el archivo o su raíz, se invalidan las tres: no se sabe qué quería restringir.
 */
export function parseHostCapabilities(text: string): HostCapabilities {
  if (text.length > MAX_CONFIG_CHARS) return INVALID_CAPABILITIES;
  let root: unknown;
  try { root = JSON.parse(text); } catch { return INVALID_CAPABILITIES; }
  if (!onlyKeys(root, ['version', 'utcp', 'mobile', 'document_validation']) || root.version !== 1) return INVALID_CAPABILITIES;
  return {
    ...section('utcp', root.utcp, utcpSection),
    ...section('mobile', root.mobile, mobileSection),
    ...section('documentValidation', root.document_validation, documentSection),
  };
}

function section<Name extends string, T>(name: Name, value: unknown, parse: (value: unknown) => T): Partial<Record<Name, CapabilitySection<T>>> {
  if (value === undefined) return {};
  let parsed: CapabilitySection<T>;
  try { parsed = parse(value); } catch { parsed = 'invalid'; }
  return { [name]: parsed } as Record<Name, CapabilitySection<T>>;
}

function utcpSection(input: unknown): UtcpToolConfig {
  const value = record(input, ['project_roots', 'http', 'cli', 'sensitive_names', 'expose_output']);
  if (value.http === undefined && value.cli === undefined) throw new InvalidSection();
  const http = value.http === undefined ? null : httpSection(value.http);
  const cli = value.cli === undefined ? null : cliSection(value.cli);
  return {
    port: {
      ...(http ? { http: http.port } : {}),
      ...(cli ? { cli: cli.port } : {}),
      ...optional('sensitiveNames', value.sensitive_names, (names) => list(names, 0, 100, (name) => boundedText(name, 200))),
    },
    projectRoots: projectRoots(value.project_roots),
    allowedOrigins: http?.origins ?? [],
    allowedMethods: http?.methods ?? DEFAULT_METHODS,
    allowedCliOptions: cli?.options ?? {},
    exposeOutput: value.expose_output === undefined ? false : flag(value.expose_output),
  };
}

function httpSection(input: unknown): { port: NonNullable<UtcpHostConfig['http']>; origins: readonly string[]; methods: readonly string[] } {
  // `follow_redirects` no existe: seguir un salto podría salir de `allowed_origins`.
  const value = record(input, ['allowed_origins', 'allowed_methods', 'allow_private', 'timeout_ms', 'max_response_bytes']);
  return {
    port: {
      followRedirects: false,
      ...optional('allowPrivate', value.allow_private, (entries) => list(entries, 0, 100, (entry) => boundedText(entry, 300))),
      ...optional('timeoutMs', value.timeout_ms, integer(MAX_TIMEOUT_MS)),
      ...optional('maxResponseBytes', value.max_response_bytes, integer(MAX_TRANSFER_BYTES)),
    },
    origins: list(value.allowed_origins, 1, 50, isOrigin),
    methods: value.allowed_methods === undefined
      ? DEFAULT_METHODS
      : list(value.allowed_methods, 1, HTTP_METHODS.length, (method) => typeof method === 'string' && HTTP_METHODS.includes(method)),
  };
}

function cliSection(input: unknown): { port: NonNullable<UtcpHostConfig['cli']>; options: Readonly<Record<string, readonly string[]>> } {
  // Sin clave `env`: el archivo no debe guardar secretos. `inherit_env` solo lleva nombres.
  const value = record(input, ['cwd', 'commands', 'inherit_env', 'timeout_ms', 'max_output_bytes']);
  const commands = Object.entries(record(value.commands)).map(([name, command]) => {
    if (!boundedText(name, 200)) throw new InvalidSection();
    const { executable, args_prefix: prefix, allowed_options: options = [] } = record(command, ['executable', 'args_prefix', 'allowed_options']);
    return {
      name,
      // Que la ruta sea absoluta y no un script por lotes lo comprueba el motor.
      command: { executable: path(executable), argsPrefix: list(prefix, 0, 100, (item) => typeof item === 'string' && item.length <= MAX_PATH_CHARS && !item.includes('\0')) },
      options: list(options, 0, 100, (option) => boundedText(option, 200) && option.startsWith('-')),
    };
  });
  if (commands.length === 0 || commands.length > 100) throw new InvalidSection();
  return {
    port: {
      cwd: absolutePath(value.cwd),
      commands: Object.fromEntries(commands.map(({ name, command }) => [name, command])),
      ...optional('inheritEnv', value.inherit_env, (names) => list(names, 0, 100, (name) => boundedText(name, 200) && !name.includes('='))),
      ...optional('timeoutMs', value.timeout_ms, integer(MAX_TIMEOUT_MS)),
      ...optional('maxOutputBytes', value.max_output_bytes, integer(MAX_TRANSFER_BYTES)),
    },
    options: Object.fromEntries(commands.map(({ name, options }) => [name, options])),
  };
}

function mobileSection(input: unknown): MobileToolConfig {
  const value = record(input, ['project_roots', 'adb_path', 'allowed_devices', 'artifact_directory']);
  return {
    port: { adbPath: path(value.adb_path), ...optional('artifactDirectory', value.artifact_directory, path) },
    projectRoots: projectRoots(value.project_roots),
    allowedDevices: list(value.allowed_devices, 1, 50, (device) => typeof device === 'string' && DEVICE_ID.test(device)),
  };
}

function documentSection(input: unknown): DocumentValidationHostConfig {
  const value = record(input, ['timeout_ms', 'max_heap_mb', 'max_concurrent', 'max_file_bytes', 'trust_stale_formula_cache']);
  const defaults = DEFAULT_ISOLATION_LIMITS;
  return {
    // Las claves ausentes se omiten: un `undefined` explícito invalidaría los topes del puerto.
    isolation: {
      ...optional('timeoutMs', value.timeout_ms, integer(defaults.timeoutMs)),
      ...optional('maxHeapMb', value.max_heap_mb, integer(defaults.maxHeapMb, MIN_HEAP_MB)),
      ...optional('maxConcurrent', value.max_concurrent, integer(defaults.maxConcurrent)),
    },
    ...optional('limits', value.max_file_bytes, (bytes) => ({ maxFileBytes: integer(MAX_DOCUMENT_BYTES)(bytes) })),
    ...optional('trustStaleFormulaCache', value.trust_stale_formula_cache, flag),
  };
}

function record(value: unknown, keys?: readonly string[]): Record<string, unknown> {
  if (!onlyKeys(value, keys ?? Object.keys(value ?? {}))) throw new InvalidSection();
  return value;
}

function optional<Name extends string, T>(name: Name, value: unknown, parse: (value: unknown) => T): Partial<Record<Name, T>> {
  return value === undefined ? {} : { [name]: parse(value) } as Record<Name, T>;
}

function list(value: unknown, min: number, max: number, accepts: (item: unknown) => boolean): readonly string[] {
  if (!Array.isArray(value) || value.length < min || value.length > max || !value.every(accepts)) throw new InvalidSection();
  return value as string[];
}

function integer(max: number, min = 1): (value: unknown) => number {
  return (value) => {
    if (!integerIn(value, min, max)) throw new InvalidSection();
    return value;
  };
}

function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new InvalidSection();
  return value;
}

function path(value: unknown): string {
  if (!boundedText(value, MAX_PATH_CHARS)) throw new InvalidSection();
  return value;
}

function absolutePath(value: unknown): string {
  const absolute = path(value);
  if (!isAbsolute(absolute)) throw new InvalidSection();
  return absolute;
}

/** Obligatorias: sin ellas, cualquier proyecto autorizado usaría los accesos de otro. */
function projectRoots(value: unknown): readonly string[] {
  return list(value, 1, 50, (root) => boundedText(root, MAX_PATH_CHARS) && isAbsolute(root));
}

function isOrigin(value: unknown): boolean {
  if (!boundedText(value, 300) || !URL.canParse(value)) return false;
  const { origin, protocol } = new URL(value);
  return origin === value && (protocol === 'http:' || protocol === 'https:');
}
