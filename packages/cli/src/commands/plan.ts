import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';

import {
  CaseGenerator,
  DependencyGraphResolver,
  FileSystemStorage,
  UpdateGuard,
  generateBvaCases,
  generateRbacNegativeCases,
} from '@qap/knowledge';
import type { AuthProfile, ModuleContext, RuleEntry, TCCase } from '@qap/shared';
import { SchemaValidator, normalizeSlug, normalizeTcCase } from '@qap/shared';
import YAML from 'yaml';

import { CliError } from '../errors.js';
import { ERROR_CODES, MAX_YAML_BYTES, OutOfTimeError, ParseBudget, assertEntryLimit, callProjectTool, codedError, printable, readProjectFile, withCodedErrors } from '../lib/project-tool.js';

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
function load<T>(path: string, format: 'YAML' | 'JSON'): T | null {
  const file = readProjectFile(path, format);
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

/** Ruta de un caso, con el mismo orden de búsqueda que `getTestCase`. */
function casePath(moduleName: string, id: string): string {
  const tests = `.qa/modules/${moduleName}/tests`;
  return [`${tests}/${id}.yaml`, ...(id.startsWith('TC-') ? [] : [`${tests}/TC-${id}.yaml`])].find((path) => existsSync(path))
    ?? `${tests}/cases/${id}.yaml`;
}

/** El mismo límite que `qap_plan`, comprobado antes de escribir. */
const MAX_CASES = 5_000;
const MAX_MODULE_BYTES = 32 * 1024 * 1024;

/** Límites de lo que se pide a los generadores, que no tienen ninguno propio. */
const MAX_ROLE_RULE_PAIRS = 100_000;
/** Memoria para los textos que piden las reglas, antes de saber cuánto ocuparán los casos. */
const MAX_LENGTH_TOTAL = 128 * 1024 * 1024;
const GENERATION_BUDGET_MS = 10_000;
const MB = 1024 * 1024;
/** Lo que deja un nombre de 255 caracteres para `.yaml` y el sufijo del archivo temporal con que se escribe. */
const MAX_FILE_NAME = 233;
const MAX_CASE_NAME = 1_000;

const limitExceeded = (message: string) => codedError('test_case_limit_exceeded', printable(message));
/** Un `id` de regla puede ocupar todo el archivo. */
const shortName = (value: unknown): string => String(value).slice(0, 80);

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

/**
 * Comprueba los casos antes de escribir nada. El resto de las comprobaciones (sintaxis, repetidos, dependencias) las hace
 * `qap_plan`.
 */
function checkCases(moduleName: string, ids: readonly string[]): void {
  if (ids.length > MAX_CASES) {
    throw codedError('test_case_limit_exceeded', printable(`el módulo '${moduleName}' tiene ${ids.length} casos de prueba y se admiten ${MAX_CASES}. Repártelos en varios módulos.`));
  }
  for (const id of ids) {
    const path = casePath(moduleName, id);
    const testCase = load<Record<string, unknown>>(path, 'YAML');
    if (!Array.isArray(testCase?.steps) || !testCase.steps.length) continue;
    assertCaseFields(path, testCase);
  }
}

/**
 * Genera los casos del módulo y delega el plan en `qap_plan` de `@qap/mcp`, que lee los casos
 * de disco, los ordena y escribe `tests/plan.json` con la huella que exige `qap_test`.
 * La generación BVA/RBAC no tiene equivalente en el MCP (ver docs/mcp-unification.md).
 */
export function handlePlan(moduleName: string, options: PlanCommandOptions = {}): Promise<void> {
  return withCodedErrors(() => plan(moduleName, options));
}

/** Los generadores suponen la forma de las reglas, los selectores, el contexto y los perfiles. */
function generate<T>(moduleName: string, budget: ParseBudget, run: () => T): T {
  try { return budget.run(run); } catch (error) {
    if (error instanceof CliError) throw error;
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
function serializeCases(moduleName: string, cases: readonly TCCase[], allIds: readonly string[]): Map<string, string> {
  const files = new Map<string, string>();
  for (const testCase of cases) {
    const content = hasMoreCharactersThan(MAX_YAML_BYTES, testCase) ? undefined : YAML.stringify(testCase);
    if (content === undefined || Buffer.byteLength(content) > MAX_YAML_BYTES) {
      throw limitExceeded(`${caseOrigin(testCase)} de '${moduleName}' ocuparía más de ${MAX_YAML_BYTES / 1024} KB, el máximo de un archivo YAML.`);
    }
    files.set(`.qa/modules/${moduleName}/tests/cases/${caseFileName(testCase)}.yaml`, content);
  }
  let total = 0;
  for (const id of allIds) {
    const path = casePath(moduleName, id);
    const content = files.get(path);
    total += content === undefined ? statSync(path, { throwIfNoEntry: false })?.size ?? 0 : Buffer.byteLength(content);
  }
  if (total > MAX_MODULE_BYTES) {
    throw limitExceeded(`los casos de '${moduleName}' sumarían más de ${MAX_MODULE_BYTES / MB} MB. Repártelos en varios módulos.`);
  }
  return files;
}

async function plan(moduleName: string, options: PlanCommandOptions): Promise<void> {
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
  if (!options.preview) {
    assertEntryLimit();
    checkCases(moduleName, existingCases);
  }

  const rules: RuleEntry[] = rulesData?.rules ?? [];

  // 2. Generar casos: happy path, BVA y RBAC negativo
  const happyCase = CaseGenerator.generateCase({
    moduleName,
    caseName: `${moduleName}-happy-path`,
    tags: [moduleName, 'happy_path'],
  });
  const budget = new ParseBudget(GENERATION_BUDGET_MS, GENERATION_BUDGET_MS);
  const generateBva = (from: RuleEntry[]) => generateBvaCases(
    moduleName,
    from,
    selectorsData ?? { selectors: {}, metadata: { generated_at: '', source: 'qap plan' } },
    context?.base_route
  );
  const bvaCases = generate(moduleName, budget, () => {
    assertRuleLengths(moduleName, rules, generateBva);
    return generateBva(rules);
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
    profiles
  ));

  const rawGenerated = [
    { ...happyCase, _version: '1', case_category: 'happy_path' as const },
    ...bvaCases,
    ...rbacCases,
  ];

  const generated: TCCase[] = rawGenerated.map((tc) => normalize(tc));
  const existingIds = new Set(existingCases);
  const allIds = generate(moduleName, budget, () => assertCaseNames(moduleName, generated, existingCases));

  // 3. Validar todos los casos generados contra tc-case.schema.json
  const validator = new SchemaValidator();
  for (const testCase of generated) {
    const validation = validator.validateTcCase(testCase);
    if (!validation.valid) {
      const detail = validation.errors.map((error) => error.message).join('; ');
      throw codedError('generated_case_invalid', printable(`El caso '${testCase.name}' generado no cumple tc-case.schema.json: ${detail}`));
    }
  }

  // 4. No sobrescribir casos protegidos con manually_edited: true
  const finalCases: PlanNode[] = [];
  const casesToWrite: TCCase[] = [];

  for (const generatedCase of generated) {
    const fileName = caseFileName(generatedCase);

    if (existingIds.has(fileName)) {
      const path = casePath(moduleName, fileName);
      const file = readProjectFile(path, 'YAML');
      // Sobrescribir un caso ilegible podría perder una edición manual.
      if (file?.problem) throw codedError(file.tooLarge ? 'project_file_too_large' : 'corrupt_test_case', printable(`${path} ${file.problem}.`));
      const existing = normalize((file?.value ?? {}) as TCCase);
      if (UpdateGuard.isProtectedObject(existing as PlanNode)) {
        assertCaseFields(path, existing as PlanNode);
        console.log(`[UpdateGuard] Caso ${fileName} protegido por edición manual. Se conserva.`);
        finalCases.push(existing as PlanNode);
        continue;
      }
    }
    finalCases.push(generatedCase as PlanNode);
    casesToWrite.push(generatedCase);
  }

  // 5. Ordenar por dependencias
  const ordering = generate(moduleName, budget, () => DependencyGraphResolver.resolveOrder(finalCases));
  if (ordering.hasCycles) {
    const cycleText = (ordering.cycles ?? []).map((cycle) => cycle.join(' -> ')).join('; ');
    throw codedError('cyclic_dependency', printable(`Los casos del módulo '${moduleName}' tienen dependencias circulares: ${cycleText}`));
  }
  const orderedCases = ordering.orderedNodes as TCCase[];

  const files = generate(moduleName, budget, () => serializeCases(moduleName, casesToWrite, allIds));

  if (options.preview) {
    console.log(`[Preview] ${orderedCases.length} caso(s) planificados para '${moduleName}':`);
    for (const testCase of orderedCases) {
      console.log(`  - ${caseFileName(testCase)}  (${testCase.case_category ?? 'sin categoría'})`);
    }
    return;
  }

  // 6. Guardar los casos como tests/cases/<slug>-<hash6>.yaml
  for (const [path, content] of files) await storage.write(path, content);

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
