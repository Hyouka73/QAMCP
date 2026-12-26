import { join } from 'node:path';

import { confirm } from '@inquirer/prompts';

import { CliError, DataError, UsageError } from '../errors.js';
import { callModuleTool, hasQaDirectory } from '../lib/module-tool.js';
import { printable, type ToolPayload } from '../lib/project-tool.js';

export interface UpdateCommandOptions {
  /** Aplica los cambios sin pedir confirmación. Sin terminal interactiva es obligatorio para aplicar. */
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
  /** Archivos de la vista `default` que QAP seguirá leyendo en lugar de los que se actualizan. */
  shadowed_by?: unknown;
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

function printShadowingViews(views: unknown): void {
  if (!Array.isArray(views)) return;
  for (const view of views as unknown[]) {
    if (typeof view === 'string') console.log(printable(`Aviso: ${view} tiene prioridad sobre el archivo que se actualiza; QAP seguirá leyendo la vista.`));
  }
}

const isDiffEntry = (value: unknown): value is DiffEntry => {
  const entry = value as Partial<DiffEntry> | null;
  return typeof entry === 'object' && entry !== null &&
    typeof entry.field === 'string' && typeof entry.before === 'string' && typeof entry.after === 'string';
};

/** Tras un fallo de la aplicación: dónde está el respaldo y, si el servidor lo dice, qué cambios llegaron a escribirse. */
function printIncomplete(payload: ToolPayload): void {
  printBackup(payload);
  const { applied, pending } = payload;
  if (!Array.isArray(applied) || !Array.isArray(pending)) return;
  const written = (applied as unknown[]).filter(isDiffEntry);
  console.log(`Cambios escritos antes del fallo (${written.length} de ${applied.length + pending.length})${written.length === 0 ? ': ninguno.' : ':'}`);
  for (const { field } of written) console.log(`  - ${field}`);
}

/** Cuántas entradas del diff mostrado confirma el servidor, en la misma posición y con los mismos valores. */
function countConfirmed(shown: DiffEntry[], applied: unknown[]): number {
  return shown.filter(({ field, before, after }, index) => {
    const entry = applied[index];
    return isDiffEntry(entry) && entry.field === field && entry.before === before && entry.after === after;
  }).length;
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
  const { diff: diffs, confirmation_token, shadowed_by: shadowingViews } = preview as unknown as UpdatePreview;
  printProtectedFiles(preview);

  console.log(`\n=== Diff para el módulo '${moduleName}' ===`);
  if (diffs.length === 0) {
    console.log('  Sin cambios que aplicar: el módulo ya está sincronizado (o sus cambios están en archivos protegidos).');
    return;
  }
  printDiff(diffs);
  printShadowingViews(shadowingViews);
  console.log('');

  if (options.dryRun) {
    console.log(`[DRY RUN] ${diffs.length} campo(s) cambiarían. Ningún archivo fue modificado.`);
    return;
  }

  // Sin --yes hay que confirmar; sin terminal interactiva no se puede preguntar: falla sin aplicar ni respaldar.
  // Va después del diff y de --dry-run: una simulación o un módulo ya sincronizado no necesitan confirmación.
  if (!options.yes) {
    if (!process.stdin.isTTY) {
      throw new UsageError(
        `No hay una terminal interactiva para confirmar la actualización del módulo '${moduleName}' (${diffs.length} cambio(s)). ` +
        'Repite el comando con --yes para aplicarla, o con --dry-run para ver solo el diff. No se modificó nada.'
      );
    }
    const proceed = await confirm({
      message: `¿Aplicar estos ${diffs.length} cambio(s) a '${moduleName}'?`,
      default: false,
    });
    if (!proceed) {
      console.log('Actualización cancelada por el usuario.');
      return;
    }
  }

  const applied = await callModuleTool('qap_project', { action: 'module_update_apply', ...target, confirmation_token }, printIncomplete);
  printBackup(applied);
  // El éxito se anuncia solo si el servidor confirma, uno por uno, los cambios que se mostraron.
  const confirmed = Array.isArray(applied.applied) ? applied.applied as unknown[] : [];
  const matching = countConfirmed(diffs, confirmed);
  if (matching !== diffs.length || confirmed.length !== diffs.length) {
    const unexpected = confirmed.length > diffs.length ? ` y ${confirmed.length - diffs.length} que no se mostraron` : '';
    const restore = typeof applied.backup_id === 'string'
      ? ` Restaura el estado anterior con 'qap rollback ${moduleName} --to ${applied.backup_id}'.` : '';
    throw new CliError(`La actualización del módulo '${moduleName}' no coincide con la vista previa: ` +
      `el servidor confirmó ${matching} de ${diffs.length} cambio(s)${unexpected}.${restore}`);
  }
  console.log(`✔ Módulo '${moduleName}' actualizado (${diffs.length} campo(s) aplicados). Hash semántico recalculado.`);
}
