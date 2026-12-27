import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import yaml from 'yaml';

export const MCP_REGISTER_CLIENTS = ['claude-code', 'antigravity', 'cursor', 'claude', 'all'] as const;
export type McpRegisterClient = (typeof MCP_REGISTER_CLIENTS)[number];

export interface RegisterMcpOptions {
  client?: McpRegisterClient;
  dryRun?: boolean;
  /**
   * Registra el servidor con `node <cliEntrypoint>` (build local del monorepo)
   * en lugar de `npx -y @hyouka73/qap-cli@<cliVersion>`.
   */
  local?: boolean;
  /** Versión exacta del CLI que registra. Obligatoria sin `local`: sin ella, npx descargaría `latest`. */
  cliVersion?: string;
  /** Ruta al `entrypoint.js` compilado del CLI. Obligatoria con `local: true`. */
  cliEntrypoint?: string;
  /** Directorio del proyecto a registrar. Por defecto, `process.cwd()`. */
  projectDir?: string;
  /**
   * Home del usuario sobre el que se resuelven las rutas de configuración.
   * Por defecto, `os.homedir()`. Inyectable para pruebas aisladas.
   */
  homeDir?: string;
  /**
   * Variables de entorno usadas para resolver rutas (APPDATA, XDG_CONFIG_HOME).
   * Si se inyecta `homeDir` y no `env`, se usa un entorno vacío para que
   * ninguna ruta pueda escapar al home real.
   */
  env?: NodeJS.ProcessEnv;
  /** Plataforma usada para resolver la ruta de Claude Desktop. Por defecto, `process.platform`. */
  platform?: NodeJS.Platform;
}

interface McpServerEntry {
  type?: 'stdio';
  command: string;
  args: string[];
}

interface McpClientConfig {
  mcpServers?: Record<string, unknown>;
  [key: string]: unknown;
}

interface PathContext {
  homeDir: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
}

interface RegisterTarget {
  name: string;
  filePath: string;
  /** Claude Code exige `"type": "stdio"`; el resto de clientes no lo usa. */
  withStdioType: boolean;
}

export function isMcpRegisterClient(value: string): value is McpRegisterClient {
  return (MCP_REGISTER_CLIENTS as readonly string[]).includes(value);
}

function getCursorConfigPath(ctx: PathContext): string {
  return path.join(ctx.homeDir, '.cursor', 'mcp.json');
}

function getClaudeCodeConfigPath(ctx: PathContext): string {
  return path.join(ctx.homeDir, '.claude.json');
}

function getAntigravityConfigPath(ctx: PathContext): string {
  return path.join(ctx.homeDir, '.gemini', 'antigravity', 'mcp_config.json');
}

function getClaudeConfigPath(ctx: PathContext): string {
  const homedir = ctx.homeDir;
  if (ctx.platform === 'win32') {
    const appData = ctx.env.APPDATA || path.join(homedir, 'AppData', 'Roaming');
    return path.join(appData, 'Claude', 'claude_desktop_config.json');
  } else if (ctx.platform === 'darwin') {
    return path.join(homedir, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  } else {
    const configHome = ctx.env.XDG_CONFIG_HOME || path.join(homedir, '.config');
    return path.join(configHome, 'Claude', 'claude_desktop_config.json');
  }
}

async function readTextIfExists(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

async function getProjectName(rootDir: string): Promise<string> {
  try {
    const content = await readTextIfExists(path.join(rootDir, '.qa', 'project', 'context.yaml'));
    if (content !== null) {
    const doc = yaml.parse(content) as { project_name?: unknown } | null;
      if (typeof doc?.project_name === 'string' && doc.project_name.trim() !== '') {
        return doc.project_name;
      }
    }
  } catch {
    // Fallback silencioso al nombre del directorio base
  }
  return path.basename(rootDir);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Lee la configuración existente del cliente. Si el archivo existe pero no es
 * JSON válido (o no tiene la forma esperada), aborta: nunca se sobrescribe para
 * no perder los otros servidores ni el resto de claves del usuario.
 */
async function readExistingConfig(filePath: string, clientName: string): Promise<McpClientConfig> {
  const raw = await readTextIfExists(filePath);
  if (raw === null || raw.trim() === '') {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(
      `No se pudo interpretar la configuración de ${clientName} (${filePath}). ` +
        'Corrígela manualmente; no se modificó para no perder tus otros servidores.'
    );
  }
  if (!isPlainObject(parsed) || (parsed.mcpServers !== undefined && !isPlainObject(parsed.mcpServers))) {
    throw new Error(
      `La configuración de ${clientName} (${filePath}) no tiene la forma esperada ` +
        '(objeto JSON con "mcpServers" como objeto). No se modificó.'
    );
  }
  return parsed;
}

function resolveTargets(client: McpRegisterClient, ctx: PathContext): RegisterTarget[] {
  const all = client === 'all';
  const targets: RegisterTarget[] = [];
  if (client === 'claude-code' || all) {
    targets.push({ name: 'Claude Code', filePath: getClaudeCodeConfigPath(ctx), withStdioType: true });
  }
  if (client === 'antigravity' || all) {
    targets.push({ name: 'Antigravity', filePath: getAntigravityConfigPath(ctx), withStdioType: false });
  }
  if (client === 'cursor' || all) {
    targets.push({ name: 'Cursor', filePath: getCursorConfigPath(ctx), withStdioType: false });
  }
  if (client === 'claude' || all) {
    targets.push({ name: 'Claude Desktop', filePath: getClaudeConfigPath(ctx), withStdioType: false });
  }
  return targets;
}

function buildLaunchCommand(options: RegisterMcpOptions, rootDir: string): { command: string; args: string[] } {
  if (!options.local) {
    if (typeof options.cliVersion !== 'string' || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(options.cliVersion)) {
      throw new Error('No se conoce la versión del CLI que registra el servidor. Reinstala @hyouka73/qap-cli y repite el comando. No se modificó nada.');
    }
    return { command: 'npx', args: ['-y', `@hyouka73/qap-cli@${options.cliVersion}`, 'mcp', '--project', rootDir] };
  }
  if (!options.cliEntrypoint) {
    throw new Error('--local requiere la ruta al entrypoint compilado del CLI (packages/cli/dist/entrypoint.js).');
  }
  const entrypoint = path.resolve(options.cliEntrypoint);
  if (!existsSync(entrypoint)) {
    throw new Error(
      `No se encontró el CLI compilado en ${entrypoint}. ` +
        'Compílalo primero (p. ej. `pnpm --filter @hyouka73/qap-cli build`) o registra sin --local.'
    );
  }
  return { command: 'node', args: [entrypoint, 'mcp', '--project', rootDir] };
}

export async function registerMcpProject(options: RegisterMcpOptions = {}): Promise<void> {
  const targetClient = options.client ?? 'all';
  if (!isMcpRegisterClient(targetClient)) {
    throw new Error(`Cliente inválido '${String(targetClient)}'. Usa uno de: ${MCP_REGISTER_CLIENTS.join(', ')}.`);
  }
  const ctx: PathContext = {
    homeDir: options.homeDir ?? os.homedir(),
    env: options.env ?? (options.homeDir !== undefined ? {} : process.env),
    platform: options.platform ?? process.platform,
  };
  const rootDir = path.resolve(options.projectDir ?? process.cwd());
  const dryRun = options.dryRun ?? false;
  // Se valida antes de tocar ningún archivo: un --local sin build no escribe nada.
  const launch = buildLaunchCommand(options, rootDir);
  const projectName = await getProjectName(rootDir);
  const serverKey = `qap:${projectName}`;

  // Se leen y validan todas las configuraciones antes de escribir ninguna: con
  // `all`, un archivo corrupto aborta sin dejar el registro a medias.
  const prepared: Array<{ target: RegisterTarget; config: McpClientConfig }> = [];
  for (const target of resolveTargets(targetClient, ctx)) {
    prepared.push({ target, config: await readExistingConfig(target.filePath, target.name) });
  }

  for (const { target, config } of prepared) {
    const serverConfig: McpServerEntry = target.withStdioType
      ? { type: 'stdio', command: launch.command, args: [...launch.args] }
      : { command: launch.command, args: [...launch.args] };
    // Lo que el usuario añadió a la entrada (p. ej. env) se conserva al volver a registrar.
    const current = config.mcpServers?.[serverKey];
    const previous = isPlainObject(current) ? current : {};
    const kept = Object.keys(previous).filter((key) => !Object.hasOwn(serverConfig, key));

    if (dryRun) {
      // Solo la entrada propia: el archivo completo puede contener secretos de
      // otros servidores o claves del usuario. No se escribe nada.
      console.log(`[DRY RUN] Entrada propuesta para ${target.name} (${target.filePath}):`);
      console.log(JSON.stringify({ [serverKey]: serverConfig }, null, 2));
      if (kept.length > 0) console.log(`Se conservan de la entrada actual, sin mostrar su valor: ${kept.join(', ')}.`);
      continue;
    }

    // Inyectar sin destruir otros servidores ni el resto de claves raíz
    config.mcpServers = { ...(config.mcpServers ?? {}), [serverKey]: { ...previous, ...serverConfig } };

    try {
      await mkdir(path.dirname(target.filePath), { recursive: true });
      await writeFile(target.filePath, JSON.stringify(config, null, 2), 'utf8');
      console.log(`✔ Servidor MCP '${serverKey}' registrado en ${target.name} (${target.filePath})`);
    } catch (err) {
      console.error(`[MCP Register] Error al escribir la configuración en ${target.name}:`, err);
      throw err;
    }
  }
}
