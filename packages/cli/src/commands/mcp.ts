import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MCP_REGISTER_CLIENTS, isMcpRegisterClient, registerMcpProject, startMcpServer } from '@qap/mcp';

import { CLI_VERSION } from '../version.js';

const CLI_PACKAGE_NAME = '@hyouka73/qap-cli';

/**
 * Inicia el servidor MCP de QAP sobre transporte Stdio para comunicación con
 * Cursor, Claude Desktop y Antigravity. Con --project opera sobre ese directorio.
 */
export async function handleMcp(options: { project?: string } = {}): Promise<void> {
  if (options.project) {
    const projectDir = resolve(options.project);
    if (!existsSync(projectDir)) {
      console.error(`El directorio del proyecto no existe: ${projectDir}`);
      process.exit(66); // POSIX EX_NOINPUT
    }
    process.chdir(projectDir);
  }
  await startMcpServer();
}

/**
 * Resuelve `<raíz de @hyouka73/qap-cli>/dist/entrypoint.js` subiendo desde este
 * módulo hasta el package.json del CLI. Funciona tanto desde `dist/` (bundle)
 * como desde `src/commands/` (tsx/vitest). No valida existencia: lo hace
 * `registerMcpProject` para dar un error claro si falta compilar.
 */
export function resolveLocalCliEntrypoint(fromUrl: string = import.meta.url): string {
  let dir = dirname(fileURLToPath(fromUrl));
  for (;;) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest)) {
      try {
        const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown };
        if (pkg.name === CLI_PACKAGE_NAME) {
          return join(dir, 'dist', 'entrypoint.js');
        }
      } catch {
        // package.json ilegible: se sigue subiendo
      }
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(`No se pudo localizar el paquete ${CLI_PACKAGE_NAME} para resolver --local.`);
    }
    dir = parent;
  }
}

/**
 * Registra dinámicamente el proyecto en Claude Code, Antigravity, Cursor y/o Claude Desktop.
 * `moduleUrl` fija desde dónde se localiza el CLI compilado con `--local`; las pruebas lo inyectan
 * para no depender de que este repositorio esté compilado.
 */
export async function handleMcpRegister(
  options: { client?: string; dryRun?: boolean; local?: boolean },
  moduleUrl: string = import.meta.url,
): Promise<void> {
  const client = options.client ?? 'all';
  if (!isMcpRegisterClient(client)) {
    console.error(`Cliente inválido '${client}'. Usa uno de: ${MCP_REGISTER_CLIENTS.join(', ')}.`);
    process.exitCode = 1;
    return;
  }
  try {
    await registerMcpProject({
      client,
      dryRun: options.dryRun === true,
      local: options.local === true,
      ...(options.local === true ? { cliEntrypoint: resolveLocalCliEntrypoint(moduleUrl) } : { cliVersion: CLI_VERSION }),
    });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
