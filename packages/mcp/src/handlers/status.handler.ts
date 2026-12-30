import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join, basename, isAbsolute, relative } from 'node:path';
import { Script, createContext } from 'node:vm';

import YAML from 'yaml';
import { SchemaValidator, filterValidRoles, isAuthPath, normalizeSlug, type LifecycleState, type ProjectContext, type AuthProfile, type RuleEntry, type CategoryWaiver, type ModuleCandidate, type SessionPlanItem } from '@qap/shared';
import { FileSystemStorage, detectarServiciosConEvidencia, generarScan, detectarDocumentosProyecto } from '@qap/knowledge';
import { ProcessingLimitError, canExitOnboarding, canExitScoping, obtenerSiguientePreguntaOnboarding, computeApplicableCategories, computeCoverage, generateNextInterviewBatch, type ViewDiscoveryContext } from '@qap/engine';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { readProfiles } from '@qap/auth';

import { ApplicationServiceError } from '../application/application-service.js';
import { sanitizeTargetPathname, type DiscoveryRevisionRecord } from '../application/discovery-dossier.js';
import { hasLoginWall, initialInventoryCoverage, initialInventoryTaskId, selectInitialInventory } from '../application/initial-inventory.js';
import { currentInventory as inventoryInUse, unobservedCases } from '../application/observe-pending.js';
import { knownFlows } from '../application/prior-cases.js';
import { pendingConfirmations } from '../application/plan-from-inventory.js';
import { readyCaseAction, runProfile } from '../application/ready-cases.js';
import { casesToAsk } from '../application/rule-questions.js';
import { getPhaseGuidance, buildInterviewNextAction, initialInventoryAction, requiredLoginGuidance, type SiguienteAccion } from '../guidance.js';
import { McpToolError, type IMcpToolHandler } from '../dispatcher.js';
import type { InteractiveAccess } from '../interactive-access.js';
import { ProjectOperationError } from '../project-reset.js';
import { scopedRoute } from '../scoped-password.js';
import { logTechnicalDiagnostic } from '../technical-diagnostics.js';
import { getVersionDiagnostic } from '../version-diagnostic.js';

import { binding, definition, validateBase, projectRoot, isObject, type StateDependencies, type LegacyEnvironment, knowledgeStatus, result, assertProjectSegment } from './state-services.js';
import { ModuleObservationBridge } from './module-observation-bridge.js';
import { PLAYWRIGHT_INSTALL_COMMAND, detectarSubcarpetaWorkspace } from './state-runtime.js';
import { discoveryIntegration, hasLegacyViewContext, legacyInterviewBlocked } from './legacy-discovery-contract.js';
import { documentAction, investigateReadme } from './onboarding.js';

/** `advertencias` carries the bare codes; `advertencias_archivos` adds which file and why. */
interface FileWarning { codigo: string; archivo: string; motivo: string }

/**
 * Checked before parsing. The YAML parser needs hundreds of times the size of the file in the worst case, and a second or
 * more per 100 KB; JSON.parse needs about thirty times. The CLI applies the same YAML limits to the files it reads itself.
 */
export const MAX_YAML_BYTES = 256 * 1024;
export const MAX_JSON_BYTES = 8 * 1024 * 1024;
/** Limit of the credential reader. */
const MAX_PROFILES_BYTES = 1024 * 1024;
/** Other readers let the library look for repeated keys, which is quadratic in the keys of each map. */
const MAX_YAML_KEYS = 2000;
const MAX_YAML_WARNINGS = 100;
/** Far above any real project, far below what overflows the stack of a recursive reader or JSON.stringify. */
const MAX_DEPTH = 100;
const MAX_NODES = 500_000;
/** Entries `projectRoot` inspects inside .qa before giving up. */
const MAX_QA_ENTRIES = 20_000;
/** A module is a folder inside .qa, so there cannot be more. */
const MAX_MODULES = MAX_QA_ENTRIES;
const TOO_MANY_MODULES = `contiene más de ${MAX_MODULES} módulos`;
const UNUSABLE = 'no se puede usar';
const STATE_WARNING = 'legacy_project_state_unreadable';
const STATE_BLOCK = 'project_state_unreadable';
const PHASES: readonly unknown[] = ['ONBOARDING', 'SCOPING', 'WORKING', 'WRAP_UP'];

const isSafeSegment = (value: unknown): boolean => {
  try { assertProjectSegment(value as string); return true; } catch { return false; }
};

/** Schema messages name fields and rules, never values. Keys come from the file: strip control characters. */
function schemaProblem(errors: ReadonlyArray<{ message: string }>): string | undefined {
  if (!errors.length) return undefined;
  const shown = errors.slice(0, 5).map(error => [...error.message]
    .filter(c => c.charCodeAt(0) > 31 && (c.charCodeAt(0) < 127 || c.charCodeAt(0) > 159)).join('').slice(0, 200));
  return `no cumple el esquema: ${shown.join('; ')}${errors.length > shown.length ? `; y ${errors.length - shown.length} error(es) más` : ''}`;
}

const sizeProblem = (bytes: number, limit: number): string | undefined => bytes <= limit ? undefined
  : `supera el tamaño máximo admitido (${limit < 1024 * 1024 ? `${limit / 1024} KB` : `${limit / 1024 / 1024} MB`})`;

/** Time to parse one YAML file, and all those of a call. The CLI has an equal, separate budget for what it reads itself. */
const FILE_BUDGET_MS = 5_000;
const CALL_BUDGET_MS = 15_000;
/** The same clock for what older synchronous code does with the project files: look for documents, and work out the guidance. */
const SCAN_BUDGET_MS = 10_000;
const GUIDANCE_BUDGET_MS = 5_000;
const CALL_BUDGET_SPENT = `no se ha analizado: se agotaron los ${CALL_BUDGET_MS / 1000} s de análisis de la consulta; tampoco los YAML siguientes`;
const FILE_BUDGET_SPENT = `tarda más de ${FILE_BUDGET_MS / 1000} s en analizarse`;
export class OutOfTimeError extends Error {}

const sandbox = createContext({ work: undefined });
const runWork = new Script('work()');
/**
 * Every watchdog thread of V8 is created by `run`, one per call, and `ParseBudget` reads no other clock than `now`. Creating
 * a thread takes a quarter of a millisecond on an idle machine and a tenth of a second on a busy one, and the budget pays for it.
 */
export const watchdog = {
  now: (): number => performance.now(),
  run<T>(work: () => T, timeout: number): T {
    sandbox.work = work;
    try {
      return runWork.runInContext(sandbox, { timeout }) as T;
    } finally {
      sandbox.work = undefined;
    }
  },
};

/**
 * Bounds the cost of parsing by clock instead of by content. V8 stops the synchronous code called from a script when its
 * timeout expires, wherever it is, library included. Only for work without side effects: no `catch` or `finally` of it runs.
 */
export class ParseBudget {
  private inBatch = false;
  /** When the file being parsed inside a batch started. It stays set if the watchdog stops that file. */
  private fileStarted?: number;

  constructor(private left = CALL_BUDGET_MS, private readonly perFile = FILE_BUDGET_MS) {}

  run<T>(work: () => T): T {
    if (!this.inBatch) return this.guard(work, Math.min(this.perFile, this.left), () => true);
    const started = watchdog.now();
    this.fileStarted = started;
    let done: { value: T } | { error: unknown };
    try { done = { value: work() }; } catch (error) { done = { error }; }
    this.fileStarted = undefined;
    // Its own watchdog would have stopped it before it returned or threw.
    if (watchdog.now() - started > this.perFile) throw new OutOfTimeError(FILE_BUDGET_SPENT);
    if ('error' in done) throw done.error;
    return done.value;
  }

  /**
   * One watchdog for every `run` that `work` makes, with what is left of the call as its timeout. A file that takes longer than
   * its own limit is rejected as outside a batch, but it is only stopped when the call runs out of time.
   */
  batch<T>(work: () => T): T {
    if (this.inBatch) return work();
    this.inBatch = true;
    try {
      return this.guard(work, this.left, () => this.fileStarted !== undefined && watchdog.now() - this.fileStarted >= this.perFile);
    } finally {
      this.inBatch = false;
      this.fileStarted = undefined;
    }
  }

  /** `slowFile` tells, once the watchdog has stopped the work, whether the file it was on had used up its own limit. */
  private guard<T>(work: () => T, limit: number, slowFile: () => boolean): T {
    if (this.left < 1) throw new OutOfTimeError(CALL_BUDGET_SPENT);
    const timeout = Math.floor(limit);
    const started = watchdog.now();
    // The library builds one Error per mistake: the stack traces are most of the cost of a broken file.
    const { stackTraceLimit } = Error;
    Error.stackTraceLimit = 0;
    try {
      return watchdog.run(work, timeout);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw error;
      throw new OutOfTimeError(timeout < this.perFile || !slowFile() ? CALL_BUDGET_SPENT : FILE_BUDGET_SPENT);
    } finally {
      Error.stackTraceLimit = stackTraceLimit;
      this.left -= watchdog.now() - started;
    }
  }
}

/** Linear replacement of the library's own search for repeated keys. */
function mapKeysProblem(root: unknown): 'repeated' | 'crowded' | undefined {
  const pending: unknown[] = [root];
  while (pending.length) {
    const node = pending.pop();
    if (YAML.isSeq(node)) for (const item of node.items) pending.push(item);
    if (!YAML.isMap(node)) continue;
    if (node.items.length > MAX_YAML_KEYS) return 'crowded';
    const keys = new Set<unknown>();
    for (const { key, value } of node.items) {
      if (YAML.isScalar(key)) {
        if (keys.has(key.value)) return 'repeated';
        keys.add(key.value);
      }
      pending.push(key, value);
    }
  }
  return undefined;
}

function* validTokens(content: string): Generator<YAML.CST.Token> {
  for (const token of new YAML.Parser().parse(content)) {
    if (token.type === 'error') throw new SyntaxError(token.message);
    yield token;
  }
}

/** `YAML.parseDocument` without the later formatting of its errors, stopping at the first one the parser finds. */
function readDocument(content: string): YAML.Document.Parsed {
  const composer = new YAML.Composer({ logLevel: 'error', uniqueKeys: false });
  let document: YAML.Document.Parsed | undefined;
  for (const next of composer.compose(validTokens(content), true, content.length)) {
    if (document) throw new SyntaxError('Multiple documents');
    if (next.errors.length) throw next.errors[0];
    document = next;
  }
  if (!document) throw new SyntaxError('No document');
  return document;
}

/** For a file whose only requirement is to be valid YAML. */
export const parseYamlValue = (budget: ParseBudget, content: string): unknown => budget.run(() => {
  const document = readDocument(content);
  if (mapKeysProblem(document.contents) === 'repeated') throw new SyntaxError('Repeated key');
  return document.toJS() as unknown;
});

/** The library prints its warnings with the offending source line, i.e. with values: they are reported here instead. */
function parseYaml(content: string): { value?: unknown; ignored: boolean; crowded?: string } {
  const document = readDocument(content);
  // Other readers let the library print each of them.
  if (document.warnings.length > MAX_YAML_WARNINGS) {
    return { ignored: false, crowded: `contiene más de ${MAX_YAML_WARNINGS} etiquetas o directivas YAML no reconocidas` };
  }
  const keys = mapKeysProblem(document.contents);
  if (keys === 'repeated') throw new SyntaxError('Repeated key');
  if (keys) return { ignored: false, crowded: `contiene un objeto con más de ${MAX_YAML_KEYS} claves` };
  return { value: document.toJS({ maxAliasCount: 50 }) as unknown, ignored: document.warnings.length > 0 };
}

/** Iterative on purpose. Aliased YAML nodes count once per use, so a cycle exceeds the depth and an expansion the size. */
function structureProblem(root: unknown): string | undefined {
  const pending: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }];
  let nodes = 1;
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { value, depth } = next;
    if (typeof value !== 'object' || value === null) continue;
    if (depth >= MAX_DEPTH) return `tiene una estructura demasiado profunda (más de ${MAX_DEPTH} niveles)`;
    const children: unknown[] = value instanceof Map || value instanceof Set ? [...value] : Object.values(value);
    nodes += children.length;
    if (nodes > MAX_NODES) return `tiene una estructura demasiado grande (más de ${MAX_NODES} elementos)`;
    for (const child of children) pending.push({ value: child, depth: depth + 1 });
  }
  return undefined;
}

/**
 * Reads a project file and explains what is wrong with it; without `motivo`, nothing was found.
 * Parser messages quote file content, so only fixed reasons are reported. `value` is present when
 * the file could be parsed, and `valid` tells whether `problem` accepted it. `unsafe` means that no other
 * reader may be given the file: parsing it could take minutes or exhaust the memory of the process.
 */
function diagnoseFile(budget: ParseBudget, path: string, format: 'YAML' | 'JSON', problem: (value: unknown) => string | undefined,
  maxBytes = format === 'YAML' ? MAX_YAML_BYTES : MAX_JSON_BYTES): { motivo?: string; value?: unknown; valid: boolean; unsafe?: boolean } {
  const unread = (motivo: string, unsafe = false) => ({ motivo, valid: false, unsafe });
  let content: string;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile()) return unread('no es un archivo');
    const size = sizeProblem(stat.size, maxBytes);
    if (size) return unread(size, true);
    content = readFileSync(path, 'utf8');
  } catch { return unread('no se puede leer'); }
  if (!content.trim()) return unread('está vacío');
  let parsed: ReturnType<typeof parseYaml>;
  try {
    parsed = format === 'YAML' ? budget.run(() => parseYaml(content)) : { value: JSON.parse(content), ignored: false };
  } catch (error) { return error instanceof OutOfTimeError ? unread(error.message, true) : unread(`no es ${format} válido`); }
  if (parsed.crowded) return unread(parsed.crowded, true);
  const structure = structureProblem(parsed.value);
  if (structure) return unread(structure);
  const motivo = problem(parsed.value);
  return { value: parsed.value, valid: motivo === undefined,
    motivo: motivo ?? (parsed.ignored ? 'contiene una etiqueta o directiva YAML no reconocida, que se ignora' : undefined) };
}

/** `""` is how a project without a session is stored. */
const isSessionId = (id: unknown): boolean => id === undefined || id === '' || isSafeSegment(id);

/** The scoping gate and guidance trim, search and iterate these fields. */
function authProblem(auth: unknown): string | undefined {
  if (auth === undefined || auth === null) return undefined;
  if (!isObject(auth)) return "'session.auth' no es un objeto";
  if (auth.required !== undefined && typeof auth.required !== 'boolean') return "'session.auth.required' no es un booleano";
  if (!hasTextFields(auth, ['profile', 'method', 'source'])) return "'session.auth' contiene un 'profile', 'method' o 'source' que no es texto";
  return auth.roles === undefined || auth.roles === null || isTextList(auth.roles)
    ? undefined : "'session.auth.roles' no es una lista de textos";
}

/**
 * Checks only what this handler, the engine gates and the guidance dereference, not lifecycle-state.schema.json: older projects omit
 * required fields and must keep their phase. Names that become paths are rejected, never followed.
 */
function lifecycleProblem(value: unknown): string | undefined {
  if (!isObject(value)) return 'no contiene un objeto';
  if (!PHASES.includes(value.phase)) return "'phase' no es una fase conocida";
  const { session, modules } = value;
  if (session !== undefined && !isObject(session)) return "'session' no es un objeto";
  const plan = session?.plan as unknown[] | undefined;
  if (plan !== undefined && !(Array.isArray(plan) && plan.every(item => isObject(item) &&
    [item.module, item.name, item.path, item.priority].every(field => field === undefined || typeof field === 'string')))) {
    return "'session.plan' no es una lista de módulos";
  }
  if (value.phase === 'WORKING' && (plan as Array<{ module?: unknown }> | undefined)?.some(item => !isSafeSegment(item.module))) {
    return "'session.plan' contiene un nombre de módulo no válido";
  }
  if ((plan?.length ?? 0) > MAX_MODULES) return `'session.plan' ${TOO_MANY_MODULES}`;
  const auth = authProblem(session?.auth);
  if (auth) return auth;
  if (value.phase === 'WRAP_UP' && !isSessionId(session?.id)) return "'session.id' no es válido";
  if (modules !== undefined && !(isObject(modules) &&
    Object.values(modules).every(info => isObject(info) && typeof info.state === 'string'))) return "'modules' no es un mapa de estados";
  if (Object.keys(modules ?? {}).length > MAX_MODULES) return `'modules' ${TOO_MANY_MODULES}`;
  if (Object.keys(modules ?? {}).some(name => !isSafeSegment(name))) return "'modules' contiene un nombre no válido";
  if (value.plan_revisions !== undefined && !Array.isArray(value.plan_revisions)) return "'plan_revisions' no es una lista";
  return undefined;
}

/** Names the current phase does not turn into paths: worth a warning, not a reason to lose the phase. */
function lifecycleNameProblem({ session }: LifecycleState): string | undefined {
  if (session?.plan?.some(item => item.module !== undefined && !isSafeSegment(item.module))) {
    return "'session.plan' contiene un nombre de módulo no válido";
  }
  return isSessionId(session?.id) ? undefined : "'session.id' no es válido";
}

/** Same derivation FileSystemStorage applies to an unparseable lifecycle.json. */
function deriveLifecycle(names: readonly string[]): LifecycleState {
  const updated_at = new Date().toISOString();
  return {
    _version: '1', phase: names.length ? 'WORKING' : 'ONBOARDING', session: { id: '', started_at: '', plan: [] },
    modules: Object.fromEntries(names.map(name => [name, { state: 'observed' as const, updated_at }])), history: [],
  };
}

/** Structural only: unknown keys and a missing `default` are accepted, as every other reader does. */
function environmentsProblem(value: unknown, validator: SchemaValidator): string | undefined {
  const usable = isObject(value) && isObject(value.environments) && Object.values(value.environments).every(env =>
    isObject(env) && (env.url === undefined || typeof env.url === 'string'));
  return usable ? undefined : schemaProblem(validator.validateEnvironments(value).errors) ?? UNUSABLE;
}
/** A bad `default` must not discard the readable environments. */
const defaultEnvironmentProblem = (value: LegacyEnvironment): string | undefined =>
  value.default === undefined || typeof value.default === 'string' ? undefined : "'default' no es un texto";
const isProfile = (value: unknown): boolean => isObject(value) && typeof value.id === 'string';
function profilesProblem(value: unknown): string | undefined {
  if (!isObject(value) || !Array.isArray(value.profiles) || !value.profiles.every(isProfile)) {
    return "'profiles' no es una lista de perfiles con 'id'";
  }
  return (value.profiles as AuthProfile[]).every(profile => isSafeSegment(profile.id)) ? undefined : "'profiles' contiene un 'id' no válido";
}
const moduleIndexProblem = (value: unknown): string | undefined => Array.isArray(value) && value.length > MAX_MODULES ? TOO_MANY_MODULES :
  Array.isArray(value) && value.every(item => isObject(item) && isSafeSegment(item.name))
    ? undefined : "no es una lista de módulos con 'name' válido";
function candidatesProblem(value: unknown): string | undefined {
  const candidates: unknown = isObject(value) ? value.candidates : undefined;
  if (!Array.isArray(candidates) || !candidates.every(item => isObject(item) && typeof item.nombre === 'string')) {
    return "'candidates' no es una lista de candidatos con 'nombre'";
  }
  const items = candidates as Array<Record<string, unknown> & { nombre: string }>;
  if (!items.every(item => hasTextFields(item, ['id', 'ruta']) && (item.flujos === undefined || isTextList(item.flujos)))) {
    return "'candidates' contiene un 'id', 'ruta' o 'flujos' de tipo no válido";
  }
  // Candidate names are display text and may contain a slash; only traversal is rejected.
  return items.some(item => item.nombre.split(/[\\/]/).includes('..')) ? "'candidates' contiene un 'nombre' con ruta" : undefined;
}

const isTextList = (value: unknown): boolean => Array.isArray(value) && value.every(item => typeof item === 'string');
/** Absent and null are equivalent for every reader of these fields. */
const hasTextFields = (value: Record<string, unknown>, fields: readonly string[]): boolean =>
  fields.every(field => value[field] === undefined || value[field] === null || typeof value[field] === 'string');
const isItem = (item: unknown, fields: readonly string[]): boolean => isObject(item) && hasTextFields(item, fields);
const isListOf = (value: unknown, fields: readonly string[]): boolean =>
  value === undefined || (Array.isArray(value) && value.every(item => isItem(item, fields)));
const usableItems = (value: unknown, fields: readonly string[]): unknown[] =>
  Array.isArray(value) ? value.filter(item => isItem(item, fields)) : [];

const RULE_FIELDS = ['id', 'description', 'view', 'category', 'status', 'source', 'field'] as const;
const WAIVER_FIELDS = ['view', 'category', 'reason'] as const;

/** Only what the interview reads: older files omit fields that rules.schema.json requires. */
function rulesProblem(value: unknown): string | undefined {
  if (!isObject(value)) return 'no contiene un objeto';
  if (!isListOf(value.rules, RULE_FIELDS)) {
    return "'rules' no es una lista de reglas con campos de texto";
  }
  return isListOf(value.category_waivers, WAIVER_FIELDS)
    ? undefined : "'category_waivers' no es una lista de exenciones con campos de texto";
}
/** `selectors` may also be a flat name-to-CSS map, which has no forms or buttons. */
function selectorsProblem(value: unknown): string | undefined {
  if (!isObject(value)) return 'no contiene un objeto';
  const { selectors } = value;
  if (!isObject(selectors)) return "'selectors' no es un objeto";
  if (!isListOf(selectors.forms, ['id', 'selector']) || !((selectors.forms ?? []) as Array<Record<string, unknown>>).every(form =>
    [form.inputs, form.fields].every(fields => isListOf(fields, ['key', 'name', 'id', 'type', 'label', 'pattern'])))) {
    return "'selectors.forms' no es una lista de formularios con campos válidos";
  }
  return isListOf(selectors.buttons, ['key', 'text', 'selector']) ? undefined : "'selectors.buttons' no es una lista de botones válidos";
}
function viewContextProblem(value: unknown): string | undefined {
  if (!isObject(value)) return 'no contiene un objeto';
  return value.storage_state_used === undefined || typeof value.storage_state_used === 'boolean'
    ? undefined : "'storage_state_used' no es un booleano";
}

/** Host decisions that must stop the call even if they surface while project files are being interpreted. */
const isBlocking = (error: unknown): boolean => error instanceof ProjectOperationError || error instanceof ApplicationServiceError ||
  (error instanceof McpToolError && error.code !== 'execution_failed');

/** Node errors carry the failed operation and the path, never file content. */
const isSystemError = (error: unknown): error is NodeJS.ErrnoException =>
  error instanceof Error && 'syscall' in error && 'code' in error && typeof error.code === 'string' && /^E[A-Z0-9]+$/.test(error.code);

/** V8 quotes the offending value in some messages, and parsers quote the source: neither may reach the log. */
function describeError(error: unknown): { name: string; message: string; stack?: string } {
  if (!(error instanceof Error)) return { name: typeof error, message: 'valor lanzado que no es un Error' };
  if (isSystemError(error)) return { name: error.name, message: error.message, stack: error.stack };
  // SQLite names tables and columns, not values.
  const known = 'code' in error && error.code === 'ERR_SQLITE_ERROR' || error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError;
  const message = known ? error.message.replace(/^(string|number|boolean|bigint|object) .* is not /s, '$1 is not ').replace(/ on (string|number|boolean|bigint) .*/s, ' on $1').replace(/ to search for .*/s, '') : 'mensaje omitido: puede citar el archivo';
  return { name: error.name, message, stack: error.stack?.split('\n').filter(line => /^\s+at /.test(line)).slice(0, 8).join('\n') };
}

const textFields = (value: object, fields: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([key, item]) => fields.includes(key) && typeof item === 'string'));

/** Only fields whose type is checked here; anything else in the file never reaches the response. */
const planForResponse = (plan: SessionPlanItem[] | undefined): Array<Record<string, unknown>> | undefined => plan?.map(item => ({
  ...textFields(item, ['module', 'name', 'path', 'priority', 'status']),
  ...(typeof item.acceso === 'boolean' ? { acceso: item.acceso } : {}),
  ...(isTextList(item.flujos) ? { flujos: item.flujos } : {}),
  ...(isObject(item.provenance) ? { provenance: textFields(item.provenance, ['source', 'candidate_id', 'module_id']) } : {}),
}));

/**
 * What the detectors of documents and services would read whole. They take the root and look for these files themselves,
 * so an oversized one can only be avoided by not calling them.
 */
function oversizedScanFile(rootDir: string): string | undefined {
  const pending = [{ directory: rootDir, depth: 0 }];
  for (let next = pending.pop(); next; next = pending.pop()) {
    let entries;
    try { entries = readdirSync(next.directory, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const path = join(next.directory, entry.name);
      if (entry.isDirectory()) {
        if (next.depth < 3 && !entry.name.startsWith('.') && !['node_modules', 'dist', 'build', 'coverage'].includes(entry.name)) {
          pending.push({ directory: path, depth: next.depth + 1 });
        }
      } else if (/^(package\.json|\.env\.example|vite\.config\.(ts|js|mjs)|docker-compose.*\.ya?ml|compose\.ya?ml)$/i.test(entry.name) &&
        exceeds(path, MAX_JSON_BYTES)) return relative(rootDir, path).replaceAll('\\', '/');
    }
  }
  return undefined;
}
const exceeds = (path: string, limit: number): boolean => {
  try { return statSync(path).size > limit; } catch { return false; }
};

/** Counts without following links. Undefined when .qa cannot be listed: `projectRoot` decides then. */
function crowdedQaFolder(qaDir: string): string | undefined {
  const perFolder = new Map<string, number>();
  let total = 0;
  try {
    const pending = [{ directory: qaDir, top: '' }];
    for (let next = pending.pop(); next; next = pending.pop()) {
      for (const entry of readdirSync(next.directory, { withFileTypes: true })) {
        const top = next.top || entry.name;
        perFolder.set(top, (perFolder.get(top) ?? 0) + 1);
        total += 1;
        if (entry.isDirectory()) pending.push({ directory: join(next.directory, entry.name), top });
      }
    }
  } catch { return undefined; }
  if (total <= MAX_QA_ENTRIES) return undefined;
  const [folder] = [...perFolder].reduce((most, current) => current[1] > most[1] ? current : most);
  return `.qa/${folder}`;
}

/**
 * Last resort: whatever escapes the query becomes a block with a cause. The dispatcher only lets the codes of McpToolError
 * through, so the blocks of the host are answered here with their own code instead of being reduced to `execution_failed`.
 */
export function blockedBy(error: unknown, rootDir: string, tool = 'qap_status'): CallToolResult {
  if (error instanceof McpToolError && isBlocking(error)) throw error;
  if (error instanceof ProjectOperationError || error instanceof ApplicationServiceError) {
    return result({ status: 'blocked', code: error.code, ...(error instanceof ProjectOperationError ? { retryable: true } : {}) }, true);
  }
  let advice = 'QAP falló al procesar los archivos del proyecto. Puede deberse a un contenido fuera de lo común o a un defecto de QAP.';
  let cause = error instanceof ProcessingLimitError ? error.message : `error inesperado (${error instanceof Error ? error.name : typeof error})`;
  if (isSystemError(error)) {
    advice = 'QAP no pudo leer el estado del proyecto. Revisa que la ruta exista, que tengas permiso de lectura y que ningún otro programa la tenga bloqueada.';
    const path = typeof error.path === 'string' ? relative(rootDir, error.path) : '..';
    const inside = !isAbsolute(path) && path.split(/[\\/]/)[0] !== '..';
    cause = `${error.code}${inside ? ` en ${path.replaceAll('\\', '/') || 'la raíz del proyecto'}` : ''}`;
  }
  logTechnicalDiagnostic({ event: STATE_BLOCK, tool, targetPath: rootDir, error: describeError(error) });
  return result({
    status: 'blocked', category: 'technical_error', code: STATE_BLOCK, razon: cause, retryable: true,
    desbloquear_con: { mecanismo: 'local_host',
      descripcion: `${advice} El detalle está en diagnostics/technical_errors.log, en el directorio del host.` },
  }, true);
}

/** Offered when the state could not be interpreted: any phase-specific step would be a guess. */
const UNREADABLE_STATE_ACTION: SiguienteAccion = {
  tipo: 'trabajo', tool: 'qap_status',
  descripcion: 'QAP no pudo interpretar el estado del proyecto. Corrige los archivos indicados en advertencias_archivos y vuelve a consultar qap_status antes de avanzar de fase o cerrar módulos.',
};

export class StatusHandler implements IMcpToolHandler {
  readonly definition = definition('qap_status');
  constructor(private readonly dependencies: StateDependencies & { interactiveAccess?: InteractiveAccess; browser: () => Promise<{ disponible: boolean }>; view: (root: string, module: string, view: string, route: string) => ViewDiscoveryContext }) {}
  validateArguments(args: unknown): boolean { return validateBase(args, ['targetPath']); }
  async execute(raw: unknown): Promise<CallToolResult> {
    const requested = resolve((raw as { targetPath?: string } | undefined)?.targetPath ?? process.cwd());
    try { return await this.query(raw, requested); } catch (error) { return blockedBy(error, requested); }
  }
  private async query(raw: unknown, requested: string): Promise<CallToolResult> {
    // The link check in projectRoot stops at this many entries, after minutes of work: say so before starting it.
    const crowded = crowdedQaFolder(join(requested, '.qa'));
    if (crowded) {
      return result({
        status: 'blocked', category: 'technical_error', code: 'project_entry_limit_exceeded',
        razon: `.qa/ contiene más de ${MAX_QA_ENTRIES} archivos y carpetas; la mayoría está en ${crowded}`,
        desbloquear_con: { mecanismo: 'local_host',
          descripcion: `QAP comprueba que en .qa/ no haya enlaces y no completa esa comprobación por encima de ${MAX_QA_ENTRIES} entradas. Archiva o borra las que no necesites de ${crowded} y repite la consulta.` },
      }, true);
    }
    const rootDir = projectRoot(raw, this.dependencies, false);
    const appService = this.dependencies.applicationService;
    if (appService) {
      const tombstone = appService.getTombstoneByRoot(rootDir);
      if (tombstone) {
        return result(
          {
            status: 'blocked',
            category: 'human_authorization',
            code: 'project_deleted_tombstone',
            initialized: false,
            deleted_project_id: tombstone.project_id,
            recovery_available: true,
            auto_recreation_blocked: true,
            desbloquear_con: {
              mecanismo: 'qap_project',
              tool: 'qap_project',
              descripcion: 'Este proyecto fue eliminado explícitamente. Recupera con qap_project(action="recover") o crea uno nuevo explícitamente.',
            },
          },
          true,
        );
      }
    }
    const knowledge = await knowledgeStatus(rootDir, this.dependencies);
    const canonicalModules: unknown[] = [];
    // A terminal state in lifecycle.json is not proof of a valid canonical
    // closure. Track host-bound modules until their durable closure validates.
    const unresolvedCanonicalModules = new Set<string>();
    let pendingCanonicalInterview: string | undefined;
    try {
      const bound = binding(rootDir, this.dependencies);
      if (bound?.moduleBindings?.length) {
        const bridge = new ModuleObservationBridge(bound.store, { ...bound, projectRoot: rootDir });
        const boundNames = [...new Set(bound.moduleBindings.map(b => b.plannedName))];
        for (const name of boundNames) unresolvedCanonicalModules.add(name);
        // Verify every host-bound closure. The 16-item limit belongs only to
        // presentation; it must never cap the session-close guidance gate.
        for (const [index, name] of boundNames.entries()) {
          const closureStatus = await this.dependencies.canonicalClosures?.get(rootDir)?.status(name);
          if (closureStatus?.state === 'closed' || closureStatus?.state === 'waived') {
            unresolvedCanonicalModules.delete(name);
          }
          if (index < 16) {
            const interview = await this.dependencies.canonicalInterviews?.get(rootDir)?.status(name);
            // Only resume questions actually held by the host in the current
            // canonical context. No generated questions, implied approval, or
            // legacy YAML is needed merely to recommend a continuation.
            if (
              !pendingCanonicalInterview &&
              closureStatus?.state !== 'closed' &&
              closureStatus?.state !== 'waived' &&
              interview?.availability === 'general_questions_available' &&
              typeof interview.pending_questions === 'number' &&
              interview.pending_questions > 0
            ) {
              pendingCanonicalInterview = name;
            }
            canonicalModules.push({
              plannedName: name,
              ...await bridge.project(name),
              interview: interview ?? {
                availability: 'host_runtime_absent', human_review_required: true, coverage: 'not_certified' },
              closure: closureStatus ?? { state: 'working', ready_for_closure: false },
            });
          }
        }


      }
    } catch { canonicalModules.push({ association_status: 'unavailable', coverage: 'unknown', human_review_required: true }); }
    const { response: legacy, context } = await this.inspectLegacyState(rootDir);
    const text = legacy.content[0];
    if (text.type !== 'text') return legacy;
    const payload = JSON.parse(text.text) as Record<string, unknown>;
    // Version diagnosis is independent from Knowledge and lifecycle so it is
    // present even for a fresh workspace in ONBOARDING.
    const logPath = join(rootDir, '.qa', 'runtime', 'qap-version-diagnostics.jsonl');
    payload.version_diagnostic = await getVersionDiagnostic({
      logPath,
      log: Boolean(this.dependencies.prepareWorkspace && existsSync(join(rootDir, '.qa')) && !exceeds(logPath, MAX_JSON_BYTES)),
    });
    // An unreadable store is reported in payload.knowledge; it is not evidence of a missing location.
    if (this.dependencies.prepareWorkspace && knowledge.state !== 'unavailable' &&
        payload.fase === 'ONBOARDING' && payload.pending_login_access !== true &&
        (payload.siguiente_accion as SiguienteAccion | undefined)?.pregunta?.id !== 'scoping.perfil_para_acceso') {
      const rawScanDocs = (payload.scan as { documentos?: Array<{ path: string; es_ingerible?: boolean; tamano_bytes?: number; categoria?: string }> } | undefined)?.documentos ?? [];
      const docs = rawScanDocs.filter((d) => d && d.es_ingerible !== false && (typeof d.tamano_bytes !== 'number' || d.tamano_bytes > 0) && d.categoria !== 'placeholder' && d.categoria !== 'archivo_vacio');
      const service = payload.detectedService as { url?: string } | undefined;
      const bound = binding(rootDir, this.dependencies);
      const application = bound ? await bound.store.get(bound.applicationId, 'application', bound.applicationId) : undefined;
      if (!context?.base_url && application?.entity.base_url) {
        payload.siguiente_accion = { tipo: 'trabajo', tool: 'qap_context_set', argumentos: { targetPath: rootDir, base_url: application.entity.base_url, source: 'inferred' },
          descripcion: 'Recupera la ubicación ya registrada desde Knowledge con los argumentos indicados. No vuelvas a preguntar su URL; esto no autoriza navegación.' };
      } else if (!bound) {
        const candidate = investigateReadme(rootDir)?.location ?? service?.url;
        if (candidate) payload.application_candidate = { url: candidate, authorized: false };
        const texto = candidate
          ? 'Encontré ' + candidate + ' sin autorización de destino. ¿Cuál es la URL de pruebas autorizada?'
          : '¿Cuál es la URL de la aplicación de pruebas?';
        payload.siguiente_accion = { tipo: 'entrevista', descripcion: texto, tool: 'qap_context_set', pregunta: {
          id: 'onboarding.system_location', texto, render_texto: texto, formato: 'abierta', opciones: [], permite_otra: true,
          registrar_con: { tool: 'qap_context_set', campo: 'base_url' },
        } };
        payload._guidance_for_assistant = texto + '. Si indica otro proyecto local, primero resuelve su raíz autorizada con qap_status. Nunca uses una ruta local como base_url.';
        payload.onboarding = { category: 'missing_information', terminal: false, inventory: 'provisional', application_registered: false };
      } else if (!context?.source_of_truth?.declared && !context?.source_of_truth?.ref && !payload.pending_login_access &&
          (payload.siguiente_accion as SiguienteAccion)?.tool !== 'qap_discover') {
        const known = bound.projectAccess && appService?.listIngestedDocuments(bound.projectAccess.projectId);
        if (known?.length === 1) payload.siguiente_accion = documentAction(known[0].doc_id);
        else if (!known?.length && docs.length) payload.siguiente_accion = { tipo: 'trabajo', tool: 'qap_context_ingest',
          descripcion: 'Analiza la documentación autorizada y envía docContent o propuesta con evidencia. Omite rutas y secretos.' };
      }
      payload._guidance_for_assistant = (payload.siguiente_accion as SiguienteAccion)?.descripcion;
    }
    const nextAction = payload.siguiente_accion as SiguienteAccion | undefined;
    // Never recommend qap_session_close based only on the legacy lifecycle:
    // the actual session-close gate also requires every bound canonical module
    // to have a host-authorized durable closure.
    if (
      payload.fase === 'WORKING' &&
      nextAction?.tool === 'qap_session_close' &&
      unresolvedCanonicalModules.size > 0
    ) {
      const pending = [...unresolvedCanonicalModules];
      const first = pending[0];
      const description = `La sesión no puede cerrarse: los módulos ${pending.join(', ')} aún no cuentan con un cierre canónico válido. Revisa su cierre y aprobación mediante qap_module_close; si hay un registro durable inconsistente, se requiere intervención del host antes de reintentar.`;
      payload.siguiente_accion = {
        tipo: 'trabajo',
        descripcion: description,
        tool: 'qap_module_close',
        module: first,
        modulo: first,
      } satisfies SiguienteAccion;
      payload._guidance_for_assistant = description;
      payload.canonical_pending_closure_modules = pending;
    }
    if (payload.fase === 'WORKING' && pendingCanonicalInterview) {
      const description = `El módulo '${pendingCanonicalInterview}' tiene una pregunta canónica pendiente del host. Reanúdala mediante qap_rules_set con canonical_interview.action=next; la respuesta requiere revisión humana independiente antes de acreditar cobertura o cerrar.`;
      payload.siguiente_accion = {
        tipo: 'trabajo',
        tool: 'qap_rules_set',
        module: pendingCanonicalInterview,
        modulo: pendingCanonicalInterview,
        canonical_interview: { action: 'next' },
        descripcion: description,
      } satisfies SiguienteAccion;
      payload._guidance_for_assistant = description;
    }
    const activeAppProject = appService ? appService.findActiveProjectByRoot(rootDir) : null;
    const applicationSnapshot = activeAppProject && appService ? appService.resumeProject(activeAppProject.project_id) : undefined;
    return result({ ...payload, knowledge: this.dependencies.prepareWorkspace && knowledge.state === 'unbound' ? { state: 'prepared', context_present: false, next: 'await_application_location' } : knowledge, canonical_modules: canonicalModules,
      ...(applicationSnapshot ? {
        application: {
          project_id: applicationSnapshot.project.project_id,
          project_status: applicationSnapshot.project.status,
          campaign_id: applicationSnapshot.campaign?.campaign_id ?? null,
          mode: applicationSnapshot.campaign?.mode ?? null,
          progress: applicationSnapshot.progress,
          pending_decision: applicationSnapshot.pending_decision,
          recovery: applicationSnapshot.recovery,
          capabilities: applicationSnapshot.capabilities,
          capability_guidance: 'Inventario de permisos. Solicita solo la capacidad que exija la operación en curso. accept no es requisito de Discovery ni de ejecución.',
        },
      } : {}),
      canonical_bridge: { absence_does_not_imply_no_observations: true, coverage: 'partial', human_review_required: true },
      integration: { ...discoveryIntegration, module_association: 'inspect_canonical_modules' }, provenance: { knowledge: 'IKnowledgeStore', onboarding: 'legacy_files', hallazgos_workspace: 'workspace_inspection', preflight: 'runtime' }, coverage: 'partial_inventory_not_test_verdicts' });
  }
  /**
   * Project files are user-editable: one that is unreadable or malformed degrades to a warning and
   * must never fail the call. The parsed context is returned so callers do not read the file again.
   */
  private async inspectLegacyState(rootDir: string): Promise<{ response: CallToolResult; context: ProjectContext | null }> {
    const appService = this.dependencies.applicationService;
    const qaDir = resolve(rootDir, '.qa');
    const initialized = existsSync(qaDir);

    let projectName = 'No inicializado';
    let environments: string[] = [];
    let moduleCount = 0;
    let profileCount = 0;
    let executionCount = 0;

    let parsedContext: ProjectContext | null = null;
    let parsedEnv: LegacyEnvironment | null = null;
    let profilesList: AuthProfile[] = [];
    let contextState = 'missing';
    let projectNameSource: 'context' | 'directory' = 'directory';
    const fileWarnings: FileWarning[] = [];
    const budget = new ParseBudget();
    const guidanceBudget = new ParseBudget(GUIDANCE_BUDGET_MS);
    const warn = (codigo: string, archivo: string, motivo = UNUSABLE) => {
      // The first file left out says that the following ones are too.
      const isSpent = (text: string) => text.startsWith(CALL_BUDGET_SPENT);
      if (isSpent(motivo) && fileWarnings.some(warning => isSpent(warning.motivo))) return;
      if (!fileWarnings.some(warning => warning.archivo === archivo)) fileWarnings.push({ codigo, archivo, motivo });
    };
    // Safety net for the computations that only interpret project files. Host services are called outside it,
    // and their errors are rethrown, so what must block the call still does.
    let implicated = '.qa/project';
    const degrade = (error: unknown): true => {
      if (isBlocking(error)) throw error;
      warn(STATE_WARNING, implicated, error instanceof OutOfTimeError
        ? `contiene textos que tardan demasiado en procesarse (más de ${GUIDANCE_BUDGET_MS / 1000} s)`
        : error instanceof ProcessingLimitError
          ? `${error.code === 'MEMORY_EXCEEDED' ? 'no se puede procesar con la memoria que el proceso tiene disponible' : 'contiene demasiados datos'}. ${error.message}`
          : 'contiene datos que no se pueden interpretar');
      // The warning blames the project files; the log keeps what actually failed, in case it is a server defect.
      logTechnicalDiagnostic({ event: 'project_state_interpretation_failed', tool: 'qap_status', targetPath: rootDir,
        implicated, error: describeError(error) });
      return true;
    };
    const countEntries = (name: string, accept: (entry: string) => boolean): number => {
      const directory = join(qaDir, name);
      if (!existsSync(directory)) return 0;
      try { return readdirSync(directory).filter(accept).length; } catch {
        warn(STATE_WARNING, `.qa/${name}`, 'no es una carpeta legible');
        return 0;
      }
    };
    const validator = new SchemaValidator();
    let storedProfiles: AuthProfile[] = [];
    let indexUnusable = false;

    if (initialized) {
      const contextPath = join(qaDir, 'project', 'context.yaml');
      if (existsSync(contextPath)) {
        const { motivo, value, valid } = diagnoseFile(budget, contextPath, 'YAML',
          raw => schemaProblem(validator.validateProjectContext(raw).errors));
        contextState = valid ? 'available' : 'incompatible';
        if (valid) parsedContext = value as ProjectContext;
        if (motivo) warn('legacy_context_unreadable_or_incompatible', '.qa/project/context.yaml', motivo);
        // The name is display-only, so a file rejected for another field still provides it.
        if (isObject(value) && typeof value.project_name === 'string' && (valid || value.project_name.trim())) {
          projectName = value.project_name;
          projectNameSource = 'context';
        }
      }

      const envPath = join(qaDir, 'project', 'environments.yaml');
      if (existsSync(envPath)) {
        const { motivo, value, valid } = diagnoseFile(budget, envPath, 'YAML', raw => environmentsProblem(raw, validator));
        if (valid) {
          parsedEnv = value as LegacyEnvironment;
          environments = Object.keys(parsedEnv.environments);
        }
        const reported = (parsedEnv && defaultEnvironmentProblem(parsedEnv)) ?? motivo;
        if (reported) warn('legacy_environment_unreadable', '.qa/project/environments.yaml', reported);
      }

      const moduleIndex = ['.qa/modules/index.json', '.qa/index.json'].find(path => existsSync(join(rootDir, path)));
      if (moduleIndex) {
        const { motivo, value, unsafe } = diagnoseFile(budget, join(rootDir, moduleIndex), 'JSON', moduleIndexProblem);
        indexUnusable = unsafe === true || motivo === TOO_MANY_MODULES;
        moduleCount = !indexUnusable && Array.isArray(value) ? value.length : 0;
        if (motivo) warn('legacy_module_index_unreadable', moduleIndex, motivo);
      } else {
        moduleCount = countEntries('modules', entry => !entry.startsWith('.'));
      }

      const profilesFile = join(qaDir, 'project', 'auth', 'profiles.json');
      if (existsSync(profilesFile)) {
        const { motivo, value } = diagnoseFile(budget, profilesFile, 'JSON', profilesProblem, MAX_PROFILES_BYTES);
        if (motivo) warn('legacy_profiles_unreadable', '.qa/project/auth/profiles.json', motivo);
        if (value !== undefined) {
          // The credential reader is stricter about the file itself, for example it rejects hard links.
          try { storedProfiles = readProfiles(rootDir).filter(isProfile); } catch { warn('legacy_profiles_unreadable', '.qa/project/auth/profiles.json'); }
        }
      }
      profilesList = this.dependencies.interactiveAccess
        ? await this.dependencies.interactiveAccess.profiles(rootDir) : storedProfiles;
      profileCount = profilesList.length;

      executionCount = countEntries('executions', entry => entry.endsWith('.json') && !entry.endsWith('.report.json'));
    }

    // Detección automática de servicios y URLs en el repo con evidencia (E1c / E0c)
    const oversized = oversizedScanFile(rootDir);
    if (oversized) {
      warn('project_scan_skipped', oversized, `${sizeProblem(Infinity, MAX_JSON_BYTES)}; no se buscan documentos ni servicios del proyecto`);
    }
    const nothingFound = { documentos: [], subproyectos: [], servicios: [] };
    let serviciosConEvidencia: ReturnType<typeof detectarServiciosConEvidencia> = [];
    let scan: ReturnType<typeof generarScan> = { _version: '1', scanned_at: new Date().toISOString(), workspace_root: rootDir.replaceAll('\\', '/'), ...nothingFound };
    let hallazgos: ReturnType<typeof detectarDocumentosProyecto> = { ...nothingFound };
    if (!oversized) {
      try {
        [serviciosConEvidencia, scan, hallazgos] = new ParseBudget(SCAN_BUDGET_MS, SCAN_BUDGET_MS).run(() =>
          [detectarServiciosConEvidencia(rootDir), generarScan(rootDir), detectarDocumentosProyecto(rootDir)] as const);
      } catch (error) {
        const slow = error instanceof OutOfTimeError || (error instanceof ProcessingLimitError && error.code === 'TIME_EXCEEDED');
        if (!slow && !(error instanceof ProcessingLimitError)) throw error;
        const memory = error instanceof ProcessingLimitError && error.code === 'MEMORY_EXCEEDED';
        warn('project_scan_skipped', 'package.json', `o los documentos del proyecto ${slow ? `tardan más de ${SCAN_BUDGET_MS / 1000} s en examinarse`
          : memory ? 'no se pueden examinar con la memoria que el proceso tiene disponible' : 'son demasiados para examinarlos'}; no se buscan documentos ni servicios del proyecto`);
      }
    }
    const detectedService = serviciosConEvidencia.length > 0
      ? { url: serviciosConEvidencia[0].url, label: serviciosConEvidencia[0].label, evidencia: serviciosConEvidencia[0].evidencia }
      : undefined;

    hallazgos.servicios = serviciosConEvidencia;

    const subcarpetaRepo = scan.documentos.length === 0 ? detectarSubcarpetaWorkspace(rootDir) : null;
    const generalWarnings: string[] = [];
    if (subcarpetaRepo) {
      generalWarnings.push(
        `targetPath parece una subcarpeta del repositorio ${subcarpetaRepo}; para analizar todo el proyecto usa la raíz como targetPath`
      );
    }

    const browserCheck = await this.dependencies.browser();
    const preflight = {
      navegador_qap: (browserCheck.disponible ? 'ok' : 'falta'),
      comando_instalacion: PLAYWRIGHT_INSTALL_COMMAND,
    };
    const installAccion: SiguienteAccion = {
      tipo: 'trabajo',
      comando: PLAYWRIGHT_INSTALL_COMMAND,
      descripcion: `Falta el navegador que usa QAP. Díselo a la persona e instálalo con '${PLAYWRIGHT_INSTALL_COMMAND}'.`,
    };

    if (!initialized) {
      const preg = obtenerSiguientePreguntaOnboarding(null, null, hallazgos, null);
      const statusNextAction = !browserCheck.disponible
        ? installAccion
        : {
            tipo: 'entrevista' as const,
            descripcion: 'Proyecto no inicializado. Comienza el onboarding respondiendo a la fuente de verdad.',
            tool: 'qap_init',
            pregunta: preg ?? undefined,
          };

      return { context: null, response: {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                status: 'success',
                directorio_objetivo: rootDir,
                initialized: false,
                context_state: contextState,
                preflight,
                navegador_qap: preflight.navegador_qap,
                projectName: basename(rootDir),
                environments: [],
                stats: {
                  modules: 0,
                  authProfiles: 0,
                  executions: 0,
                },
                validatorReady: Boolean(validator),
                detectedService,
                scan,
                hallazgos_workspace: hallazgos,
                advertencias: generalWarnings,
                advertencias_archivos: fileWarnings,
                siguiente_accion: statusNextAction,
                _guidance_for_assistant: !browserCheck.disponible
                  ? `Dile a la persona que falta el navegador de QAP e instálalo con '${PLAYWRIGHT_INSTALL_COMMAND}'.`
                  : 'NO expliques listas de pasos futuros. Haz al usuario la pregunta con ask_question: ' + (preg?.texto || ''),
              },
              null,
              2
            ),
          },
        ],
      } };
    }

    // Caso inicializado
    const storage = new FileSystemStorage({ rootDir });
    const lifecyclePath = join(qaDir, 'project', 'lifecycle.json');
    let stateUnreadable = false;
    let lifecycleState: LifecycleState | undefined;
    if (existsSync(lifecyclePath)) {
      const { motivo, value, valid } = diagnoseFile(budget, lifecyclePath, 'JSON', lifecycleProblem);
      if (valid) lifecycleState = value as LifecycleState;
      const reported = motivo ?? (lifecycleState && lifecycleNameProblem(lifecycleState));
      if (reported) warn('legacy_lifecycle_unreadable_or_incompatible', '.qa/project/lifecycle.json', reported);
    }
    if (!lifecycleState) {
      let names: string[] = [];
      // The storage reads the index whole, so an unusable one is not handed to it: the folders tell the modules then.
      try {
        names = (indexUnusable ? (await storage.list('.qa/modules')).filter(name => !name.startsWith('.') && name !== 'index.json')
          : await storage.listModules()).filter(isSafeSegment);
      } catch (error) { stateUnreadable = degrade(error); }
      lifecycleState = deriveLifecycle(names);
    }
    const currentPhase = lifecycleState.phase;

    let faltantes: Array<{ campo: string; motivo: string }> = [];
    const estadosModulos: Record<string, string> = {};
    const modulesGuidance: Record<string, { state: string; hasPendingHypotheses?: boolean }> = {};
    let interviewAction: SiguienteAccion | undefined;
    let reportPath: string | undefined;
    const usableRules = new Map<string, { rules: RuleEntry[]; waivers: CategoryWaiver[] }>();
    /** Unusable entries are reported and left out; the rest still count. */
    const readRules = (module: string): { rules: RuleEntry[]; waivers: CategoryWaiver[] } => {
      const archivo = `.qa/modules/${module}/rules.yaml`;
      if (!existsSync(join(rootDir, archivo))) return { rules: [], waivers: [] };
      const { motivo, value } = diagnoseFile(budget, join(rootDir, archivo), 'YAML', rulesProblem);
      if (motivo) warn('legacy_module_rules_unreadable', archivo, motivo);
      const content: Record<string, unknown> = isObject(value) ? value : {};
      return {
        rules: usableItems(content.rules, RULE_FIELDS) as RuleEntry[],
        waivers: usableItems(content.category_waivers, WAIVER_FIELDS) as CategoryWaiver[],
      };
    };
    try {
      if (currentPhase === 'ONBOARDING') {
        const gate = canExitOnboarding(parsedContext, parsedEnv);
        faltantes = gate.faltantes;
      } else if (currentPhase === 'SCOPING') {
        const gate = canExitScoping(lifecycleState, profilesList);
        faltantes = gate.faltantes;
      }

      for (const [k, v] of Object.entries(lifecycleState.modules || {})) {
        assertProjectSegment(k);
        implicated = `.qa/modules/${k}`;
        estadosModulos[k] = v.state;
        let hasPendingHypotheses = false;
        if (v.state === 'observed' || v.state === 'interviewing') {
          const usable = readRules(k);
          usableRules.set(k, usable);
          hasPendingHypotheses = usable.rules.some((r) => r.source === 'dom' && r.status === 'inferred');
        }
        modulesGuidance[k] = {
          state: v.state,
          hasPendingHypotheses,
        };
      }

      if (currentPhase === 'WORKING') {
        const planModules = new Set((lifecycleState.session?.plan || []).map((p) => p.module));
        const candidateModules = [
          ...planModules,
          ...Object.keys(lifecycleState.modules || {}).filter((m) => !planModules.has(m)),
        ];

        for (const modName of candidateModules) {
          assertProjectSegment(modName);
          implicated = `.qa/modules/${modName}`;
          const modState = lifecycleState.modules?.[modName]?.state;
          if (modState === 'interviewing' || modState === 'observed' || modState === 'consolidated') {
            if (!hasLegacyViewContext(rootDir, modName)) {
              const blocked = legacyInterviewBlocked().content[0];
              if (blocked.type === 'text') {
                const data = JSON.parse(blocked.text) as { siguiente_accion: SiguienteAccion };
                interviewAction = data.siguiente_accion;
              }
              break;
            }
          }
          if (modState === 'interviewing' || modState === 'observed') {
            const planItem = (lifecycleState.session?.plan || []).find((p) => p.module === modName);
            const route = planItem?.path || '';
            // The view loader hides unusable files behind an empty view, so they are checked here, and before calling it
            // because it reads them whole.
            const viewDir = `.qa/modules/${modName}/views/default`;
            let fallbacks: Partial<ViewDiscoveryContext> = {};
            let unsafeView = false;
            const viewWarnings: Array<{ codigo: string; name: string; motivo: string; unsafe?: boolean; consequence: string }> = [];
            const checkView = (codigo: string, name: string, format: 'YAML' | 'JSON', problem: (value: unknown) => string | undefined,
              consequence: string, fallback: Partial<ViewDiscoveryContext>) => {
              const path = join(rootDir, viewDir, name);
              const found = existsSync(path) ? diagnoseFile(budget, path, format, problem) : undefined;
              if (!found?.motivo) return;
              const { motivo, unsafe } = found;
              unsafeView ||= unsafe === true;
              viewWarnings.push({ codigo, name, motivo, unsafe, consequence });
              fallbacks = { ...fallbacks, ...fallback };
            };
            checkView('legacy_module_selectors_unreadable', 'selectors.json', 'JSON', selectorsProblem,
              'la vista se trata como si no tuviera formularios ni botones', { forms: [], buttons: [] });
            checkView('legacy_module_view_context_unreadable', 'context.yaml', 'YAML', viewContextProblem,
              'se supone que la vista no usa una sesión guardada', { storage_state_used: false });
            let vContext: ViewDiscoveryContext = { module: modName, view: 'default', route, forms: [], buttons: [], storage_state_used: false, is_auth_view: false };
            let viewCut = false;
            if (!unsafeView) {
              // The loader parses context.yaml again, also a broken one, with the default options of the library.
              try { vContext = { ...budget.run(() => this.dependencies.view(rootDir, modName, 'default', route)), ...fallbacks }; } catch (error) {
                if (!(error instanceof OutOfTimeError)) throw error;
                viewCut = true;
                viewWarnings.push({ codigo: 'legacy_module_view_context_unreadable', name: 'context.yaml', motivo: error.message, consequence: '' });
              }
            }
            for (const { codigo, name, motivo, unsafe, consequence } of viewWarnings) {
              warn(codigo, `${viewDir}/${name}`, `${motivo}; ${unsafe || viewCut ? 'la vista se trata como si estuviera vacía' : consequence}`);
            }
            const validRolesList = filterValidRoles(parsedContext?.roles || []);
            const { rules, waivers } = usableRules.get(modName) ?? { rules: [], waivers: [] };
            // The texts of rules.yaml and selectors.json are cleaned with quadratic expressions.
            interviewAction = guidanceBudget.run(() => {
              const appCats = computeApplicableCategories(vContext, validRolesList.length);
              const cov = computeCoverage(appCats, rules, waivers, 'default');
              return cov.completa ? undefined : buildInterviewNextAction({
                module: modName,
                view: 'default',
                route,
                questions: generateNextInterviewBatch(vContext, rules, appCats, waivers),
                applicableCategories: appCats,
                coverage: cov,
              });
            });
            if (interviewAction) break;
          }
        }
      }

      implicated = '.qa/project';
      if (currentPhase === 'WRAP_UP' && lifecycleState.session?.id) {
        assertProjectSegment(lifecycleState.session.id);
        const candidate = join(qaDir, 'project', 'sessions', `${lifecycleState.session.id}.report.md`);
        try {
          if (lstatSync(candidate).isFile()) reportPath = candidate;
        } catch {
          // An absent or inaccessible report cannot establish closure.
        }
      }
    } catch (error) {
      stateUnreadable = degrade(error);
    }

    let moduleCandidatesList: ModuleCandidate[] | undefined;
    const candidatesFilePath = join(qaDir, 'project', 'module-candidates.json');
    if (existsSync(candidatesFilePath)) {
      const { motivo, value, valid } = diagnoseFile(budget, candidatesFilePath, 'JSON', candidatesProblem);
      if (valid) moduleCandidatesList = (value as { candidates: ModuleCandidate[] }).candidates;
      if (motivo) warn('legacy_module_candidates_unreadable', '.qa/project/module-candidates.json', motivo);
    }

    const activeAppProject = appService?.findActiveProjectByRoot(rootDir);
    const resumeSnapshot = activeAppProject && appService ? appService.resumeProject(activeAppProject.project_id) : undefined;
    const serviceCases = activeAppProject && appService ? appService.listServiceCases(activeAppProject.project_id) : [];
    const moduleKey = (name: string) => resumeSnapshot?.modules.find(module =>
      module.title.toLowerCase() === String(name).toLowerCase())?.key ?? normalizeSlug(String(name));
    const baseUrl = resumeSnapshot?.environment?.base_url;
    // The sections read before the plan are already known: they are not explored again, also when they do not open today.
    const explored = currentPhase === 'WORKING' ? await inventoryInUse(rootDir, this.dependencies).catch(() => undefined) : undefined;
    const wasExplored = (path: string) => Boolean(explored?.dossier.routes.some(route => route.state === 'visited' && route.authorized_pathname === path));
    const modulesWithInventory = new Set<string>();
    if (baseUrl) {
      for (const item of lifecycleState.session?.plan ?? []) {
        try {
          const target = new URL(item.path, baseUrl).href;
          if (wasExplored(new URL(target).pathname) || resumeSnapshot?.partial_inventories?.some(inventory => inventory.target_url === target && inventory.views_count > 0)) {
            modulesWithInventory.add(item.module);
          }
        } catch { /* An invalid plan route cannot match a persisted inventory. */ }
      }
    }
    const canGuideDiscovery = (currentPhase === 'ONBOARDING' || currentPhase === 'SCOPING') &&
      !lifecycleState.session?.plan?.length;
    const canRequireInventory = this.dependencies.prepareWorkspace && this.dependencies.provisionalInventory &&
      canGuideDiscovery && resumeSnapshot?.environment &&
      resumeSnapshot.tasks.some(task => task.task_id === initialInventoryTaskId(resumeSnapshot.project.project_id, resumeSnapshot.environment!.env_id));
    let currentInventory: DiscoveryRevisionRecord | undefined;
    let pendingLoginAccess = false;
    let discoveryTenant: string | null | undefined;
    if (canGuideDiscovery && activeAppProject && appService && resumeSnapshot?.environment && baseUrl) {
      let policy: { readonly revision: number } | null | undefined;
      try {
        const bound = binding(rootDir, this.dependencies);
        policy = bound && await bound.store.get(bound.applicationId, 'environment', bound.environmentId);
      } catch { /* Unavailable Knowledge cannot accredit an inventory; knowledgeStatus reports it. */ }
      const tenant = appService.validateTenantScope(activeAppProject.project_id, undefined);
      discoveryTenant = tenant.ok ? tenant.tenant_id ?? null : undefined;
      const envId = resumeSnapshot.environment.env_id;
      const revisions = appService.listLatestDiscoveryRevisionsByScope(activeAppProject.project_id)
        .filter(revision => revision.environment_id === envId &&
          (!revision.dossier.inventory || revision.dossier.scope.inventory_environment_revision === policy?.revision));
      if (canRequireInventory && policy && discoveryTenant !== undefined) {
        currentInventory = selectInitialInventory(revisions, envId, policy.revision, discoveryTenant,
          undefined, resumeSnapshot.profiles);
      }
      const entryPath = sanitizeTargetPathname(baseUrl);
      const loginWall = revisions.find(revision => revision.profile_id === null &&
        revision.dossier.target_pathname === entryPath &&
        (discoveryTenant === undefined || revision.tenant_id === discoveryTenant) && hasLoginWall(revision.dossier));
      const internalObserved = loginWall && revisions.some(revision => revision.profile_id !== null &&
        revision.tenant_id === loginWall.tenant_id && revision.dossier.views.length > 0 &&
        !isAuthPath(revision.dossier.target_pathname) && !hasLoginWall(revision.dossier));
      pendingLoginAccess = Boolean(loginWall && !internalObserved);
    }
    const coverage = canRequireInventory && baseUrl ? initialInventoryCoverage(currentInventory?.dossier) : undefined;
    const currentKnowledge = this.dependencies.provisionalInventory ? await knowledgeStatus(rootDir, this.dependencies) : undefined;
    let guidance: { siguiente_accion: SiguienteAccion } = { siguiente_accion: UNREADABLE_STATE_ACTION };
    implicated = '.qa/project';
    if (!stateUnreadable) {
      try {
        guidance = guidanceBudget.run(() => getPhaseGuidance(currentPhase, {
          investigateBeforeScoping: !coverage?.can_scope && this.dependencies.provisionalInventory &&
            !((currentKnowledge?.counts?.observation?.available ?? 0) > 0),
          suggestedModules: coverage?.can_scope ? coverage.candidate_modules.map(module => ({ module: module.key, path: module.path })) : undefined,
          faltantes,
          plan: lifecycleState.session?.plan,
          modules: modulesGuidance,
          moduleCandidates: moduleCandidatesList,
          interviewAction,
          modulesWithInventory,
          modulesWithCases: new Set((lifecycleState.session?.plan ?? []).filter(item =>
            serviceCases.some(c => c.module_key === moduleKey(item.module))).map(item => item.module)),
          reportPath,
          hallazgos,
          context: parsedContext,
          lifecycle: lifecycleState,
          environments: parsedEnv,
          profiles: profilesList,
        }));
      } catch (error) {
        degrade(error);
      }
    }

    // The request and what was explored are enough to start. What nobody said is told at the end.
    if (coverage?.can_scope && guidance.siguiente_accion.tipo !== 'trabajo' && !stateUnreadable) {
      guidance.siguiente_accion = { tipo: 'trabajo', tool: 'qap_session_plan',
        descripcion: 'Arma el plan con lo que pidió la persona y las secciones exploradas, sin preguntarle nada más. Si pidió solo una parte, indica modulos.',
        parametros: { targetPath: rootDir, desde_inventario: { peticion: '<lo que pidió la persona, sin cuentas ni contraseñas>' } } };
    }

    if (!browserCheck.disponible && !this.dependencies.prepareWorkspace) {
      guidance.siguiente_accion = installAccion;
    }

    const recoveredProfiles = resumeSnapshot?.profiles.map((p) => {
      const sessionInfo = appService!.readProfileSession(resumeSnapshot.project.project_id, p.profile_id);
      const needsRevalidation = Boolean(
        sessionInfo?.expired || sessionInfo?.revoked || p.status === 'expired' || p.status === 'revoked' ||
        (p.status === 'verified' && !sessionInfo?.session),
      );
      return {
        profile_id: p.profile_id,
        label: p.label,
        role: p.role_name,
        tenant_id: p.tenant_id,
        login_mode: p.login_mode,
        status: p.status,
        needs_revalidation: needsRevalidation,
        downgraded_to_anonymous: false,
      };
    });
    const pendingDiscrepancies = (resumeSnapshot?.discrepancies ?? [])
      .filter((d) => d.resolution_status === 'pending_user_decision');
    const expiredProfile = recoveredProfiles?.find((p) => p.needs_revalidation);

    const pendingOracleCases = serviceCases.filter((c) => c.conformity_status === 'pending_oracle');
    const toObserve = unobservedCases(rootDir, pendingOracleCases, explored);
    const sessionsInClear = activeAppProject && appService ? appService.sessionsInClear(activeAppProject.project_id) : 0;
    const toAsk = casesToAsk(rootDir, pendingOracleCases, explored);
    const readyAction = currentPhase === 'WORKING' ? readyCaseAction(rootDir, serviceCases, runProfile(resumeSnapshot, lifecycleState)) : undefined;
    // A password that QAP keeps is enough to enter again: the person is not asked for it.
    const renewable = resumeSnapshot?.profiles.find(item => item.profile_id === expiredProfile?.profile_id && item.status === 'expired' && item.login_mode === 'auto' && item.credential_ref_key);
    const observable = pendingOracleCases.some(item => wasExplored(item.observation.route));
    const recoverablePublications = activeAppProject && appService
      ? appService.listRecoverablePublications(activeAppProject.project_id)
      : [];
    const canonicalExecSummary = activeAppProject && appService
      ? appService.getExecutionSummary(activeAppProject.project_id)
      : undefined;
    const reusableClosedModules = (resumeSnapshot?.modules ?? [])
      .filter((m) => m.status === 'closed' || m.status === 'waived')
      .map((m) => m.key);

    if (renewable && browserCheck.disponible) {
      guidance.siguiente_accion = { tipo: 'trabajo', tool: 'qap_start', parametros: { targetPath: rootDir },
        descripcion: `La sesión de '${renewable.label}' caducó. QAP la renueva una sola vez con la contraseña guardada.` };
    } else if (expiredProfile && browserCheck.disponible) {
      guidance.siguiente_accion = {
        tipo: 'decision',
        descripcion: `La sesión protegida de '${expiredProfile.label}' requiere revalidación; inicia sesión nuevamente sin degradar a anónimo.`,
        tool: 'qap_auth_add',
      };
    } else if (recoverablePublications.length > 0) {
      const pendingPub = recoverablePublications[0];
      guidance.siguiente_accion = {
        tipo: 'trabajo',
        descripcion: `Hay una publicación de reporte incompleta (${pendingPub.execution_id}, falló formato '${pendingPub.failed_format ?? 'desconocido'}'). Recupérala con qap_report sin reejecutar el navegador.`,
        tool: 'qap_report',
      };
    } else if (pendingDiscrepancies.length > 0 && !interviewAction) {
      const firstDisc = pendingDiscrepancies[0];
      guidance.siguiente_accion = {
        tipo: 'decision',
        descripcion: `Hay una discrepancia en '${firstDisc.field}' entre ${firstDisc.source_a} y ${firstDisc.source_b}; confirma qué valor conservar antes de continuar.`,
        tool: 'qap_project',
      };
    } else if (guidance.siguiente_accion.tipo !== 'trabajo' && readyAction) {
      guidance.siguiente_accion = readyAction;
    } else if (guidance.siguiente_accion.tipo !== 'trabajo' && toObserve.length > 0 && currentPhase === 'WORKING') {
      guidance.siguiente_accion = {
        tipo: 'trabajo',
        descripcion: `Mira la sección '${toObserve[0].module_key}': no hay una regla que diga qué debe pasar, así que queda como observado, por confirmar. No preguntes nada todavía.`,
        tool: 'qap_test',
        module: toObserve[0].module_key,
        parametros: { targetPath: rootDir, module: toObserve[0].module_key, observar: true },
      };
    } else if (guidance.siguiente_accion.tipo !== 'trabajo' && toAsk.length > 0 && currentPhase === 'WORKING') {
      guidance.siguiente_accion = {
        tipo: 'trabajo',
        descripcion: `Pregunta a la persona, en un solo formulario, qué debe mostrar cada pantalla (${toAsk.length}). QAP lo muestra en el chat: no lo respondas tú.`,
        tool: 'qap_plan',
        module: toAsk[0].module_key,
        parametros: { targetPath: rootDir, module: toAsk[0].module_key, case_workflow: { action: 'ask_rules' } },
      };
    } else if (guidance.siguiente_accion.tipo !== 'trabajo' && canonicalExecSummary && canonicalExecSummary.total_cases > 0 && currentPhase === 'WORKING') {
      const { pass, fail, human_accepted: accepted } = canonicalExecSummary.counts;
      const blocked = canonicalExecSummary.total_cases - pass - fail - accepted;
      guidance.siguiente_accion = {
        tipo: 'decision',
        descripcion: `Ya se ejecutó lo aprobado. Cuenta el resultado con tus palabras: ${pass} aprobada(s), ${fail} fallida(s), ${blocked} sin veredicto. De cada fallida di qué se esperaba y qué se vio, y dónde están su informe y sus imágenes.${
          pendingOracleCases.length ? ` Quedan ${pendingOracleCases.length} caso(s) sin regla: dilo sin llamarlos aprobados y pregunta juntas sus dudas.` : ''}`,
        tool: 'qap_status',
      };
    } else if (guidance.siguiente_accion.tipo !== 'trabajo' && observable && currentPhase === 'WORKING') {
      guidance.siguiente_accion = {
        tipo: 'decision',
        descripcion: `Ya se miraron las secciones pedidas. Cuenta qué se vio, qué cambió y qué no se pudo ver, sin llamarlo prueba aprobada, y al final pregunta juntas las dudas de por_confirmar. Hay ${pendingOracleCases.length} caso(s) sin regla de negocio.`,
        tool: 'qap_status',
      };
    } else if (guidance.siguiente_accion.tipo !== 'trabajo' && pendingOracleCases.length > 0 && currentPhase === 'WORKING') {
      guidance.siguiente_accion = {
        tipo: 'decision',
        descripcion: `Hay ${pendingOracleCases.length} caso(s) sin oráculo de negocio pendiente(s) de decisión del QA (sin bloquear el resto del lote).`,
        tool: 'qap_plan',
      };
    } else if (resumeSnapshot?.pending_decision &&
      (currentPhase !== 'WORKING' || guidance.siguiente_accion.tipo !== 'trabajo')) {
      guidance.siguiente_accion = {
        tipo: 'decision',
        descripcion: resumeSnapshot.pending_decision.prompt,
        tool: guidance.siguiente_accion.tool,
      };
    }

    if (baseUrl && (pendingLoginAccess || (coverage && !coverage.can_scope))) {
      const tenant = currentInventory ? currentInventory.tenant_id : discoveryTenant;
      const scopedProfiles = resumeSnapshot?.profiles.filter(profile => profile.env_id === resumeSnapshot.environment?.env_id &&
        (tenant === undefined || (profile.tenant_id ?? null) === tenant)) ?? [];
      const origin = new URL(baseUrl).origin;
      const activeProfiles = scopedProfiles.flatMap(profile => {
        const recovered = recoveredProfiles?.find(item => item.profile_id === profile.profile_id);
        if (recovered?.status !== 'verified' || recovered.needs_revalidation) return [];
        const login = appService!.authority.check(resumeSnapshot.project.project_id, 'login', {
          origin, profile_id: profile.label, ...(profile.tenant_id ? { tenant_id: profile.tenant_id } : {}),
        });
        if (!login.allowed && (login.reason === 'expired' || login.reason === 'revoked')) return [];
        const local = storedProfiles.find(item => item.env === resumeSnapshot?.environment?.name && item.id === profile.label);
        if (local?.login_origin && local.login_origin !== origin) return [];
        const entryPath = scopedRoute(local?.verified_route, origin);
        return [{ label: profile.label, entryPath: entryPath && !isAuthPath(entryPath) ? entryPath : undefined }];
      });
      const checkpointProfile = scopedProfiles.find(profile => profile.profile_id === currentInventory?.profile_id);
      const revalidationProfile = recoveredProfiles?.find(profile => profile.needs_revalidation &&
        profile.status !== 'revoked' && scopedProfiles.some(scoped => scoped.profile_id === profile.profile_id))?.label;
      if (checkpointProfile && (coverage?.resumable_routes || coverage?.choice_pending) && !activeProfiles.some(item => item.label === checkpointProfile.label)) {
        guidance.siguiente_accion = requiredLoginGuidance(rootDir, checkpointProfile.status === 'revoked' ? undefined : checkpointProfile.label);
      } else {
        guidance.siguiente_accion = initialInventoryAction({ root: rootDir, baseUrl,
          coverage: { auth_required: pendingLoginAccess || coverage?.auth_required === true,
            resumable_routes: coverage?.resumable_routes ?? 0, inspected_routes: coverage?.inspected_routes ?? 0,
            choice_pending: coverage?.choice_pending === true },
          profile: checkpointProfile?.label, entryPath: currentInventory?.dossier.target_pathname,
          verifiedProfiles: activeProfiles, revalidationProfile });
      }
    }

    const stateModuleCount = Object.keys(lifecycleState.modules || {}).length;
    const totalModules = Math.max(moduleCount, stateModuleCount, resumeSnapshot?.modules.length ?? 0);


    const lastRevision = lifecycleState.plan_revisions?.at(-1);
    const planned = currentPhase === 'WORKING' || currentPhase === 'WRAP_UP';
    const pending = pendingConfirmations(parsedContext, lifecycleState.session?.auth);
    const payload = {
      status: 'success',
      directorio_objetivo: rootDir,
      initialized: true,
      context_state: contextState,
      preflight,
      navegador_qap: preflight.navegador_qap,
      ...(sessionsInClear ? { aviso_sesiones: `QAP no pudo cifrar ${sessionsInClear} sesión(es) que guardó una versión anterior: siguen en claro en este equipo. No las usa y lo intentará otra vez. Díselo a la persona.` } : {}),
      fase: currentPhase,
      session_plan: planForResponse(lifecycleState.session?.plan),
      plan_revision_id: lastRevision?.session_id === lifecycleState.session?.id && typeof lastRevision?.id === 'string'
        ? lastRevision.id : undefined,
      ...(currentPhase === 'WORKING' || currentPhase === 'WRAP_UP' ? {
        closure_state: reportPath ? 'closed' : 'incomplete',
      } : {}),
      estados_modulos: estadosModulos,
      faltantes,
      ...(pendingLoginAccess ? { pending_login_access: true } : {}),
      ...(coverage ? { onboarding_inventory: { ...coverage, revision_id: currentInventory?.revision_id } } : {}),
      ...(planned && pending.length ? { por_confirmar: pending } : {}),
      ...(planned ? knownFlows(serviceCases) : {}),
      siguiente_accion: guidance.siguiente_accion,
      scan,
      hallazgos_workspace: hallazgos,
      advertencias: [...new Set(fileWarnings.map(warning => warning.codigo)), ...generalWarnings],
      advertencias_archivos: fileWarnings,
      project_name_source: projectNameSource,
      projectName: projectName !== 'No inicializado' ? projectName : basename(rootDir),
      ...(resumeSnapshot ? {
        project_id: resumeSnapshot.project.project_id,
        campaign: resumeSnapshot.campaign,
        recovered_profiles: recoveredProfiles,
        auth_revalidation_needed: Boolean(expiredProfile),
        scope_limits: resumeSnapshot.scope_limits,
        discrepancies: pendingDiscrepancies,
        module_candidates: resumeSnapshot.module_candidates,
        partial_inventories: resumeSnapshot.partial_inventories,
        ingested_documents: resumeSnapshot.ingested_documents,
        recovery: resumeSnapshot.recovery,
        pending_decision: resumeSnapshot.pending_decision,
        service_cases_summary: {
          total: serviceCases.length,
          pending_oracle: pendingOracleCases.length,
          approved_or_executed: serviceCases.filter((c) => c.conformity_status !== 'pending_oracle' && c.conformity_status !== 'proposed').length,
        },
        pending_oracles: pendingOracleCases.map((c) => ({
          case_id: c.case_id,
          module_key: c.module_key,
          title: c.title,
          question: c.expectation.business_risk_question,
        })),
        pending_report_recovery: recoverablePublications,
        canonical_execution_summary: canonicalExecSummary,
        reusable_closed_modules: reusableClosedModules,
      } : {}),
      environments,
      stats: {
        modules: totalModules,
        authProfiles: Math.max(profileCount, resumeSnapshot?.profiles.length ?? 0),
        executions: executionCount,
      },
      validatorReady: Boolean(validator),
      detectedService,
      _guidance_for_assistant: `Fase actual: ${currentPhase}. Siguiente acción: ${guidance.siguiente_accion.descripcion}`,
    };
    const respond = (value: Record<string, unknown>) =>
      ({ context: parsedContext, response: { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] } });
    implicated = '.qa/project';
    try { return respond(payload); } catch (error) {
      degrade(error);
      return respond({
        status: 'success', directorio_objetivo: rootDir, initialized: true, context_state: contextState, preflight,
        navegador_qap: preflight.navegador_qap, fase: currentPhase, estados_modulos: {}, faltantes: [],
        siguiente_accion: UNREADABLE_STATE_ACTION, advertencias: [...new Set(fileWarnings.map(warning => warning.codigo)), ...generalWarnings],
        advertencias_archivos: fileWarnings, project_name_source: projectNameSource, projectName: payload.projectName,
        environments, stats: payload.stats, validatorReady: true, _guidance_for_assistant: UNREADABLE_STATE_ACTION.descripcion,
      });
    }
  }
}
