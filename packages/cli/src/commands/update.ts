import { join } from 'node:path';

import { confirm } from '@inquirer/prompts';

import { DataError } from '../errors.js';
import { callModuleTool, hasQaDirectory } from '../lib/module-tool.js';
import type { ToolPayload } from '../lib/project-tool.js';

export interface UpdateCommandOptions {
  /** Aplica los cambios sin pedir confirmación. */
  yes?: boolean;
  /** Muestra el diff y termina sin modificar archivos. */
  dryRun?: boolean;
  /** Ignora la protección `manually_edited: true`. */
  force?: boolean;
  /** Reservado: la tarea S75-015 no define su comportamiento. */
  phase?: string;
  /** @deprecated Sin efecto: ahora se pide confirmación siempre, salvo con --yes. */
  interactive?: boolean;
  /** @deprecated Sin efecto: ahora se pide confirmación siempre, salvo con --yes. */
  diff?: boolean;
}

interface DiffEntry {
  field: string;
  before: string;
  after: string;
}

interface UpdatePreview {
  diff: DiffEntry[];
  /** Solo si hay diferencias. Vale mientras no cambien los archivos que se compararon. */
  confirmation_token?: string;
}

function printDiff(diffs: DiffEntry[]): void {
  for (const d of diffs) {
    console.log(`  ${d.field}:`);
    console.log(`    - antes: ${d.before || '(vacío)'}`);
    console.log(`    - nuevo: ${d.after || '(vacío)'}`);
  }
}

function printProtectedFiles({ protected_files: files }: ToolPayload): void {
  if (!Array.isArray(files) || files.length === 0) return;
  console.log(`Archivos con 'manually_edited: true' (se omiten, usa --force para incluirlos):`);
  for (const file of files as string[]) {
    console.log(`  - ${file}`);
  }
}

function printBackup({ backup_path: path }: ToolPayload): void {
  if (typeof path === 'string') console.log(`Respaldo creado en: ${join(process.cwd(), ...path.split('/'))}`);
}

export async function handleUpdate(moduleName?: string, options: UpdateCommandOptions = {}): Promise<void> {
  if (!moduleName) {
    throw new DataError('Debe especificar un módulo para actualizar (ej. "qap update <module>").');
  }
  if (!hasQaDirectory()) {
    throw new DataError(`El módulo '${moduleName}' no existe en el almacenamiento.`);
  }

  // Las dos llamadas deben decir lo mismo: el token no autoriza a incluir archivos que la vista previa dejó fuera.
  const target = { module_key: moduleName, include_protected: Boolean(options.force) };
  const preview = await callModuleTool('qap_project', { action: 'module_update_preview', ...target }, printProtectedFiles);
  const { diff: diffs, confirmation_token } = preview as unknown as UpdatePreview;
  printProtectedFiles(preview);

  console.log(`\n=== Diff para el módulo '${moduleName}' ===`);
  if (diffs.length === 0) {
    console.log('  Sin cambios que aplicar: el módulo ya está sincronizado (o sus cambios están en archivos protegidos).');
    return;
  }
  printDiff(diffs);
  console.log('');

  if (options.dryRun) {
    console.log(`[DRY RUN] ${diffs.length} campo(s) cambiarían. Ningún archivo fue modificado.`);
    return;
  }

  if (!options.yes) {
    const proceed = await confirm({
      message: `¿Aplicar estos ${diffs.length} cambio(s) a '${moduleName}'?`,
      default: false,
    });
    if (!proceed) {
      console.log('Actualización cancelada por el usuario.');
      return;
    }
  }

  const applied = await callModuleTool('qap_project', { action: 'module_update_apply', ...target, confirmation_token }, printBackup);
  printBackup(applied);
  console.log(`✔ Módulo '${moduleName}' actualizado (${String(applied.applied_count)} campo(s) aplicados). Hash semántico recalculado.`);
}
