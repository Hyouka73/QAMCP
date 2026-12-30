import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Script, createContext } from 'node:vm';

import { callLocalQapTool, withLocalQapClient } from '@qap/mcp';
import YAML from 'yaml';

import { CliError, DataError, ExitCode } from '../errors.js';

import { isFailedResponse, yieldProjectGate } from './project-gate.js';

export type ToolPayload = Record<string, unknown>;

/**
 * Lista cerrada de los códigos con los que `status` y `plan` pueden terminar, cada uno con su código de salida y lo que
 * significa. `docs/mcp-unification.md` la reproduce y una prueba comprueba que coinciden. El texto se muestra si el origen no da otro.
 */
export const ERROR_CODES: Readonly<Record<string, readonly [exitCode: ExitCode, meaning: string]>> = {
  // Datos del proyecto que hay que corregir.
  module_not_found: [ExitCode.DATA_ERROR, 'el módulo no existe'],
  project_file_invalid: [ExitCode.DATA_ERROR, 'un archivo del proyecto no se puede interpretar'],
  project_file_too_large: [ExitCode.DATA_ERROR, 'un archivo del proyecto supera los límites de lectura'],
  corrupt_test_case: [ExitCode.DATA_ERROR, 'un caso de prueba no se puede interpretar'],
  duplicate_case_ids: [ExitCode.DATA_ERROR, 'hay identificadores de caso repetidos'],
  missing_dependencies: [ExitCode.DATA_ERROR, 'un caso depende de otro que no existe'],
  cyclic_dependency: [ExitCode.DATA_ERROR, 'los casos dependen unos de otros en círculo'],
  generated_case_invalid: [ExitCode.DATA_ERROR, 'un caso generado no cumple el esquema'],
  test_case_limit_exceeded: [ExitCode.DATA_ERROR, 'el módulo tiene, o generarían sus reglas y roles, demasiados casos o casos demasiado grandes'],
  no_test_cases: [ExitCode.DATA_ERROR, 'el módulo no tiene casos'],
  no_executable_test_cases: [ExitCode.DATA_ERROR, 'el módulo no tiene casos con pasos ejecutables'],
  persistence_failed: [ExitCode.DATA_ERROR, 'no se pudo guardar el plan'],
  plan_not_persisted: [ExitCode.DATA_ERROR, 'la herramienta respondió sin guardar el plan'],
  sensitive_text_rejected: [ExitCode.DATA_ERROR, 'el texto parece contener una contraseña, un código o un acceso, y QAP no ha guardado nada; quítalo y repite el comando'],
  // Acceso a los archivos del proyecto.
  project_files_unusable: [ExitCode.UNAVAILABLE, 'no se pudo leer o escribir un archivo del proyecto'],
  project_state_unreadable: [ExitCode.UNAVAILABLE, 'no se pudo leer el estado del proyecto'],
  project_entry_limit_exceeded: [ExitCode.UNAVAILABLE, 'hay demasiados archivos en .qa/'],
  invalid_arguments: [ExitCode.UNAVAILABLE, 'el servidor rechazó el proyecto o el módulo'],
  workspace_preparation_failed: [ExitCode.UNAVAILABLE, 'falló la preparación del workspace'],
  workspace_inspection_failed: [ExitCode.UNAVAILABLE, 'el servidor no pudo inspeccionar el workspace'],
  // Estado del proyecto en el host.
  project_deleted_tombstone: [ExitCode.UNAVAILABLE, 'el proyecto fue borrado'],
  project_reset_incomplete: [ExitCode.UNAVAILABLE, 'un restablecimiento del proyecto no ha terminado'],
  project_not_initialized: [ExitCode.UNAVAILABLE, 'el proyecto se restableció y no se ha vuelto a iniciar'],
  reset_state_unavailable: [ExitCode.UNAVAILABLE, 'no se pudo leer si el proyecto se restableció'],
  project_storage_busy: [ExitCode.UNAVAILABLE, 'otro proceso de QAP está usando el almacenamiento'],
  project_gate_not_recovered: [ExitCode.UNAVAILABLE, 'otro proceso de QAP retiene el bloqueo del proyecto'],
  // Autorización y selección de la carpeta.
  capability_access_revoked: [ExitCode.UNAVAILABLE, 'el permiso del proyecto no está vigente'],
  workspace_persistent_authority_required: [ExitCode.UNAVAILABLE, 'la carpeta no está autorizada'],
  workspace_authorizer_not_configured: [ExitCode.UNAVAILABLE, 'el host no puede pedir la autorización'],
  workspace_authorization_rejected: [ExitCode.UNAVAILABLE, 'el operador rechazó la autorización'],
  workspace_authorization_cancelled: [ExitCode.UNAVAILABLE, 'el operador canceló la autorización'],
  workspace_authorization_expired: [ExitCode.UNAVAILABLE, 'nadie respondió a la solicitud de autorización'],
  workspace_gui_unavailable: [ExitCode.UNAVAILABLE, 'no hay escritorio donde pedir la autorización'],
  workspace_dialog_start_failed: [ExitCode.UNAVAILABLE, 'no se pudo abrir el diálogo de autorización'],
  workspace_host_root_mismatch: [ExitCode.UNAVAILABLE, 'el operador fijó otra carpeta'],
  workspace_host_root_changed: [ExitCode.UNAVAILABLE, 'la carpeta fijada cambió durante la consulta'],
  workspace_outside_configured_root: [ExitCode.UNAVAILABLE, 'la carpeta no es la que fijó el operador'],
  workspace_root_unavailable: [ExitCode.UNAVAILABLE, 'la carpeta no está disponible'],
  workspace_roots_unavailable: [ExitCode.UNAVAILABLE, 'el servidor no admite la ruta de la carpeta'],
  workspace_path_invalid: [ExitCode.UNAVAILABLE, 'la carpeta no es admisible'],
  workspace_not_bound: [ExitCode.UNAVAILABLE, 'el servidor no seleccionó ninguna carpeta'],
  workspace_selection_required: [ExitCode.UNAVAILABLE, 'el servidor no seleccionó ninguna carpeta'],
  // Entorno, tenant y perfil con los que se planifica.
  environment_out_of_scope: [ExitCode.UNAVAILABLE, 'el entorno no pertenece al proyecto'],
  ambiguous_environment_scope: [ExitCode.UNAVAILABLE, 'hay varios entornos posibles'],
  ambiguous_tenant_scope: [ExitCode.UNAVAILABLE, 'hay varios tenants posibles'],
  tenant_mismatch: [ExitCode.UNAVAILABLE, 'el tenant no corresponde al proyecto'],
  profile_not_found: [ExitCode.UNAVAILABLE, 'el perfil no existe'],
  ambiguous_auth_profile: [ExitCode.UNAVAILABLE, 'hay varios perfiles posibles'],
  auth_session_revoked: [ExitCode.UNAVAILABLE, 'la sesión del perfil fue revocada'],
  // Fallos no previstos, siempre con su origen.
  mcp_tool_failed: [ExitCode.UNAVAILABLE, 'la herramienta del servidor falló'],
  unexpected_error: [ExitCode.UNAVAILABLE, 'el comando falló por una causa no prevista'],
};

/** Todo error propio de `status` y `plan` sale de aquí: el código decide el de salida. */
export function codedError(code: string, detail?: string, cause?: unknown): CliError {
  const [exitCode, meaning] = ERROR_CODES[code];
  const message = `${code}: ${detail ?? meaning}`;
  return exitCode === ExitCode.DATA_ERROR ? new DataError(message, { cause }) : new CliError(message, { exitCode, cause });
}

/** Un texto del proyecto o del sistema nunca llega a la terminal con caracteres de control. */
export const printable = (value: string): string => value.replace(/[\p{Cc}\u2028\u2029]/gu, '');

/** Ruta respecto al proyecto, o nada si queda fuera de él. */
function inProject(path: unknown): string | undefined {
  if (typeof path !== 'string') return undefined;
  const local = relative(process.cwd(), path).replaceAll('\\', '/');
  return local && !/^(\.\.(\/|$)|[A-Za-z]:|\/)/.test(local) ? printable(local) : undefined;
}

/**
 * Última red de `status` y `plan`: un error sin código propio se convierte en uno de la lista. Los mensajes de los
 * analizadores citan el contenido de los archivos, así que solo se muestran el código del sistema y la ruta.
 */
export async function withCodedErrors(run: () => Promise<void>): Promise<void> {
  budget = new ParseBudget();
  try { await run(); } catch (error) {
    if (error instanceof CliError) throw error;
    const { code, path, file, name } = (error ?? {}) as { code?: unknown; path?: unknown; file?: unknown; name?: unknown };
    if (typeof code === 'string' && Object.hasOwn(ERROR_CODES, code)) throw codedError(code, undefined, error);
    if (typeof code === 'string' && /^E[A-Z0-9]+$/.test(code)) {
      const where = inProject(path) ?? inProject(file);
      throw codedError('project_files_unusable', `${code}${where ? ` en ${where}` : ''}\n` +
        'Revisa que la ruta tenga el tipo esperado (archivo o carpeta), que tengas permiso y que ningún otro programa la tenga bloqueada.', error);
    }
    throw codedError('unexpected_error', `error interno (${typeof name === 'string' ? printable(name) : typeof error}). Repite con --debug para ver el detalle.`, error);
  }
}

/** Tiempo para analizar un YAML, y todos los que lee el comando. El servidor tiene otro presupuesto igual para los suyos. */
const FILE_BUDGET_MS = 5_000;
const COMMAND_BUDGET_MS = 15_000;
export const COMMAND_BUDGET_SPENT = `no se ha analizado: se agotaron los ${COMMAND_BUDGET_MS / 1000} s de análisis del comando; tampoco los YAML siguientes`;
export class OutOfTimeError extends Error {}

const sandbox = createContext({ work: undefined });
const runWork = new Script('work()');
/**
 * Acota el coste por reloj y no por contenido: V8 detiene el código síncrono que llama un script cuando vence su plazo,
 * esté donde esté, también dentro de la librería. Solo sirve para trabajo sin efectos: no se ejecuta ningún `finally` suyo.
 */
export class ParseBudget {
  constructor(private left = COMMAND_BUDGET_MS, private readonly perFile = FILE_BUDGET_MS) {}

  run<T>(work: () => T): T {
    if (this.left < 1) throw new OutOfTimeError(COMMAND_BUDGET_SPENT);
    const timeout = Math.floor(Math.min(this.perFile, this.left));
    const started = performance.now();
    // La librería crea un Error por fallo: las trazas son casi todo el coste de un archivo roto.
    const { stackTraceLimit } = Error;
    Error.stackTraceLimit = 0;
    sandbox.work = work;
    try {
      return runWork.runInContext(sandbox, { timeout }) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw error;
      throw new OutOfTimeError(timeout < this.perFile ? COMMAND_BUDGET_SPENT : `tarda más de ${FILE_BUDGET_MS / 1000} s en analizarse`);
    } finally {
      sandbox.work = undefined;
      Error.stackTraceLimit = stackTraceLimit;
      this.left -= performance.now() - started;
    }
  }
}
let budget = new ParseBudget();

/** Mismos límites que `qap_status` (`status.handler.ts`), que el paquete no exporta; una prueba comprueba que coinciden. */
export const MAX_YAML_BYTES = 256 * 1024;
const MAX_BYTES = { YAML: MAX_YAML_BYTES, JSON: 8 * 1024 * 1024 } as const;
const MAX_YAML_KEYS = 2000;
const MAX_DEPTH = 100;
/** Usos de un ancla, contando los que se multiplican entre sí, que admite `qap_status` en los archivos que comprueba. */
const MAX_ALIASES = 50;
export const MAX_QA_ENTRIES = 20_000;

export interface ProjectFile {
  /** Contenido analizado; `null` si el YAML está vacío. */
  readonly value?: unknown;
  /** Por qué no se pudo usar, sin citar el contenido. */
  readonly problem?: string;
  /** Ningún otro lector debe abrirlo: analizarlo puede tardar minutos o agotar la memoria. */
  readonly tooLarge?: boolean;
}

/** Recorrido iterativo: un alias de YAML puede formar un ciclo. */
function tooDeep(root: unknown): boolean {
  const pending: Array<[value: unknown, depth: number]> = [[root, 0]];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const [value, depth] = next;
    if (typeof value !== 'object' || value === null) continue;
    if (depth >= MAX_DEPTH) return true;
    for (const child of Object.values(value)) pending.push([child, depth + 1]);
  }
  return false;
}

/** La librería busca las claves repetidas comparándolas todas entre sí: aquí el coste es lineal. */
function checkKeys(root: unknown): 'repeated' | 'crowded' | undefined {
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

const EXHAUSTED: ProjectFile = { problem: 'anida o repite con alias demasiados elementos para analizarlo', tooLarge: true };
/** Como `parserLimit` de `plan.handler.ts`: la librería no da un código fiable y presenta la pila agotada como un error de sintaxis más. */
const isExhausted = (error: unknown): boolean =>
  /^(Maximum call stack size|Excessive alias count)/.test(String((error as { message?: unknown } | undefined)?.message));

/** Como `YAML.parseDocument`, sin dar formato a los errores y parando en el primero que encuentra el analizador. */
function parseYaml(content: string, maxAliasCount: number): ProjectFile {
  const composer = new YAML.Composer({ logLevel: 'error', uniqueKeys: false });
  const [document, ...others] = composer.compose(validTokens(content), true, content.length);
  if (isExhausted(document.errors[0])) return EXHAUSTED;
  const keys = checkKeys(document.contents);
  if (keys === 'crowded') return { problem: `contiene un objeto con más de ${MAX_YAML_KEYS} claves`, tooLarge: true };
  if (keys || others.length || document.errors.length) return { problem: 'no es YAML válido' };
  return { value: document.toJS({ maxAliasCount }) as unknown };
}

/**
 * Lee un archivo del proyecto comprobando el tamaño antes de analizarlo; `undefined` si no existe. Los errores y avisos
 * de la librería YAML citan el contenido: no se muestran.
 */
export function readProjectFile(path: string, format: 'YAML' | 'JSON', maxAliasCount = MAX_ALIASES): ProjectFile | undefined {
  const absolute = join(process.cwd(), path);
  let content: string;
  try {
    const stat = lstatSync(absolute);
    if (!stat.isFile()) return { problem: 'no es un archivo' };
    if (stat.size > MAX_BYTES[format]) {
      return { problem: `supera el tamaño máximo admitido (${format === 'YAML' ? '256 KB' : '8 MB'})`, tooLarge: true };
    }
    content = readFileSync(absolute, 'utf-8');
  } catch (error) {
    return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '') ? undefined : { problem: 'no se puede leer' };
  }
  try {
    const file: ProjectFile = format === 'JSON' ? { value: JSON.parse(content) as unknown } : budget.run(() => parseYaml(content, maxAliasCount));
    return file.problem ? file : tooDeep(file.value) ? { problem: `tiene una estructura demasiado profunda (más de ${MAX_DEPTH} niveles)`, tooLarge: true } : file;
  } catch (error) {
    if (error instanceof OutOfTimeError) return { problem: error.message, tooLarge: true };
    if (isExhausted(error)) return EXHAUSTED;
    return { problem: `no es ${format} válido` };
  }
}

/** El servidor deja de comprobar `.qa/` a partir de este número de entradas, tras un buen rato y sin decir por qué. */
export function assertEntryLimit(): void {
  const pending = [join(process.cwd(), '.qa')];
  let total = 0;
  for (let directory = pending.pop(); directory; directory = pending.pop()) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      total += 1;
      if (entry.isDirectory()) pending.push(join(directory, entry.name));
    }
    if (total > MAX_QA_ENTRIES) {
      throw codedError('project_entry_limit_exceeded', `.qa/ contiene más de ${MAX_QA_ENTRIES} archivos y carpetas\n` +
        'Archiva o borra las que no necesites y repite el comando. Las evidencias de .qa/executions y .qa/reports suelen ser las más numerosas.');
    }
  }
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

/** El texto con el que la herramienta explica un fallo, sin más caracteres de control que los saltos de línea. */
export const toolMessage = (payload: ToolPayload): string | undefined =>
  [payload.mensaje, payload.message, payload.razon].map(text).find(Boolean)?.replace(/[^\P{Cc}\n]/gu, '');

export function toolError(payload: ToolPayload, root: string, tool: string): CliError {
  const code = text(payload.code) ?? 'sin código';
  // `execution_failed` e `internal_tool_error` no dicen nada, y un código que no está en la lista no está documentado.
  if (!Object.hasOwn(ERROR_CODES, code)) {
    return codedError('mcp_tool_failed', `${tool} terminó con un fallo no previsto (${printable(code)}).\n` +
      'El detalle está en los registros de QAP, en el directorio del host.');
  }
  // El texto del servidor le habla al agente («sigue con lo demás»); aquí lo lee una persona.
  if (code === 'sensitive_text_rejected') return codedError(code);
  const detail = toolMessage(payload);
  const unlock = typeof payload.desbloquear_con === 'object' && payload.desbloquear_con !== null
    ? (payload.desbloquear_con as ToolPayload) : {};
  const command = text(unlock.comando)?.replace('<workspace-absoluto>', () => `"${root}"`);
  const message = [
    [code, detail ?? (unlock.descripcion ? undefined : ERROR_CODES[code][1])].filter(Boolean).join(': '),
    text(unlock.descripcion),
    command && `Comando: ${command}`,
  ].filter(Boolean).join('\n');
  const [exitCode] = ERROR_CODES[code];
  return exitCode === ExitCode.DATA_ERROR ? new DataError(message) : new CliError(message, { exitCode });
}

/**
 * Invoca una herramienta de `@qap/mcp` sobre el proyecto actual y devuelve también las respuestas fallidas.
 * El directorio actual se declara como raíz del cliente porque `targetPath` no selecciona workspace.
 * Declararla no la autoriza: eso lo sigue exigiendo el servidor.
 */
export async function requestProjectTool(name: string, args: ToolPayload = {}): Promise<{ payload: ToolPayload; failed: boolean; root: string }> {
  const targetPath = realpathSync(process.cwd());
  const call = () => withLocalQapClient(client => callLocalQapTool(client, name, { targetPath, ...args }), { workspaceRoot: targetPath });
  const response = await yieldProjectGate(async () => {
    const first = await call();
    // Si dos comandos registran a la vez un proyecto nuevo, el segundo recibe este código aunque el permiso exista. Ocurre
    // antes de ejecutar la herramienta y el servidor vuelve a comprobar el permiso: uno realmente revocado falla igual.
    return isFailedResponse(first) && (first.payload as ToolPayload).code === 'capability_access_revoked' ? call() : first;
  });
  return { payload: response.payload as ToolPayload, failed: isFailedResponse(response), root: targetPath };
}

/** Como `requestProjectTool`, pero todo resultado no exitoso lanza. */
export async function callProjectTool(name: string, args: ToolPayload = {}): Promise<ToolPayload> {
  const { payload, failed, root } = await requestProjectTool(name, args);
  if (failed) throw toolError(payload, root, name);
  return payload;
}
