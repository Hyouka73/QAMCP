import { existsSync, mkdirSync, copyFileSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';

function sha256Of(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

/**
 * Respalda el contenido actual de .qa/modules/<moduleName>/ antes de que
 * 'qap update' lo sobrescriba, para que 'qap rollback' tenga algo real
 * que restaurar (S7-008), incluyendo el plan de pruebas del módulo y un
 * manifest.json con el hash SHA-256 de cada archivo respaldado, para que
 * la validación de integridad de 'qap rollback --to <id>' (S75-016)
 * tenga algo real que verificar.
 *
 * Preserva la estructura de subcarpetas original (ej. tests/plan.json),
 * para que 'qap rollback' pueda restaurar cada archivo en su ubicación
 * real dentro de .qa/modules/<moduleName>/.
 */
export class ModuleBackupManager {
  /**
   * Copia los archivos existentes de un módulo a
   * .qa/cache/backups/<moduleName>/<timestamp>/, preservando su ruta
   * relativa original, y genera manifest.json con el hash SHA-256 de
   * cada archivo copiado.
   *
   * El respaldo se publica entero o no se publica: se prepara en una carpeta
   * temporal, cuyo nombre empieza por punto, y se renombra al final. Si algo
   * falla se borra la temporal y se relanza el error. `extraFiles` (ruta
   * relativa -> contenido) viaja en el respaldo sin anotarse en el manifiesto.
   *
   * Devuelve la ruta del backup creado, o null si el módulo no tenía
   * ningún archivo existente que respaldar (nada que perder, nada que
   * respaldar).
   */
  public static backupModule(
    rootDir: string,
    moduleName: string,
    extraFiles: Readonly<Record<string, string>> = {}
  ): string | null {
    const moduleDir = join(rootDir, '.qa', 'modules', moduleName);
    if (!existsSync(moduleDir)) {
      return null;
    }

    const relativeFilesToBackup = [
      'context.yaml',
      'repo-map.json',
      'selectors.json',
      join('tests', 'plan.json'),
    ].filter((f) => existsSync(join(moduleDir, f)));

    if (relativeFilesToBackup.length === 0) {
      return null;
    }

    const moduleBackupsDir = join(rootDir, '.qa', 'cache', 'backups', moduleName);
    const { backupDir, stagingDir } = this.reservePaths(moduleBackupsDir);

    try {
      mkdirSync(stagingDir, { recursive: true });
      const manifestFiles: Record<string, string> = {};

      for (const relativeFile of relativeFilesToBackup) {
        const destPath = join(stagingDir, relativeFile);

        mkdirSync(dirname(destPath), { recursive: true });
        copyFileSync(join(moduleDir, relativeFile), destPath);

        // Clave del manifiesto en formato POSIX, consistente entre plataformas.
        const manifestKey = relativeFile.split('\\').join('/');
        manifestFiles[manifestKey] = sha256Of(destPath);
      }

      for (const [relativeFile, content] of Object.entries(extraFiles)) {
        const destPath = join(stagingDir, relativeFile);
        mkdirSync(dirname(destPath), { recursive: true });
        writeFileSync(destPath, content, 'utf-8');
      }

      writeFileSync(join(stagingDir, 'manifest.json'), JSON.stringify({ files: manifestFiles }, null, 2));
      renameSync(stagingDir, backupDir);
    } catch (error) {
      try {
        rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // Una carpeta temporal huérfana no se lista ni se restaura: importa el primer error.
      }
      throw error;
    }

    return backupDir;
  }

  /** Dos respaldos del mismo milisegundo no pueden compartir identificador: el segundo toma el siguiente libre. */
  private static reservePaths(moduleBackupsDir: string): { backupDir: string; stagingDir: string } {
    for (let time = Date.now(); ; time++) {
      const id = new Date(time).toISOString().replace(/[:.]/g, '-');
      const backupDir = join(moduleBackupsDir, id);
      const stagingDir = join(moduleBackupsDir, `.${id}.tmp`);
      if (!existsSync(backupDir) && !existsSync(stagingDir)) return { backupDir, stagingDir };
    }
  }

  /** Lista los backups disponibles para un módulo, más reciente primero. Omite los que no llegaron a publicarse. */
  public static listBackups(rootDir: string, moduleName: string): string[] {
    const backupsDir = join(rootDir, '.qa', 'cache', 'backups', moduleName);
    if (!existsSync(backupsDir)) {
      return [];
    }
    return readdirSync(backupsDir).filter((name) => !name.startsWith('.')).sort().reverse();
  }
}