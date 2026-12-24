import { existsSync, lstatSync, readdirSync, type Stats } from 'node:fs';
import { join } from 'node:path';

import { FileSystemStorage } from '@qap/knowledge';

import { CliError } from '../../errors.js';
import { COMMAND_BUDGET_SPENT, MAX_QA_ENTRIES, callProjectTool, codedError, printable, readProjectFile, withCodedErrors } from '../../lib/project-tool.js';

const CONTEXT_WARNING = 'legacy_context_unreadable_or_incompatible';
const ENVIRONMENT_WARNING = 'legacy_environment_unreadable';
const PROFILES_WARNING = 'legacy_profiles_unreadable';

interface FileWarning {
  codigo: string;
  archivo: string;
  motivo: string;
}

const INVALID_VALUE = 'no válido';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Los archivos se editan a mano: un valor que no es texto se señala, nunca se convierte. */
const textOr = (value: unknown, fallback: string): string => {
  if (value === undefined || value === null || value === '') return fallback;
  return typeof value === 'string' ? value : INVALID_VALUE;
};

/** Cabecera de un proyecto con `qa.config.json` histórico y sin `context.yaml`; `qap_status` no lee ese formato. */
function printLegacyHeader(configPath: string, authPath: string): void {
  const config = readProjectFile(configPath, 'JSON')?.value;
  if (isObject(config)) {
    const [name, environment] = [textOr(config.name, 'Sin nombre'), textOr(config.defaultEnv, 'local')];
    console.log(`Proyecto: ${printable(name)}`);
    console.log(`Entorno por defecto: ${printable(environment)}`);
  } else console.log('Error al leer la configuracion del proyecto.');

  if (!existsSync(authPath)) {
    console.log('Perfiles de autenticacion: Ninguno');
    return;
  }
  const parsed = readProjectFile(authPath, 'JSON')?.value;
  const profiles = parsed === undefined || parsed === null ? undefined : (parsed as { profiles?: unknown }).profiles ?? [];
  console.log(Array.isArray(profiles) ? `Perfiles de autenticacion registrados: ${profiles.length}` : 'Perfiles de autenticacion: Error de lectura');
}

/** `qap_status` devuelve los nombres de los entornos, pero no cuál es el predeterminado. */
function readDefaultEnvironment(environmentsYamlPath: string): string | undefined {
  const file = readProjectFile(environmentsYamlPath, 'YAML');
  // El plazo de análisis puede agotarse aquí aunque el servidor haya podido leerlo.
  if (file?.tooLarge) return 'Error de lectura';
  const parsed = file?.value;
  const value = (parsed as { default?: unknown } | null | undefined)?.default;
  if (value === undefined || value === '') return undefined;
  return typeof value === 'string' ? value : INVALID_VALUE;
}

/** Archivos del proyecto que `qap_status` no pudo usar y por qué. */
function readFileWarnings(value: unknown): FileWarning[] {
  if (!Array.isArray(value)) return [];
  return (value as Array<Partial<FileWarning> | null>).map((item) => ({
    codigo: String(item?.codigo), archivo: String(item?.archivo), motivo: String(item?.motivo),
  }));
}

/** Rutas de `.qa/` que se sabe que hacen fallar la preparación del workspace, que ocurre antes de leer el estado. */
function findPreparationObstacles(): string[] {
  const found: string[] = [];
  const inspect = (path: string, problem: (stat: Stats) => string | undefined): void => {
    try {
      const reason = problem(lstatSync(join(process.cwd(), path)));
      if (reason) found.push(`${path} ${reason}`);
    } catch { /* Una ruta ausente o ilegible no aporta una pista. */ }
  };
  for (const name of ['', '/project', '/modules', '/executions', '/cache', '/plans', '/runtime', '/runtime/runs']) {
    inspect(`.qa${name}`, (stat) => stat.isSymbolicLink() ? 'es un enlace' : stat.isDirectory() ? undefined : 'no es una carpeta');
  }
  for (const name of ['project/context.yaml', 'project/environments.yaml', 'project/lifecycle.json', '.gitignore']) {
    inspect(`.qa/${name}`, (stat) => stat.isSymbolicLink() ? 'es un enlace' : stat.isFile() && stat.nlink > 1 ? 'tiene un enlace duro' : undefined);
  }
  let runs: string[] = [];
  try { runs = readdirSync(join(process.cwd(), '.qa', 'runtime', 'runs')); } catch { /* Sin ejecuciones. */ }
  for (const run of runs) {
    inspect(`.qa/runtime/runs/${run}/.qap-publication-pending`,
      () => 'es una publicación pendiente; al recuperarla se lee también .qa/runtime/qap.sqlite');
  }
  return found;
}

/** Conserva el código y el mensaje del servidor y añade qué revisar: el error original no siempre nombra el archivo. */
function explainPreparationFailure(error: unknown): never {
  if (!(error instanceof CliError) || !error.message.startsWith('workspace_preparation_failed')) throw error;
  const obstacles = findPreparationObstacles();
  if (!obstacles.length) throw error;
  const shown = obstacles.slice(0, 5).map((obstacle) => `- ${printable(obstacle)}`);
  if (obstacles.length > shown.length) shown.push(`- y ${obstacles.length - shown.length} más`);
  throw new CliError([error.message, 'Revisa en el proyecto:', ...shown].join('\n'), { exitCode: error.exitCode });
}

/** Devuelve los archivos sobre los que ya avisó. */
async function printServerHeader(environmentsYamlPath: string): Promise<string[]> {
  const status = await callProjectTool('qap_status').catch(explainPreparationFailure);
  const warnings = readFileWarnings(status.advertencias_archivos);
  const has = (code: string): boolean => warnings.some((warning) => warning.codigo === code);

  if (has(CONTEXT_WARNING) || has(ENVIRONMENT_WARNING)) console.log('Error al leer la configuracion del proyecto.');
  for (const { archivo, motivo } of warnings) console.log(printable(`Aviso: ${archivo} ${motivo}.`));

  // Sin un nombre legible en context.yaml el servidor devuelve el de la carpeta: no es el del proyecto.
  if (!has(CONTEXT_WARNING) || status.project_name_source === 'context') {
    console.log(`Proyecto: ${typeof status.projectName === 'string' ? printable(status.projectName) : 'Sin nombre'}`);
  }
  const environment = readDefaultEnvironment(environmentsYamlPath);
  console.log(`Entorno por defecto: ${printable(environment ?? (has(ENVIRONMENT_WARNING) ? 'Error de lectura' : 'local'))}`);

  const profiles = Number((status.stats as { authProfiles?: unknown } | undefined)?.authProfiles ?? 0);
  if (has(PROFILES_WARNING)) console.log('Perfiles de autenticacion: Error de lectura');
  else if (profiles > 0) console.log(`Perfiles de autenticacion registrados: ${profiles}`);
  else console.log('Perfiles de autenticacion: Ninguno');
  return warnings.map(({ archivo }) => archivo);
}

/**
 * Imprime el estado de inicializacion, configuracion y autenticacion del proyecto.
 *
 * `qap_status` crea el andamiaje de `.qa/` que falte. Por eso solo se invoca sobre un proyecto ya
 * inicializado: consultar el estado de una carpeta ajena a QAP no debe inicializarla. Tampoco se
 * invoca si el nombre solo consta en `qa.config.json`: crearía un `context.yaml` que lo oculta.
 */
async function printProjectHeader(): Promise<string[]> {
  const projectDir = join('.qa', 'project');
  const configPath = join(projectDir, 'qa.config.json');
  const environmentsYamlPath = join(projectDir, 'environments.yaml');
  const authPath = join(projectDir, 'auth', 'profiles.json');
  const hasContext = existsSync(join(projectDir, 'context.yaml'));
  const hasLegacyConfig = existsSync(configPath);

  console.log('\n--- Estado del Proyecto QA ---');

  if (!hasContext && !hasLegacyConfig && !existsSync(environmentsYamlPath)) {
    console.log('El proyecto no esta inicializado. Ejecuta `qap init` primero.');
    return [];
  }

  console.log('Proyecto inicializado correctamente.');
  let warned: string[] = [];
  if (!hasContext && hasLegacyConfig) printLegacyHeader(configPath, authPath);
  else warned = await printServerHeader(environmentsYamlPath);
  console.log('------------------------------\n');
  return warned;
}

/**
 * Mismo criterio que `assertProjectSegment` de `@qap/mcp`, que el paquete no exporta: un nombre que no es un
 * segmento de ruta no se sigue. `status-command.test.ts` comprueba que ambos coinciden.
 */
const isModuleName = (name: unknown): name is string =>
  typeof name === 'string' && name !== '' && name.length <= 128 && name !== '.' && name !== '..' &&
  !/[\\/:]/.test(name) && ![...name].some((character) => character.charCodeAt(0) < 32);

/** Archivos que los lectores de `FileSystemStorage` abrirían enteros: aquí se comprueba antes el tamaño y se anota el exceso. */
class ModuleReader {
  private readonly oversized = new Map<string, string>();

  read(path: string, format: 'YAML' | 'JSON'): ReturnType<typeof readProjectFile> {
    const file = readProjectFile(path, format);
    // El primer archivo sin analizar ya avisa de los siguientes.
    const repeated = file?.problem === COMMAND_BUDGET_SPENT && [...this.oversized.values()].includes(COMMAND_BUDGET_SPENT);
    if (file?.tooLarge && !repeated) this.oversized.set(path, file.problem ?? '');
    return file;
  }

  /** El de la vista por defecto si existe, como `getModuleContext`. */
  context(moduleName: string): { path: string; content?: { routes?: unknown; rules?: unknown }; problem: string } {
    const view = `.qa/modules/${moduleName}/views/default/context.yaml`;
    const path = existsSync(view) ? view : `.qa/modules/${moduleName}/context.yaml`;
    const file = this.read(path, 'YAML');
    return { path, content: file?.value ?? undefined, problem: file?.problem ?? (file ? 'está vacío' : 'no existe') };
  }

  /** Mismo orden de búsqueda que `getTestCase`. */
  isManuallyEdited(moduleName: string, id: string): boolean {
    const tests = `.qa/modules/${moduleName}/tests`;
    for (const path of [`${tests}/${id}.yaml`, ...(id.startsWith('TC-') ? [] : [`${tests}/TC-${id}.yaml`]), `${tests}/cases/${id}.yaml`]) {
      const file = this.read(path, 'YAML');
      if (file) return isObject(file.value) && file.value.manually_edited === true;
    }
    return false;
  }

  /** Un `index.json` editado a mano puede traer nombres que no son texto o que son rutas. */
  async modules(storage: FileSystemStorage): Promise<unknown[]> {
    const index = this.read('.qa/modules/index.json', 'JSON');
    const unusable = index?.tooLarge === true && index.problem?.startsWith('supera') === true;
    if (!unusable && !(Array.isArray(index?.value) && index.value.length > MAX_QA_ENTRIES)) return storage.listModules();
    return (await storage.list('.qa/modules')).filter((name) => !name.startsWith('.') && name !== 'index.json');
  }

  /** Avisos de los archivos que `qap_status` no comprueba. */
  printWarnings(warned: readonly string[]): void {
    for (const [path, problem] of this.oversized) {
      if (!warned.includes(path)) console.log(printable(`Aviso: ${path} ${problem}.`));
    }
  }
}

export function handleStatus(moduleName?: string): Promise<void> {
  return withCodedErrors(() => printStatus(moduleName));
}

async function printStatus(moduleName?: string): Promise<void> {
  const storage = new FileSystemStorage();
  const reader = new ModuleReader();
  let warned: string[] = [];

  if (!moduleName) {
    warned = await printProjectHeader();
  }

  if (moduleName) {
    const exists = await storage.exists(`.qa/modules/${moduleName}/context.yaml`);
    if (!exists) {
      throw codedError('module_not_found', `El módulo '${printable(moduleName)}' no existe en .qa/modules/`);
    }

    const { path, content: context, problem } = reader.context(moduleName);
    if (!context) throw codedError('project_file_invalid', printable(`${path} ${problem}.`));
    const testCaseIds = await storage.listTestCases(moduleName);
    const selectors = ['views/default/selectors.json', 'selectors.json'].map((name) => `.qa/modules/${moduleName}/${name}`)
      .map((candidate) => reader.read(candidate, 'JSON')).find((file) => file !== undefined)?.value;

    let manualCases = 0;
    for (const tcId of testCaseIds) if (reader.isManuallyEdited(moduleName, tcId)) manualCases++;

    const routesCount = Array.isArray(context.routes) ? context.routes.length : 0;
    const rulesCount = Array.isArray(context.rules) ? context.rules.length : 0;
    const selectorsCount = Object.keys((isObject(selectors) && selectors.selectors) || {}).length;
    const totalCases = testCaseIds.length;

    const coveragePct = routesCount > 0 
      ? Math.min(100, Math.round((totalCases / routesCount) * 100)) 
      : (totalCases > 0 ? 100 : 0);

    console.log(`\n=== Estado del Módulo: ${moduleName} ===`);
    console.log(`┌───────────────────────────┬──────────────────────────┐`);
    console.log(`│ Métrica                   │ Valor                    │`);
    console.log(`├───────────────────────────┼──────────────────────────┤`);
    console.log(`│ Rutas Mapeadas            │ ${String(routesCount).padEnd(24)} │`);
    console.log(`│ Reglas de Negocio         │ ${String(rulesCount).padEnd(24)} │`);
    console.log(`│ Selectors Registrados     │ ${String(selectorsCount).padEnd(24)} │`);
    console.log(`│ Casos de Prueba (Total)   │ ${String(totalCases).padEnd(24)} │`);
    console.log(`│ Editados Manualmente      │ ${String(manualCases).padEnd(24)} │`);
    console.log(`│ Cobertura Estimada        │ ${String(coveragePct + '%').padEnd(24)} │`);
    console.log(`└───────────────────────────┴──────────────────────────┘\n`);
    reader.printWarnings(warned);
    return;
  }

  const modules = await reader.modules(storage);

  console.log(`\n=== Estado General del Proyecto QA ===`);
  if (modules.length === 0) {
    console.log('No se encontraron módulos en .qa/modules/. Ejecuta `qap discover` primero.\n');
    reader.printWarnings(warned);
    return;
  }

  console.log(`┌──────────────────────┬─────────┬──────────────┬───────────────┐`);
  console.log(`│ Módulo               │ Rutas   │ Test Cases   │ Manual Edited │`);
  console.log(`├──────────────────────┼─────────┼──────────────┼───────────────┤`);

  const printErrorRow = (label: string): void => console.log(`│ ${(printable(label) || `(${INVALID_VALUE})`).padEnd(20)} │ ERROR   │ ERROR        │ ERROR         │`);
  for (const mod of modules) {
    if (!isModuleName(mod)) {
      printErrorRow(typeof mod === 'string' || typeof mod === 'number' ? String(mod) : `(${INVALID_VALUE})`);
      continue;
    }
    const { content: ctx } = reader.context(mod);
    if (!ctx) {
      printErrorRow(mod);
      continue;
    }
    const testCaseIds = await storage.listTestCases(mod);
    let manual = 0;
    for (const tcId of testCaseIds) if (reader.isManuallyEdited(mod, tcId)) manual++;

    const modName = printable(mod).padEnd(20);
    const routesCount = String(Array.isArray(ctx.routes) ? ctx.routes.length : 0).padEnd(7);
    const casesCount = String(testCaseIds.length).padEnd(12);
    const manualCount = String(manual).padEnd(13);

    console.log(`│ ${modName} │ ${routesCount} │ ${casesCount} │ ${manualCount} │`);
  }
  console.log(`└──────────────────────┴─────────┴──────────────┴───────────────┘\n`);
  reader.printWarnings(warned);
}