/**
 * Comprobación de tipos de todo el monorepo (pnpm typecheck).
 *
 * Ejecuta `tsc --noEmit -p tsconfig.json` en cada paquete de packages/*, uno tras otro, con el
 * TypeScript que resuelve ese paquete. No se detiene en el primer fallo: recorre todos, dice cuáles
 * fallan y con cuántos errores, y termina con código 1 si alguno falla.
 *
 * Un paquete sin tsconfig.json cuenta como fallo: así ninguno queda fuera sin que se note.
 * Los paquetes se importan entre sí por sus dist/, de modo que antes hay que compilar (pnpm build).
 *
 * Uso: node scripts/typecheck.mjs [carpeta...]   (sin argumentos: todos; p. ej. `auth mcp`)
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const PACKAGES_DIR = join(ROOT_DIR, 'packages');

const all = readdirSync(PACKAGES_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(PACKAGES_DIR, entry.name, 'package.json')))
  .map((entry) => entry.name)
  .sort();

const requested = process.argv.slice(2);
const unknown = requested.filter((name) => !all.includes(name));
if (unknown.length > 0 || all.length === 0) {
  console.error(unknown.length > 0
    ? `Paquetes desconocidos: ${unknown.join(', ')}. Disponibles: ${all.join(', ')}.`
    : `No hay paquetes en ${PACKAGES_DIR}.`);
  process.exit(2);
}
const selected = requested.length > 0 ? all.filter((name) => requested.includes(name)) : all;

function resolveTsc(packageDir) {
  const require = createRequire(join(packageDir, 'package.json'));
  return join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');
}

function check(folder) {
  const packageDir = join(PACKAGES_DIR, folder);
  const { name } = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  const started = Date.now();
  const done = (detail) => ({ folder, name, detail, seconds: (Date.now() - started) / 1000 });

  if (!existsSync(join(packageDir, 'tsconfig.json'))) return done('sin tsconfig.json');
  let tsc;
  try {
    tsc = resolveTsc(packageDir);
  } catch {
    return done('no se encuentra typescript');
  }

  const run = spawnSync(process.execPath, [tsc, '--noEmit', '--pretty', 'false', '-p', 'tsconfig.json'], {
    cwd: packageDir,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  if (output.trim()) console.log(output.trimEnd());
  if (run.error) return done(`tsc no se pudo ejecutar: ${run.error.message}`);
  if (run.status === 0) return done(null);

  const errors = output.split(/\r?\n/).filter((line) => /\berror TS\d+:/.test(line)).length;
  return done(errors > 0 ? `${errors} ${errors === 1 ? 'error' : 'errores'}` : `tsc terminó con código ${run.status ?? run.signal}`);
}

const results = [];
for (const folder of selected) {
  console.log(`\n=== tsc --noEmit · packages/${folder} ===`);
  results.push(check(folder));
}

console.log('\n=== Resumen de tipos ===');
for (const { folder, name, detail, seconds } of results) {
  console.log(`${detail ? 'FALLA' : 'OK   '}  packages/${folder} (${name})  ${seconds.toFixed(1)} s${detail ? `  ${detail}` : ''}`);
}

const failed = results.filter(({ detail }) => detail);
console.log(`\nPaquetes comprobados: ${results.length} de ${all.length}. Sin errores: ${results.length - failed.length}. Con fallos: ${failed.length}.`);
if (failed.length > 0) {
  console.error(`Fallan: ${failed.map(({ folder }) => `packages/${folder}`).join(', ')}.`);
  process.exit(1);
}
