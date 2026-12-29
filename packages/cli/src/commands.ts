/**
 * Routing de subcomandos del CLI `qap`.
 *
 * Cada entrada mapea 1:1 con una operación pública de `QAPEngine`
 * (@qap/engine): discover, plan, test, update, report, status, context y
 * runFlow. En esta etapa solo se resuelve el *routing* y el parseo de sus
 * argumentos posicionales; el wiring real con `@qap/engine` se conecta en
 * un ticket posterior, por lo que cada acción lanza `NotImplementedError`.
 *
 * Añadir un subcomando nuevo consiste en agregar una entrada a `COMMANDS`;
 * `registerCommands` se encarga de darlo de alta en el árbol de Commander.
 */

/**
 * Routing de subcomandos del CLI `qap`.
 */

import type { Command } from 'commander';

import { NotImplementedError } from './errors.js';
import { handleClean } from './commands/clean.js';
import { handleAuthAdd, handleAuthList, handleAuthSetSecret, handleAuthRemove, handleAuthTokenVariable, handleAuthImportInventory } from './commands/auth/index.js';
import { handleRun } from './commands/runner/index.js';
import { handleStatus } from './commands/status/index.js';
import { handleContext } from './commands/context.js';
import { handleSearch } from './commands/search.js';
import { handleConfigShow, handleConfigSet } from './commands/config/index.js';
import { handleDiscover } from './commands/discover.js';
import { handleReport } from './commands/report.js';
import { handleInitCommand } from './commands/init.js';
import { handleValidate } from './commands/validate.js';
import { handlePrune,  type PruneCommandOptions } from './commands/prune.js';
import { handleRuntimeReindex } from './commands/reindex.js';
import { handlePlan } from './commands/plan.js';
import { handleMcp, handleMcpRegister } from './commands/mcp.js';
import { handleTest } from './commands/test.js';
import { handleUpdate } from './commands/update.js';
import { handleRollback } from './commands/rollback.js';
import { handleFlowCommand } from './commands/flow.js';

export { handleClean } from './commands/clean.js';
export { handleMcp } from './commands/mcp.js';

interface CommandDefinition {
  /** Nombre del subcomando, p.ej. "test" -> `qap test`. */
  name: string;
  description: string;
  /** Argumentos posicionales en sintaxis Commander, p.ej. "<module>". */
  args?: string;
}

// Mantenemos únicamente los stubs pendientes que aún no tienen implementación real
const COMMANDS: readonly CommandDefinition[] = [];

export function registerCommands(program: Command): void {
  // 1. Registrar el comando `init`
  program
    .command('init')
    .description('Inicializa la estructura .qa/ en el proyecto actual')
    .option('-c, --config <path>', 'Ruta al archivo JSON de configuración para modo silencioso')
    .action(async (options: { config?: string }) => {
      await handleInitCommand(options);
    });

   // 1b. Subcomando 'plan'
  program
    .command('plan <module>')
    .description('Genera la matriz de pruebas del módulo (happy path, BVA y RBAC) con checksum de configuración.')
    .option('--preview', 'Muestra los casos planificados sin escribir archivos')
    .action(async (moduleName: string, options: { preview?: boolean }) => {
      await handlePlan(moduleName, options);
    });

  // 1.1 Registrar comando `clean` (con alias `reset`)
  program
    .command('clean')
    .alias('reset')
    .description('Restablece el proyecto QAP con autorización humana local')
    .option('--preview', 'Muestra el inventario sin borrar')
    .action(async (options: { preview?: boolean }) => {
      await handleClean(options);
    });

  // 2. Grupo de subcomandos 'auth' (Tarea S2-003)
  const authGroup = program
    .command('auth')
    .description('Gestión de perfiles de autenticación y credenciales locales');

  authGroup
    .command('add [profile]')
    .description('Registra un nuevo perfil de autenticación')
    .option('-p, --profile <profile>', 'Nombre del perfil')
    .option('-u, --username <username>', 'Identificador de usuario (requerido para perfiles nuevos)')
    .option('-e, --env <env>', 'Entorno del perfil', 'dev')
    .option('-r, --role <role>', 'Rol asociado al perfil')
    .option('--alias <alias>', 'Alias del perfil')
    .option('--scenario <scenario>', 'Escenario de prueba del perfil')
    .action(async (profileArg?: string, options?: { profile?: string; username?: string; env?: string; role?: string; alias?: string; scenario?: string }) => {
      const targetProfile = options?.profile || profileArg || 'default';
      await handleAuthAdd({
        id: targetProfile,
        ...(options?.username ? { username: options.username } : {}),
        ...(options?.env ? { env: options.env } : {}),
        ...(options?.role ? { role: options.role } : {}),
        ...(options?.alias ? { alias: options.alias } : {}),
        ...(options?.scenario ? { scenario: options.scenario } : {}),
      });
    });

  authGroup
    .command('import <file>')
    .description('Importa un inventario local de cuentas QA (CSV, JSON o XLSX) autorizado por el operador')
    .option('-e, --env <env>', 'Entorno por defecto', 'local')
    .option('--import-passwords', 'Importa contraseñas presentes hacia el llavero seguro local')
    .action(async (file: string, options?: { env?: string; importPasswords?: boolean }) => {
      const res = await handleAuthImportInventory({
        filePath: file,
        operatorAuthorized: true,
        defaults: { env: options?.env ?? 'local' },
        importPasswordsLocally: Boolean(options?.importPasswords),
      });
      console.log(`✔ Perfiles importados: ${res.imported.length} (duplicados omitidos: ${res.skippedDuplicates.length})`);
    });

  authGroup
    .command('list')
    .description('Lista perfiles configurados sin exponer secretos')
    .action(async () => {
      await handleAuthList();
    });

  authGroup
    .command('set-secret <profile>')
    .description('Guarda una credencial mediante el diálogo local de Windows')
    .allowUnknownOption()
    .allowExcessArguments()
    .action(async (profile: string, _options: object, command: Command) => {
      if (command.args.length !== 1 || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(profile)) {
        throw new Error('Usa qap auth set-secret <perfil> y escribe la contraseña en el diálogo local.');
      }
      await handleAuthSetSecret(profile);
    });

  authGroup
    .command('token-variable <profile>')
    .description('Muestra el nombre de la variable de token autorizada para este perfil')
    .action(handleAuthTokenVariable);

  authGroup
    .command('remove [profile]')
    .description('Elimina un perfil del llavero local')
    .option('-p, --profile <profile>', 'Nombre del perfil')
    .action(async (profileArg?: string, options?: { profile?: string }) => {
      const targetProfile = options?.profile || profileArg || 'default';
      await handleAuthRemove(targetProfile);
    });

  // 3. Subcomando 'status' (Soporta módulo opcional para resumen visual)
  program
    .command('status [module]')
    .description('Muestra el estado del proyecto o de un módulo específico')
    .action(async (moduleName?: string) => {
      await handleStatus(moduleName);
    });

  // 3b. Subcomando 'context'
  program
    .command('context <module>')
    .description('Muestra el contexto de un módulo (rutas, reglas, variables)')
    .action(async (moduleName: string) => {
      await handleContext(moduleName);
    });

  // 3c. Subcomando 'search'
  program
    .command('search <query> [module]')
    .description('Busca selectores en los módulos mapeados')
    .action(async (query: string, moduleName?: string) => {
      await handleSearch(query, moduleName);
    });

  // 3d. Subcomando 'run' y grupo 'config'
  program
    .command('run [target]')
    .description('Ejecuta el plan vigente de un modulo mediante QAP MCP')
    .option('-p, --profile <profile>', 'Perfil de autenticación a utilizar')
    .option('--headed', 'Ejecutar en modo con interfaz gráfica')
    .action(async (target?: string, options?: { profile?: string; headed?: boolean }) => {
      await handleRun(target, options);
    });

  program
    .command('test [module]')
    .description('Ejecuta el plan vigente mediante QAP MCP')
    .option('-p, --profile <profile>', 'Perfil de autenticacion autorizado')
    .option('--tags <tags>', 'Lista de tags separados por coma (ej. smoke,regression)')
    .option('--case <caseId>', 'Ejecuta un unico caso por su id')
    .option('--shard <shard>', 'Particiona la ejecucion en formato "i/n" (ej. 1/3)')
    .option('--retries <n>', 'Numero de reintentos para casos fallidos')
    .option('--headed', 'Ejecuta con interfaz grafica visible')
    .option('--fail-fast', 'Detiene la ejecucion en el primer caso fallido')
    .option('--from-diff', 'Ejecuta solo los modulos afectados por cambios de Git respecto a la rama base')
    .option('--force-unlock', 'Libera forzadamente el lock del módulo (o todos) antes de ejecutar')
    .action(async (moduleArg: string | undefined, options: import('./commands/test.js').TestCommandOptions) => {
      await handleTest(moduleArg, options);
    });

  program 
    .command('discover [name]')
    .description('Documenta un módulo de qap_discover sin navegar')
    .option('--phase <phase>', 'Fase a ejecutar: interview | repo-map', 'interview')
    .option('--amend', 'Corrige campos específicos de un módulo ya documentado, sin re-escaneo')
    .action(async (name: string | undefined, options: { phase?: string; amend?: boolean }) => {
      await handleDiscover(name, options);
    });

    // Subcomando 'update'
  program
    .command('update [module]')
    .description('Actualiza un módulo con diff de selectores, respaldo previo y recálculo de hash')
    .option('-y, --yes', 'Aplica los cambios sin pedir confirmación (obligatorio para aplicar si no hay terminal interactiva)')
    .option('--dry-run', 'Muestra el diff sin modificar archivos')
    .option('--force', 'Ignora la protección manually_edited: true')
    .action(async (moduleName?: string, options?: { yes?: boolean; dryRun?: boolean; force?: boolean }) => {
      await handleUpdate(moduleName, options);
    });

    // Subcomando 'rollback'
  program
    .command('rollback [module]')
    .description('Restaura un módulo a un respaldo previo desde .qa/cache/backups/')
    .option('--to <id>', 'Identificador (timestamp) del respaldo a restaurar')
    .option('-y, --yes', 'Restaura sin pedir confirmación (obligatorio si no hay terminal interactiva)')
    .action(async (moduleName?: string, options?: { to?: string; yes?: boolean }) => {
      await handleRollback(moduleName, options);
    });

  const configGroup = program
    .command('config')
    .description('Gestiona la configuración del proyecto QA');

  configGroup
    .command('show')
    .description('Muestra la configuración activa')
    .action(async () => {
      await handleConfigShow();
    });

  configGroup
    .command('set <key> <value>')
    .description('Establece un valor de configuración')
    .action(async (key: string, value: string) => {
      await handleConfigSet(key, value);
    });

  // 4. Subcomandos 'report' y 'serve'
  program
    .command('report [module]')
    .description('Genera el reporte de una ejecución, o de la última de un módulo, o levanta el visor interactivo con --serve')
    .option('-s, --serve', 'Inicia el servidor web interactivo del Knowledge Graph y visor de memoria')
    .option('-p, --port <port>', 'Puerto en el que escuchará el servidor web (por defecto: 9280)', '9280')
    .option('-f, --format <format>', 'Formato de reporte estático: html, json, markdown o junit (por defecto: html)')
    .action(async (moduleArg?: string, options?: { serve?: boolean; port?: string | number; format?: string }) => {
      await handleReport(moduleArg, options);
    });

  program
    .command('serve')
    .description('Inicia el servidor web interactivo del Knowledge Graph en http://127.0.0.1:9280')
    .option('-p, --port <port>', 'Puerto en el que escuchará el servidor web (por defecto: 9280)', '9280')
    .action(async (options?: { port?: string | number }) => {
      await handleReport(undefined, { ...options, serve: true });
    });

  // 5. Subcomando 'validate'
  program
    .command('validate [path]')
    .description('Valida estáticamente las definiciones (.qa/definitions/), schemas y ciclos del DAG')
    .action(async (targetPath?: string) => {
      await handleValidate(targetPath);
    });

 // 6. Subcomando 'prune'
   program
     .command('prune')
     .description('Elimina ejecuciones, capturas temporales y logs obsoletos')
     .option('--older-than-days <dias>', 'Antigüedad máxima en días (por defecto: 30 para las corridas, sin límite para las ejecuciones)')
     .option('--max-bytes <bytes>', 'Cuota de runtime/runs; purga solo videos/trazas y preserva registros y pinned')
     .option('--max-entries <entradas>', 'Número máximo de corridas sin fijar y de ejecuciones a conservar (por defecto: sin límite)')
     .option('--include-screenshots', 'Incluir purga de capturas de pantalla de artefactos')
     .option('--only-discovery-images', 'Elimina solo las imágenes de las secciones exploradas; no poda nada más')
     .option('--include-hashes', 'Incluir purga de snapshots DOM antiguos en caché')
     .option('--dry-run', 'Audita sin cambiar el proyecto; SQLite se inspecciona en copia temporal')
     .action(async (options: PruneCommandOptions) => {
       await handlePrune(options);
     });

  // 7. Grupo 'runtime' con 'reindex'
  const runtimeGroup = program
    .command('runtime')
    .description('Gestión del almacenamiento runtime local');

  runtimeGroup
    .command('reindex [dir]')
    .description('Reconstruye íntegramente la base de datos qap.sqlite desde run.json')
    .action(async (dir?: string) => {
      await handleRuntimeReindex(dir);
    });

     // 7.1. Subcomando 'mcp' para iniciar el servidor MCP sobre Stdio
  const mcpCmd = program
    .command('mcp')
    .description('Inicia el servidor MCP de QAP sobre transporte Stdio para Cursor, Claude y Antigravity')
    .option('--project <dir>', 'Directorio raíz del proyecto sobre el que opera el servidor')
    .action(async (options: { project?: string }) => {
      await handleMcp(options);
    });

  mcpCmd
    .command('register')
    .description('Registra el proyecto actual como servidor MCP en Claude Code, Antigravity, Cursor y/o Claude Desktop')
    .option('--client <client>', 'Cliente objetivo: claude-code, antigravity, cursor, claude o all', 'all')
    .option('--local', 'Usa el CLI compilado del monorepo (node packages/cli/dist/entrypoint.js) en lugar de npx')
    .option('--dry-run', 'Muestra solo la entrada propuesta del servidor QAP sin modificar archivos')
    .action(async (options: { client?: string; dryRun?: boolean; local?: boolean }) => {
      await handleMcpRegister(options);
    });

  // 7.5 Comando `flow` (S82-004) + alias compatible `qap flow <name>` (P1)
  type FlowCliOptions = { env?: string; tags?: string; headed?: boolean; all?: boolean };

  const flowCmd = program
    .command('flow')
    .argument('<name>', 'Nombre del flujo a ejecutar (alias compatible de run)')
    .description('Inspecciona flujos multimódulo. La ejecución está deshabilitada.')
    .option('--env <env>', 'Entorno de ejecución')
    .option('--tags <tags>', 'Etiquetas separadas por coma')
    .option('--headed', 'Navegador visible')
    .action(async (name: string, options: FlowCliOptions) => {
      await handleFlowCommand('run', name, options);
    });

  flowCmd
    .command('run <name>')
    .description('Ejecuta un flujo desde cero.')
    .option('--env <env>', 'Entorno de ejecución')
    .option('--tags <tags>', 'Etiquetas separadas por coma')
    .option('--headed', 'Navegador visible')
    .action(async (name: string, options: FlowCliOptions) => {
      await handleFlowCommand('run', name, { ...flowCmd.opts<FlowCliOptions>(), ...options });
    });

  flowCmd
    .command('resume <name>')
    .description('Reanuda un flujo desde su último checkpoint.')
    .option('--env <env>', 'Entorno de ejecución')
    .option('--tags <tags>', 'Etiquetas separadas por coma')
    .option('--headed', 'Navegador visible')
    .action(async (name: string, options: FlowCliOptions) => {
      await handleFlowCommand('resume', name, { ...flowCmd.opts<FlowCliOptions>(), ...options });
    });

  flowCmd
    .command('list')
    .description('Lista los flujos del proyecto.')
    .action(async () => {
      await handleFlowCommand('list');
    });

  flowCmd
    .command('validate [name]')
    .description('Valida la definición de un flujo (o todos con --all).')
    .option('--all', 'Valida todos los flujos')
    .action(async (name: string | undefined, options: FlowCliOptions) => {
      await handleFlowCommand('validate', name, options);
    });

  flowCmd
    .command('debug <name>')
    .description('Muestra el estado y el checkpoint de un flujo.')
    .action(async (name: string) => {
      await handleFlowCommand('debug', name);
    });

  // 8. Registrar los comandos placeholders restantes
  for (const definition of COMMANDS) {
    const subcommand = program.command(definition.name).description(definition.description);

    if (definition.args) {
      subcommand.arguments(definition.args);
    }

    subcommand.action(() => {
      throw new NotImplementedError(definition.name);
    });
  }
}
