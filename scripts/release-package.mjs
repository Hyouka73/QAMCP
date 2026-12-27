/**
 * Contenido permitido en el paquete publicado de @hyouka73/qap-cli (lo usa scripts/release-check.mjs).
 *
 * La lista es cerrada: cualquier otro archivo es un error, porque `files: ["dist"]` publica todo lo que haya en dist y
 * una versión publicada en npm difícilmente se retira. Los fragmentos de código que genera la compilación llevan un
 * hash en el nombre y no se pueden enumerar: se admiten solo los que cargan los puntos de entrada, directamente o a
 * través de otro fragmento. Uno de una compilación anterior no lo carga nadie.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';

import ts from 'typescript';

const ENTRY_POINTS = ['dist/entrypoint.js', 'dist/document-evaluation-child.js'];

/** Lo que el CLI busca en su propio paquete al ejecutarse, y lo que npm muestra. */
export const CLI_PACKAGE_FILES = [
  'package.json',
  'README.md',
  'LICENSE',
  ...ENTRY_POINTS,
  'dist/index.html',
  'dist/template/index.html',
  'dist/assets/dialogs/qap-interactive-dialog.ps1',
  'dist/assets/dialogs/qap-interactive-discovery-dialog.ps1',
  'dist/assets/dialogs/qap-interactive-auth-dialog.ps1',
  'dist/assets/dialogs/qap-interactive-test-dialog.ps1',
  'dist/assets/scripts/qap-authorize-workspace.mjs',
];

/** Rutas, relativas al paquete y con `/`, de los módulos propios que cargan los puntos de entrada. */
function loadedModules(packageDir) {
  const loaded = new Set();
  const pending = [...ENTRY_POINTS];
  while (pending.length > 0) {
    const file = pending.pop();
    if (loaded.has(file)) continue;
    loaded.add(file);
    if (!existsSync(join(packageDir, file))) continue;
    const { importedFiles } = ts.preProcessFile(readFileSync(join(packageDir, file), 'utf8'), true, true);
    for (const { fileName } of importedFiles) {
      if (/^\.\.?\//.test(fileName)) pending.push(posix.join(posix.dirname(file), fileName));
    }
  }
  return loaded;
}

/** Compara un paquete ya extraído con lo permitido. */
export function checkCliPackageFiles(packageDir) {
  const allowed = new Set([...CLI_PACKAGE_FILES, ...loadedModules(packageDir)]);
  const present = readdirSync(packageDir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => posix.join(entry.parentPath.slice(packageDir.length).replaceAll('\\', '/'), entry.name).replace(/^\//, ''));
  return {
    missing: [...allowed].filter((file) => !present.includes(file)).sort(),
    unexpected: present.filter((file) => !allowed.has(file)).sort(),
  };
}
