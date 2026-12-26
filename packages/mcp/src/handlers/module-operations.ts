import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, type Stats,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';

import { ProcessingLimitError } from '@qap/engine';
import { FileSystemStorage, LockManager, ModuleBackupManager, SemanticHasher, UpdateGuard } from '@qap/knowledge';
import type { ModuleContext, Selectors, SemanticHash } from '@qap/shared';
import YAML from 'yaml';

import { isSafePathSegment, normalizePathKey, resolveContainedPath, UnsafeStoragePathError } from '../application/safe-storage.js';

import { ModuleOperationError, systemFailure, type ModuleScope } from './root-operation.js';
import { assertProjectSegment, isObject } from './state-services.js';
import { MAX_JSON_BYTES, MAX_YAML_BYTES, OutOfTimeError, ParseBudget, parseYamlValue } from './status.handler.js';

/** Acciones de `qap_project` que actúan sobre una carpeta autorizada, no sobre un proyecto registrado. */
export const MODULE_ACTIONS: ReadonlySet<string> = new Set([
  'module_context', 'search_selectors', 'module_update_preview', 'module_update_apply', 'module_backups', 'module_rollback',
]);

type Payload = Record<string, unknown>;

const MODULES = '.qa/modules';
const BACKUPS = '.qa/cache/backups';
const LOCKS = '.qa/cache/locks';
const CONTEXT = 'context.yaml';
const SELECTORS = 'selectors.json';
const DEFAULT_VIEW = 'views/default/';
const MANIFEST = 'manifest.json';
const SEMANTIC_HASH = 'semantic-hash.json';
const STAGED_SUFFIX = '.rollback-tmp';
const TOKEN_VERSION = 'module-token-1';
/** Elementos por lista en una respuesta; el total real se devuelve aparte. */
const MAX_LISTED = 20_000;
/** Lo que puede durar una búsqueda: retiene el bloqueo del host, que comparten todos los proyectos. */
const SEARCH_BUDGET_MS = 15_000;
/** Un nombre que envía el agente se repite en el mensaje de error: no debe poder agrandarlo sin límite. */
const MAX_ECHO = 1024;

const PROTECTABLE_FILE_NAMES: ReadonlySet<string> = new Set([CONTEXT, 'rules.yaml']);
const TEST_CASE_FILE_PATTERN = /^TC-.+\.ya?ml$/;

/** Cualquier valor de un archivo del proyecto, con el mismo texto que daría una plantilla. */
const textOf = (value: unknown): string => String(value);
const clip = (text: string): string => text.length > MAX_ECHO ? `${text.slice(0, MAX_ECHO)}…` : text;
const fileTooLarge = (label: string) => new ModuleOperationError('module_file_too_large', `El archivo ${label} supera los límites de lectura.`);
const fileInvalid = (label: string) => new ModuleOperationError('module_file_invalid', `El archivo ${label} no se puede interpretar.`);
const integrity = (detail: string) => new ModuleOperationError('backup_integrity_failed', `Error de integridad: ${detail}`);
const isCode = (error: unknown, code: string): boolean => error instanceof ModuleOperationError && error.code === code;
/** Lo que nunca se puede tratar como «el archivo no se entiende, sigue sin él». */
const isRefusal = (error: unknown): boolean => error instanceof UnsafeStoragePathError ||
  isCode(error, 'module_file_too_large') || isCode(error, 'confirmation_stale');

// ---------------------------------------------------------------------------
// Rutas y lecturas
// ---------------------------------------------------------------------------

function isSegment(name: unknown): name is string {
  try { assertProjectSegment(name as string); return isSafePathSegment(name as string); } catch { return false; }
}

/** Ruta relativa de una carpeta de módulo, o `null` si el nombre no puede ser el de un módulo: se trata como inexistente. */
const folderOf = (base: string, name: unknown): string | null => isSegment(name) ? `${base}/${name}` : null;

/**
 * Un archivo del proyecto: `label` es la ruta relativa que se puede publicar. Con `expected`, la huella que ya se le tomó, solo
 * se admite ese contenido: lo que se interpreta es lo mismo que cubre el token.
 */
interface ProjectFile { readonly path: string; readonly label: string; readonly expected?: Fingerprint }
/** SHA-256 del contenido, `directory` si no es un archivo o `null` si no existe. */
type Fingerprint = string | null;
/** Rechaza enlaces en cualquier tramo. */
const locate = (root: string, label: string): ProjectFile => ({ path: resolveContainedPath(root, label), label });

function statOf(path: string): Stats | null {
  try { return lstatSync(path); } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  }
}

const exists = ({ path, expected }: ProjectFile): boolean => expected === undefined ? statOf(path) !== null : expected !== null;

const systemError = (code: string, path: string): Error => Object.assign(new Error(code), { code, path });
const fileChanged = (label: string) => new ModuleOperationError('confirmation_stale',
  `El archivo ${label} cambió mientras se leía; no se modificó nada. Repite el comando para ver el estado actual.`);

function readBounded(file: ProjectFile, limit: number): string {
  const { path, label, expected } = file;
  if (expected === undefined) return readContent(file, limit).toString('utf8');
  if (expected === null || expected === 'directory') throw systemError(expected === null ? 'ENOENT' : 'EISDIR', path);
  let content: Buffer;
  try { content = readContent(file, limit); } catch (error) {
    // Hace un momento se leyó entero para tomarle la huella: si ahora falta o no se deja leer, tampoco es lo que se mostró.
    throw isRefusal(error) ? error : fileChanged(label);
  }
  if (createHash('sha256').update(content).digest('hex') !== expected) throw fileChanged(label);
  return content.toString('utf8');
}

function readContent({ path, label }: ProjectFile, limit: number): Buffer {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1)) throw new UnsafeStoragePathError('Linked file rejected');
  if (!stat.isFile()) throw systemError('EISDIR', path);
  if (stat.size > limit) throw fileTooLarge(label);
  return readFileSync(path);
}

function readYaml(file: ProjectFile, budget: ParseBudget): unknown {
  const content = readBounded(file, MAX_YAML_BYTES);
  try { return parseYamlValue(budget, content); } catch (error) {
    throw error instanceof OutOfTimeError ? fileTooLarge(file.label) : fileInvalid(file.label);
  }
}

function readJson(file: ProjectFile): unknown {
  const content = readBounded(file, MAX_JSON_BYTES);
  try { return JSON.parse(content); } catch { throw fileInvalid(file.label); }
}

/** Para los datos que se dan por ausentes si no se entienden. Superar un límite no es lo mismo que estar vacío. */
function orAbsent<T>(read: () => T): T | null {
  try { return read(); } catch (error) {
    if (isRefusal(error)) throw error;
    return null;
  }
}

/** El de la vista `default` si existe y, si no, el de la raíz del módulo: la misma preferencia que `FileSystemStorage`. */
function preferredView(at: (label: string) => ProjectFile, folder: string, name: string): ProjectFile {
  const view = at(`${folder}/${DEFAULT_VIEW}${name}`);
  return exists(view) ? view : at(`${folder}/${name}`);
}

function assertAnswerFits(payload: Payload, label: string): Payload {
  if (Buffer.byteLength(JSON.stringify(payload)) > MAX_JSON_BYTES) throw fileTooLarge(label);
  return payload;
}

/** Archivos normales bajo `directory`, relativos y en POSIX, en el orden de la carpeta. No entra en enlaces. */
function listFiles(directory: string, accepts: (name: string, isFile: boolean) => boolean, prefix = ''): string[] {
  return readdirSync(join(directory, prefix), { withFileTypes: true }).flatMap(entry => {
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory()) return listFiles(directory, accepts, `${path}/`);
    return accepts(entry.name, entry.isFile()) ? [path] : [];
  });
}

// ---------------------------------------------------------------------------
// Token de confirmación
// ---------------------------------------------------------------------------

/** Por bloques y sin interpretar: sirve para archivos de cualquier tamaño. */
async function fingerprint(path: string): Promise<Fingerprint> {
  const stat = statOf(path);
  if (!stat) return null;
  if (!stat.isFile()) return 'directory';
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const file = await open(path, 'r');
  try {
    for (let read = await file.read(buffer); read.bytesRead > 0; read = await file.read(buffer)) hash.update(buffer.subarray(0, read.bytesRead));
  } finally { await file.close(); }
  return hash.digest('hex');
}

/**
 * Huella del estado que vio quien confirma. No es un secreto ni un permiso: se recalcula al aplicar, así que sirve entre dos
 * servidores distintos y deja de valer en cuanto cambia uno de los archivos.
 */
async function confirmationToken({ root, authority }: ModuleScope, action: 'update' | 'rollback', module: string,
  variant: boolean | string, labels: readonly string[]): Promise<{ token: string; fingerprints: ReadonlyMap<string, Fingerprint> }> {
  const fingerprints = new Map<string, Fingerprint>();
  for (const label of [...new Set(labels)].sort()) fingerprints.set(label, await fingerprint(locate(root, label).path));
  const token = createHash('sha256').update(JSON.stringify([
    TOKEN_VERSION, action, normalizePathKey(root), authority.generation, authority.grant_id, module, variant, [...fingerprints],
  ])).digest('hex');
  return { token, fingerprints };
}

const confirmationStale = (module: string) => new ModuleOperationError('confirmation_stale',
  `Los archivos del módulo '${clip(module)}' cambiaron después de la vista previa; no se modificó nada. Repite el comando para ver el estado actual.`);

// ---------------------------------------------------------------------------
// Huella semántica
// ---------------------------------------------------------------------------

function semanticHashOf(context: unknown, selectors: unknown, label: string): SemanticHash {
  const route = isObject(context) ? context.base_route : undefined;
  const map = isObject(selectors) ? selectors.selectors as Record<string, string> | null | undefined : undefined;
  try {
    return new SemanticHasher().generate(
      { routes: typeof route === 'string' && route !== '' ? [route] : [], selectors: map ?? {} }, [CONTEXT, SELECTORS]);
  } catch (error) {
    // La memoria del proceso no es de ningún archivo. El mensaje del tope es un texto fijo y no cita el proyecto.
    if (error instanceof ProcessingLimitError && error.code === 'MEMORY_EXCEEDED') {
      throw new ModuleOperationError('module_operation_failed', `No se pudo completar la operación. ${error.message}`, {}, { cause: error });
    }
    if (error instanceof ProcessingLimitError) throw fileTooLarge(label);
    throw error;
  }
}

const hashFiles = (context: ProjectFile, selectors: ProjectFile, budget: ParseBudget): SemanticHash =>
  semanticHashOf(orAbsent(() => readYaml(context, budget)), orAbsent(() => readJson(selectors)), selectors.label);

/**
 * Huella semántica de una carpeta con forma de módulo (context.yaml y selectors.json en su raíz), sea el módulo o un respaldo.
 * Un archivo ausente o ilegible cuenta como sin rutas o sin selectores; uno que supera un límite de lectura es un error.
 */
export function computeModuleSemanticHash(dir: string, budget: ParseBudget = new ParseBudget()): SemanticHash {
  return hashFiles({ path: join(dir, CONTEXT), label: CONTEXT }, { path: join(dir, SELECTORS), label: SELECTORS }, budget);
}

// ---------------------------------------------------------------------------
// Redacción de variables sensibles en module_context
// ---------------------------------------------------------------------------

export const REDACTED_MODULE_VARIABLE = '[REDACTED]';

const SENSITIVE_VARIABLE_STEMS = [
  'authorization', 'cookie', 'apikey', 'accesskey', 'privatekey', 'authkey', 'secret', 'token',
  'password', 'passwd', 'pwd', 'passphrase', 'credential', 'credencial', 'signature',
  'sessionid', 'sessid', 'storagestate', 'localstorage', 'sessionstorage',
  'samlresponse', 'samlrequest', 'contrasena', 'contrasenia',
] as const;

const SENSITIVE_VARIABLE_WORDS: ReadonlySet<string> = new Set([
  'auth', 'oauth', 'jwt', 'sig', 'ticket', 'session', 'sid', 'otp', 'pin', 'cvv', 'cvc',
  'bearer', 'assertion', 'clave', 'claves', 'firma', 'sesion',
]);

const SENSITIVE_VARIABLE_LAST_WORDS: ReadonlySet<string> = new Set(['key', 'keys', 'pass']);

const SENSITIVE_CODE_CONTEXT: ReadonlySet<string> = new Set([
  'access', 'verification', 'device', 'user', 'reset', 'login', 'recovery', 'verifier',
  'mfa', 'sms', 'otp', 'auth', 'security',
]);

const SECRET_VALUE_PATTERN = new RegExp([
  String.raw`\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}`,
  String.raw`\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]*)?`,
  String.raw`-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----`,
  String.raw`[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/?#'"<>@]{1,1024}@`,
  String.raw`\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,})\b`,
  String.raw`\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}\b`,
  String.raw`\bxox[baprs]-[A-Za-z0-9-]{10,}\b`,
  String.raw`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`,
].join('|'), 'i');

const URL_PAIR_PATTERN = /[?&#;]([^=&#;\s]{1,128})=([^&#;\s]+)/g;
const INLINE_PAIR_PATTERN = /(?:^|[{,\s"'])([\p{L}\p{N}_.-]{1,128})["']?\s{0,8}[:=]\s{0,8}["']?([^\s"',}\]]+)/gu;

function variableWordsOf(name: string): string[] {
  return name.normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter(word => word !== '');
}

function safeDecodeComponent(raw: string): string {
  if (!raw.includes('%')) return raw;
  try { return decodeURIComponent(raw); } catch { return raw; }
}

export function isSensitiveModuleVariableName(name: string): boolean {
  const words = variableWordsOf(name);
  if (words.length === 0) return false;
  const joined = words.join('');
  if (SENSITIVE_VARIABLE_STEMS.some(stem => joined.includes(stem))) return true;
  if (words.some(word => SENSITIVE_VARIABLE_WORDS.has(word))) return true;
  if (SENSITIVE_VARIABLE_LAST_WORDS.has(words[words.length - 1])) return true;
  return words.includes('code') && (words.length === 1 || words.some(word => SENSITIVE_CODE_CONTEXT.has(word)));
}

function isSensitiveVariableText(text: string): boolean {
  if (text === '' || text === REDACTED_MODULE_VARIABLE) return false;
  if (SECRET_VALUE_PATTERN.test(text)) return true;
  if (/[?&#;=]/.test(text)) {
    for (const [, rawKey = '', rawVal = ''] of text.matchAll(URL_PAIR_PATTERN)) {
      if (rawVal !== REDACTED_MODULE_VARIABLE && rawVal !== '%5BREDACTED%5D' && isSensitiveModuleVariableName(safeDecodeComponent(rawKey))) {
        return true;
      }
    }
  }
  if (/[:=]/.test(text)) {
    for (const [, rawKey = '', rawVal = ''] of text.matchAll(INLINE_PAIR_PATTERN)) {
      if (rawVal !== REDACTED_MODULE_VARIABLE && isSensitiveModuleVariableName(safeDecodeComponent(rawKey))) {
        return true;
      }
    }
  }
  return false;
}

function hasSensitiveVariableContent(value: unknown, depth = 0): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return isSensitiveVariableText(value);
  if (typeof value !== 'object') return false;
  if (depth > 8) return true;
  if (Array.isArray(value)) return value.some(item => hasSensitiveVariableContent(item, depth + 1));
  return Object.entries(value as Record<string, unknown>).some(
    ([key, item]) => isSensitiveModuleVariableName(key) || hasSensitiveVariableContent(item, depth + 1),
  );
}

/**
 * Redacta variables sensibles del módulo por nombre o por patrón de credencial/secreto en su valor,
 * preservando en texto plano únicamente las variables operativas no sensibles.
 */
export function redactModuleVariableValue(name: string, value: unknown): string {
  if (isSensitiveModuleVariableName(name) || hasSensitiveVariableContent(value)) {
    return REDACTED_MODULE_VARIABLE;
  }
  const rendered = textOf(value);
  return isSensitiveVariableText(rendered) ? REDACTED_MODULE_VARIABLE : rendered;
}

// ---------------------------------------------------------------------------
// Consultas
// ---------------------------------------------------------------------------

/** `rules` no tiene esquema: se admite cualquier elemento salvo el vacío, y se cuenta cuántos se omiten. */
function usableContextRules(value: unknown): { rules: unknown[]; skipped: number } {
  if (!Array.isArray(value)) return { rules: [], skipped: 0 };
  const rules = (value as unknown[]).filter(rule => rule !== null && rule !== undefined);
  return { rules, skipped: value.length - rules.length };
}

export function readModuleContext({ root }: ModuleScope, module: string): Payload {
  const folder = folderOf(MODULES, module);
  if (!folder || !statOf(locate(root, `${folder}/${CONTEXT}`).path)) {
    throw new ModuleOperationError('module_context_not_found', `El módulo '${clip(module)}' no existe en .qa/modules/`);
  }
  const file = preferredView(label => locate(root, label), folder, CONTEXT);
  const value = readYaml(file, new ParseBudget());
  if (value === null || value === undefined) throw fileInvalid(file.label);
  const raw = value as Record<string, unknown>;
  const variables = typeof raw.variables === 'object' && raw.variables !== null ? raw.variables as Record<string, unknown> : {};
  const { rules, skipped } = usableContextRules(raw.rules);
  return assertAnswerFits({
    status: 'success', read_only: true, module,
    description: textOf(raw.description || ''),
    base_url: textOf(raw.baseUrl || raw.base_url || ''),
    routes: Array.isArray(raw.routes) ? raw.routes as unknown[] : [],
    rules,
    variables: Object.keys(variables).map(name => ({ name, value: redactModuleVariableValue(name, variables[name]) })),
    // El motivo solo da un recuento: no cita el contenido del archivo.
    ...(skipped > 0 ? { advertencias_archivos: [{ codigo: 'module_context_rules_invalid', archivo: file.label,
      motivo: `'rules' tiene ${skipped} elemento(s) vacío(s), que se omiten` }] } : {}),
  }, file.label);
}

/** Los de `index.json` si es una lista válida y, si no, las carpetas: el criterio de `FileSystemStorage.listModules`. */
function listModules(root: string): unknown[] {
  const directory = locate(root, MODULES).path;
  const index = locate(root, `${MODULES}/index.json`);
  try {
    const entries = readJson(index);
    if (Array.isArray(entries)) return (entries as Array<{ name: unknown }>).map(entry => entry.name);
  } catch { /* Sin índice, o ilegible: se listan las carpetas. */ }
  if (!statOf(directory)?.isDirectory()) return [];
  return readdirSync(directory).filter(name => !name.startsWith('.') && name !== 'index.json');
}

export async function searchSelectors({ root }: ModuleScope, query: string, module?: string, budgetMs = SEARCH_BUDGET_MS): Promise<Payload> {
  const deadline = performance.now() + budgetMs;
  const wanted = query.toLowerCase();
  const requested = module === undefined ? listModules(root) : [module];
  // El índice puede nombrar más módulos de los que caben en `.qa/`.
  const modules = requested.slice(0, MAX_LISTED);
  const matches: Array<{ module: string; key: string; selector: string }> = [];
  let total = 0, skipped = requested.length - modules.length, characters = 0, truncated = skipped > 0;
  for (const [index, name] of modules.entries()) {
    // El recuento de módulos sale del proyecto: ceder el turno evita retener el servidor durante todo el recorrido.
    if (index % 16 === 0) await new Promise<void>(resolve => { setImmediate(resolve); });
    if (performance.now() >= deadline) {
      skipped += modules.length - index;
      truncated = true;
      break;
    }
    try {
      const folder = folderOf(MODULES, name);
      if (!folder) { skipped++; continue; }
      const { selectors } = readJson(preferredView(label => locate(root, label), folder, SELECTORS)) as { selectors?: Record<string, unknown> };
      // Primero todo el módulo: si algo falla a medias se omite entero, no se cuenta en parte.
      const found = Object.entries(selectors || {}).map(([key, value]) => ({ module: name as string, key, selector: textOf(value) }))
        .filter(({ key, selector }) => key.toLowerCase().includes(wanted) || selector.toLowerCase().includes(wanted));
      total += found.length;
      for (const match of found) {
        characters += match.module.length + match.key.length + match.selector.length;
        if (matches.length >= MAX_LISTED || characters > MAX_JSON_BYTES) { truncated = true; break; }
        matches.push(match);
      }
    } catch (error) {
      if (module !== undefined && error instanceof UnsafeStoragePathError) throw error;
      skipped++;
    }
  }
  return { status: 'success', read_only: true, modules_searched: requested.length, modules_skipped: skipped, matches, total, truncated };
}

// ---------------------------------------------------------------------------
// Actualización
// ---------------------------------------------------------------------------

interface DiffEntry { field: string; before: string; after: string }
interface UpdatePlan {
  readonly folder: string;
  readonly diff: readonly DiffEntry[];
  readonly protectedFiles: readonly string[];
  /** Solo si hay diferencias. */
  readonly change?: {
    readonly token: string;
    /** Los archivos que se van a sobrescribir, con la huella que tenían. */
    readonly targets: readonly ProjectFile[];
    readonly context?: ModuleContext;
    readonly selectors?: Selectors;
    /** Archivos de la vista `default`, relativos al módulo, que QAP seguirá leyendo en lugar de los que se sobrescriben. */
    readonly shadowedBy: readonly string[];
    readonly previousHash: SemanticHash;
    readonly finalHash: SemanticHash;
  };
}
interface DiscoveredInputs { inputs?: Array<{ key: string; selector: string }> }

/** Solo hace cuentas con datos ya leídos: si lanza, el archivo tiene una forma que nadie espera. */
function withShapeOf<T>(file: ProjectFile, work: () => T): T {
  try { return work(); } catch { throw fileInvalid(file.label); }
}

/** Mapa clave -> selector de los formularios y campos sueltos que `qap discover` guardó del módulo. */
function deriveSelectors(cached: { context?: unknown }): Record<string, string> {
  const context = cached.context as (DiscoveredInputs & { forms?: DiscoveredInputs[] }) | null | undefined;
  const derived: Record<string, string> = {};
  if (!context) return derived;
  for (const { inputs } of [...(context.forms ?? []), { inputs: context.inputs }]) {
    for (const input of inputs ?? []) if (input.key && input.selector) derived[input.key] = textOf(input.selector);
  }
  return derived;
}

const metadataOf = (source: { description?: string; tags?: string[] } | null, route: string | undefined) => [
  ['description', source?.description ?? ''],
  ['tags', (source?.tags ?? []).join(', ')],
  ['base_route', route ?? ''],
] as const;

const SELECTOR_FIELD = 'selectors.';
const discoveredLabel = (module: string): string => `.qa/cache/discover/${module}.module.json`;
/** Como se muestra y se compara un valor: lo que falta y lo vacío son lo mismo. */
const shownText = (value: unknown): string => textOf(value || '');

/** Texto guardado de cada metadato que `update` compara. Lanza si `tags` no es una lista. */
const metadataTexts = (context: ModuleContext | null): ReadonlyMap<string, string> =>
  new Map(metadataOf(context, context?.base_route).map(([field, value]) => [field, shownText(value)]));

/** Texto guardado del selector de un campo `selectors.<clave>`; el que no existe cuenta como vacío. */
function selectorText(selectors: Record<string, unknown>, field: string): string {
  const key = field.slice(SELECTOR_FIELD.length);
  return shownText(Object.hasOwn(selectors, key) ? selectors[key] : '');
}

/**
 * Parte el diff según lo que hay ahora en la raíz del módulo, con las mismas cuentas que lo calcularon. Un archivo que no se
 * puede volver a leer no confirma ningún cambio.
 */
function writtenChanges(root: string, folder: string, diff: readonly DiffEntry[]): { applied: DiffEntry[]; pending: DiffEntry[] } {
  // Uno propio: el de la operación ya se gastó en parte al calcular el diff.
  const budget = new ParseBudget();
  const attempt = <T>(read: () => T): T | undefined => { try { return read(); } catch { return undefined; } };
  const context = attempt(() => readYaml(locate(root, `${folder}/${CONTEXT}`), budget));
  const stored = attempt(() => readJson(locate(root, `${folder}/${SELECTORS}`)));
  const metadata = isObject(context) ? attempt(() => metadataTexts(context as unknown as ModuleContext)) : undefined;
  const selectors = isObject(stored) && isObject(stored.selectors) ? stored.selectors : undefined;
  const isWritten = ({ field, after }: DiffEntry): boolean => attempt(() => field.startsWith(SELECTOR_FIELD)
    ? selectors !== undefined && selectorText(selectors, field) === after
    : metadata?.get(field) === after) ?? false;
  const applied = diff.filter(isWritten);
  const confirmed = new Set(applied);
  return { applied, pending: diff.filter(entry => !confirmed.has(entry)) };
}

const shadowed = (views: readonly string[]): Payload => views.length > 0 ? { shadowed_by: views } : {};

/** Archivos que `manually_edited: true` protege, en el orden de la carpeta. Uno con YAML inválido no está protegido. */
function findProtectedFiles(at: (label: string) => ProjectFile, folder: string, files: readonly string[], budget: ParseBudget): string[] {
  return files.filter(name => {
    let value: unknown;
    try { value = readYaml(at(`${folder}/${name}`), budget); } catch (error) {
      if (isCode(error, 'module_file_invalid')) return false;
      throw error;
    }
    return UpdateGuard.isProtectedObject(value as Record<string, unknown> | null);
  });
}

async function computeUpdate(scope: ModuleScope, module: string, includeProtected: boolean): Promise<UpdatePlan> {
  const { root } = scope;
  const folder = folderOf(MODULES, module);
  const directory = folder && locate(root, folder).path;
  const stat = directory && statOf(directory);
  if (!folder || !directory || !stat) {
    throw new ModuleOperationError('module_not_found', `El módulo '${clip(module)}' no existe en el almacenamiento.`);
  }
  if (!stat.isDirectory()) throw systemError('ENOTDIR', directory);

  const budget = new ParseBudget();
  const protectable = includeProtected ? [] : listFiles(directory, name => PROTECTABLE_FILE_NAMES.has(name) || TEST_CASE_FILE_PATTERN.test(name));
  const cacheLabel = discoveredLabel(module);
  // Antes de leer, y lo que se lea después tiene que coincidir con ella: el token nunca autoriza datos que no se mostraron.
  const { token, fingerprints } = await confirmationToken(scope, 'update', module, includeProtected, [
    ...[CONTEXT, SELECTORS, 'repo-map.json', 'tests/plan.json', DEFAULT_VIEW + CONTEXT, DEFAULT_VIEW + SELECTORS, ...protectable]
      .map(name => `${folder}/${name}`), cacheLabel]);
  const at = (label: string): ProjectFile => ({ ...locate(root, label), expected: fingerprints.get(label) });
  const protectedFiles = findProtectedFiles(at, folder, protectable, budget);
  try {
    const cacheFile = at(cacheLabel);
    if (!exists(cacheFile)) {
      throw new ModuleOperationError('module_not_discovered',
        `No hay datos descubiertos para '${module}'. Ejecuta 'qap discover ${module} --phase navigate' primero.`);
    }
    const cached = readJson(cacheFile) as { description?: string; tags?: string[]; path?: string; context?: unknown };
    const derived = withShapeOf(cacheFile, () => deriveSelectors(cached));

    // Se compara y se mezcla con la raíz del módulo, que es donde se escribe, aunque exista la vista `default`.
    const contextProtected = protectedFiles.includes(CONTEXT);
    const rootContext = at(`${folder}/${CONTEXT}`), rootSelectors = at(`${folder}/${SELECTORS}`);
    let current: ModuleContext | null = null;
    if (!contextProtected && exists(rootContext)) {
      const value = readYaml(rootContext, budget);
      if (isObject(value)) current = value as unknown as ModuleContext;
    }
    const stored = orAbsent(() => readJson(rootSelectors) as Selectors | null);
    const currentSelectors = stored?.selectors ?? {};

    // Lo que falta en lo descubierto se conserva: ni se anuncia ni se escribe.
    const wanted = {
      description: cached.description ?? current?.description,
      tags: cached.tags ?? current?.tags,
      base_route: cached.path ?? current?.base_route,
    };
    const savedMetadata = withShapeOf(rootContext, () => metadataTexts(current));
    const candidates = withShapeOf(cacheFile, (): DiffEntry[] => [
      ...(contextProtected ? [] : metadataOf(wanted, wanted.base_route))
        .map(([field, value]) => ({ field, before: savedMetadata.get(field) ?? '', after: shownText(value) })),
      ...Object.entries(derived).map(([key, selector]) => {
        const field = `${SELECTOR_FIELD}${key}`;
        return { field, before: selectorText(currentSelectors, field), after: selector };
      }),
    ]);
    const diff = candidates.filter(entry => entry.before !== entry.after);
    assertAnswerFits({ diff, protectedFiles }, cacheLabel);
    if (diff.length === 0) return { folder, diff, protectedFiles };

    // Solo se escribe lo anunciado: el estado final es el actual más las entradas del diff.
    const changed = new Set(diff.map(({ field }) => field));
    const metadata = Object.entries(wanted).filter(([field]) => changed.has(field));
    const selectors = Object.entries(derived).filter(([key]) => changed.has(`${SELECTOR_FIELD}${key}`));
    const context: ModuleContext | undefined = metadata.length === 0 ? undefined : {
      _version: current?._version ?? '2',
      module,
      ...current,
      ...Object.fromEntries(metadata),
    };
    const merged: Selectors | undefined = selectors.length === 0 ? undefined : {
      selectors: { ...currentSelectors, ...Object.fromEntries(selectors) },
      metadata: { generated_at: new Date().toISOString(), source: 'qap update' },
    };
    // Lo que se escribe tiene que poder volver a leerse.
    if (context && (JSON.stringify(context).length > MAX_YAML_BYTES || Buffer.byteLength(YAML.stringify(context)) > MAX_YAML_BYTES)) {
      throw fileTooLarge(`${folder}/${CONTEXT}`);
    }
    if (merged && Buffer.byteLength(JSON.stringify(merged, null, 2)) > MAX_JSON_BYTES) throw fileTooLarge(`${folder}/${SELECTORS}`);
    const shadowedBy = [...(context ? [CONTEXT] : []), ...(merged ? [SELECTORS] : [])]
      .map(name => `${DEFAULT_VIEW}${name}`).filter(view => exists(at(`${folder}/${view}`)));
    // La huella mira siempre la raíz del módulo, que es donde se escribe. Se calcula aquí para que un límite no aparezca a medias.
    const diskContext = orAbsent(() => readYaml(rootContext, budget));
    const diskSelectors = orAbsent(() => readJson(rootSelectors));
    return { folder, diff, protectedFiles, change: {
      token, context, selectors: merged, shadowedBy,
      targets: [...(context ? [rootContext] : []), ...(merged ? [rootSelectors] : [])],
      previousHash: semanticHashOf(diskContext, diskSelectors, rootSelectors.label),
      finalHash: semanticHashOf(context ?? diskContext, merged ?? diskSelectors, rootSelectors.label),
    } };
  } catch (error) {
    if (!(error instanceof ModuleOperationError)) throw error;
    throw new ModuleOperationError(error.code, error.message, { ...error.extra, protected_files: protectedFiles.slice(0, MAX_LISTED) }, { cause: error });
  }
}

export async function previewModuleUpdate(scope: ModuleScope, module: string, includeProtected: boolean): Promise<Payload> {
  const { diff, protectedFiles, change } = await computeUpdate(scope, module, includeProtected);
  return { status: change ? 'confirmation_required' : 'success', read_only: true, module, diff, protected_files: protectedFiles,
    ...(change ? { confirmation_token: change.token, ...shadowed(change.shadowedBy) } : {}) };
}

/** Leer un archivo con huella ya la comprueba; aquí falta el que no existía y ahora sí. */
function assertUnchanged(file: ProjectFile): void {
  if (exists(file)) readBounded(file, MAX_JSON_BYTES);
  else if (statOf(file.path)) throw fileChanged(file.label);
}

export async function applyModuleUpdate(scope: ModuleScope, module: string, includeProtected: boolean, token: string): Promise<Payload> {
  const { root } = scope;
  const { folder, diff, change } = await computeUpdate(scope, module, includeProtected);
  if (!change || change.token !== token) throw confirmationStale(module);
  // `FileSystemStorage` y `ModuleBackupManager` no comprueban enlaces: antes de usarlos se comprueba dónde escriben.
  for (const label of [`${BACKUPS}/${module}`, LOCKS, `${folder}/${SEMANTIC_HASH}`]) locate(root, label);
  // Lo último antes de escribir: interpretar los archivos lleva tiempo, y alguien pudo corregir a mano uno de los que se sobrescriben.
  change.targets.forEach(assertUnchanged);
  const answer = (applied: readonly DiffEntry[], saved: Payload): Payload =>
    ({ status: 'success', module, applied_count: applied.length, applied, ...saved, ...shadowed(change.shadowedBy) });
  // La respuesta repite el diff: si no va a caber, tiene que saberse antes de escribir.
  assertAnswerFits(answer(diff, { backup_id: null, backup_path: null }), discoveredLabel(module));

  let backup: string | null;
  try {
    backup = ModuleBackupManager.backupModule(root, module, { [SEMANTIC_HASH]: JSON.stringify(change.previousHash, null, 2) });
  } catch (error) {
    const { reason, path } = systemFailure(error, root);
    throw new ModuleOperationError('update_incomplete',
      `No se pudo crear el respaldo del módulo '${module}' (${reason}${path ? ` en ${path}` : ''}); no se modificó nada.`,
      { backup_id: null, backup_path: null, applied_count: 0, applied: [], pending: diff }, { cause: error });
  }
  const backupId = backup && basename(backup);
  const saved = { backup_id: backupId, backup_path: backupId && `${BACKUPS}/${module}/${backupId}` };
  const incomplete = ({ applied, pending }: ReturnType<typeof writtenChanges>, cause?: unknown) =>
    new ModuleOperationError('update_incomplete', `La actualización del módulo '${module}' quedó incompleta. ${backupId
      ? `Restaura el estado anterior con 'qap rollback ${module} --to ${backupId}'.` : 'No había archivos previos que respaldar; repite el comando.'}`,
    { ...saved, applied_count: applied.length, applied, pending }, { cause });
  try {
    const storage = new FileSystemStorage({ rootDir: root });
    if (change.context) await storage.saveModuleContext(module, change.context);
    if (change.selectors) await storage.saveModuleSelectors(module, change.selectors);
    await storage.saveSemanticHash(module, change.finalHash);
  } catch (error) {
    throw incomplete(writtenChanges(root, folder, diff), error);
  }
  // Se anuncia lo que quedó en disco, no lo que se pretendía escribir.
  const written = writtenChanges(root, folder, diff);
  if (written.pending.length > 0) throw incomplete(written);
  return answer(written.applied, saved);
}

// ---------------------------------------------------------------------------
// Respaldos y restauración
// ---------------------------------------------------------------------------

interface Snapshot { readonly module: string; readonly id: string; readonly all: readonly string[] }

/** Del más reciente al más antiguo. Un nombre que empieza por punto es un respaldo que no llegó a publicarse. */
const listSnapshots = (directory: string): string[] => !statOf(directory) ? [] : readdirSync(directory, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name).sort().reverse();

function resolveSnapshot(root: string, { module, backupId }: { module?: string; backupId?: string }): Snapshot {
  if (module === undefined) {
    const base = locate(root, BACKUPS).path;
    if (!statOf(base)) throw new ModuleOperationError('backups_not_found', 'No se encontraron directorios de respaldos en el proyecto.');
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      // `HistoryManager` deja archivos sueltos en esta misma carpeta.
      if (!entry.isDirectory() || !isSegment(entry.name)) continue;
      const all = listSnapshots(join(base, entry.name));
      if (backupId !== undefined && all.includes(backupId)) return { module: entry.name, id: backupId, all };
    }
    throw new ModuleOperationError('backup_not_found', `No se encontró el respaldo con el identificador "${clip(backupId ?? '')}".`);
  }
  const folder = folderOf(BACKUPS, module);
  const all = folder ? listSnapshots(locate(root, folder).path) : [];
  if (all.length === 0) {
    throw new ModuleOperationError('backups_not_found', `No se encontraron respaldos previos para el módulo "${clip(module)}".`);
  }
  const id = backupId ?? all[0];
  if (!all.includes(id)) {
    throw new ModuleOperationError('backup_not_found', `No se encontró el respaldo "${clip(id)}" para el módulo "${clip(module)}".`);
  }
  return { module, id, all };
}

const snapshotFolder = ({ module, id }: Snapshot): string => `${BACKUPS}/${module}/${id}`;

/** Qué se copia al módulo y la huella de todo lo que interviene, en ambos lados. */
async function inspectSnapshot(scope: ModuleScope, snapshot: Snapshot): Promise<{ files: string[]; token: string }> {
  const folder = snapshotFolder(snapshot);
  const stored = listFiles(locate(scope.root, folder).path, (_name, isFile) => isFile);
  const files = stored.filter(file => basename(file) !== MANIFEST && file !== SEMANTIC_HASH);
  const { token } = await confirmationToken(scope, 'rollback', snapshot.module, snapshot.id, [
    ...stored.map(file => `${folder}/${file}`), ...[...files, SEMANTIC_HASH].map(file => `${MODULES}/${snapshot.module}/${file}`)]);
  return { files, token };
}

export async function listModuleBackups(scope: ModuleScope, target: { module?: string; backupId?: string }): Promise<Payload> {
  const snapshot = resolveSnapshot(scope.root, target);
  const { token } = await inspectSnapshot(scope, snapshot);
  const { module, id, all } = snapshot;
  return { status: 'success', read_only: true, module, backups: all.slice(0, MAX_LISTED), total: all.length,
    truncated: all.length > MAX_LISTED, selected: id, confirmation_token: token };
}

/** `undefined` si no existe: los respaldos antiguos no lo tienen y se restauran sin esa comprobación. */
function readBackupRecord(file: ProjectFile, corrupt: string): Record<string, unknown> | undefined {
  if (!statOf(file.path)) return undefined;
  const value = orAbsent(() => ({ value: readJson(file) }));
  if (!value) throw integrity(corrupt);
  if (value.value === null) throw fileInvalid(file.label);
  return value.value as Record<string, unknown>;
}

async function validateSnapshot(root: string, folder: string, budget: ParseBudget): Promise<void> {
  const manifest = readBackupRecord(locate(root, `${folder}/${MANIFEST}`),
    'el archivo manifest.json del respaldo está corrupto o no es un JSON válido.');
  if (manifest?.files && typeof manifest.files === 'object') {
    for (const [name, expected] of Object.entries(manifest.files)) {
      // Una clave que sale del respaldo no es uno de sus archivos: no se mira qué hay fuera.
      const inside = !isAbsolute(name) && !name.includes(':') && !name.split(/[\\/]/).includes('..');
      const file = inside ? locate(root, `${folder}/${name}`) : undefined;
      if (!file || !statOf(file.path)) throw integrity(`falta el archivo "${clip(name)}" registrado en el respaldo.`);
      if (!statOf(file.path)!.isFile()) throw systemError('EISDIR', file.path);
      if (await fingerprint(file.path) !== expected) {
        throw integrity(`el hash SHA-256 del archivo "${clip(name)}" no coincide con el registro del respaldo.`);
      }
    }
  }
  const semantic = readBackupRecord(locate(root, `${folder}/${SEMANTIC_HASH}`),
    'el semantic-hash.json del respaldo está corrupto o no es un JSON válido.');
  if (semantic !== undefined && semantic.hash !== hashFiles(locate(root, `${folder}/${CONTEXT}`), locate(root, `${folder}/${SELECTORS}`), budget).hash) {
    throw integrity('el hash semántico del respaldo no coincide con su contenido.');
  }
}

/** Crea la carpeta y anota cada tramo que faltaba, para poder deshacerlo. */
function ensureDirectory(path: string, created: string[]): void {
  if (existsSync(path)) return;
  ensureDirectory(dirname(path), created);
  mkdirSync(path);
  created.push(path);
}

const bestEffort = (work: () => void): void => { try { work(); } catch { /* Lo que importa es el primer error. */ } };

/**
 * Dos fases: copia todo junto a su destino y solo si todas las copias salieron bien las renombra encima. Si falla la primera, el
 * módulo queda como estaba. `restored` recibe cada archivo ya restaurado.
 */
function restoreFiles(root: string, source: string, target: string, files: readonly string[], restored: string[]): void {
  const staged: Array<{ file: string; from: string; to: string }> = [];
  const created: string[] = [];
  try {
    ensureDirectory(locate(root, target).path, created);
    for (const file of files) {
      const to = locate(root, `${target}/${file}`).path;
      const from = locate(root, `${target}/${file}${STAGED_SUFFIX}`).path;
      ensureDirectory(dirname(to), created);
      staged.push({ file, from, to });
      copyFileSync(locate(root, `${source}/${file}`).path, from);
    }
    for (const { file, from, to } of staged) {
      renameSync(from, to);
      restored.push(file);
    }
  } catch (error) {
    for (const { from } of staged.slice(restored.length)) bestEffort(() => rmSync(from, { force: true }));
    if (restored.length === 0) for (const path of created.reverse()) bestEffort(() => rmdirSync(path));
    throw error;
  }
}

export async function rollbackModule(scope: ModuleScope, module: string, backupId: string, token: string): Promise<Payload> {
  const { root } = scope;
  const snapshot = resolveSnapshot(root, { module, backupId });
  const { files, token: current } = await inspectSnapshot(scope, snapshot);
  if (current !== token) throw confirmationStale(module);

  const source = snapshotFolder(snapshot), target = `${MODULES}/${module}`;
  const budget = new ParseBudget();
  await validateSnapshot(root, source, budget);
  // Lo que quedará en el módulo: del respaldo si lo trae y, si no, lo que ya hay. Antes de copiar, por si supera un límite.
  const [context, selectors] = [CONTEXT, SELECTORS].map(name => locate(root, `${files.includes(name) ? source : target}/${name}`));
  const finalHash = hashFiles(context, selectors, budget);

  // `LockManager` crea el centinela sin mirar si es un enlace: a través de uno colgante escribiría fuera.
  locate(root, `${LOCKS}/${module}.target`);
  const release = await new LockManager({ rootDir: root }).acquireModuleLock(module).catch((error: unknown) => {
    const cause = error instanceof Error ? error.cause as NodeJS.ErrnoException | undefined : undefined;
    throw cause?.code === 'ELOCKED' ? new ModuleOperationError('module_locked', (error as Error).message, {}, { cause: error }) : error;
  });
  try {
    // Otra vez, ya con el módulo bloqueado: lo que se copia es exactamente lo que se validó.
    if ((await inspectSnapshot(scope, snapshot)).token !== token) throw confirmationStale(module);
    const restored: string[] = [];
    try {
      restoreFiles(root, source, target, files, restored);
      await new FileSystemStorage({ rootDir: root }).saveSemanticHash(module, finalHash);
    } catch (error) {
      const pending = files.slice(restored.length);
      throw new ModuleOperationError('rollback_incomplete', `La restauración del módulo '${module}' quedó incompleta: ${restored.length} de ${
        files.length} archivo(s) restaurados. El respaldo ${snapshot.id} sigue intacto; repite el comando.`, {
        backup_id: snapshot.id, restored_files: restored.slice(0, MAX_LISTED), restored_total: restored.length,
        pending_files: (pending.length ? pending : [SEMANTIC_HASH]).slice(0, MAX_LISTED), pending_total: pending.length || 1,
      }, { cause: error });
    }
    return { status: 'success', module, backup_id: snapshot.id, restored_files: restored.slice(0, MAX_LISTED), restored_total: restored.length };
  } finally {
    await release();
  }
}

/** Argumentos ya validados por `ProjectHandler`. */
export function runModuleAction(scope: ModuleScope, args: Record<string, unknown>): Payload | Promise<Payload> {
  const module = args.module_key as string;
  const includeProtected = args.include_protected === true;
  const token = args.confirmation_token as string;
  switch (args.action) {
    case 'module_context': return readModuleContext(scope, module);
    case 'search_selectors': return searchSelectors(scope, args.query as string, args.module_key as string | undefined);
    case 'module_update_preview': return previewModuleUpdate(scope, module, includeProtected);
    case 'module_update_apply': return applyModuleUpdate(scope, module, includeProtected, token);
    case 'module_backups': return listModuleBackups(scope, { module: args.module_key as string | undefined, backupId: args.backup_id as string | undefined });
    case 'module_rollback': return rollbackModule(scope, module, args.backup_id as string, token);
    default: throw new Error('Unknown module action');
  }
}
