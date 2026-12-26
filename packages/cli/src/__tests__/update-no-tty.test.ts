import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CliError, ExitCode } from '../errors.js';
import { createProgram } from '../program.js';

import { authorizeProject, makeProject } from './helpers/authorized-project.js';

const { confirm, actions } = vi.hoisted(() => ({ confirm: vi.fn(), actions: [] as unknown[] }));
vi.mock('@inquirer/prompts', () => ({ confirm }));
// El servidor es el real: solo se anota la acción de cada llamada antes de dejarla pasar.
vi.mock('@qap/mcp', async (importOriginal) => {
  const real = await importOriginal<typeof import('@qap/mcp')>();
  const callLocalQapTool: typeof real.callLocalQapTool = (client, name, args) => {
    actions.push(args.action);
    return real.callLocalQapTool(client, name, args);
  };
  return { ...real, callLocalQapTool };
});

const MODULE = '.qa/modules/checkout';
const BACKUPS = '.qa/cache/backups/checkout';
const DISCOVERED = '.qa/cache/discover/checkout.module.json';
const CONTEXT = "_version: '2'\nmodule: checkout\ndescription: original\nbaseUrl: https://tienda.example.com\ntags: [old]\nbase_route: /viejo\nroutes: [/checkout]\n";
const SELECTORS = JSON.stringify({ selectors: { email: '#old-email' } });
const DIFF = `
=== Diff para el módulo 'checkout' ===
  description:
    - antes: original
    - nuevo: nueva
  tags:
    - antes: old
    - nuevo: nuevo
  base_route:
    - antes: /viejo
    - nuevo: /nuevo
  selectors.email:
    - antes: #old-email
    - nuevo: #new-email

`;
const NO_TERMINAL = "No hay una terminal interactiva para confirmar la actualización del módulo 'checkout' (4 cambio(s)). " +
  'Repite el comando con --yes para aplicarla, o con --dry-run para ver solo el diff. No se modificó nada.';

/**
 * `qap update` cuando no puede preguntar. Proyecto real en disco y servidor real de `@qap/mcp`; la terminal es la que declara
 * cada prueba, no la de quien las ejecuta.
 */
describe('qap update sin terminal interactiva', () => {
  const original = process.cwd();
  const { isTTY } = process.stdin;
  let root: string;
  let output: string;

  const write = (path: string, content: string): void => {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  const read = (path: string): string => readFileSync(join(root, path), 'utf8');
  /** Toda la carpeta del proyecto, con `.qa/` y sus respaldos: rutas y contenido. */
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
    root = makeProject('qap-update-sin-terminal-');
    authorizeProject(root);
    process.chdir(root);
    process.stdin.isTTY = false;
    confirm.mockReset();
    actions.length = 0;
    vi.spyOn(console, 'log').mockImplementation((line: string) => { output += `${line}\n`; });
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => { output += String(text); return true; });
    write(`${MODULE}/context.yaml`, CONTEXT);
    write(`${MODULE}/selectors.json`, SELECTORS);
    write(DISCOVERED, JSON.stringify({ name: 'checkout', path: '/nuevo', description: 'nueva', tags: ['nuevo'],
      cases: [], context: { inputs: [{ key: 'email', selector: '#new-email' }] } }));
    write('src/checkout.ts', 'export const checkout = true;\n');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.stdin.isTTY = isTTY;
    process.exitCode = undefined;
    process.chdir(original);
    rmSync(root, { recursive: true, force: true });
  });

  it.each([
    ['isTTY false', false, []],
    ['isTTY sin definir, como con la entrada redirigida', undefined, []],
    ['con --force', false, ['--force']],
  ] as const)('sin --yes termina en 2, exige --yes y no deja ningún cambio en disco (%s)', async (_case, terminal, flags) => {
    // El tipo de Node no admite `undefined`, que es el valor real cuando la entrada no es una terminal.
    (process.stdin as { isTTY?: boolean }).isTTY = terminal;
    const before = tree();

    expect(await qap('update', 'checkout', ...flags)).toEqual({ code: ExitCode.USAGE, output: DIFF, error: NO_TERMINAL });

    expect(confirm).not.toHaveBeenCalled();
    expect(actions).toEqual(['module_update_preview']);
    expect(tree()).toEqual(before);
    expect(existsSync(join(root, BACKUPS))).toBe(false);
    expect(process.exitCode).toBeUndefined();
  });

  it('con --yes aplica sin preguntar: los cambios quedan en disco y se crea el respaldo', async () => {
    const before = tree();

    const result = await qap('update', 'checkout', '--yes');

    expect(result).toMatchObject({ code: 0, output: expect.stringContaining(
      "✔ Módulo 'checkout' actualizado (4 campo(s) aplicados). Hash semántico recalculado.\n") as string });
    expect(result.output.startsWith(DIFF)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(actions).toEqual(['module_update_preview', 'module_update_apply']);
    expect(read(`${MODULE}/context.yaml`)).toMatch(/^description: nueva$/m);
    expect(read(`${MODULE}/context.yaml`)).toMatch(/^base_route: \/nuevo$/m);
    expect(JSON.parse(read(`${MODULE}/selectors.json`))).toMatchObject({ selectors: { email: '#new-email' } });
    const backups = readdirSync(join(root, BACKUPS));
    expect(backups).toHaveLength(1);
    expect(result.output).toContain(`Respaldo creado en: ${join(root, BACKUPS, backups[0])}\n`);
    expect(read(`${BACKUPS}/${backups[0]}/context.yaml`)).toBe(CONTEXT);
    expect(read(`${BACKUPS}/${backups[0]}/selectors.json`)).toBe(SELECTORS);
    expect(existsSync(join(root, BACKUPS, backups[0], 'manifest.json'))).toBe(true);
    // Fuera del módulo y de lo que QAP guarda en `.qa/cache/`, el proyecto queda igual.
    const after = tree();
    const untouched = (path: string): boolean => !path.startsWith(join('.qa', 'modules')) && !path.startsWith(join('.qa', 'cache')) ||
      path === join('.qa', 'cache', 'discover', 'checkout.module.json');
    for (const path of Object.keys(before).filter(untouched)) expect(after[path], path).toBe(before[path]);
  });

  it('--dry-run sin --yes termina en 0 y no deja ningún cambio en disco', async () => {
    const before = tree();

    expect(await qap('update', 'checkout', '--dry-run')).toEqual({ code: 0,
      output: `${DIFF}[DRY RUN] 4 campo(s) cambiarían. Ningún archivo fue modificado.\n` });

    expect(confirm).not.toHaveBeenCalled();
    expect(actions).toEqual(['module_update_preview']);
    expect(tree()).toEqual(before);
    expect(existsSync(join(root, BACKUPS))).toBe(false);
  });

  it('un módulo sin diferencias termina en 0 sin --yes: no hay nada que confirmar', async () => {
    write(DISCOVERED, JSON.stringify({ name: 'checkout', description: 'original', cases: [] }));
    const before = tree();

    expect(await qap('update', 'checkout')).toEqual({ code: 0, output: "\n=== Diff para el módulo 'checkout' ===\n" +
      '  Sin cambios que aplicar: el módulo ya está sincronizado (o sus cambios están en archivos protegidos).\n' });

    expect(confirm).not.toHaveBeenCalled();
    expect(actions).toEqual(['module_update_preview']);
    expect(tree()).toEqual(before);
  });

  it('un fallo anterior a la pregunta conserva su código: la falta de terminal no lo tapa', async () => {
    rmSync(join(root, DISCOVERED));
    const before = tree();

    expect(await qap('update', 'checkout')).toEqual({ code: ExitCode.DATA_ERROR, output: '',
      error: "No hay datos descubiertos para 'checkout'. Ejecuta 'qap discover checkout --phase navigate' primero." });

    expect(tree()).toEqual(before);
  });

  it('con terminal y sin --yes se sigue preguntando, y rechazar no deja ningún cambio en disco', async () => {
    process.stdin.isTTY = true;
    confirm.mockResolvedValue(false);
    const before = tree();

    expect(await qap('update', 'checkout')).toEqual({ code: 0, output: `${DIFF}Actualización cancelada por el usuario.\n` });

    expect(confirm.mock.calls).toEqual([[{ message: "¿Aplicar estos 4 cambio(s) a 'checkout'?", default: false }]]);
    expect(actions).toEqual(['module_update_preview']);
    expect(tree()).toEqual(before);
  });
});
