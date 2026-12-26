import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleContext } from '../commands/context.js';
import { handlePrune } from '../commands/prune.js';
import { handleRollback } from '../commands/rollback.js';
import { handleSearch } from '../commands/search.js';
import { handleUpdate } from '../commands/update.js';
import { ExitCode } from '../errors.js';

import { makeProject } from './helpers/authorized-project.js';

const mocks = vi.hoisted(() => ({ call: vi.fn(), confirm: vi.fn() }));
vi.mock('@inquirer/prompts', () => ({ confirm: mocks.confirm }));
vi.mock('@qap/mcp', async (importOriginal) => ({
  ...await importOriginal<typeof import('@qap/mcp')>(),
  callLocalQapTool: mocks.call,
  withLocalQapClient: (run: (client: string) => Promise<unknown>) => run('local-mcp'),
}));

/**
 * Qué pide cada comando y qué imprime con cada respuesta. Los textos esperados son los que imprimían los comandos cuando leían
 * `.qa/` por su cuenta, copiados de su salida: no se deben regenerar con el código actual.
 */
describe('context, search, update, rollback y prune: argumentos y textos', () => {
  const original = process.cwd();
  const { isTTY } = process.stdin;
  let root: string;
  let output: string;

  const reply = (...payloads: Array<Record<string, unknown>>): void => {
    for (const payload of payloads) mocks.call.mockResolvedValueOnce({ payload, isError: payload.status === 'error' });
  };
  const requests = (): unknown[] => mocks.call.mock.calls.map(([, tool, args]) => {
    const { targetPath, ...rest } = args as Record<string, unknown>;
    expect(targetPath).toBe(root);
    return [tool, rest];
  });

  beforeEach(() => {
    root = makeProject('qap-textos-');
    mkdirSync(join(root, '.qa'));
    process.chdir(root);
    process.stdin.isTTY = false;
    output = '';
    mocks.call.mockReset();
    mocks.confirm.mockReset();
    vi.spyOn(console, 'log').mockImplementation((line: string) => { output += `${line}\n`; });
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => { output += String(text); return true; });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.stdin.isTTY = isTTY;
    process.exitCode = undefined;
    process.chdir(original);
    rmSync(root, { recursive: true, force: true });
  });

  describe('context', () => {
    it('imprime rutas, reglas y variables', async () => {
      reply({
        status: 'success', read_only: true, module: 'checkout', description: 'Pago (café, ñandú)', base_url: 'https://tienda.example.com',
        routes: ['/checkout', { alias: 'pago', path: '/checkout/pago' }, { path: '/checkout/sin-alias' }, { alias: 'sin-path' }, { alias: 7, path: true }, null, 42],
        rules: [{ id: 'R-1', description: 'El total no puede ser negativo' }, { id: 'R-2', name: 'Regla con nombre' }, { description: 'Regla sin id' }, { otra: 'cosa' }],
        variables: [{ name: 'usuario', value: 'comprador@example.com' }, { name: 'password', value: 'Secreta-123' }, { name: 'vacio', value: 'null' }],
      });

      await handleContext('checkout');

      expect(requests()).toEqual([['qap_project', { action: 'module_context', module_key: 'checkout' }]]);
      expect(output).toBe(`
=== Contexto del Módulo: checkout ===
Descripción: Pago (café, ñandú)
URL Base: https://tienda.example.com

--- Rutas (7) ---
  • /checkout
  • [pago] /checkout/pago
  • [ruta] /checkout/sin-alias
  • [sin-path] {"alias":"sin-path"}
  • [7] true

--- Reglas de Negocio / Prerrequisitos (4) ---
  • R-1: El total no puede ser negativo
  • R-2: Regla con nombre
  • RULE: Regla sin id
  • RULE: {"otra":"cosa"}

--- Variables ---
  • usuario: comprador@example.com
  • password: [REDACTED]
  • vacio: null
───────────────────────────────────────────────

`);
      expect(output).not.toContain('Secreta-123');
    });

    it('redacta en el CLI cualquier variable sensible o con formato de secreto aunque viniera sin redactar', async () => {
      reply({
        status: 'success', read_only: true, module: 'checkout', description: 'Pago', base_url: 'https://tienda.example.com',
        routes: [], rules: [],
        variables: [
          { name: 'usuario', value: 'comprador@example.com' },
          { name: 'API_KEY', value: 'PlainApiKey-9911' },
          { name: 'contraseña', value: 'ClavePlana-8822' },
          { name: 'cabecera', value: 'Bearer PlainBearerToken-7733' },
          { name: 'endpoint', value: 'https://user:PlainUrlPass-6644@staging.example.com/pay' },
        ],
      });

      await handleContext('checkout');

      expect(output).not.toContain('PlainApiKey-9911');
      expect(output).not.toContain('ClavePlana-8822');
      expect(output).not.toContain('PlainBearerToken-7733');
      expect(output).not.toContain('PlainUrlPass-6644');
      expect(output).toContain([
        '--- Variables ---',
        '  • usuario: comprador@example.com',
        '  • API_KEY: [REDACTED]',
        '  • contraseña: [REDACTED]',
        '  • cabecera: [REDACTED]',
        '  • endpoint: [REDACTED]',
      ].join('\n'));
    });

    it('una regla null que llegue del servidor no lanza ni impide redactar', async () => {
      reply({
        status: 'success', read_only: true, module: 'checkout', description: 'Pago', base_url: '', routes: [],
        rules: [null, { id: 'R-1', description: 'ok' }],
        variables: [{ name: 'password', value: 'Secreta-G2-123' }, { name: 'cabecera', value: 'Bearer PlainG2Token-77' }],
      });

      await handleContext('checkout');

      expect(output).toContain('--- Reglas de Negocio / Prerrequisitos (1) ---\n  • R-1: ok\n\n--- Variables ---\n' +
        '  • password: [REDACTED]\n  • cabecera: [REDACTED]\n');
      expect(output).not.toContain('Secreta-G2-123');
      expect(output).not.toContain('PlainG2Token-77');
    });

    it('imprime los avisos del servidor sin caracteres de control, también si no queda ninguna regla', async () => {
      const warning = (motivo: string) => ({ codigo: 'module_context_rules_invalid', archivo: '.qa/modules/checkout/context.yaml', motivo });
      const answer = { status: 'success', read_only: true, module: 'checkout', description: 'Pago', base_url: '', routes: [], variables: [] };
      reply({ ...answer, rules: ['texto libre'], advertencias_archivos: [warning("'rules' tiene 1 \u001b[31melemento(s) vacío(s),\r\n que se omiten")] },
        { ...answer, rules: [], advertencias_archivos: [warning("'rules' tiene 1 elemento(s) vacío(s), que se omiten")] });

      await handleContext('checkout');
      expect(output).toContain('--- Reglas de Negocio / Prerrequisitos (1) ---\n  • RULE: "texto libre"\n' +
        "  Aviso: .qa/modules/checkout/context.yaml 'rules' tiene 1 [31melemento(s) vacío(s), que se omiten.\n\n--- Variables ---\n");

      output = '';
      await handleContext('checkout');
      expect(output).toContain('--- Reglas de Negocio / Prerrequisitos (0) ---\n  (No hay reglas registradas)\n' +
        "  Aviso: .qa/modules/checkout/context.yaml 'rules' tiene 1 elemento(s) vacío(s), que se omiten.\n\n--- Variables ---\n");
    });

    it('con todo vacío usa los textos por defecto', async () => {
      reply({ status: 'success', description: '', base_url: '', routes: [], rules: [], variables: [] });

      await handleContext('checkout');

      expect(output).toBe(`
=== Contexto del Módulo: checkout ===
Descripción: Sin descripción
URL Base: N/A

--- Rutas (0) ---
  (No hay rutas registradas)

--- Reglas de Negocio / Prerrequisitos (0) ---
  (No hay reglas registradas)

--- Variables ---
  (No hay variables definidas)
───────────────────────────────────────────────

`);
    });

    it('un nombre vacío no existe, sin consultar al servidor', async () => {
      await expect(handleContext('')).rejects.toMatchObject({ message: "El módulo '' no existe en .qa/modules/", exitCode: ExitCode.GENERAL_ERROR });
      expect(mocks.call).not.toHaveBeenCalled();
    });
  });

  describe('search', () => {
    const found = (matches: unknown[], total = matches.length) =>
      ({ status: 'success', read_only: true, modules_searched: 2, modules_skipped: 0, matches, total, truncated: total > matches.length });

    it('recorta la clave y la expresión, no el módulo', async () => {
      reply(found([
        { module: 'checkout', key: 'email', selector: '#email' },
        { module: 'modulo-con-un-nombre-muy-largo', key: 'clave_'.repeat(8), selector: `#${'selector-'.repeat(8)}` },
      ]));

      await handleSearch('e');

      expect(requests()).toEqual([['qap_project', { action: 'search_selectors', query: 'e' }]]);
      expect(output).toBe(`
=== Búsqueda de Selectores para: "e" ===
┌──────────────────────┬──────────────────────────┬──────────────────────────────────────────┐
│ Módulo               │ Selector Key             │ Expresión CSS / XPath                    │
├──────────────────────┼──────────────────────────┼──────────────────────────────────────────┤
│ checkout             │ email                    │ #email                                   │
│ modulo-con-un-nombre-muy-largo │ clave_clave_clave_clave_ │ #selector-selector-selector-selector-sel │
└──────────────────────┴──────────────────────────┴──────────────────────────────────────────┘
Total encontrados: 2

`);
    });

    it('si el servidor acota la lista, dice cuántas muestra y el total real', async () => {
      reply(found([{ module: 'm', key: 'k', selector: 's' }], 20_001));
      await handleSearch('k', 'm');
      expect(requests()).toEqual([['qap_project', { action: 'search_selectors', query: 'k', module_key: 'm' }]]);
      expect(output).toMatch(/┘\nSe muestran los primeros 1\.\nTotal encontrados: 20001\n\n$/);
    });

    it('si el servidor no llegó a mirar todos los módulos, lo dice', async () => {
      reply({ ...found([{ module: 'm', key: 'k', selector: 's' }]), truncated: true }, { ...found([]), truncated: true });
      await handleSearch('k');
      expect(output).toMatch(/^\n=== Búsqueda de Selectores para: "k" ===\nBúsqueda incompleta: no se revisaron todos los módulos\.\n┌/);
      output = '';
      await handleSearch('x');
      expect(output).toBe('\n=== Búsqueda de Selectores para: "x" ===\nBúsqueda incompleta: no se revisaron todos los módulos.\n' +
        'No se encontraron selectores que coincidan con "x".\n\n');
    });

    it('sin coincidencias, sin módulos y con el módulo vacío, que son todos', async () => {
      reply(found([]), { ...found([]), modules_searched: 0 });
      await handleSearch('x', '');
      expect(requests()).toEqual([['qap_project', { action: 'search_selectors', query: 'x' }]]);
      expect(output).toBe('\n=== Búsqueda de Selectores para: "x" ===\nNo se encontraron selectores que coincidan con "x".\n\n');
      output = '';
      await handleSearch('x');
      expect(output).toBe('No hay módulos disponibles para realizar la búsqueda.\n');
    });
  });

  describe('update', () => {
    const TOKEN = 'a'.repeat(64);
    const DIFF = [{ field: 'description', before: 'original', after: '' }, { field: 'selectors.tarjeta', before: '', after: '#card' }];
    const PRINTED = `
=== Diff para el módulo 'checkout' ===
  description:
    - antes: original
    - nuevo: (vacío)
  selectors.tarjeta:
    - antes: (vacío)
    - nuevo: #card

`;
    const PROTECTED = "Archivos con 'manually_edited: true' (se omiten, usa --force para incluirlos):\n  - context.yaml\n  - tests/TC-1.yaml\n";
    const preview = (extra: Record<string, unknown> = {}) =>
      ({ status: 'confirmation_required', read_only: true, module: 'checkout', diff: DIFF, protected_files: [], confirmation_token: TOKEN, ...extra });
    const applied = { status: 'success', module: 'checkout', applied_count: 2, applied: DIFF, backup_id: 'id', backup_path: '.qa/cache/backups/checkout/id' };
    const backupLine = () => `Respaldo creado en: ${join(root, '.qa', 'cache', 'backups', 'checkout', 'id')}\n`;
    const requestPreview = ['qap_project', { action: 'module_update_preview', module_key: 'checkout', include_protected: false }];

    it('con --yes aplica con el token de la vista previa', async () => {
      reply(preview({ protected_files: ['context.yaml', 'tests/TC-1.yaml'] }), applied);

      await handleUpdate('checkout', { yes: true });

      expect(requests()).toEqual([requestPreview,
        ['qap_project', { action: 'module_update_apply', module_key: 'checkout', include_protected: false, confirmation_token: TOKEN }]]);
      expect(output).toBe(`${PROTECTED}${PRINTED}${backupLine()}✔ Módulo 'checkout' actualizado (2 campo(s) aplicados). Hash semántico recalculado.\n`);
      expect(mocks.confirm).not.toHaveBeenCalled();
    });

    it('--force incluye los protegidos en las dos llamadas; sin respaldo no anuncia ninguno', async () => {
      reply(preview(), { ...applied, backup_id: null, backup_path: null });
      await handleUpdate('checkout', { yes: true, force: true });
      expect(requests()).toEqual([
        ['qap_project', { action: 'module_update_preview', module_key: 'checkout', include_protected: true }],
        ['qap_project', { action: 'module_update_apply', module_key: 'checkout', include_protected: true, confirmation_token: TOKEN }]]);
      expect(output).toBe(`${PRINTED}✔ Módulo 'checkout' actualizado (2 campo(s) aplicados). Hash semántico recalculado.\n`);
    });

    it('--dry-run no pregunta ni aplica', async () => {
      reply(preview());
      await handleUpdate('checkout', { dryRun: true, yes: true });
      expect(requests()).toEqual([requestPreview]);
      expect(output).toBe(`${PRINTED}[DRY RUN] 2 campo(s) cambiarían. Ningún archivo fue modificado.\n`);
    });

    it('sin --yes y con terminal pregunta, y si se rechaza no aplica', async () => {
      process.stdin.isTTY = true;
      reply(preview());
      mocks.confirm.mockResolvedValue(false);
      await handleUpdate('checkout');
      expect(mocks.confirm.mock.calls).toEqual([[{ message: "¿Aplicar estos 2 cambio(s) a 'checkout'?", default: false }]]);
      expect(requests()).toEqual([requestPreview]);
      expect(output).toBe(`${PRINTED}Actualización cancelada por el usuario.\n`);
    });

    it('sin --yes y con terminal pregunta, y si se acepta aplica con el token de la vista previa', async () => {
      process.stdin.isTTY = true;
      reply(preview(), applied);
      mocks.confirm.mockResolvedValue(true);
      await handleUpdate('checkout');
      expect(mocks.confirm.mock.calls).toEqual([[{ message: "¿Aplicar estos 2 cambio(s) a 'checkout'?", default: false }]]);
      expect(requests()).toEqual([requestPreview,
        ['qap_project', { action: 'module_update_apply', module_key: 'checkout', include_protected: false, confirmation_token: TOKEN }]]);
      expect(output).toBe(`${PRINTED}${backupLine()}✔ Módulo 'checkout' actualizado (2 campo(s) aplicados). Hash semántico recalculado.\n`);
    });

    it.each([
      ['sin opciones', {}, false],
      ['con --force', { force: true }, true],
    ])('sin terminal y sin --yes falla cerrado: muestra el diff, exige --yes y no aplica (%s)', async (_case, options, includeProtected) => {
      reply(preview());
      await expect(handleUpdate('checkout', options)).rejects.toMatchObject({
        name: 'UsageError', exitCode: ExitCode.USAGE,
        message: "No hay una terminal interactiva para confirmar la actualización del módulo 'checkout' (2 cambio(s)). " +
          'Repite el comando con --yes para aplicarla, o con --dry-run para ver solo el diff. No se modificó nada.' });
      expect(requests()).toEqual([['qap_project', { action: 'module_update_preview', module_key: 'checkout', include_protected: includeProtected }]]);
      expect(output).toBe(PRINTED);
      expect(mocks.confirm).not.toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
    });

    it('--dry-run sin terminal y sin --yes no pregunta ni falla', async () => {
      reply(preview());
      await handleUpdate('checkout', { dryRun: true });
      expect(requests()).toEqual([requestPreview]);
      expect(output).toBe(`${PRINTED}[DRY RUN] 2 campo(s) cambiarían. Ningún archivo fue modificado.\n`);
      expect(mocks.confirm).not.toHaveBeenCalled();
    });

    it('sin diferencias no pregunta ni aplica', async () => {
      reply({ ...preview({ diff: [] }), status: 'success', confirmation_token: undefined });
      await handleUpdate('checkout');
      expect(requests()).toEqual([requestPreview]);
      expect(output).toBe("\n=== Diff para el módulo 'checkout' ===\n" +
        '  Sin cambios que aplicar: el módulo ya está sincronizado (o sus cambios están en archivos protegidos).\n');
      expect(mocks.confirm).not.toHaveBeenCalled();
    });

    it('si la vista previa falla, antes muestra los protegidos', async () => {
      reply({ status: 'error', code: 'module_not_discovered', mensaje: 'No hay datos.', protected_files: ['context.yaml', 'tests/TC-1.yaml'] });
      await expect(handleUpdate('checkout')).rejects.toMatchObject({ message: 'No hay datos.', exitCode: ExitCode.DATA_ERROR });
      expect(output).toBe(PROTECTED);
    });

    it('si se queda a medias, dice dónde está el respaldo y no anuncia éxito', async () => {
      reply(preview(), { ...applied, status: 'error', code: 'update_incomplete', mensaje: 'Quedó incompleta.' });
      await expect(handleUpdate('checkout', { yes: true })).rejects.toMatchObject({ message: 'Quedó incompleta.', exitCode: ExitCode.GENERAL_ERROR });
      expect(output).toBe(PRINTED + backupLine());
    });

    it.each([
      ['confirma menos de lo mostrado', { applied: [DIFF[0]], applied_count: 1 }, '1 de 2 cambio(s)'],
      ['no trae la lista de aplicados', { applied: undefined }, '0 de 2 cambio(s)'],
      ['confirma otros valores', { applied: [DIFF[0], { ...DIFF[1], after: '#otro' }] }, '1 de 2 cambio(s)'],
      ['confirma lo mostrado en otro orden', { applied: [DIFF[1], DIFF[0]] }, '0 de 2 cambio(s)'],
      ['confirma además un cambio que no mostró', { applied: [...DIFF, { field: 'tags', before: '', after: 'x' }], applied_count: 3 },
        '2 de 2 cambio(s) y 1 que no se mostraron'],
      ['trae entradas que no son cambios', { applied: [null, 'selectors.tarjeta'] }, '0 de 2 cambio(s)'],
    ])('si apply %s, no anuncia éxito y termina con 1', async (_case, answer, confirmed) => {
      reply(preview(), { ...applied, ...answer });
      await expect(handleUpdate('checkout', { yes: true })).rejects.toMatchObject({ name: 'CliError', exitCode: ExitCode.GENERAL_ERROR,
        message: `La actualización del módulo 'checkout' no coincide con la vista previa: el servidor confirmó ${confirmed}. ` +
          "Restaura el estado anterior con 'qap rollback checkout --to id'." });
      expect(output).toBe(PRINTED + backupLine());
    });

    it('si apply no coincide y no hubo respaldo, no sugiere ninguno', async () => {
      reply(preview(), { ...applied, applied: [], backup_id: null, backup_path: null });
      await expect(handleUpdate('checkout', { yes: true })).rejects.toMatchObject({ exitCode: ExitCode.GENERAL_ERROR,
        message: "La actualización del módulo 'checkout' no coincide con la vista previa: el servidor confirmó 0 de 2 cambio(s)." });
      expect(output).toBe(PRINTED);
    });

    it('un fallo a medias enumera lo que quedó escrito', async () => {
      const failure = { ...applied, status: 'error', code: 'update_incomplete', mensaje: 'Quedó incompleta.' };
      reply(preview(), { ...failure, applied: [DIFF[0]], pending: [DIFF[1]] }, preview(), { ...failure, applied: [], pending: DIFF });

      await expect(handleUpdate('checkout', { yes: true })).rejects.toMatchObject({ message: 'Quedó incompleta.', exitCode: ExitCode.GENERAL_ERROR });
      expect(output).toBe(`${PRINTED}${backupLine()}Cambios escritos antes del fallo (1 de 2):\n  - description\n`);

      output = '';
      await expect(handleUpdate('checkout', { yes: true })).rejects.toMatchObject({ message: 'Quedó incompleta.', exitCode: ExitCode.GENERAL_ERROR });
      expect(output).toBe(`${PRINTED}${backupLine()}Cambios escritos antes del fallo (0 de 2): ninguno.\n`);
    });

    it('avisa antes de preguntar si una vista tiene prioridad sobre lo que se actualiza', async () => {
      reply(preview({ shadowed_by: ['views/default/context.yaml', 'views/default/\u001b[31mselectors.json'] }));
      await handleUpdate('checkout', { dryRun: true });
      expect(output).toBe(`${PRINTED.trimEnd()}
Aviso: views/default/context.yaml tiene prioridad sobre el archivo que se actualiza; QAP seguirá leyendo la vista.
Aviso: views/default/[31mselectors.json tiene prioridad sobre el archivo que se actualiza; QAP seguirá leyendo la vista.

[DRY RUN] 2 campo(s) cambiarían. Ningún archivo fue modificado.
`);
    });

    it('sin módulo no consulta al servidor', async () => {
      await expect(handleUpdate('')).rejects.toMatchObject({
        message: 'Debe especificar un módulo para actualizar (ej. "qap update <module>").', exitCode: ExitCode.DATA_ERROR });
      expect(mocks.call).not.toHaveBeenCalled();
    });
  });

  describe('rollback', () => {
    const TOKEN = 'b'.repeat(64);
    const backups = { status: 'success', read_only: true, module: 'checkout', backups: ['id-2', 'id-1'], total: 2, truncated: false, selected: 'id-2', confirmation_token: TOKEN };
    const LIST = "Respaldos de 'checkout' (del más reciente al más antiguo):\n  - id-2  (seleccionado)\n  - id-1\n";
    const requestRollback = ['qap_project', { action: 'module_rollback', module_key: 'checkout', backup_id: 'id-2', confirmation_token: TOKEN }];

    it.each([
      ['con módulo', 'checkout', {}, { module_key: 'checkout' }],
      ['solo con --to', '', { to: 'id-2' }, { backup_id: 'id-2' }],
    ])('sin terminal y sin --yes falla cerrado: lista, exige --yes y no restaura (%s)', async (_case, module, options, target) => {
      reply(backups);
      await expect(handleRollback(module, options)).rejects.toMatchObject({
        name: 'UsageError', exitCode: ExitCode.USAGE,
        message: 'No hay una terminal interactiva para confirmar el rollback del módulo "checkout" con el respaldo "id-2". ' +
          'Repite el comando con --yes para restaurarlo. No se restauró nada.' });
      expect(requests()).toEqual([['qap_project', { action: 'module_backups', ...target }]]);
      expect(output).toBe(LIST);
      expect(mocks.confirm).not.toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
    });

    it('con --yes restaura el más reciente sin preguntar, también sin terminal', async () => {
      reply(backups, { status: 'success' });
      await handleRollback('checkout', { yes: true });
      expect(requests()).toEqual([['qap_project', { action: 'module_backups', module_key: 'checkout' }], requestRollback]);
      expect(output).toBe(`${LIST}✔ Rollback completado para el módulo "checkout" utilizando el respaldo id-2.\n`);
      expect(mocks.confirm).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(0);
    });

    it('--to sin módulo, o con el módulo vacío, usa el módulo que encuentra el servidor', async () => {
      reply(backups, { status: 'success' });
      await handleRollback('', { to: 'id-2', yes: true });
      expect(requests()).toEqual([['qap_project', { action: 'module_backups', backup_id: 'id-2' }], requestRollback]);
    });

    it.each([[true, 2], [false, 1]])('con terminal pregunta antes de restaurar: %s', async (accepted, calls) => {
      process.stdin.isTTY = true;
      mocks.confirm.mockResolvedValue(accepted);
      reply(backups, { status: 'success' });
      await handleRollback('checkout');
      expect(mocks.confirm.mock.calls).toEqual([[{
        message: "¿Está seguro de realizar el rollback del módulo 'checkout' utilizando el respaldo 'id-2'?", default: false }]]);
      expect(mocks.call).toHaveBeenCalledTimes(calls);
      expect(output).toBe(LIST + (accepted
        ? '✔ Rollback completado para el módulo "checkout" utilizando el respaldo id-2.\n' : 'Rollback cancelado por el usuario.\n'));
    });

    it('--to "" con módulo nunca restaura el más reciente', async () => {
      reply(backups);
      await expect(handleRollback('checkout', { to: '', yes: true })).rejects.toMatchObject({
        message: 'No se encontró el respaldo "" para el módulo "checkout".', exitCode: ExitCode.DATA_ERROR });
      reply({ status: 'error', code: 'backups_not_found', mensaje: 'Sin respaldos.' });
      await expect(handleRollback('checkout', { to: '', yes: true })).rejects.toThrow('Sin respaldos.');
      expect(requests()).toEqual(Array(2).fill(['qap_project', { action: 'module_backups', module_key: 'checkout' }]));
      expect(output).toBe('');
    });

    it.each([[undefined, {}], ['', { to: '' }]])('sin módulo ni identificador no consulta al servidor: %j %j', async (module, options) => {
      await expect(handleRollback(module, options)).rejects.toMatchObject({ exitCode: ExitCode.DATA_ERROR,
        message: 'Debe especificar un módulo o un identificador de respaldo (ej. "qap rollback <module>" o "qap rollback --to <id>").' });
      expect(mocks.call).not.toHaveBeenCalled();
    });

    it('si la restauración falla, no anuncia éxito', async () => {
      reply(backups, { status: 'error', code: 'rollback_incomplete', mensaje: 'Quedó incompleta.' });
      await expect(handleRollback('checkout', { yes: true })).rejects.toMatchObject({ message: 'Quedó incompleta.', exitCode: ExitCode.GENERAL_ERROR });
      expect(output).toBe(LIST);
    });

    it('si el servidor acota la lista, lo dice', async () => {
      reply({ ...backups, total: 20_001 }, { status: 'success' });
      await handleRollback('checkout', { yes: true });
      expect(output).toContain('  - id-1\nSe muestran los primeros 2 de 20001.\n');
    });
  });

  describe('prune', () => {
    const counts = { status: 'success', candidateRunsCount: 1, candidateArtifactsCount: 10, candidateBytes: 8662, candidateHashesCount: 1,
      candidateExecutionsCount: 1, markedHistoryEntriesCount: 2 };
    const nothing = { status: 'success', candidateRunsCount: 0, candidateArtifactsCount: 0, candidateBytes: 0, candidateHashesCount: 0,
      candidateExecutionsCount: 0, markedHistoryEntriesCount: 0 };
    const DEFAULTS = { dryRun: false, maxEntries: 50, includeScreenshots: false, includeHashes: false, includeExecutions: true };

    it('sin opciones no envía antigüedad ni cuota, e imprime solo el resumen', async () => {
      reply(nothing);
      const result = await handlePrune();
      expect(requests()).toEqual([['qap_prune', DEFAULTS]]);
      expect(output).toBe('✔ Poda completada: 0 bytes liberados. 0 corrida(s) eliminada(s), 0 artefacto(s) multimedia purgados.\n');
      expect(result).toEqual({ candidateRunsCount: 0, candidateArtifactsCount: 0, candidateBytes: 0, candidateHashesCount: 0,
        candidateExecutionsCount: 0, markedHistoryEntriesCount: 0, isDryRun: false });
    });

    it('con todas las opciones, en simulación y sin alcanzar la cuota', async () => {
      reply({ ...counts, quotaSatisfied: false, remainingRuntimeBytes: 300 });
      const result = await handlePrune({ olderThanDays: '20', maxEntries: '2', maxBytes: '100', includeScreenshots: true, includeHashes: true, dryRun: true });
      expect(requests()).toEqual([['qap_prune', { dryRun: true, maxEntries: 2, includeScreenshots: true, includeHashes: true, includeExecutions: true,
        olderThanDays: 20, maxBytes: 100 }]]);
      expect(output).toBe('Cuota no alcanzable sin eliminar registros o contenido protegido; se conserva.\n' +
        '[DRY RUN] Espacio liberable estimado: 8662 bytes (1 corrida(s) candidata(s), 10 artefacto(s) multimedia, 1 hash(es)). Ningún archivo fue eliminado.\n' +
        'Ejecuciones en .qa/executions: 1. Entradas de historial marcadas con execution_exists: false: 2.\n');
      expect(result).toMatchObject({ isDryRun: true, quotaSatisfied: false, remainingRuntimeBytes: 300 });
    });

    it('un 0 explícito se envía: no es lo mismo que omitirlo', async () => {
      reply({ ...nothing, quotaSatisfied: true, remainingRuntimeBytes: 0 });
      await handlePrune({ olderThanDays: '0', maxEntries: '0', maxBytes: '0' });
      expect(requests()).toEqual([['qap_prune', { ...DEFAULTS, maxEntries: 0, olderThanDays: 0, maxBytes: 0 }]]);
      expect(output).not.toContain('Cuota');
    });

    it.each(['olderThanDays', 'maxEntries', 'maxBytes'])('valida %s antes de consultar al servidor', async (option) => {
      for (const value of ['-1', 'abc', '1.5']) await expect(handlePrune({ [option]: value })).rejects.toThrow('requires a non-negative safe integer');
      await expect(handlePrune({ [option]: '' })).rejects.toThrow('requires a number');
      expect(mocks.call).not.toHaveBeenCalled();
    });
  });

  it('sin .qa responden sin consultar al servidor', async () => {
    rmSync(join(root, '.qa'), { recursive: true });

    await expect(handleContext('checkout')).rejects.toMatchObject({ message: "El módulo 'checkout' no existe en .qa/modules/", exitCode: 1 });
    await expect(handleUpdate('checkout')).rejects.toMatchObject({ message: "El módulo 'checkout' no existe en el almacenamiento.", exitCode: 65 });
    await expect(handleRollback('checkout')).rejects.toMatchObject({ message: 'No se encontraron respaldos previos para el módulo "checkout".', exitCode: 65 });
    await expect(handleRollback(undefined, { to: 'x' })).rejects.toMatchObject({ message: 'No se encontraron directorios de respaldos en el proyecto.', exitCode: 65 });
    expect(output).toBe('');
    await handleSearch('email');
    expect(output).toBe('No hay módulos disponibles para realizar la búsqueda.\n');
    output = '';
    await handleSearch('email', 'checkout');
    expect(output).toBe('\n=== Búsqueda de Selectores para: "email" ===\nNo se encontraron selectores que coincidan con "email".\n\n');
    output = '';
    await handlePrune({ dryRun: true });
    expect(output).toBe(`El directorio runtime no existe en ${join(root, '.qa', 'runtime')}. No hay nada para podar.\n`);
    expect(mocks.call).not.toHaveBeenCalled();
  });
});
