import { redactModuleVariableValue } from '@qap/mcp';

import { CliError } from '../errors.js';
import { callModuleTool, hasQaDirectory } from '../lib/module-tool.js';

interface ModuleContextPayload {
  description: string;
  base_url: string;
  routes: unknown[];
  rules: Array<Record<string, unknown>>;
  /** Con el valor ya en texto: por JSON no viajan todos los que admite YAML. */
  variables: Array<{ name: string; value: string }>;
}

function asDisplayString(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return fallback;
}

export async function handleContext(moduleName: string): Promise<void> {
  if (!moduleName || !hasQaDirectory()) {
    throw new CliError(`El módulo '${moduleName}' no existe en .qa/modules/`);
  }

  const context = await callModuleTool('qap_project', { action: 'module_context', module_key: moduleName }) as unknown as ModuleContextPayload;
  const { routes, rules, variables } = context;
  const description = context.description || 'Sin descripción';
  const baseUrl = context.base_url || 'N/A';

  console.log(`\n=== Contexto del Módulo: ${moduleName} ===`);
  console.log(`Descripción: ${description}`);
  console.log(`URL Base: ${baseUrl}\n`);

  console.log(`--- Rutas (${routes.length}) ---`);
  if (routes.length > 0) {
    routes.forEach((route) => {
      if (typeof route === 'string') {
        console.log(`  • ${route}`);
      } else if (typeof route === 'object' && route !== null) {
        const r = route as Record<string, unknown>;
                console.log(`  • [${asDisplayString(r.alias, 'ruta')}] ${asDisplayString(r.path, JSON.stringify(r))}`);
      }
    });
  } else {
    console.log('  (No hay rutas registradas)');
  }

  console.log(`\n--- Reglas de Negocio / Prerrequisitos (${rules.length}) ---`);
  if (rules.length > 0) {
    rules.forEach((rule) => {
      const id = (rule.id as string) || 'RULE';
      const desc = (rule.description as string) || (rule.name as string) || JSON.stringify(rule);
      console.log(`  • ${id}: ${desc}`);
    });
  } else {
    console.log('  (No hay reglas registradas)');
  }

  console.log(`\n--- Variables ---`);
  if (variables.length > 0) {
    variables.forEach(({ name, value }) => {
      console.log(`  • ${name}: ${redactModuleVariableValue(name, value)}`);
    });
  } else {
    console.log('  (No hay variables definidas)');
  }
  console.log('───────────────────────────────────────────────\n');
}