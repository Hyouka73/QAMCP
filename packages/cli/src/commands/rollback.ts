import { confirm } from '@inquirer/prompts';

import { DataError, UsageError } from '../errors.js';
import { callModuleTool, hasQaDirectory } from '../lib/module-tool.js';

export interface RollbackCommandOptions {
  to?: string;
  yes?: boolean;
}

interface BackupsPayload {
  module: string;
  /** Del más reciente al más antiguo. El servidor acota la lista; `total` es el número real. */
  backups: string[];
  total: number;
  selected: string;
  /** Vale mientras no cambien ni el respaldo ni el módulo. */
  confirmation_token: string;
}

function printBackups({ module, backups, total, selected }: BackupsPayload): void {
  console.log(`Respaldos de '${module}' (del más reciente al más antiguo):`);
  for (const id of backups) {
    console.log(`  - ${id}${id === selected ? '  (seleccionado)' : ''}`);
  }
  if (backups.length < total) console.log(`Se muestran los primeros ${backups.length} de ${total}.`);
}

export async function handleRollback(targetName?: string, options: RollbackCommandOptions = {}): Promise<void> {
  if (!targetName && !options.to) {
    throw new DataError(
      'Debe especificar un módulo o un identificador de respaldo (ej. "qap rollback <module>" o "qap rollback --to <id>").'
    );
  }
  if (!hasQaDirectory()) {
    throw new DataError(targetName
      ? `No se encontraron respaldos previos para el módulo "${targetName}".`
      : 'No se encontraron directorios de respaldos en el proyecto.');
  }

  // 1. Resolver el módulo y el respaldo, y mostrar los disponibles
  const snapshot = await callModuleTool('qap_project', {
    action: 'module_backups',
    ...(targetName ? { module_key: targetName } : {}),
    ...(options.to ? { backup_id: options.to } : {}),
  }) as unknown as BackupsPayload;
  // `--to ""` (una variable de shell vacía) no es omitir --to: nunca debe restaurar el más reciente.
  if (options.to === '') {
    throw new DataError(`No se encontró el respaldo "" para el módulo "${targetName}".`);
  }
  printBackups(snapshot);

  // 2. Sin --yes hay que confirmar; sin terminal interactiva no se puede preguntar: falla sin restaurar
  if (!options.yes) {
    if (!process.stdin.isTTY) {
      throw new UsageError(
        `No hay una terminal interactiva para confirmar el rollback del módulo "${snapshot.module}" con el respaldo "${snapshot.selected}". ` +
        'Repite el comando con --yes para restaurarlo. No se restauró nada.'
      );
    }
    const proceed = await confirm({
      message: `¿Está seguro de realizar el rollback del módulo '${snapshot.module}' utilizando el respaldo '${snapshot.selected}'?`,
      default: false,
    });
    if (!proceed) {
      console.log('Rollback cancelado por el usuario.');
      return;
    }
  }

  // 3. El servidor valida la integridad, bloquea el módulo y restaura
  await callModuleTool('qap_project', {
    action: 'module_rollback',
    module_key: snapshot.module,
    backup_id: snapshot.selected,
    confirmation_token: snapshot.confirmation_token,
  });
  process.stdout.write(`✔ Rollback completado para el módulo "${snapshot.module}" utilizando el respaldo ${snapshot.selected}.\n`);
  process.exitCode = 0;
}
