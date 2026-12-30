import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { ProcessingBudget, ProcessingLimitError } from '@qap/engine';
import {
  CaseGenerator,
  DependencyGraphResolver,
  FileSystemStorage,
  UpdateGuard,
  generateBvaCases,
  generateRbacNegativeCases,
} from '@qap/knowledge';
import type { AuthProfile, ModuleContext, RuleEntry, TCCase } from '@qap/shared';
import { SchemaValidator, normalizeSlug, normalizeTcCase, redactSensitiveTexts } from '@qap/shared';
import YAML from 'yaml';

import { CliError } from '../errors.js';
import { ERROR_CODES, MAX_YAML_BYTES, OutOfTimeError, ParseBudget, assertEntryLimit, callProjectTool, codedError, printable, readProjectFile, withCodedErrors, type ProjectFile } from '../lib/project-tool.js';

/** TCCase es una interface: los genéricos de normalizeTcCase y resolveOrder exigen firma de índice. */
type PlanNode = TCCase & { [key: string]: unknown };

function normalize(testCase: TCCase): TCCase {
  type Raw = Parameters<typeof normalizeTcCase>[0];
  return normalizeTcCase(testCase as unknown as Raw) as unknown as TCCase;
}

export interface PlanCommandOptions {
  /** Muestra los casos planificados sin escribir ningún archivo. */
  preview?: boolean;
}

/** Nombre de archivo de un caso: <slug>-<hash6>. El hash sale del id, así que es determinista. */
function caseFileName(testCase: TCCase): string {
  const slug = normalizeSlug(testCase.name) || 'caso';
  const hash6 = createHash('sha256').update(testCase.id).digest('hex').slice(0, 6);
  return `${slug}-${hash6}`;
}

/**
 * Un archivo ausente o mal formado aporta menos casos, no un error. Uno que supera los límites detiene el plan: `qap_plan`
 * abre después los del módulo sin comprobarlos.
 */
const load = <T>(path: string, format: 'YAML' | 'JSON'): T | null => usable<T>(path, readForPlan(path, format));

/** Los alias que admite `qap_plan`, el valor por defecto de la librería: si aquí fueran menos, se rechazarían casos que él acepta. */
const MAX_ALIASES = 100;
const readForPlan = (path: string, format: 'YAML' | 'JSON'): ProjectFile | undefined => readProjectFile(path, format, MAX_ALIASES);

function usable<T>(path: string, file: ProjectFile | undefined): T | null {
  if (file?.tooLarge) throw codedError('project_file_too_large', printable(`${path} ${file.problem}.`));
  return (file?.value ?? null) as T | null;
}

/** El de la vista por defecto si existe, como los lectores de `FileSystemStorage`. */
function loadFromModule<T>(moduleName: string, name: string, format: 'YAML' | 'JSON'): T | null {
  const view = `.qa/modules/${moduleName}/views/default/${name}`;
  return load<T>(existsSync(view) ? view : `.qa/modules/${moduleName}/${name}`, format);
}

/** Lee los roles del proyecto (.qa/project/context.yaml). Sin contexto de proyecto, no hay roles. */
function loadProjectRoles(): unknown[] {
  const project = load<{ roles?: Array<{ name?: unknown } | null> }>('.qa/project/context.yaml', 'YAML');
  return Array.isArray(project?.roles) ? project.roles.map((role) => role?.name) : [];
}

/** Perfiles de autenticación (.qa/project/auth/profiles.json). Sin archivo, no hay perfiles. */
function loadProfiles(): AuthProfile[] {
  return load<{ profiles?: AuthProfile[] }>('.qa/project/auth/profiles.json', 'JSON')?.profiles ?? [];
}

/** Si no se puede listar la carpeta, hay que buscar cada archivo. */
function hasYamlFiles(directory: string): boolean {
  try { return readdirSync(directory).some((name) => /\.ya?ml$/i.test(name)); } catch { return true; }
}

/** Dónde están los casos que ya tiene el módulo. */
class ExistingCases {
  private readonly tests: string;
  private readonly classic: boolean;

  constructor(moduleName: string) {
    this.tests = `.qa/modules/${moduleName}/tests`;
    this.classic = hasYamlFiles(this.tests);
  }

  /** Ruta de un caso, con el mismo orden de búsqueda que `getTestCase`. */
  path(id: string): string {
    const candidates = this.classic ? [`${this.tests}/${id}.yaml`, ...(id.startsWith('TC-') ? [] : [`${this.tests}/TC-${id}.yaml`])] : [];
    return candidates.find((path) => existsSync(path)) ?? `${this.tests}/cases/${id}.yaml`;
  }
}

/** El mismo límite que `qap_plan`, comprobado antes de escribir. */
const MAX_CASES = 5_000;
const MAX_MODULE_BYTES = 32 * 1024 * 1024;

/**
 * Límites de lo que se pide a los generadores. Los suyos son un `ProcessingBudget`, que comprueban ellos mismos; `ParseBudget`
 * queda como segunda barrera, porque también detiene un bucle que no los compruebe.
 */
const MAX_ROLE_RULE_PAIRS = 100_000;
/** Memoria para los textos que piden las reglas, antes de saber cuánto ocuparán los casos. */
const MAX_LENGTH_TOTAL = 128 * 1024 * 1024;
const GENERATION_BUDGET_MS = 10_000;
/** Desde que empieza el comando hasta que están escritos los casos. Después, `qap_plan` tiene otro plazo igual. */
const COMMAND_BUDGET_MS = 30_000;
const MB = 1024 * 1024;
/** Lo que deja un nombre de 255 caracteres para `.yaml` y el sufijo del archivo temporal con que se escribe. */
const MAX_FILE_NAME = 233;
const MAX_CASE_NAME = 1_000;

const limitExceeded = (message: string) => codedError('test_case_limit_exceeded', printable(message));
/** Un `id` de regla puede ocupar todo el archivo. */
const shortName = (value: unknown): string => String(value).slice(0, 80);

/** Copia el principio: `slice` a secas retendría el texto entero. */
const cut = (text: string, max: number): string => Buffer.from(text.slice(0, max)).toString();
/**
 * La librería YAML forma un texto entre comillas dobles carácter a carácter, y V8 guarda cada paso: 8 MB por 256 KB. Una
 * expresión regular obliga a unirlos, sin copiar lo que repite un alias.
 */
const compact = (text: string): string => { /^$/.test(text); return text; };

/** Lo que usan el orden y la vista previa de un caso protegido, tras `assertCaseFields`. */
function keep({ id, name, depends_on: dependencies, case_category: category }: PlanNode): PlanNode {
  dependencies?.forEach(compact);
  return {
    id: compact(id),
    name: typeof name === 'string' ? cut(name, MAX_CASE_NAME) : '',
    depends_on: dependencies,
    case_category: typeof category === 'string' ? cut(category, 80) : category && 'no válida',
  } as PlanNode;
}

/** Las mismas comprobaciones de tipo que `qap_plan`. */
function assertCaseFields(path: string, testCase: Record<string, unknown>): void {
  const { id, tags, depends_on: dependencies } = testCase;
  if (typeof id !== 'string' || !(dependencies === undefined || dependencies === null || Array.isArray(dependencies))) {
    throw codedError('corrupt_test_case', printable(`${path} tiene un 'id' que no es texto o un 'depends_on' que no es una lista.`));
  }
  if (Array.isArray(dependencies) && !dependencies.every((dependency) => typeof dependency === 'string')) {
    throw codedError('corrupt_test_case', printable(`${path} tiene en 'depends_on' un elemento que no es texto.`));
  }
  if (Array.isArray(tags) && !tags.every((tag) => ['string', 'number', 'boolean'].includes(typeof tag))) {
    throw codedError('corrupt_test_case', printable(`${path} tiene en 'tags' un elemento que no es un texto, un número o un booleano.`));
  }
}

function assertCaseCount(moduleName: string, count: number): void {
  if (count <= MAX_CASES) return;
  throw limitExceeded(`el módulo '${moduleName}' tiene ${count} casos de prueba y se admiten ${MAX_CASES}. Repártelos en varios módulos.`);
}

const sizeOf = (path: string): number => statSync(path, { throwIfNoEntry: false })?.size ?? 0;

function assertModuleBytes(moduleName: string, total: number): void {
  if (total <= MAX_MODULE_BYTES) return;
  throw limitExceeded(`los casos de '${moduleName}' sumarían más de ${MAX_MODULE_BYTES / MB} MB. Repártelos en varios módulos.`);
}

/** Lo que hace falta saber de un caso que ya existe con el nombre de uno generado. */
interface ExistingMatch {
  /** Si está protegido, lo que usan el orden y la vista previa, sin sus pasos. */
  readonly kept?: PlanNode;
  readonly same: boolean;
}

/**
 * Lee cada caso existente una vez, antes de escribir nada, y lo compara con el generado de su mismo nombre. No guarda el
 * contenido: analizado ocupa en memoria decenas de veces lo que el archivo. Antes de leer un caso que no se va a reemplazar
 * suma su tamaño, así que se detiene en cuanto el módulo no puede caber. El resto de las comprobaciones (sintaxis, repetidos,
 * dependencias) las hace `qap_plan`. Con `preview` solo lee los que tienen el nombre de uno generado.
 */
function compareCases(moduleName: string, ids: readonly string[], generated: ReadonlyMap<string, TCCase>, stored: ExistingCases, command: ProcessingBudget, preview = false): Map<string, ExistingMatch> {
  const matches = new Map<string, ExistingMatch>();
  let bytes = 0;
  for (const id of ids) {
    const generatedCase = generated.get(id);
    if (preview && !generatedCase) continue;
    command.checkTime('lectura de los casos');
    const path = stored.path(id);
    if (!generatedCase) assertModuleBytes(moduleName, bytes += sizeOf(path));
    const file = readForPlan(path, 'YAML');
    if (!preview) {
      const testCase = usable<Record<string, unknown>>(path, file);
      if (Array.isArray(testCase?.steps) && testCase.steps.length) assertCaseFields(path, testCase);
    }
    if (!generatedCase) continue;
    // Sobrescribir un caso ilegible podría perder una edición manual.
    if (file?.problem) throw codedError(file.tooLarge ? 'project_file_too_large' : 'corrupt_test_case', printable(`${path} ${file.problem}.`));
    const existing = normalize((file?.value ?? {}) as TCCase) as PlanNode;
    const isProtected = UpdateGuard.isProtectedObject(existing);
    if (isProtected) assertCaseFields(path, existing);
    const same = !isProtected && isDeepStrictEqual(file?.value, generatedCase);
    if (isProtected || same) assertModuleBytes(moduleName, bytes += sizeOf(path));
    matches.set(id, { same, ...(isProtected ? { kept: keep(existing) } : {}) });
  }
  return matches;
}

/**
 * Genera los casos del módulo y delega el plan en `qap_plan` de `@qap/mcp`, que lee los casos
 * de disco, los ordena y escribe `tests/plan.json` con la huella que exige `qap_test`.
 * La generación BVA/RBAC no tiene equivalente en el MCP (ver docs/mcp-unification.md).
 */
export function handlePlan(moduleName: string, options: PlanCommandOptions = {}): Promise<void> {
  return withCodedErrors(() => plan(moduleName, options).catch((error: unknown) => {
    throw error instanceof ProcessingLimitError ? processingError(moduleName, error) : error;
  }));
}

/** Los mensajes de `ProcessingLimitError` no citan el proyecto, así que se pueden mostrar. */
function processingError(moduleName: string, error: ProcessingLimitError): CliError {
  if (error.code === 'TIME_EXCEEDED' && error.max === COMMAND_BUDGET_MS) {
    return limitExceeded(`leer y preparar los casos de '${moduleName}' tarda más de ${COMMAND_BUDGET_MS / 1000} s. No se ha escrito ninguno. Repite el comando o repártelos en varios módulos.`);
  }
  if (error.code === 'TIME_EXCEEDED') {
    return limitExceeded(`generar los casos de '${moduleName}' con sus reglas y roles tarda más de ${(error.max ?? 0) / 1000} s. Repártelos en varios módulos.`);
  }
  if (error.limit === 'characters' && error.max === MAX_LENGTH_TOTAL) {
    return limitExceeded(`los textos que piden las reglas de '${moduleName}' suman más de ${MAX_LENGTH_TOTAL / MB} millones de caracteres. Repártelas en varios módulos.`);
  }
  if (error.code === 'MEMORY_EXCEEDED') {
    return limitExceeded(`los casos de '${moduleName}' no caben en la memoria del proceso. ${error.message} No se ha escrito ninguno. Reparte sus reglas y roles en varios módulos.`);
  }
  return limitExceeded(`'${moduleName}' no se puede planificar. ${error.message} Reparte sus reglas y roles en varios módulos.`);
}

/** Los generadores suponen la forma de las reglas, los selectores, el contexto y los perfiles. */
function generate<T>(moduleName: string, budget: ParseBudget, run: () => T): T {
  try { return budget.run(run); } catch (error) {
    if (error instanceof CliError) throw error;
    if (error instanceof ProcessingLimitError) throw processingError(moduleName, error);
    if (error instanceof OutOfTimeError) {
      throw limitExceeded(`generar los casos de '${moduleName}' con sus reglas y roles tarda más de ${GENERATION_BUDGET_MS / 1000} s. Repártelos en varios módulos.`);
    }
    if (error instanceof RangeError) {
      throw limitExceeded(`las reglas de '${moduleName}' piden casos demasiado grandes.`);
    }
    throw codedError('project_file_invalid', printable(`no se pueden generar los casos de '${moduleName}': rules.yaml, selectors.json o context.yaml ` +
      'del módulo, o context.yaml o profiles.json del proyecto, tienen un campo de un tipo no válido.'), error);
  }
}

/**
 * Una cifra completa, con decimales y exponente. No casa con el principio de una mal escrita, como «3e5.0» o «300000.0.0»: el
 * generador la rechaza entera, y cambiar solo el principio la volvería válida. El `(?=(…))\1` impide retroceder a un trozo.
 */
const NUMBER = /(?<![\d.]|\de[+-]?)(?=(\d+(?:\.\d+)?(?:e[+-]?\d+)?))\1(?!\.\d|e[+-]?\d)/gi;

/**
 * El generador escribe un texto de cada longitud límite, así que una cifra en una regla decide cuánta memoria ocupa. Antes de
 * dársela se le pregunta, regla por regla, con las cifras mayores que el tope cambiadas por el tope más su puesto entre ellas,
 * contando desde 1. Las demás no cambian y no pasan del tope, así que las cifras distintas siguen siéndolo y en el mismo orden,
 * y las enteras siguen siendo enteras. No hace falta saber qué redacciones entiende el generador ni cuáles hablan de longitudes.
 *
 * La garantía va en un solo sentido: no se omite en silencio un caso que el generador daría, porque después recibe las reglas
 * originales y `serializeCases` mide cada caso. En el otro es una aproximación: puede rechazar una regla con una cifra mayor que
 * el tope que el generador iba a omitir. Se sabe que ocurre cuando otra regla del mismo campo la contradice, porque aquí se
 * pregunta por cada regla sola.
 */
function assertRuleLengths(moduleName: string, rules: RuleEntry[], generator: (rules: RuleEntry[]) => TCCase[]): void {
  let total = 0;
  for (const rule of rules) {
    const { id, evidence, description, condition } = rule;
    const texts = Object.entries({ id, evidence, description, condition })
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string');
    const values = [...new Set(texts.flatMap(([, text]) => text.match(NUMBER) ?? []).map(Number))].filter(Number.isFinite);
    const largest = values.reduce((max, value) => Math.max(max, value), 0);
    if (largest < 1_000) continue;
    const reduced = new Map(values.filter((value) => value > MAX_YAML_BYTES).sort((a, b) => a - b)
      .map((value, index) => [value, String(MAX_YAML_BYTES + 1 + index + (Number.isInteger(value) ? 0 : 0.5))]));
    const bounded = { ...rule, ...Object.fromEntries(texts.map(([field, text]) =>
      [field, text.replace(NUMBER, (digits) => reduced.get(Number(digits)) ?? digits)])) };
    const lengths = generator([bounded]).flatMap(({ steps }) => steps.map(({ value }) => typeof value === 'string' ? value.length : 0));
    // De los valores límite, el generador puede dar solo los de un lado: el tope, uno menos o uno más.
    if (largest > MAX_YAML_BYTES && lengths.some((length) => length >= MAX_YAML_BYTES - 1)) {
      throw limitExceeded(`la regla '${shortName(id)}' de '${moduleName}' daría un caso de prueba que no cabe en ${MAX_YAML_BYTES / 1024} KB. Corrige la longitud que pide o quita la confirmación de la regla.`);
    }
    total += lengths.reduce((sum, length) => sum + length, 0);
    if (total > MAX_LENGTH_TOTAL) {
      throw limitExceeded(`los textos que piden las reglas de '${moduleName}' suman más de ${MAX_LENGTH_TOTAL / MB} millones de caracteres. Repártelas en varios módulos.`);
    }
  }
}

const caseOrigin = (testCase: TCCase): string => testCase.source_rule_id === undefined
  ? `el caso '${shortName(testCase.name)}'` : `un caso de la regla '${shortName(testCase.source_rule_id)}'`;

/** Los casos que habrá en el módulo tras escribir, con la misma lista que recorrerá `qap_plan`. */
function assertCaseNames(moduleName: string, generated: readonly TCCase[], existing: readonly string[]): string[] {
  const names = new Set(generated.map((testCase) => {
    const name = testCase.name.length > MAX_CASE_NAME ? undefined : caseFileName(testCase);
    if (name === undefined || name.length > MAX_FILE_NAME) {
      throw limitExceeded(`${caseOrigin(testCase)} de '${moduleName}' tendría un nombre de archivo demasiado largo. Acorta el identificador de la regla.`);
    }
    return name;
  }));
  for (const id of existing) names.delete(id);
  const all = [...existing, ...names];
  if (all.length > MAX_CASES) {
    throw limitExceeded(`'${moduleName}' tendría ${all.length} casos de prueba con los que generan sus reglas y roles, y se admiten ${MAX_CASES}. Repártelos en varios módulos.`);
  }
  return all;
}

const hasMoreCharactersThan = (limit: number, content: unknown): boolean => {
  let characters = 0;
  const pending = [content];
  while (pending.length && characters <= limit) {
    const value = pending.pop();
    if (typeof value === 'string') characters += value.length;
    else if (typeof value === 'object' && value !== null) pending.push(...(Object.values(value) as unknown[]));
  }
  return characters > limit;
};

/**
 * El contenido exacto de cada archivo que se va a escribir. Se mide ese mismo texto, y el total suma los archivos que medirá
 * `qap_plan`, para que no pueda rechazar por tamaño lo que se escriba aquí.
 */
function serializeCases(moduleName: string, cases: readonly TCCase[], allIds: readonly string[], stored: ExistingCases, processing: ProcessingBudget): Map<string, string> {
  const files = new Map<string, string>();
  for (const testCase of cases) {
    processing.checkTime('formato de los casos');
    const content = hasMoreCharactersThan(MAX_YAML_BYTES, testCase) ? undefined : YAML.stringify(testCase);
    if (content === undefined || Buffer.byteLength(content) > MAX_YAML_BYTES) {
      throw limitExceeded(`${caseOrigin(testCase)} de '${moduleName}' ocuparía más de ${MAX_YAML_BYTES / 1024} KB, el máximo de un archivo YAML.`);
    }
    files.set(`.qa/modules/${moduleName}/tests/cases/${caseFileName(testCase)}.yaml`, content);
  }
  let total = 0;
  for (const id of allIds) {
    processing.checkTime('tamaño de los casos');
    const path = stored.path(id);
    const content = files.get(path);
    total += content === undefined ? sizeOf(path) : Buffer.byteLength(content);
  }
  assertModuleBytes(moduleName, total);
  return files;
}

async function plan(moduleName: string, options: PlanCommandOptions): Promise<void> {
  const command = new ProcessingBudget({ timeout_ms: COMMAND_BUDGET_MS });
  const rootDir = process.cwd();
  const storage = new FileSystemStorage({ rootDir });

  if (!(await storage.hasModule(moduleName))) {
    throw codedError('module_not_found', `El módulo '${printable(moduleName)}' no existe en .qa/modules/. Ejecuta 'qap discover' primero.`);
  }

  // 1. Leer contexto, reglas, selectores, roles y perfiles
  const context = loadFromModule<ModuleContext>(moduleName, 'context.yaml', 'YAML');
  const rulesData = load<{ rules?: RuleEntry[] }>(`.qa/modules/${moduleName}/rules.yaml`, 'YAML');
  const selectorsData = loadFromModule<Parameters<typeof generateBvaCases>[2]>(moduleName, 'selectors.json', 'JSON');
  const projectRoles = loadProjectRoles();
  const profiles = loadProfiles();
  const existingCases = await storage.listTestCases(moduleName);
  const stored = new ExistingCases(moduleName);
  if (!options.preview) {
    assertEntryLimit();
    assertCaseCount(moduleName, existingCases.length);
  }

  const rules: RuleEntry[] = rulesData?.rules ?? [];

  // 2. Generar casos: happy path, BVA y RBAC negativo
  const happyCase = CaseGenerator.generateCase({
    moduleName,
    caseName: `${moduleName}-happy-path`,
    tags: [moduleName, 'happy_path'],
  });
  const budget = new ParseBudget(GENERATION_BUDGET_MS, GENERATION_BUDGET_MS);
  // El ensayo de las longitudes y la generación piden los mismos textos: comparten el plazo, que empieza a la vez, y no el volumen.
  const [trial, processing] = [0, 1].map(() => new ProcessingBudget({ timeout_ms: GENERATION_BUDGET_MS, characters: MAX_LENGTH_TOTAL }));
  const generateBva = (from: RuleEntry[], limits: ProcessingBudget) => generateBvaCases(
    moduleName,
    from,
    selectorsData ?? { selectors: {}, metadata: { generated_at: '', source: 'qap plan' } },
    context?.base_route,
    { budget: limits }
  );
  const bvaCases = generate(moduleName, budget, () => {
    assertRuleLengths(moduleName, rules, (from) => generateBva(from, trial));
    return generateBva(rules, processing);
  });
  const actorRules = Array.isArray(rules) ? rules.filter((rule) => rule?.category === 'actor').length : 0;
  if (projectRoles.length * actorRules > MAX_ROLE_RULE_PAIRS) {
    throw limitExceeded(`'${moduleName}' combina ${projectRoles.length} roles con ${actorRules} reglas de actor, y se admiten ${MAX_ROLE_RULE_PAIRS} combinaciones. Reparte las reglas en varios módulos.`);
  }
  const rbacCases = generate(moduleName, budget, () => generateRbacNegativeCases(
    moduleName,
    projectRoles,
    (context ?? {}),
    rules,
    profiles,
    { budget: processing }
  ));

  const rawGenerated = [
    { ...happyCase, _version: '1', case_category: 'happy_path' as const },
    ...bvaCases,
    ...rbacCases,
  ];

  const generated: TCCase[] = generate(moduleName, budget, () => rawGenerated.map((tc) => {
    processing.checkTime('normalización de los casos');
    return normalize(tc);
  }));
  const allIds = generate(moduleName, budget, () => assertCaseNames(moduleName, generated, existingCases));

  // 3. Validar todos los casos generados contra tc-case.schema.json
  const validator = new SchemaValidator();
  generate(moduleName, budget, () => {
    for (const testCase of generated) {
      processing.checkTime('validación de los casos');
      const validation = validator.validateTcCase(testCase);
      if (!validation.valid) {
        const detail = validation.errors.map((error) => error.message).join('; ');
        throw codedError('generated_case_invalid', printable(`El caso '${redactSensitiveTexts(testCase.name)}' generado no cumple tc-case.schema.json: ${detail}`));
      }
    }
  });

  // 4. No sobrescribir casos protegidos con manually_edited: true
  const finalCases: PlanNode[] = [];
  const casesToWrite: TCCase[] = [];
  // Dos reglas con el mismo id dan casos con el mismo archivo. En él queda el último, así que es el único que se compara y escribe.
  const lastOf = new Map(generated.map((testCase) => [caseFileName(testCase), testCase]));
  const existing = compareCases(moduleName, existingCases, lastOf, stored, command, options.preview);

  for (const generatedCase of generated) {
    const fileName = caseFileName(generatedCase);
    const match = existing.get(fileName);
    if (match?.kept) {
      console.log(`[UpdateGuard] Caso ${fileName} protegido por edición manual. Se conserva.`);
      finalCases.push(match.kept);
      continue;
    }
    finalCases.push(generatedCase as PlanNode);
    if (lastOf.get(fileName) === generatedCase && !match?.same) casesToWrite.push(generatedCase);
  }

  // 5. Ordenar por dependencias
  const ordering = generate(moduleName, budget, () => DependencyGraphResolver.resolveOrder(finalCases, { budget: command }));
  if (ordering.hasCycles) {
    const cycleText = (ordering.cycles ?? []).slice(0, 5).map((cycle) => cycle.slice(0, 20).map(shortName).join(' -> ')).join('; ');
    throw codedError('cyclic_dependency', printable(`Los casos del módulo '${moduleName}' tienen dependencias circulares: ${cycleText}`));
  }
  const orderedCases = ordering.orderedNodes as TCCase[];

  const files = generate(moduleName, budget, () => serializeCases(moduleName, casesToWrite, allIds, stored, command));

  if (options.preview) {
    console.log(`[Preview] ${orderedCases.length} caso(s) planificados para '${moduleName}':`);
    for (const testCase of orderedCases) {
      console.log(`  - ${caseFileName(testCase)}  (${printable(testCase.case_category ?? 'sin categoría')})`);
    }
    return;
  }

  // 6. Guardar los casos como tests/cases/<slug>-<hash6>.yaml
  try {
    await storage.writeFiles(`.qa/modules/${moduleName}/tests/cases`, new Map([...files].map(([path, content]) => [basename(path), content])), { budget: command });
  } catch (error) {
    const { code, completed } = error as { code?: unknown; completed?: number };
    if (code === 'ECOMPROMISED') {
      throw codedError('project_files_unusable', `se perdió el bloqueo de la carpeta de casos mientras se escribía. Quedaron ${completed ?? 0} de ${files.size} archivos escritos, todos completos, y el plan anterior no ha cambiado. Comprueba que no haya otro comando en marcha y repítelo.`, error);
    }
    if (!(error instanceof ProcessingLimitError)) throw error;
    const cause = error.code === 'TIME_EXCEEDED' ? `preparar y escribir los casos de '${moduleName}' tarda más de ${COMMAND_BUDGET_MS / 1000} s.`
      : `no se pueden escribir los casos de '${moduleName}'. ${error.message}`;
    throw limitExceeded(`${cause} Quedaron ${error.completed ?? 0} de ${files.size} archivos escritos, todos completos, y el plan anterior no ha cambiado. Repite el comando o reparte las reglas en varios módulos.`);
  }

  // 7. Registrar el plan. Si el MCP lo rechaza por los casos que ya había, los generados quedan escritos y el plan anterior
  // intacto (con huella obsoleta, que qap_test no acepta).
  const result = await callProjectTool('qap_plan', { module: moduleName });
  if (result.persisted !== true) {
    const reason = typeof result.message === 'string' ? result.message : `No se registró el plan de '${moduleName}'.`;
    const code = typeof result.code === 'string' && Object.hasOwn(ERROR_CODES, result.code) ? result.code : 'plan_not_persisted';
    throw codedError(code, printable(reason));
  }

  console.log(`[Plan] Módulo '${moduleName}' planificado con ${String(result.total_cases)} caso(s).`);
}
