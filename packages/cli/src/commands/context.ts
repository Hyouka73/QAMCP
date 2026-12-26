import { redactModuleVariableValue } from '@qap/mcp';

import { CliError } from '../errors.js';
import { callModuleTool, hasQaDirectory } from '../lib/module-tool.js';
import { printable } from '../lib/project-tool.js';

interface ModuleContextPayload {
  description: string;
  base_url: string;
  routes: unknown[];
  /** Sin esquema: objetos, texto o cualquier otro valor que admita YAML. */
  rules: unknown[];
  /** Con el valor ya en texto: por JSON no viajan todos los que admite YAML. */
  variables: Array<{ name: string; value: string }>;
  /** Solo si el servidor omitió algo del archivo. */
  advertencias_archivos?: unknown;
}

interface FileWarning {
  archivo: string;
  motivo: string;
}

/** Lo que el servidor omitió del archivo y por qué. */
function readFileWarnings(value: unknown): FileWarning[] {
  if (!Array.isArray(value)) return [];
  return (value as Array<Partial<FileWarning> | null>).map((item) => ({ archivo: String(item?.archivo), motivo: String(item?.motivo) }));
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
  const { routes, variables } = context;
  // El servidor ya omite las reglas vacías; aquí se repite por si la respuesta viene de uno que no lo hace.
  const rules = context.rules.filter((rule) => rule !== null && rule !== undefined);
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
      const fields = typeof rule === 'object' && rule !== null && !Array.isArray(rule) ? rule as Record<string, unknown> : {};
      const id = (fields.id as string) || 'RULE';
      const desc = (fields.description as string) || (fields.name as string) || JSON.stringify(rule);
      console.log(`  • ${id}: ${desc}`);
    });
  } else {
    console.log('  (No hay reglas registradas)');
  }
  for (const { archivo, motivo } of readFileWarnings(context.advertencias_archivos)) {
    console.log(printable(`  Aviso: ${archivo} ${motivo}.`));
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