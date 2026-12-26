import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { ProcessingBudget, ProcessingLimitError } from '@qap/engine';
import { FileSystemStorage, LockManager } from '@qap/knowledge';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';

import { computeModuleSemanticHash } from '../handlers/module-operations.js';

import { LocalProject, sha256, type Answer } from './helpers/local-project.js';

const MODULE = '.qa/modules/checkout';
const CACHE = '.qa/cache/discover/checkout.module.json';
const DISCOVERED = {
  name: 'checkout', description: 'nueva', path: '/checkout', tags: ['nuevo', 'pago'],
  context: { forms: [{ inputs: [{ key: 'tarjeta', selector: '#card' }, { key: 'sin-selector' }] }], inputs: [{ key: 'email', selector: '#new' }] },
};
const CONTEXT = "_version: '2'\nmodule: checkout\ndescription: original\ntags: [viejo]\nbase_route: /old\nextra: se-conserva\n";
const ID1 = '2026-01-10T09-00-00-000Z', ID2 = '2026-02-10T09-00-00-000Z';

describe('qap_project: actualizar y restaurar módulos', { timeout: 30_000 }, () => {
  let project: LocalProject;
  beforeEach(() => {
    project = new LocalProject();
    project.write(`${MODULE}/context.yaml`, CONTEXT);
    project.write(`${MODULE}/selectors.json`, JSON.stringify({ selectors: { email: '#old', propio: '#mio' } }));
    project.write(CACHE, JSON.stringify(DISCOVERED));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    project.dispose();
  });

  const preview = (args: Record<string, unknown> = {}) => project.project('module_update_preview', { module_key: 'checkout', ...args });
  const apply = (token: unknown, args: Record<string, unknown> = {}) =>
    project.project('module_update_apply', { module_key: 'checkout', confirmation_token: token, ...args });
  const backups = (args: Record<string, unknown> = { module_key: 'checkout' }) => project.project('module_backups', args);
  const rollback = (token: unknown, backup_id = ID1, args: Record<string, unknown> = {}) =>
    project.project('module_rollback', { module_key: 'checkout', backup_id, confirmation_token: token, ...args });
  const moduleTree = () => project.tree(MODULE);

  describe('vista previa y aplicación', () => {
    it('aplica desde otro servidor exactamente lo que mostró, con respaldo previo', async () => {
      const before = project.tree();
      const seen = await preview();
      expect(seen).toEqual({
        isError: false, status: 'confirmation_required', read_only: true, module: 'checkout', protected_files: [],
        diff: [
          { field: 'description', before: 'original', after: 'nueva' }, { field: 'tags', before: 'viejo', after: 'nuevo, pago' },
          { field: 'base_route', before: '/old', after: '/checkout' },
          { field: 'selectors.tarjeta', before: '', after: '#card' }, { field: 'selectors.email', before: '#old', after: '#new' },
        ],
        confirmation_token: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      expect(project.tree()).toEqual(before);
      const previousHash = computeModuleSemanticHash(project.path(MODULE)).hash;

      const done = await apply(seen.confirmation_token);
      expect(done).toEqual({ isError: false, status: 'success', module: 'checkout', applied_count: 5, applied: seen.diff,
        backup_id: expect.any(String), backup_path: `.qa/cache/backups/checkout/${done.backup_id}` });
      expect(project.read(`${done.backup_path}/context.yaml`)).toBe(CONTEXT);
      expect(JSON.parse(project.read(`${done.backup_path}/semantic-hash.json`))).toMatchObject({ hash: previousHash });
      expect(YAML.parse(project.read(`${MODULE}/context.yaml`))).toEqual({ _version: '2', module: 'checkout', description: 'nueva',
        tags: ['nuevo', 'pago'], base_route: '/checkout', extra: 'se-conserva' });
      expect(JSON.parse(project.read(`${MODULE}/selectors.json`))).toMatchObject({
        selectors: { email: '#new', propio: '#mio', tarjeta: '#card' }, metadata: { source: 'qap update' } });
      expect(JSON.parse(project.read(`${MODULE}/semantic-hash.json`))).toMatchObject({ hash: computeModuleSemanticHash(project.path(MODULE)).hash });

      const again = await preview();
      expect(again).toMatchObject({ isError: false, status: 'success', diff: [] });
      expect(again).not.toHaveProperty('confirmation_token');
      expect(await apply(seen.confirmation_token)).toMatchObject({ code: 'confirmation_stale' });

      const listed = await backups();
      expect(await rollback(listed.confirmation_token, listed.selected)).toMatchObject({ isError: false, status: 'success', restored_files: ['context.yaml', 'selectors.json'] });
      expect(project.read(`${MODULE}/context.yaml`)).toBe(CONTEXT);
      expect(JSON.parse(project.read(`${MODULE}/semantic-hash.json`))).toMatchObject({ hash: previousHash });
    });

    it.each([
      ['el contexto', `${MODULE}/context.yaml`], ['los selectores', `${MODULE}/selectors.json`], ['un archivo que solo se respalda', `${MODULE}/repo-map.json`],
      ['un caso protegible', `${MODULE}/tests/TC-1.yaml`], ['la vista', `${MODULE}/views/default/selectors.json`], ['los datos descubiertos', CACHE],
    ])('si cambia %s después de la vista previa, no escribe', async (_name, path) => {
      const { confirmation_token: token } = await preview();
      project.write(path, path === CACHE ? JSON.stringify({ ...DISCOVERED, description: 'otra' }) : '{}');
      const before = project.tree();
      expect(await apply(token)).toEqual({ isError: true, status: 'error', code: 'confirmation_stale', mensaje:
        "Los archivos del módulo 'checkout' cambiaron después de la vista previa; no se modificó nada. Repite el comando para ver el estado actual." });
      expect(project.tree()).toEqual(before);
    });

    it('un token solo vale para su acción, su módulo y la misma decisión sobre los protegidos', async () => {
      const { confirmation_token: token } = await preview();
      project.write('.qa/modules/otro/context.yaml', CONTEXT);
      project.write('.qa/cache/discover/otro.module.json', JSON.stringify(DISCOVERED));
      expect(await apply(token, { include_protected: true })).toMatchObject({ code: 'confirmation_stale' });
      expect(await apply(token, { module_key: 'otro' })).toMatchObject({ code: 'confirmation_stale' });
      project.write(`.qa/cache/backups/checkout/${ID1}/context.yaml`, CONTEXT);
      expect(await rollback(token)).toMatchObject({ code: 'confirmation_stale' });
      expect(project.read(`${MODULE}/context.yaml`)).toBe(CONTEXT);
    });
  });

  describe('qué se compara', () => {
    it('compara contra la raíz, que es donde escribe, aunque exista el de la vista; sin context.yaml en la raíz, contra vacío', async () => {
      rmSync(project.path(`${MODULE}/context.yaml`));
      project.write(`${MODULE}/views/default/context.yaml`, 'description: vista\n');
      expect((await preview()).diff[0]).toEqual({ field: 'description', before: '', after: 'nueva' });
      project.write(`${MODULE}/context.yaml`, CONTEXT);
      expect((await preview()).diff[0]).toEqual({ field: 'description', before: 'original', after: 'nueva' });
    });

    it('la vista protegida se lista pero no excluye los metadatos; la raíz protegida sí', async () => {
      project.write(`${MODULE}/views/default/context.yaml`, 'manually_edited: true\ndescription: vista\n');
      const fields = (answer: Answer) => (answer.diff as Array<{ field: string }>).map(({ field }) => field);
      const view = await preview();
      expect(view.protected_files).toEqual(['views/default/context.yaml']);
      expect(fields(view)).toContain('description');

      const guarded = `${CONTEXT}manually_edited: true\n`;
      project.write(`${MODULE}/context.yaml`, guarded);
      const root = await preview();
      expect(root.protected_files).toEqual(['context.yaml', 'views/default/context.yaml']);
      expect(fields(root)).toEqual(['selectors.tarjeta', 'selectors.email']);
      expect(await apply(root.confirmation_token)).toMatchObject({ status: 'success', applied_count: 2 });
      expect(project.read(`${MODULE}/context.yaml`)).toBe(guarded);
    });

    it('include_protected no recorre ni devuelve los protegidos y sí los sobrescribe', async () => {
      project.write(`${MODULE}/context.yaml`, `${CONTEXT}manually_edited: true\n`);
      project.write(`${MODULE}/rules.yaml`, `# ${'x'.repeat(256 * 1024)}`);
      expect(await preview()).toMatchObject({ code: 'module_file_too_large' });
      const seen = await preview({ include_protected: true });
      expect(seen).toMatchObject({ protected_files: [], status: 'confirmation_required' });
      expect(await apply(seen.confirmation_token, { include_protected: true })).toMatchObject({ status: 'success', applied_count: 5 });
      expect(project.read(`${MODULE}/context.yaml`)).toContain('nueva');
    });

    it.each([['vacío', ''], ['con una lista', '- uno\n'], ['con un escalar', 'texto\n']])('un context.yaml %s se repara', async (_name, content) => {
      project.write(`${MODULE}/context.yaml`, content);
      const seen = await preview();
      expect(seen.diff[0]).toEqual({ field: 'description', before: '', after: 'nueva' });
      expect(await apply(seen.confirmation_token)).toMatchObject({ status: 'success' });
      expect(YAML.parse(project.read(`${MODULE}/context.yaml`))).toEqual({ _version: '2', module: 'checkout', description: 'nueva', tags: ['nuevo', 'pago'], base_route: '/checkout' });
    });

    it('un TC con YAML inválido no está protegido, y unos selectores ilegibles cuentan como ausentes', async () => {
      project.write(`${MODULE}/tests/TC-1.yaml`, 'roto: [\n');
      project.write(`${MODULE}/selectors.json`, '{');
      const seen = await preview();
      expect(seen).toMatchObject({ protected_files: [], status: 'confirmation_required' });
      expect(seen.diff).toContainEqual({ field: 'selectors.email', before: '', after: '#new' });
    });
  });

  describe('lo anunciado es lo que se guarda', () => {
    type Entry = { field: string; before: string; after: string };
    /** El texto de un campo del diff, leído de los archivos de la raíz del módulo. */
    const onDisk = (field: string): string => {
      if (field.startsWith('selectors.')) {
        const { selectors } = JSON.parse(project.read(`${MODULE}/selectors.json`)) as { selectors: Record<string, unknown> };
        return String(selectors[field.slice('selectors.'.length)]);
      }
      const context = YAML.parse(project.read(`${MODULE}/context.yaml`)) as Record<string, unknown>;
      return field === 'tags' ? (context.tags as unknown[]).join(', ') : String(context[field]);
    };
    const discover = (data: Record<string, unknown>) => { project.write(CACHE, JSON.stringify({ name: 'checkout', ...data })); };

    it.each<[string, () => void, string[]]>([
      ['los datos de partida', () => undefined, ['description', 'tags', 'base_route', 'selectors.tarjeta', 'selectors.email']],
      ['lo descubierto sin descripción ni ruta', () => { discover({ tags: ['nuevo'], context: DISCOVERED.context }); },
        ['tags', 'selectors.tarjeta', 'selectors.email']],
      ['etiquetas que solo cambian de forma', () => {
        project.write(`${MODULE}/context.yaml`, "_version: '2'\nmodule: checkout\ndescription: original\ntags: ['a, b']\n");
        discover({ description: 'nueva', tags: ['a', 'b'] });
      }, ['description']],
      ['un selector descubierto que no es texto', () => {
        project.write(`${MODULE}/selectors.json`, JSON.stringify({ selectors: { igual: 5, distinto: 6 } }));
        discover({ context: { inputs: [{ key: 'igual', selector: '5' }, { key: 'distinto', selector: 7 }, { key: 'nuevo', selector: 8 }] } });
      }, ['selectors.distinto', 'selectors.nuevo']],
      ['textos que YAML podría leer como otro tipo', () => {
        discover({ description: 'yes', path: ' /con espacios ', tags: ['1e3', 'null', '2026-01-10', 'dos\nlíneas', ': # [x', ''] });
      }, ['description', 'tags', 'base_route']],
      ['la vista default presente', () => {
        project.write(`${MODULE}/views/default/context.yaml`, 'description: vista\ntags: [de-la-vista]\n');
        project.write(`${MODULE}/views/default/selectors.json`, JSON.stringify({ selectors: { email: '#vista' } }));
      }, ['description', 'tags', 'base_route', 'selectors.tarjeta', 'selectors.email']],
    ])('apply devuelve el diff de la vista previa, que coincide con el disco, y la siguiente vista previa queda vacía: %s', async (_name, arrange, fields) => {
      arrange();
      const seen = await preview();
      const diff = seen.diff as Entry[];
      expect(diff.map(({ field }) => field)).toEqual(fields);

      const done = await apply(seen.confirmation_token);
      expect(done).toMatchObject({ isError: false, status: 'success', applied_count: fields.length, applied: diff });
      for (const { field, after } of diff) expect(onDisk(field), field).toBe(after);

      const again = await preview();
      expect(again).toMatchObject({ isError: false, status: 'success', diff: [] });
      expect(again).not.toHaveProperty('confirmation_token');
    });

    it('un dato que falta en lo descubierto ni se anuncia ni se borra', async () => {
      discover({ cases: [] });
      const before = project.tree();
      const seen = await preview();
      expect(seen).toEqual({ isError: false, status: 'success', read_only: true, module: 'checkout', diff: [], protected_files: [] });
      expect(await apply('a'.repeat(64))).toMatchObject({ isError: true, code: 'confirmation_stale' });
      expect(project.tree()).toEqual(before);
      expect(existsSync(project.path('.qa/cache/backups'))).toBe(false);
    });

    it('solo se escriben los campos anunciados', async () => {
      project.write(`${MODULE}/context.yaml`, "_version: '2'\nmodule: checkout\ndescription: original\ntags: ['a, b']\nbase_route: /old\n");
      project.write(`${MODULE}/selectors.json`, JSON.stringify({ selectors: { n: 5 } }));
      discover({ description: 'nueva', tags: ['a', 'b'], context: { inputs: [{ key: 'n', selector: '5' }] } });
      const selectorsBefore = moduleTree()[`${MODULE}/selectors.json`];

      const seen = await preview();
      expect(seen.diff).toEqual([{ field: 'description', before: 'original', after: 'nueva' }]);
      expect(await apply(seen.confirmation_token)).toMatchObject({ status: 'success', applied_count: 1, applied: seen.diff });
      expect(YAML.parse(project.read(`${MODULE}/context.yaml`))).toEqual({
        _version: '2', module: 'checkout', description: 'nueva', tags: ['a, b'], base_route: '/old' });
      expect(moduleTree()[`${MODULE}/selectors.json`]).toBe(selectorsBefore);
    });

    it('con vista, compara y escribe la raíz, avisa y conserva los selectores propios de la raíz', async () => {
      const views = ['views/default/context.yaml', 'views/default/selectors.json'];
      project.write(`${MODULE}/${views[0]}`, 'description: vista\n');
      project.write(`${MODULE}/${views[1]}`, JSON.stringify({ selectors: { email: '#vista' } }));
      const viewsBefore = views.map(view => moduleTree()[`${MODULE}/${view}`]);

      const seen = await preview();
      expect(seen.shadowed_by).toEqual(views);
      expect(seen.diff).toContainEqual({ field: 'description', before: 'original', after: 'nueva' });
      expect(seen.diff).toContainEqual({ field: 'selectors.email', before: '#old', after: '#new' });

      const done = await apply(seen.confirmation_token);
      expect(done).toMatchObject({ isError: false, status: 'success', applied: seen.diff, shadowed_by: views });
      expect(JSON.parse(project.read(`${MODULE}/selectors.json`))).toMatchObject({ selectors: { email: '#new', propio: '#mio', tarjeta: '#card' } });
      expect(views.map(view => moduleTree()[`${MODULE}/${view}`])).toEqual(viewsBefore);
      expect(await preview()).not.toHaveProperty('shadowed_by');
    });

    it('solo avisa de la vista de los archivos que va a sobrescribir', async () => {
      project.write(`${MODULE}/views/default/context.yaml`, 'description: vista\n');
      project.write(`${MODULE}/views/default/selectors.json`, '{}');
      discover({ description: 'nueva' });
      expect((await preview()).shadowed_by).toEqual(['views/default/context.yaml']);
      discover({ context: DISCOVERED.context });
      expect((await preview()).shadowed_by).toEqual(['views/default/selectors.json']);
    });

    it('si falla a mitad, dice qué cambios quedaron escritos', async () => {
      const seen = await preview();
      const diff = seen.diff as Entry[];
      const selectorsBefore = moduleTree()[`${MODULE}/selectors.json`];
      vi.spyOn(FileSystemStorage.prototype, 'saveModuleSelectors').mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'EPERM' }));

      const failed = await apply(seen.confirmation_token);

      expect(failed).toEqual({ isError: true, status: 'error', code: 'update_incomplete',
        mensaje: `La actualización del módulo 'checkout' quedó incompleta. Restaura el estado anterior con 'qap rollback checkout --to ${failed.backup_id}'.`,
        backup_id: expect.any(String), backup_path: `.qa/cache/backups/checkout/${failed.backup_id}`,
        applied_count: 3, applied: diff.slice(0, 3), pending: diff.slice(3) });
      expect(diff.slice(3).map(({ field }) => field)).toEqual(['selectors.tarjeta', 'selectors.email']);
      expect(project.read(`${MODULE}/context.yaml`)).toContain('nueva');
      expect(moduleTree()[`${MODULE}/selectors.json`]).toBe(selectorsBefore);
    });

    it('si lo que queda en disco no es lo anunciado, no anuncia éxito', async () => {
      const seen = await preview();
      const diff = seen.diff as Entry[];
      // Una escritura que dice haber terminado sin haber cambiado el archivo.
      vi.spyOn(FileSystemStorage.prototype, 'saveModuleContext').mockResolvedValueOnce(undefined);

      const failed = await apply(seen.confirmation_token);

      expect(failed).toMatchObject({ isError: true, status: 'error', code: 'update_incomplete', backup_id: expect.any(String),
        mensaje: `La actualización del módulo 'checkout' quedó incompleta. Restaura el estado anterior con 'qap rollback checkout --to ${failed.backup_id}'.`,
        applied_count: 2, applied: diff.slice(3), pending: diff.slice(0, 3) });
      expect(project.read(`${MODULE}/context.yaml`)).toBe(CONTEXT);
    });
  });

  describe('errores previos a escribir', () => {
    it.each([
      ['contexto con sintaxis inválida', `${MODULE}/context.yaml`, 'description: [SECRETO\n'], ['tags que no es una lista', `${MODULE}/context.yaml`, 'tags: ventas\n'],
      ['caché inválida', CACHE, '{SECRETO'], ['caché nula', CACHE, 'null'], ['forms que no es una lista', CACHE, JSON.stringify({ context: { forms: 3 } })],
    ])('%s: nombra el archivo y conserva la lista de protegidos', async (_name, path, content) => {
      project.write(`${MODULE}/rules.yaml`, 'manually_edited: true\n');
      project.write(path, content);
      expect(await preview()).toEqual({ isError: true, status: 'error', code: 'module_file_invalid',
        mensaje: `El archivo ${path} no se puede interpretar.`, protected_files: ['rules.yaml'] });
    });

    it('distingue un módulo que no existe de uno sin datos descubiertos', async () => {
      expect(await preview({ module_key: 'no-existe' })).toEqual({ isError: true, status: 'error', code: 'module_not_found', mensaje: "El módulo 'no-existe' no existe en el almacenamiento." });
      rmSync(project.path(CACHE));
      expect(await preview()).toEqual({ isError: true, status: 'error', code: 'module_not_discovered', protected_files: [],
        mensaje: "No hay datos descubiertos para 'checkout'. Ejecuta 'qap discover checkout --phase navigate' primero." });
    });

    it('rechaza lo que después no se podría volver a leer', async () => {
      project.write(CACHE, JSON.stringify({ ...DISCOVERED, description: 'x'.repeat(256 * 1024) }));
      const before = moduleTree();
      expect(await preview()).toMatchObject({ code: 'module_file_too_large', mensaje: `El archivo ${MODULE}/context.yaml supera los límites de lectura.` });
      expect(moduleTree()).toEqual(before);
    });

    it('si la memoria del proceso se agota al calcular la huella, lo dice y no culpa a un archivo', async () => {
      const before = project.tree();
      const original = ProcessingBudget.prototype.checkTime;
      const exceeded = (code: 'MEMORY_EXCEEDED' | 'VOLUME_EXCEEDED') => vi.spyOn(ProcessingBudget.prototype, 'checkTime')
        .mockImplementation(function (this: ProcessingBudget, stage: string) {
          if (stage === 'huella semántica') throw new ProcessingLimitError(code, 'Tope (prueba).');
          original.call(this, stage);
        });
      exceeded('MEMORY_EXCEEDED');
      expect(await preview()).toEqual({ isError: true, status: 'error', code: 'module_operation_failed', protected_files: [],
        mensaje: 'No se pudo completar la operación. Tope (prueba).' });
      vi.restoreAllMocks();
      exceeded('VOLUME_EXCEEDED');
      expect(await preview()).toMatchObject({ code: 'module_file_too_large', mensaje: `El archivo ${MODULE}/selectors.json supera los límites de lectura.` });
      expect(project.tree()).toEqual(before);
    });

    it('no escribe a través de una unión en la carpeta de respaldos', async () => {
      const outside = join(project.base, 'fuera');
      mkdirSync(outside);
      mkdirSync(project.path('.qa/cache/backups'), { recursive: true });
      const { confirmation_token: token } = await preview();
      symlinkSync(outside, project.path('.qa/cache/backups/checkout'), 'junction');
      const before = moduleTree();
      expect(await apply(token)).toMatchObject({ code: 'project_path_unsafe' });
      expect(readdirSync(outside)).toEqual([]);
      expect(moduleTree()).toEqual(before);
    });
  });

  describe('fallos al escribir', () => {
    it('si falla el respaldo, el módulo queda intacto y no se lista un respaldo a medias', async () => {
      project.write(`${MODULE}/repo-map.json/es-una-carpeta.txt`, '');
      const { confirmation_token: token, diff } = await preview();
      const before = moduleTree();
      expect(await apply(token)).toMatchObject({ isError: true, code: 'update_incomplete', backup_id: null, backup_path: null,
        applied_count: 0, applied: [], pending: diff,
        mensaje: expect.stringMatching(/^No se pudo crear el respaldo del módulo 'checkout' \(E[A-Z]+.*\); no se modificó nada\.$/) });
      expect(moduleTree()).toEqual(before);
      expect(readdirSync(project.path('.qa/cache/backups/checkout'))).toEqual([]);
      expect(await backups()).toMatchObject({ code: 'backups_not_found' });
    });

    it('si falla después, dice qué respaldo devuelve el estado anterior, y sirve', async () => {
      // Una carpeta con contenido no se puede reemplazar por un archivo.
      project.write(`${MODULE}/semantic-hash.json/ocupado.txt`, '');
      const { confirmation_token: token, diff } = await preview();
      const failed = await apply(token);
      expect(failed).toMatchObject({ isError: true, code: 'update_incomplete', backup_id: expect.any(String), backup_path: `.qa/cache/backups/checkout/${failed.backup_id}`,
        applied_count: 5, applied: diff, pending: [],
        mensaje: `La actualización del módulo 'checkout' quedó incompleta. Restaura el estado anterior con 'qap rollback checkout --to ${failed.backup_id}'.` });
      rmSync(project.path(`${MODULE}/semantic-hash.json`), { recursive: true });
      const listed = await backups({ module_key: 'checkout', backup_id: failed.backup_id });
      expect(await rollback(listed.confirmation_token, failed.backup_id as string)).toMatchObject({ status: 'success' });
      expect(project.read(`${MODULE}/context.yaml`)).toBe(CONTEXT);
    });
  });

  describe('respaldos y restauración', () => {
    /** Respaldo válido salvo lo que cambie `overrides` (`null`: sin ese archivo). */
    const backup = (id: string, overrides: { manifest?: string | null; semantic?: string; files?: Record<string, string> } = {}, module = 'checkout') => {
      const folder = `.qa/cache/backups/${module}/${id}`;
      const files = overrides.files ?? { 'context.yaml': `description: ${id}\nbase_route: /r\n`, 'tests/plan.json': `{"id":"${id}"}` };
      for (const [name, content] of Object.entries(files)) project.write(`${folder}/${name}`, content);
      const manifest = overrides.manifest === undefined
        ? JSON.stringify({ files: Object.fromEntries(Object.entries(files).map(([name, content]) => [name, sha256(content)])) }) : overrides.manifest;
      if (manifest !== null) project.write(`${folder}/manifest.json`, manifest);
      if (overrides.semantic !== undefined) project.write(`${folder}/semantic-hash.json`, overrides.semantic);
    };

    it('lista del más reciente al más antiguo, sin temporales, y restaura conservando lo que el respaldo no tiene', async () => {
      backup(ID1); backup(ID2); backup(`.${ID2}.tmp`);
      const before = project.tree();
      const listed = await backups();
      expect(listed).toEqual({ isError: false, status: 'success', read_only: true, module: 'checkout', backups: [ID2, ID1], total: 2, truncated: false,
        selected: ID2, confirmation_token: expect.stringMatching(/^[0-9a-f]{64}$/) });
      expect(await backups({ module_key: 'checkout', backup_id: ID1 })).toMatchObject({ selected: ID1, backups: [ID2, ID1] });
      expect(project.tree()).toEqual(before);

      expect(await rollback(listed.confirmation_token, ID2)).toEqual({ isError: false, status: 'success', module: 'checkout', backup_id: ID2,
        restored_files: ['context.yaml', 'tests/plan.json'], restored_total: 2 });
      expect(project.read(`${MODULE}/context.yaml`)).toBe(`description: ${ID2}\nbase_route: /r\n`);
      expect(project.read(`${MODULE}/selectors.json`)).toContain('#mio');
      expect(Object.keys(moduleTree()).filter(path => path.endsWith('.rollback-tmp') || path.endsWith('manifest.json'))).toEqual([]);
      expect(JSON.parse(project.read(`${MODULE}/semantic-hash.json`))).toMatchObject({ hash: computeModuleSemanticHash(project.path(MODULE)).hash });
    });

    it('encuentra un respaldo por identificador, aunque haya archivos sueltos entre las carpetas, y restaura un módulo borrado', async () => {
      backup(ID1); backup(ID2, {}, 'a-otro');
      project.write('.qa/cache/backups/a-historial.jsonl', '{}\n');
      rmSync(project.path(MODULE), { recursive: true });
      const listed = await backups({ backup_id: ID1 });
      expect(listed).toMatchObject({ module: 'checkout', selected: ID1 });
      expect(await rollback(listed.confirmation_token)).toMatchObject({ status: 'success' });
      expect(project.read(`${MODULE}/tests/plan.json`)).toBe(`{"id":"${ID1}"}`);
    });

    it('explica qué respaldo falta', async () => {
      const text = async (args: Record<string, unknown>) => { const { code, mensaje } = await backups(args); return [code, mensaje]; };
      expect(await text({ backup_id: ID1 })).toEqual(['backups_not_found', 'No se encontraron directorios de respaldos en el proyecto.']);
      expect(await text({ module_key: 'checkout' })).toEqual(['backups_not_found', 'No se encontraron respaldos previos para el módulo "checkout".']);
      backup(ID1);
      expect(await text({ backup_id: 'x' })).toEqual(['backup_not_found', 'No se encontró el respaldo con el identificador "x".']);
      for (const id of ['x', '..', `../checkout/${ID1}`, `./${ID1}`]) {
        expect(await text({ module_key: 'checkout', backup_id: id })).toEqual(['backup_not_found', `No se encontró el respaldo "${id}" para el módulo "checkout".`]);
      }
    });

    const wrong = sha256('otro');
    it.each([
      ['manifest corrupto', { manifest: '{' }, 'el archivo manifest.json del respaldo está corrupto o no es un JSON válido.'],
      ['archivo que falta', { manifest: JSON.stringify({ files: { 'selectors.json': wrong } }) }, 'falta el archivo "selectors.json" registrado en el respaldo.'],
      ['contenido distinto', { manifest: JSON.stringify({ files: { 'context.yaml': wrong } }) }, 'el hash SHA-256 del archivo "context.yaml" no coincide con el registro del respaldo.'],
      ['clave que sale del respaldo', { manifest: JSON.stringify({ files: { '../../../../secreto.txt': wrong } }) }, 'falta el archivo "../../../../secreto.txt" registrado en el respaldo.'],
      ['clave con barras invertidas', { manifest: JSON.stringify({ files: { '..\\..\\..\\..\\secreto.txt': wrong } }) }, 'falta el archivo "..\\..\\..\\..\\secreto.txt" registrado en el respaldo.'],
      ['huella corrupta', { semantic: '{' }, 'el semantic-hash.json del respaldo está corrupto o no es un JSON válido.'],
      ['huella distinta', { semantic: '{"hash":"alterado"}' }, 'el hash semántico del respaldo no coincide con su contenido.'],
      ['huella que no es un objeto', { semantic: 'false' }, 'el hash semántico del respaldo no coincide con su contenido.'],
    ])('integridad: %s', async (_name, overrides, detail) => {
      project.write('.qa/secreto.txt', 'secreto');
      backup(ID1, overrides);
      const { confirmation_token: token } = await backups();
      const before = project.tree();
      expect(await rollback(token)).toEqual({ isError: true, status: 'error', code: 'backup_integrity_failed', mensaje: `Error de integridad: ${detail}` });
      expect(project.tree()).toEqual(before);
    });

    it.each([['manifest.json', { manifest: 'null' }], ['semantic-hash.json', { semantic: 'null' }]])('%s con null es un archivo inválido', async (name, overrides) => {
      backup(ID1, overrides);
      expect(await rollback((await backups()).confirmation_token)).toMatchObject({ code: 'module_file_invalid',
        mensaje: `El archivo .qa/cache/backups/checkout/${ID1}/${name} no se puede interpretar.` });
    });

    it('un respaldo sin manifest se restaura, y uno con el contexto sobre el límite no toca el módulo', async () => {
      backup(ID1, { manifest: null });
      expect(await rollback((await backups()).confirmation_token)).toMatchObject({ status: 'success' });
      backup(ID2, { files: { 'context.yaml': `# ${'x'.repeat(256 * 1024)}` } });
      const { confirmation_token: token } = await backups();
      const before = moduleTree();
      expect(await rollback(token, ID2)).toMatchObject({ code: 'module_file_too_large' });
      expect(moduleTree()).toEqual(before);
    });

    it.each([
      ['el respaldo', `.qa/cache/backups/checkout/${ID1}/context.yaml`], ['el manifest', `.qa/cache/backups/checkout/${ID1}/manifest.json`],
      ['un archivo nuevo en el respaldo', `.qa/cache/backups/checkout/${ID1}/nuevo.txt`],
      ['un destino', `${MODULE}/context.yaml`], ['un destino que no existía', `${MODULE}/tests/plan.json`],
    ])('si cambia %s después de la lista, no restaura', async (_name, path) => {
      backup(ID1);
      const { confirmation_token: token } = await backups();
      project.write(path, 'cambiado: true\n');
      const before = project.tree();
      expect(await rollback(token)).toMatchObject({ code: 'confirmation_stale' });
      expect(project.tree()).toEqual(before);
    });

    it('un fallo mientras copia deja el módulo como estaba, también las carpetas', async () => {
      backup(ID1);
      // Ocupa el nombre temporal del segundo archivo: el primero ya se copió cuando falla.
      project.write(`${MODULE}/tests/plan.json.rollback-tmp/ocupado.txt`, '');
      backup(ID2, { files: { 'a.txt': 'a', 'nueva/b.txt': 'b', 'tests/plan.json': '{}' } });
      const { confirmation_token: token } = await backups();
      const before = moduleTree();
      expect(await rollback(token, ID2)).toEqual({ isError: true, status: 'error', code: 'rollback_incomplete', backup_id: ID2,
        mensaje: `La restauración del módulo 'checkout' quedó incompleta: 0 de 3 archivo(s) restaurados. El respaldo ${ID2} sigue intacto; repite el comando.`,
        restored_files: [], restored_total: 0, pending_files: ['a.txt', 'nueva/b.txt', 'tests/plan.json'], pending_total: 3 });
      expect(moduleTree()).toEqual(before);
    });

    it('un fallo a mitad del reemplazo dice qué quedó hecho, no deja temporales y se puede repetir', async () => {
      backup(ID1);
      project.write(`${MODULE}/tests/plan.json/ocupado.txt`, '');
      expect(await rollback((await backups()).confirmation_token)).toEqual({ isError: true, status: 'error', code: 'rollback_incomplete', backup_id: ID1,
        mensaje: `La restauración del módulo 'checkout' quedó incompleta: 1 de 2 archivo(s) restaurados. El respaldo ${ID1} sigue intacto; repite el comando.`,
        restored_files: ['context.yaml'], restored_total: 1, pending_files: ['tests/plan.json'], pending_total: 1 });
      expect(Object.keys(moduleTree()).filter(path => path.endsWith('.rollback-tmp'))).toEqual([]);

      rmSync(project.path(`${MODULE}/tests/plan.json`), { recursive: true });
      expect(await rollback((await backups()).confirmation_token)).toMatchObject({ status: 'success' });
      expect(project.read(`${MODULE}/tests/plan.json`)).toBe(`{"id":"${ID1}"}`);
    });

    it('si solo falla la huella, lo dice', async () => {
      backup(ID1);
      project.write(`${MODULE}/semantic-hash.json/ocupado.txt`, '');
      expect(await rollback((await backups()).confirmation_token)).toMatchObject({ code: 'rollback_incomplete', restored_total: 2, pending_files: ['semantic-hash.json'] });
    });

    it('con el módulo bloqueado no escribe, y un respaldo corrupto se informa sin esperar al bloqueo', async () => {
      backup(ID1); backup(ID2, { manifest: '{' });
      const release = await new LockManager({ rootDir: project.root }).acquireModuleLock('checkout');
      try {
        const before = moduleTree();
        const token = async (backup_id: string) => (await backups({ module_key: 'checkout', backup_id })).confirmation_token as string;
        expect(await rollback(await token(ID1))).toMatchObject({ isError: true, code: 'module_locked',
          mensaje: expect.stringMatching(/^lock_timeout: El módulo 'checkout' se encuentra bloqueado por otro proceso/) });
        expect(await rollback(await token(ID2), ID2)).toMatchObject({ code: 'backup_integrity_failed' });
        expect(moduleTree()).toEqual(before);
      } finally { await release(); }
    });
  });
});
