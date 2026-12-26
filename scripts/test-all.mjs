/**
 * Pruebas de todo el monorepo (pnpm test:ci): es el paso de pruebas del CI.
 *
 * Ejecuta `pnpm run test` en cada paquete de packages/*, uno tras otro y en orden alfabético de
 * carpeta, con la salida en vivo. No se detiene en el primer fallo: recorre todos, dice cuáles
 * fallan, con qué código y cuánto tardó cada uno, y termina con código 1 si alguno falla.
 *
 * Por qué no `pnpm -r --no-bail test`: cuando un paquete falla, pnpm no ejecuta los que dependen
 * de él, y el estado de esos paquetes queda oculto. Aquí cada paquete se lanza por separado. El
 * orden no cambia el resultado: los paquetes se importan entre sí por sus dist/, de modo que antes
 * hay que compilar (pnpm build).
 *
 * Un paquete sin script test cuenta como fallo: así ninguno queda fuera sin que se note.
 * Un paquete que supera el tope de tiempo se detiene con todo su árbol de procesos y cuenta como
 * fallo, para que un cuelgue no consuma el tiempo de los demás. El tope es de 60 min por paquete y
 * se cambia con QAP_TEST_ALL_TIMEOUT_MIN (minutos; admite decimales).
 *
 * Uso: node scripts/test-all.mjs [carpeta...]   (sin argumentos: todos; p. ej. `shared engine`)
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const PACKAGES_DIR = join(ROOT_DIR, 'packages');
const DEFAULT_TIMEOUT_MIN = 60;
/** Espera tras ordenar la detención de un árbol de procesos antes de darlo por perdido. */
const KILL_GRACE_MS = 30_000;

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

const timeoutMin = Number(process.env.QAP_TEST_ALL_TIMEOUT_MIN ?? DEFAULT_TIMEOUT_MIN);
// setTimeout guarda el retardo en un entero de 32 bits: por encima, Node lo reduce a 1 ms y el paquete se detendría al instante.
const MAX_TIMEOUT_MIN = Math.floor(2_147_483_647 / 60_000);
if (!Number.isFinite(timeoutMin) || timeoutMin <= 0 || timeoutMin > MAX_TIMEOUT_MIN) {
  console.error(`QAP_TEST_ALL_TIMEOUT_MIN debe ser un número de minutos mayor que 0 y no mayor que ${MAX_TIMEOUT_MIN}: "${process.env.QAP_TEST_ALL_TIMEOUT_MIN}".`);
  process.exit(2);
}

/** El paquete en ejecución, para detenerlo si se interrumpe este script. */
let running = null;

function killTree(child) {
  if (process.platform === 'win32') {
    // /T recorre el árbol (cmd, pnpm, vitest, sus workers y navegadores); /F porque no tienen ventana a la que pedir el cierre.
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL'); // el grupo de procesos: el hijo se lanza con detached
  } catch {
    child.kill('SIGKILL');
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (running) killTree(running);
    process.exit(130);
  });
}

function test(folder) {
  const packageDir = join(PACKAGES_DIR, folder);
  const { name, scripts } = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  const started = Date.now();
  const done = (detail, code) => ({ folder, name, detail, code, seconds: (Date.now() - started) / 1000 });

  if (typeof scripts?.test !== 'string' || !scripts.test.trim()) return Promise.resolve(done('sin script test', null));

  return new Promise((resolve) => {
    // pnpm es pnpm.cmd en Windows y Node no lanza un .cmd sin shell. La orden es fija: no se interpola nada.
    const child = spawn('pnpm run test', {
      cwd: packageDir,
      stdio: 'inherit',
      shell: true,
      detached: process.platform !== 'win32',
    });
    running = child;
    let timedOut = false;
    let abandon;

    const finish = (result) => {
      clearTimeout(timer);
      clearTimeout(abandon);
      running = null;
      resolve(result);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      console.error(`\npackages/${folder} superó el tope de ${timeoutMin} min: se detiene su árbol de procesos.`);
      killTree(child);
      abandon = setTimeout(() => {
        child.unref();
        finish(done(`superó el tope de ${timeoutMin} min y no se pudo detener (pid ${child.pid})`, null));
      }, KILL_GRACE_MS);
    }, timeoutMin * 60_000);

    child.on('error', (error) => finish(done(`pnpm no se pudo ejecutar: ${error.message}`, null)));
    child.on('exit', (code, signal) => {
      if (timedOut) finish(done(`superó el tope de ${timeoutMin} min`, code));
      else if (code === 0) finish(done(null, code));
      else finish(done(code === null ? `terminó por la señal ${signal}` : 'pruebas con fallos', code));
    });
  });
}

const results = [];
const startedAll = Date.now();
for (const folder of selected) {
  console.log(`\n=== pnpm run test · packages/${folder} ===`);
  results.push(await test(folder));
}

console.log('\n=== Resumen de pruebas ===');
for (const { folder, name, detail, code, seconds } of results) {
  console.log(`${detail ? 'FALLA' : 'OK   '}  packages/${folder} (${name})  código ${code ?? '-'}  ${seconds.toFixed(1)} s${detail ? `  ${detail}` : ''}`);
}

const failed = results.filter(({ detail }) => detail);
const minutes = ((Date.now() - startedAll) / 60_000).toFixed(1);
console.log(`\nPaquetes probados: ${results.length} de ${all.length} en ${minutes} min. Sin fallos: ${results.length - failed.length}. Con fallos: ${failed.length}.`);
if (failed.length > 0) {
  console.error(`Fallan: ${failed.map(({ folder }) => `packages/${folder}`).join(', ')}.`);
  // exitCode y no exit(): la salida estándar puede ser asíncrona y exit() cortaría el resumen.
  process.exitCode = 1;
}
