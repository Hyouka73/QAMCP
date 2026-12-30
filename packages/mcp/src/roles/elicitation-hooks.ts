import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { oneLine } from '../form-text.js';

const MAX_BYTES = 1024 * 1024;

/** `undefined`: no se pudo leer, así que no se puede descartar. */
function answersForms(file: string): boolean | undefined {
  try {
    if (statSync(file).size > MAX_BYTES) return undefined;
    const value = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as { hooks?: Record<string, unknown> } | null;
    const hooks = value?.hooks;
    if (!hooks || typeof hooks !== 'object') return false;
    return ['Elicitation', 'ElicitationResult'].some(event => {
      const entries = hooks[event];
      return Array.isArray(entries) ? entries.length > 0 : entries !== undefined && entries !== null;
    });
  } catch { return undefined; }
}

function pluginHooks(directory: string, depth = 4): string[] {
  const own = join(directory, 'hooks', 'hooks.json');
  if (existsSync(own)) return [own];
  if (depth === 0) return [];
  try {
    return readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name !== 'node_modules')
      .flatMap(entry => pluginHooks(join(directory, entry.name), depth - 1));
  } catch { return []; }
}

/**
 * Claude Code permite que un programa conteste los formularios en lugar de la persona. QAP no puede distinguir esa
 * respuesta, solo avisar de que existe. No cubre los hooks definidos dentro de skills y subagentes.
 */
export function elicitationHookWarning(folder: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const config = env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  const managed = process.platform === 'win32' ? join(env.ProgramFiles ?? 'C:\\Program Files', 'ClaudeCode')
    : process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : '/etc/claude-code';
  const files = [
    join(config, 'settings.json'), join(folder, '.claude', 'settings.json'), join(folder, '.claude', 'settings.local.json'),
    join(managed, 'managed-settings.json'), ...pluginHooks(join(config, 'plugins', 'cache')),
  ].filter(existsSync);
  const found = files.filter(file => answersForms(file) === true);
  const unknown = files.filter(file => answersForms(file) === undefined);
  if (!found.length && !unknown.length) return undefined;
  return [
    ...(found.length ? [`Hay un programa configurado que puede contestar los formularios en tu lugar: ${found.join(', ')}. Si no lo pusiste tú, quítalo y retira los permisos.`] : []),
    ...(unknown.length ? [`No se pudo comprobar si algo contesta los formularios en tu lugar: ${unknown.join(', ')}.`] : []),
  ].map(oneLine).join(' ');
}
