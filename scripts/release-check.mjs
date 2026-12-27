/**
 * Release Readiness Verification Script (pnpm release:check)
 *
 * Verificaciones requeridas para publicar @hyouka73/qap-cli, el único paquete que se publica. Requiere `pnpm build` antes.
 * 1. Ausencia de rutas absolutas quemadas en el código fuente.
 * 2. Pruebas de @qap/shared, @qap/reporter, @hyouka73/qap-cli y @qap/mcp. Un paquete que no se encuentra o en el que no
 *    se ejecuta ninguna prueba cuenta como fallo.
 * 3. @qap/mcp es privado: el CLI ya lo incluye en su dist.
 * 4. El paquete del CLI, creado con `pnpm pack` y sin publicar nada: manifiesto y archivos.
 * 5. Ciclo de vida E2E en un sandbox limpio con datos cero.
 */

import { execSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT_DIR = process.cwd();
const CLI_PACKAGE = '@hyouka73/qap-cli';
/** Lo que el CLI busca en su propio paquete al ejecutarse, y lo que npm muestra. */
const CLI_REQUIRED_FILES = [
  'README.md',
  'LICENSE',
  'dist/entrypoint.js',
  'dist/document-evaluation-child.js',
  'dist/template/index.html',
  'dist/assets/dialogs/qap-interactive-dialog.ps1',
  'dist/assets/dialogs/qap-interactive-discovery-dialog.ps1',
  'dist/assets/dialogs/qap-interactive-auth-dialog.ps1',
  'dist/assets/dialogs/qap-interactive-test-dialog.ps1',
  'dist/assets/scripts/qap-authorize-workspace.mjs',
];

console.log('====================================================');
console.log('         QAP - Release Check & Audit                ');
console.log('====================================================\n');

function runStep(title, fn) {
  process.stdout.write(`⏳ [Check] ${title}... `);
  try {
    fn();
    console.log('✔ OK');
  } catch (err) {
    console.log('❌ FALLÓ');
    console.error(`\nDetalles del error en [${title}]:`, err.message || err);
    process.exit(1);
  }
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** Ejecuta una orden y, si falla, conserva el final de su salida: ahí está la causa. */
function run(command, cwd = ROOT_DIR) {
  try {
    execSync(command, { cwd, stdio: 'pipe', encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  } catch (error) {
    const output = `${error.stdout ?? ''}${error.stderr ?? ''}`.trim();
    throw new Error(`${command}\nterminó con código ${error.status ?? error.code}\n${output.slice(-4000)}`, { cause: error });
  }
}

function withTempDir(fn) {
  const directory = mkdtempSync(join(tmpdir(), 'qap-release-check-'));
  try {
    fn(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** pnpm termina con 0 si el filtro no encuentra el paquete, y vitest también si omite todas las pruebas. */
function runTests(packageName) {
  runStep(`Ejecución de tests en ${packageName}`, () => withTempDir((directory) => {
    const report = join(directory, 'vitest.json');
    run(`pnpm --fail-if-no-match --filter ${packageName} run test --reporter=default --reporter=json --outputFile.json="${report}"`);
    const passed = existsSync(report) ? readJson(report).numPassedTests : 0;
    if (!(passed > 0)) throw new Error(`No se ejecutó ninguna prueba en ${packageName}.`);
  }));
}

// 1. Escaneo de rutas absolutas quemadas
runStep('Escaneo de rutas absolutas en código fuente', () => {
  const dirsToScan = [
    join(ROOT_DIR, 'packages', 'cli', 'src'),
    join(ROOT_DIR, 'packages', 'mcp', 'src'),
    join(ROOT_DIR, 'packages', 'shared', 'src'),
  ];

  const absolutePattern = /[A-Za-z]:[\\/](?:Users|Windows|Program Files)|(?:\/home\/[a-zA-Z0-9_-]+|\/Users\/[a-zA-Z0-9_-]+)/;

  function scanDir(dir) {
    if (!existsSync(dir)) return;
    const entries = readdirSync(dir);
    for (const entry of entries) {
      const fullPath = join(dir, entry);
      const stat = statSync(fullPath);
      if (stat.isDirectory()) {
        if (entry !== 'node_modules' && entry !== '.git' && entry !== '__tests__') {
          scanDir(fullPath);
        }
      } else if (entry.endsWith('.ts') || entry.endsWith('.js')) {
        const content = readFileSync(fullPath, 'utf-8');
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          // Ignorar comentarios de documentación
          if (line.includes('*') || line.trim().startsWith('//')) continue;
          if (absolutePattern.test(line)) {
            throw new Error(`Ruta absoluta quemada detectada en ${fullPath}:${i + 1} -> ${line.trim()}`);
          }
        }
      }
    }
  }

  for (const dir of dirsToScan) {
    scanDir(dir);
  }
});

// 2. Pruebas
for (const packageName of ['@qap/shared', '@qap/reporter', CLI_PACKAGE, '@qap/mcp']) runTests(packageName);

// 3. Paquetes que no se publican
runStep('@qap/mcp es privado', () => {
  const manifest = readJson(join(ROOT_DIR, 'packages', 'mcp', 'package.json'));
  if (manifest.name !== '@qap/mcp' || manifest.private !== true || manifest.publishConfig !== undefined) {
    throw new Error('packages/mcp/package.json debe tener "private": true y no tener publishConfig: el CLI ya incluye @qap/mcp.');
  }
});

// 4. Paquete del CLI. Con pnpm: npm deja `workspace:` en el manifiesto.
runStep(`Validación del paquete ${CLI_PACKAGE} (pnpm pack, sin publicar)`, () => withTempDir((directory) => {
  run(`pnpm --fail-if-no-match --filter ${CLI_PACKAGE} pack --pack-destination "${directory}"`);
  const tarballs = readdirSync(directory).filter((name) => name.endsWith('.tgz'));
  if (tarballs.length !== 1) throw new Error(`Se esperaba un tarball y hay ${tarballs.length}.`);
  // Nombre relativo: el tar de Git Bash toma `C:` por el nombre de otro equipo.
  run(`tar -xzf ${tarballs[0]}`, directory);

  const packed = readJson(join(directory, 'package', 'package.json'));
  const { version } = readJson(join(ROOT_DIR, 'packages', 'cli', 'package.json'));
  if (packed.name !== CLI_PACKAGE || packed.version !== version) {
    throw new Error(`El tarball contiene ${packed.name}@${packed.version}; se esperaba ${CLI_PACKAGE}@${version}.`);
  }
  if (JSON.stringify(packed).includes('workspace:')) throw new Error('El manifiesto empaquetado contiene `workspace:`.');
  const internal = Object.keys({ ...packed.dependencies, ...packed.optionalDependencies, ...packed.peerDependencies })
    .filter((name) => name.startsWith('@qap/'));
  if (internal.length > 0) throw new Error(`El paquete depende de paquetes que no se publican: ${internal.join(', ')}.`);
  const missing = CLI_REQUIRED_FILES.filter((file) => !existsSync(join(directory, 'package', file)));
  if (missing.length > 0) throw new Error(`Faltan archivos en el paquete: ${missing.join(', ')}.`);
}));

// 5. Verificación E2E Live en Sandbox aislado
runStep('Prueba E2E Live completa en Sandbox aislado (Zero Prefab)', () => {
  run('node scripts/test-e2e-live.mjs');
});

console.log('\n====================================================');
console.log('  ✔ TODOS LOS CHECKS DE RELEASE PASARON CON ÉXITO   ');
console.log('  El paquete del CLI está listo para publicarse.    ');
console.log('====================================================\n');
