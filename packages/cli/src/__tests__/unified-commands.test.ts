import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { acquireProjectOperation, resetHostDirectory } from '@qap/mcp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CliError, ExitCode } from '../errors.js';
import { MODULE_ERROR_CODES } from '../lib/module-tool.js';
import { createProgram } from '../program.js';

import { authorizeProject, makeProject } from './helpers/authorized-project.js';

const { confirm } = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@inquirer/prompts', () => ({ confirm }));

const ENTRYPOINT = fileURLToPath(new URL('../entrypoint.ts', import.meta.url));
const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const DOCUMENT = fileURLToPath(new URL('../../docs/mcp-unification.md', import.meta.url));

const MODULE = '.qa/modules/checkout';
const BACKUPS = '.qa/cache/backups/checkout';
const CONTEXT = "_version: '2'\nmodule: checkout\ndescription: original\nbaseUrl: https://tienda.example.com\ntags: [old]\nbase_route: /viejo\nroutes: [/checkout]\nvariables: {usuario: ana}\n";
/** Un caso de cada comando que lee o escribe de verdad si la carpeta está autorizada. */
const COMMANDS = [
  ['context', 'checkout'], ['search', 'email'], ['update', 'checkout', '--yes'], ['rollback', 'checkout', '--yes'], ['prune', '--max-entries', '1'],
];

/** Contra el servidor real de `@qap/mcp`, sin sustituir nada salvo la pregunta al usuario. */
describe('comandos unificados sobre el servidor local', () => {
  const original = process.cwd();
  let root: string;
  let output: string;

  const write = (path: string, content: string, ageDays = 0): void => {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
    if (ageDays) {
      const when = new Date(Date.now() - ageDays * 86_400_000);
      utimesSync(target, when, when);
    }
  };
  const read = (path: string): string => readFileSync(join(root, path), 'utf8');
  const sha256 = (content: string): string => createHash('sha256').update(content).digest('hex');
  /** Toda la carpeta: rutas y contenido. */
  const tree = (): Record<string, string> => Object.fromEntries(readdirSync(root, { withFileTypes: true, recursive: true }).map((entry) => {
    const path = join(entry.parentPath, entry.name);
    return [path.slice(root.length + 1), entry.isFile() ? readFileSync(path, 'base64') : ''];
  }));
  /** Lo que imprime el comando, y el código con el que terminaría el ejecutable. */
  const qap = async (...args: string[]): Promise<{ code: number; output: string; error?: string }> => {
    output = '';
    try {
      await createProgram().parseAsync(args, { from: 'user' });
      return { code: 0, output };
    } catch (error) {
      return { code: error instanceof CliError ? error.exitCode : ExitCode.GENERAL_ERROR, output, error: (error as Error).message };
    }
  };

  beforeEach(() => {
    root = makeProject('qap-unificados-');
    process.chdir(root);
    confirm.mockReset();
    vi.spyOn(console, 'log').mockImplementation((line: string) => { output += `${line}\n`; });
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => { output += String(text); return true; });
    write(`${MODULE}/context.yaml`, CONTEXT);
    write(`${MODULE}/selectors.json`, JSON.stringify({ selectors: { email: '#old-email' } }));
    write('.qa/cache/discover/checkout.module.json', JSON.stringify({ name: 'checkout', path: '/nuevo', description: 'nueva', tags: ['nuevo'],
      cases: [], context: { inputs: [{ key: 'email', selector: '#new-email' }] } }));
    write(`${BACKUPS}/2026-01-10T09-00-00-000Z/context.yaml`, 'module: checkout\ndescription: respaldada\n');
    write('.qa/executions/vieja.json', '{}', 10);
    write('.qa/executions/nueva.json', '{}', 1);
    write('.qa/cache/history/checkout.jsonl', '{"execution_id":"vieja"}\n{"execution_id":"nueva"}\n');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    process.chdir(original);
    rmSync(root, { recursive: true, force: true });
  });

  describe('en una carpeta autorizada', () => {
    beforeEach(() => { authorizeProject(root); });

    it('context muestra el módulo sin escribir en el proyecto', async () => {
      const before = tree();
      expect(await qap('context', 'checkout')).toEqual({ code: 0, output: `
=== Contexto del Módulo: checkout ===
Descripción: original
URL Base: https://tienda.example.com

--- Rutas (1) ---
  • /checkout

--- Reglas de Negocio / Prerrequisitos (0) ---
  (No hay reglas registradas)

--- Variables ---
  • usuario: ana
───────────────────────────────────────────────

` });
      expect(tree()).toEqual(before);
    });

    it('context redacta de extremo a extremo las variables sensibles del módulo', async () => {
      const secrets = ['Clave-E2E-9001', 'tok_e2e_9002', 'BearerTokE2E9003', ['sk', 'test', 'fixtureE2e9004'].join('_')];
      write(`${MODULE}/context.yaml`, [
        "_version: '2'",
        'module: checkout',
        'description: pagos con variables sensibles',
        'baseUrl: https://tienda.example.com',
        'routes: [/checkout]',
        'variables:',
        '  usuario: ana',
        '  moneda: MXN',
        `  password: "${secrets[0]}"`,
        `  api_token: "${secrets[1]}"`,
        `  cabecera: "Bearer ${secrets[2]}"`,
        `  llave_externa: "${secrets[3]}"`,
        '',
      ].join('\n'));
      const before = tree();

      const res = await qap('context', 'checkout');

      expect(res.code).toBe(0);
      for (const secret of secrets) {
        expect(res.output).not.toContain(secret);
      }
      expect(res.output).toContain([
        '--- Variables ---',
        '  • usuario: ana',
        '  • moneda: MXN',
        '  • password: [REDACTED]',
        '  • api_token: [REDACTED]',
        '  • cabecera: [REDACTED]',
        '  • llave_externa: [REDACTED]',
      ].join('\n'));
      expect(tree()).toEqual(before);
    });

    it('context omite una regla vacía, avisa y redacta de extremo a extremo', async () => {
      const secrets = ['Clave-G2-9101', 'BearerTokG2x9102'];
      write(`${MODULE}/context.yaml`, [
        'description: pagos con una regla vacía',
        'rules:',
        '  -',
        '  - { id: R1, description: ok }',
        'variables:',
        '  usuario: ana',
        `  password: "${secrets[0]}"`,
        `  cabecera: "Bearer ${secrets[1]}"`,
        '',
      ].join('\n'));
      const before = tree();

      const res = await qap('context', 'checkout');

      expect(res).toMatchObject({ code: 0, output: expect.stringContaining([
        '--- Reglas de Negocio / Prerrequisitos (1) ---',
        '  • R1: ok',
        `  Aviso: ${MODULE}/context.yaml 'rules' tiene 1 elemento(s) vacío(s), que se omiten.`,
        '',
        '--- Variables ---',
        '  • usuario: ana',
        '  • password: [REDACTED]',
        '  • cabecera: [REDACTED]',
        '',
      ].join('\n')) as string });
      for (const secret of secrets) expect(res.output).not.toContain(secret);
      expect(tree()).toEqual(before);
    });

    it('context prefiere la vista por defecto y admite variables en lista o una raíz que no es un objeto', async () => {
      write(`${MODULE}/views/default/context.yaml`, 'description: de la vista\nvariables: [uno, dos]\n');
      expect((await qap('context', 'checkout')).output).toMatch(/Descripción: de la vista\n[^]* {2}• 0: uno\n {2}• 1: dos\n/);
      write(`${MODULE}/views/default/context.yaml`, '- a\n');
      expect(await qap('context', 'checkout')).toMatchObject({ code: 0, output: expect.stringContaining('Descripción: Sin descripción\nURL Base: N/A') as string });
    });

    it.each([
      ['no existe', ['context', 'otro'], undefined, 1, "El módulo 'otro' no existe en .qa/modules/"],
      ['nombre con ruta', ['context', '../modules/checkout'], undefined, 1, "El módulo '../modules/checkout' no existe en .qa/modules/"],
      ['YAML roto', ['context', 'checkout'], 'a: [b', 1, `El archivo ${MODULE}/context.yaml no se puede interpretar.`],
      ['YAML vacío', ['context', 'checkout'], '', 1, `El archivo ${MODULE}/context.yaml no se puede interpretar.`],
      ['YAML enorme', ['context', 'checkout'], `a: ${'x'.repeat(256 * 1024)}`, 65, `El archivo ${MODULE}/context.yaml supera los límites de lectura.`],
    ])('context: %s', async (_case, args, content, code, error) => {
      if (content !== undefined) write(`${MODULE}/context.yaml`, content);
      expect(await qap(...args)).toEqual({ code, output: '', error });
    });

    it('search recorre los módulos, omite los ilegibles y no escribe en el proyecto', async () => {
      write('.qa/modules/login/selectors.json', JSON.stringify({ selectors: { usuario: '#EMAIL', clave: '#clave' } }));
      write('.qa/modules/roto/selectors.json', '{');
      const before = tree();
      expect(await qap('search', 'email')).toEqual({ code: 0, output: `
=== Búsqueda de Selectores para: "email" ===
┌──────────────────────┬──────────────────────────┬──────────────────────────────────────────┐
│ Módulo               │ Selector Key             │ Expresión CSS / XPath                    │
├──────────────────────┼──────────────────────────┼──────────────────────────────────────────┤
│ checkout             │ email                    │ #old-email                               │
│ login                │ usuario                  │ #EMAIL                                   │
└──────────────────────┴──────────────────────────┴──────────────────────────────────────────┘
Total encontrados: 2

` });
      expect((await qap('search', '', 'login')).output).toContain('Total encontrados: 2');
      expect(await qap('search', 'email', 'no-existe')).toMatchObject({ code: 0, output: expect.stringContaining('No se encontraron selectores') as string });
      expect(tree()).toEqual(before);
    });

    it('search rechaza una consulta de más de 4096 caracteres', async () => {
      expect(await qap('search', 'x'.repeat(4097))).toMatchObject({ code: 69, output: '', error: expect.stringMatching(/^invalid_arguments: /) as string });
    });

    it('update --dry-run no escribe; después aplica, y rollback devuelve los mismos archivos', async () => {
      const before = tree();
      expect(await qap('update', 'checkout', '--dry-run')).toMatchObject({ code: 0,
        output: expect.stringContaining('[DRY RUN] 4 campo(s) cambiarían. Ningún archivo fue modificado.\n') as string });
      expect(tree()).toEqual(before);

      const files = [`${MODULE}/context.yaml`, `${MODULE}/selectors.json`];
      const hashes = files.map((file) => sha256(read(file)));
      const updated = await qap('update', 'checkout', '--yes');
      expect(updated).toMatchObject({ code: 0, output: expect.stringContaining("✔ Módulo 'checkout' actualizado (4 campo(s) aplicados). Hash semántico recalculado.\n") as string });
      const [, backup] = /^Respaldo creado en: (.+)$/m.exec(updated.output)!;
      expect(dirname(backup)).toBe(join(root, BACKUPS));
      expect(existsSync(join(backup, 'manifest.json'))).toBe(true);
      expect(read(files[0])).toContain('nueva');

      expect(await qap('rollback', 'checkout', '--yes')).toMatchObject({ code: 0, output: expect.stringContaining('✔ Rollback completado') as string });
      expect(files.map((file) => sha256(read(file)))).toEqual(hashes);
    });

    it('update no anuncia como vaciado lo que discover no trae, y al repetirlo no queda nada que aplicar', async () => {
      write('.qa/cache/discover/checkout.module.json', JSON.stringify({ name: 'checkout', description: 'nueva', cases: [] }));
      const updated = await qap('update', 'checkout', '--yes');
      expect(updated).toMatchObject({ code: 0, output: expect.stringMatching(
        /^\n=== Diff para el módulo 'checkout' ===\n {2}description:\n {4}- antes: original\n {4}- nuevo: nueva\n\nRespaldo creado en: .+\n✔ Módulo 'checkout' actualizado \(1 campo\(s\) aplicados\)\. Hash semántico recalculado\.\n$/) as string });
      expect(read(`${MODULE}/context.yaml`)).toMatch(/^description: nueva$/m);
      expect(read(`${MODULE}/context.yaml`)).toMatch(/^base_route: \/viejo$/m);
      expect(read(`${MODULE}/context.yaml`)).toMatch(/^tags:\n {2}- old$/m);

      const before = tree();
      expect(await qap('update', 'checkout', '--yes')).toEqual({ code: 0, output: "\n=== Diff para el módulo 'checkout' ===\n" +
        '  Sin cambios que aplicar: el módulo ya está sincronizado (o sus cambios están en archivos protegidos).\n' });
      expect(tree()).toEqual(before);
    });

    it('update con una vista default compara y escribe la raíz, avisa de que la vista tiene prioridad y no se repite', async () => {
      const view = `${MODULE}/views/default/context.yaml`;
      write(view, 'description: de la vista\n');
      const updated = await qap('update', 'checkout', '--yes');
      expect(updated).toMatchObject({ code: 0, output: expect.stringContaining('  description:\n    - antes: original\n    - nuevo: nueva\n') as string });
      expect(updated.output).toContain('    - nuevo: #new-email\n' +
        'Aviso: views/default/context.yaml tiene prioridad sobre el archivo que se actualiza; QAP seguirá leyendo la vista.\n\n');
      expect(updated.output).toContain("✔ Módulo 'checkout' actualizado (4 campo(s) aplicados). Hash semántico recalculado.\n");
      expect(read(view)).toBe('description: de la vista\n');
      expect(read(`${MODULE}/context.yaml`)).toContain('nueva');

      expect(await qap('update', 'checkout', '--dry-run')).toEqual({ code: 0, output: "\n=== Diff para el módulo 'checkout' ===\n" +
        '  Sin cambios que aplicar: el módulo ya está sincronizado (o sus cambios están en archivos protegidos).\n' });
    });

    it.each([
      ['módulo inexistente', ['update', 'otro'], undefined, 65, "El módulo 'otro' no existe en el almacenamiento."],
      ['sin descubrir', ['update', 'checkout'], null, 65, "No hay datos descubiertos para 'checkout'. Ejecuta 'qap discover checkout --phase navigate' primero."],
      ['descubrimiento roto', ['update', 'checkout'], '{', 1, 'El archivo .qa/cache/discover/checkout.module.json no se puede interpretar.'],
    ])('update: %s', async (_case, args, cache, code, error) => {
      if (cache === null) rmSync(join(root, '.qa/cache/discover'), { recursive: true });
      else if (cache !== undefined) write('.qa/cache/discover/checkout.module.json', cache);
      const before = tree();
      expect(await qap(...args, '--yes')).toEqual({ code, output: '', error });
      expect(tree()).toEqual(before);
    });

    it('update no escribe nada si los archivos cambian durante la pregunta', async () => {
      const { isTTY } = process.stdin;
      // La pregunta solo se hace con terminal: sin ella el comando termina antes, con código 2.
      process.stdin.isTTY = true;
      try {
        let edited: Record<string, string> = {};
        confirm.mockImplementation(() => {
          write(`${MODULE}/context.yaml`, `${CONTEXT}nota: editado a mano\n`);
          edited = tree();
          return Promise.resolve(true);
        });
        expect(await qap('update', 'checkout')).toMatchObject({ code: 69, error: "Los archivos del módulo 'checkout' cambiaron después de la vista previa; " +
          'no se modificó nada. Repite el comando para ver el estado actual.' });
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(tree()).toEqual(edited);
      } finally { process.stdin.isTTY = isTTY; }
    });

    it('rollback --to sin módulo restaura el identificador indicado', async () => {
      write('.qa/cache/backups/otro/2026-03-01T00-00-00-000Z/context.yaml', 'description: de otro\n');
      expect(await qap('rollback', '--to', '2026-01-10T09-00-00-000Z', '--yes')).toEqual({ code: 0,
        output: "Respaldos de 'checkout' (del más reciente al más antiguo):\n  - 2026-01-10T09-00-00-000Z  (seleccionado)\n" +
          '✔ Rollback completado para el módulo "checkout" utilizando el respaldo 2026-01-10T09-00-00-000Z.\n' });
      expect(read(`${MODULE}/context.yaml`)).toContain('respaldada');
    });

    it('rollback sin --yes y sin terminal termina en 2 y no restaura nada', async () => {
      const { isTTY } = process.stdin;
      process.stdin.isTTY = false;
      try {
        const before = tree();
        expect(await qap('rollback', 'checkout')).toEqual({ code: ExitCode.USAGE,
          output: "Respaldos de 'checkout' (del más reciente al más antiguo):\n  - 2026-01-10T09-00-00-000Z  (seleccionado)\n",
          error: 'No hay una terminal interactiva para confirmar el rollback del módulo "checkout" con el respaldo "2026-01-10T09-00-00-000Z". ' +
            'Repite el comando con --yes para restaurarlo. No se restauró nada.' });
        expect(tree()).toEqual(before);
        expect(confirm).not.toHaveBeenCalled();
      } finally { process.stdin.isTTY = isTTY; }
    });

    it.each([
      ['sin respaldos', ['otro'], undefined, 65, 'No se encontraron respaldos previos para el módulo "otro".'],
      ['identificador inexistente', ['checkout', '--to', 'x'], undefined, 65, 'No se encontró el respaldo "x" para el módulo "checkout".'],
      ['identificador vacío', ['checkout', '--to', ''], undefined, 65, 'No se encontró el respaldo "" para el módulo "checkout".'],
      ['respaldo alterado', ['checkout'], { files: { 'context.yaml': 'otra' } }, 65,
        'Error de integridad: el hash SHA-256 del archivo "context.yaml" no coincide con el registro del respaldo.'],
    ])('rollback: %s', async (_case, args, manifest, code, error) => {
      if (manifest) write(`${BACKUPS}/2026-01-10T09-00-00-000Z/manifest.json`, JSON.stringify(manifest));
      expect(await qap('rollback', ...args, '--yes')).toMatchObject({ code, error });
      expect(read(`${MODULE}/context.yaml`)).toBe(CONTEXT);
    });

    it('prune audita sin escribir y después poda lo mismo', async () => {
      const before = tree();
      expect(await qap('prune', '--max-entries', '1', '--dry-run')).toEqual({ code: 0,
        output: '[DRY RUN] Espacio liberable estimado: 2 bytes (0 corrida(s) candidata(s), 0 artefacto(s) multimedia, 0 hash(es)). Ningún archivo fue eliminado.\n' +
          'Ejecuciones en .qa/executions: 1. Entradas de historial marcadas con execution_exists: false: 1.\n' });
      expect(tree()).toEqual(before);

      expect(await qap('prune', '--max-entries', '1')).toEqual({ code: 0,
        output: '✔ Poda completada: 2 bytes liberados. 0 corrida(s) eliminada(s), 0 artefacto(s) multimedia purgados.\n' +
          'Ejecuciones en .qa/executions: 1. Entradas de historial marcadas con execution_exists: false: 1.\n' });
      expect(readdirSync(join(root, '.qa/executions'))).toEqual(['nueva.json']);
      expect(read('.qa/cache/history/checkout.jsonl')).toBe('{"execution_id":"vieja","execution_exists":false}\n{"execution_id":"nueva"}\n');
    });

    it('prune no borra nada si un historial que debe marcar está dañado', async () => {
      write('.qa/cache/history/checkout.jsonl', '{roto\n');
      const before = tree();
      expect(await qap('prune', '--max-entries', '1')).toEqual({ code: 1, output: '',
        error: 'El historial .qa/cache/history/checkout.jsonl no se puede interpretar. No se eliminó nada.' });
      expect(tree()).toEqual(before);
    });

    it.each([
      ['context', ['context', 'checkout'], '.qa/modules'],
      ['update', ['update', 'checkout', '--yes'], '.qa/modules'],
      ['rollback', ['rollback', 'checkout', '--yes'], '.qa/cache/backups'],
      ['prune', ['prune'], '.qa/runtime'],
    ])('%s no sigue una unión dentro de .qa', async (_command, args, path) => {
      mkdirSync(join(root, 'fuera', 'checkout'), { recursive: true });
      rmSync(join(root, path), { recursive: true, force: true });
      symlinkSync(join(root, 'fuera'), join(root, path), 'junction');
      expect(await qap(...args)).toMatchObject({ code: 69, output: '', error: 'Una carpeta de .qa es un enlace o una unión; QAP no la sigue.' });
      expect(readdirSync(join(root, 'fuera', 'checkout'))).toEqual([]);
    });

    it.each(COMMANDS)('%s falla sin escribir si otro proceso usa el almacenamiento durante la llamada', async (...args) => {
      const before = tree();
      const release = acquireProjectOperation(resetHostDirectory());
      try {
        expect(await qap(...args)).toMatchObject({ code: 69, output: '', error: expect.stringMatching(/^project_storage_busy/) as string });
      } finally { release(); }
      expect(tree()).toEqual(before);
    });
  });

  describe('con el ejecutable', () => {
    const run = (args: string[]) => spawnSync(process.execPath, ['--import', TSX, ENTRYPOINT, ...args],
      { cwd: root, encoding: 'utf8', timeout: 60_000, env: { ...process.env, QAP_DISABLE_INTERACTIVE_AUTH: '1' } });

    it.each(COMMANDS)('%s en una carpeta sin autorizar termina en 69 y no escribe nada', (...args) => {
      const before = tree();
      const { status, stdout, stderr } = run(args);
      expect(stderr).toMatch(/^qap: error: workspace_persistent_authority_required/m);
      expect(stderr).toContain(`"${root}"`);
      expect({ status, stdout }).toEqual({ status: ExitCode.UNAVAILABLE, stdout: '' });
      expect(tree()).toEqual(before);
    }, 60_000);

    it('con el almacenamiento ocupado al empezar termina en 1', () => {
      authorizeProject(root);
      const release = acquireProjectOperation(resetHostDirectory());
      try {
        const { status, stderr } = run(['prune']);
        expect(stderr).toMatch(/^qap: error: project_storage_busy/m);
        expect(status).toBe(ExitCode.GENERAL_ERROR);
      } finally { release(); }
    }, 60_000);

    it('dos llamadas en un comando no chocan con el bloqueo del ejecutable', () => {
      authorizeProject(root);
      const { status, stderr } = run(['update', 'checkout', '--yes']);
      expect(stderr).not.toContain('qap: error');
      expect(status).toBe(0);
      expect(read(`${MODULE}/context.yaml`)).toContain('nueva');
    }, 60_000);

    it('update sin --yes con la entrada redirigida termina en 2 y no modifica nada', () => {
      authorizeProject(root);
      const before = tree();
      const { status, stdout, stderr } = run(['update', 'checkout']);
      expect(stderr).toMatch(/^qap: error: No hay una terminal interactiva .*--yes.* No se modificó nada\.$/m);
      expect(status).toBe(ExitCode.USAGE);
      expect(stdout).toContain("=== Diff para el módulo 'checkout' ===");
      expect(stdout).not.toContain('actualizado');
      expect(stdout).not.toContain('Respaldo creado');
      expect(tree()).toEqual(before);
    }, 60_000);

    it('rollback sin --yes con la entrada redirigida termina en 2 y no restaura', () => {
      authorizeProject(root);
      const before = tree();
      const { status, stdout, stderr } = run(['rollback', 'checkout']);
      expect(stderr).toMatch(/^qap: error: No hay una terminal interactiva .*--yes/m);
      expect(status).toBe(ExitCode.USAGE);
      expect(stdout).toContain('2026-01-10T09-00-00-000Z  (seleccionado)');
      expect(stdout).not.toContain('Rollback completado');
      expect(tree()).toEqual(before);
    }, 60_000);
  });

  it('el documento enumera exactamente los códigos propios de estos comandos', () => {
    const section = readFileSync(DOCUMENT, 'utf8').replaceAll('\r\n', '\n')
      .split('\n## Cómo terminan `context`, `search`, `update`, `rollback` y `prune`\n')[1].split('\n## ')[0];
    const rows = [...section.matchAll(/^\| `([a-z_]+)` \| (\d+) \|/gm)].map(([, name, code]) => `${name} ${code}`);
    expect(rows.sort()).toEqual(Object.entries(MODULE_ERROR_CODES).map(([name, [code]]) => `${name} ${code}`).sort());
  });
});
