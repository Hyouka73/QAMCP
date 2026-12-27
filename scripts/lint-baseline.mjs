/**
 * Lint del monorepo contra la línea base (pnpm lint:baseline): es el job de lint del CI.
 *
 * Ejecuta lo mismo que `pnpm lint` (`eslint .`) con salida JSON y falla si el total de errores o de
 * avisos supera el de scripts/lint-baseline.json. La línea base es deuda histórica: solo se baja.
 *
 * También falla si el recuento no es de fiar: eslint se cae (código distinto de 0 y de 1), no deja
 * un informe JSON válido, no analiza ningún archivo, deja algún paquete de packages/* sin analizar
 * en su src/ o no puede leer algún archivo de un src/. Esto último importa porque un archivo que no
 * se puede leer cuenta como un solo error, por muchos que tenga dentro.
 *
 * El lint usa tipos y los paquetes se importan entre sí por sus dist/: antes hay que compilar
 * (pnpm build), o el recuento sale inflado.
 *
 * Uso: node scripts/lint-baseline.mjs
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const PACKAGES_DIR = join(ROOT_DIR, 'packages');
const BASELINE_FILE = join(ROOT_DIR, 'scripts', 'lint-baseline.json');

function fail(message) {
  console.error(`FALLA lint: ${message}`);
  process.exit(1);
}

const isCount = (value) => Number.isInteger(value) && value >= 0;

/** Ejecuta `eslint .` y devuelve el informe; termina el proceso si no hay un informe fiable. */
function runEslint() {
  const require = createRequire(join(ROOT_DIR, 'package.json'));
  const eslint = join(dirname(require.resolve('eslint/package.json')), 'bin', 'eslint.js');
  // A un archivo y no por stdout: lo que escriban eslint o sus plugins no se mezcla con el JSON.
  const outputDir = mkdtempSync(join(tmpdir(), 'qap-lint-'));
  const outputFile = join(outputDir, 'eslint.json');
  let run;
  let text;
  try {
    run = spawnSync(process.execPath, [eslint, '.', '--format', 'json', '--output-file', outputFile], {
      cwd: ROOT_DIR,
      stdio: 'inherit',
    });
    text = existsSync(outputFile) ? readFileSync(outputFile, 'utf8') : '';
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }

  // eslint sale con 1 cuando hay errores de lint y con 2 cuando se cae.
  if (run.error) fail(`eslint no se pudo ejecutar: ${run.error.message}`);
  if (run.status !== 0 && run.status !== 1) fail(`eslint se cayó (código ${run.status ?? run.signal}).`);
  if (!text.trim()) fail('eslint no produjo resultados.');

  let report;
  try {
    report = JSON.parse(text);
  } catch (error) {
    fail(`el informe de eslint no es JSON válido: ${error.message}`);
  }
  const isEntry = (entry) => typeof entry?.filePath === 'string' && Array.isArray(entry.messages)
    && isCount(entry.errorCount) && isCount(entry.warningCount);
  if (!Array.isArray(report) || !report.every(isEntry)) fail('el informe de eslint no tiene el formato esperado.');
  if (report.length === 0) fail('eslint no analizó ningún archivo.');
  return report;
}

const baseline = JSON.parse(readFileSync(BASELINE_FILE, 'utf8'));
if (!isCount(baseline.errors) || !isCount(baseline.warnings)) {
  fail(`${BASELINE_FILE} debe tener "errors" y "warnings" como enteros no negativos.`);
}

const files = runEslint().map((entry) => ({ ...entry, path: relative(ROOT_DIR, entry.filePath).split(sep).join('/') }));

const packages = readdirSync(PACKAGES_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(PACKAGES_DIR, entry.name, 'package.json')))
  .map((entry) => entry.name);
if (packages.length === 0) fail(`no hay paquetes en ${PACKAGES_DIR}.`);

const missing = packages.filter((name) => !files.some(({ path }) => path.startsWith(`packages/${name}/src/`)));
if (missing.length > 0) fail(`paquetes sin analizar: ${missing.map((name) => `packages/${name}`).join(', ')}.`);

const unread = files.filter(({ path, messages }) => /^packages\/[^/]+\/src\//.test(path) && messages.some(({ fatal }) => fatal));
if (unread.length > 0) {
  for (const { path, messages } of unread) console.error(`${path}: ${messages.find(({ fatal }) => fatal).message}`);
  fail(`eslint no pudo analizar ${unread.length} archivo(s) de src/.`);
}

const total = (key) => files.reduce((sum, file) => sum + file[key], 0);
const counts = [
  { label: 'Errores', found: total('errorCount'), limit: baseline.errors },
  { label: 'Avisos', found: total('warningCount'), limit: baseline.warnings },
];

console.log(`Archivos analizados: ${files.length}. Paquetes: ${packages.length}.`);
for (const { label, found, limit } of counts) console.log(`${label}: ${found} (línea base: ${limit}).`);

const exceeded = counts.filter(({ found, limit }) => found > limit);
if (exceeded.length > 0) {
  fail(`${exceeded.map(({ label, found, limit }) => `${found - limit} ${label.toLowerCase()} por encima de la línea base`).join(' y ')}. Ejecuta \`pnpm build\` y \`pnpm lint\` para verlos.`);
}
if (counts.some(({ found, limit }) => found < limit)) {
  console.log('El recuento bajó: conviene bajar scripts/lint-baseline.json para que no vuelva a subir.');
}
