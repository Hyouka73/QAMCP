import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { SemanticHasher } from '@qap/knowledge';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocalProject } from './helpers/local-project.js';

/** Se ejecuta justo antes de tomar la huella de cada archivo. */
let beforeFingerprint: (path: string) => void = () => undefined;
vi.mock('node:fs/promises', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return { ...original, open: (...args: Parameters<typeof original.open>) => {
    beforeFingerprint(String(args[0]));
    return original.open(...args);
  } };
});

const MODULE = '.qa/modules/checkout';
const CACHE = '.qa/cache/discover/checkout.module.json';
const CONTEXT = "_version: '2'\nmodule: checkout\ndescription: original\n";
/** Ordena después de los archivos de la raíz: cuando le toca, esos ya tienen huella. */
const LAST = `${MODULE}/tests/TC-1.yaml`;
const discovered = (description: string) => JSON.stringify({ name: 'checkout', description, context: { inputs: [{ key: 'a', selector: '#a' }] } });

describe('qap_project: otro proceso edita el módulo durante la operación', { timeout: 30_000 }, () => {
  let project: LocalProject;
  beforeEach(() => {
    project = new LocalProject();
    project.write(`${MODULE}/context.yaml`, CONTEXT);
    project.write(`${MODULE}/selectors.json`, JSON.stringify({ selectors: { a: '#viejo' } }));
    project.write(LAST, 'id: TC-1\n');
    project.write(CACHE, discovered('VISTO'));
  });
  afterEach(() => {
    beforeFingerprint = () => undefined;
    vi.restoreAllMocks();
    project.dispose();
  });
  const preview = () => project.project('module_update_preview', { module_key: 'checkout' });
  const apply = (token: unknown) => project.project('module_update_apply', { module_key: 'checkout', confirmation_token: token });
  const stale = (label: string) => ({ isError: true, status: 'error', code: 'confirmation_stale',
    mensaje: `El archivo ${label} cambió mientras se leía; no se modificó nada. Repite el comando para ver el estado actual.` });
  /** Una sola vez, cuando va a tomarse la huella de `last`. */
  const editAfterFingerprints = (edit: () => void, last = LAST) => {
    const edited = vi.fn(edit);
    beforeFingerprint = path => { if (path === project.path(last) && edited.mock.calls.length === 0) edited(); };
    return edited;
  };

  it.each([
    ['los datos descubiertos', CACHE, discovered('NO VISTO')],
    ['los selectores', `${MODULE}/selectors.json`, JSON.stringify({ selectors: { a: '#corregido-a-mano' } })],
    ['los selectores, a medio escribir', `${MODULE}/selectors.json`, ''],
    ['el contexto', `${MODULE}/context.yaml`, `${CONTEXT}manually_edited: true\n`],
  ])('si %s cambian entre la huella y la lectura, no aplica nada', async (_name, path, content) => {
    const { confirmation_token: token } = await preview();
    const edited = editAfterFingerprints(() => { project.write(path, content); });
    expect(await apply(token)).toMatchObject(stale(path));
    expect(edited).toHaveBeenCalledOnce();
    expect(project.read(path)).toBe(content);
    expect(project.read(`${MODULE}/context.yaml`)).not.toContain('VISTO');
    expect(existsSync(project.path('.qa/cache/backups'))).toBe(false);
  });

  it('una vista que aparece después de la huella no se usa', async () => {
    const view = `${MODULE}/views/default`;
    project.write(`${view}/selectors.json`, JSON.stringify({ selectors: { a: '#vista' } }));
    const { confirmation_token: token } = await preview();
    const edited = editAfterFingerprints(() => { project.write(`${view}/context.yaml`, 'extra: NO MOSTRADO\n'); }, `${view}/selectors.json`);
    expect(await apply(token)).toMatchObject({ isError: false, status: 'success' });
    expect(edited).toHaveBeenCalledOnce();
    expect(project.read(`${MODULE}/context.yaml`)).toContain('VISTO');
    expect(project.read(`${MODULE}/context.yaml`)).not.toContain('NO MOSTRADO');
  });

  it.each([['context.yaml', `${CONTEXT}# a mano\n`], ['selectors.json', '{"selectors":{"a":"#a-mano"}}']])(
    'si %s se corrige después de leerlo, no lo sobrescribe', async (name, content) => {
      const { confirmation_token: token } = await preview();
      // La huella semántica es lo último que se calcula, con todo ya leído.
      vi.spyOn(SemanticHasher.prototype, 'generate').mockImplementationOnce(() => {
        project.write(`${MODULE}/${name}`, content);
        return { hash: 'x' } as ReturnType<SemanticHasher['generate']>;
      });
      expect(await apply(token)).toMatchObject(stale(`${MODULE}/${name}`));
      expect(project.read(`${MODULE}/${name}`)).toBe(content);
      expect(existsSync(project.path('.qa/cache/backups'))).toBe(false);
    });

  it('si aparece un selectors.json que no existía, no lo sobrescribe', async () => {
    project.write('.qa/modules/nuevo/context.yaml', CONTEXT);
    project.write('.qa/cache/discover/nuevo.module.json', discovered('VISTO'));
    const { confirmation_token } = await project.project('module_update_preview', { module_key: 'nuevo' });
    vi.spyOn(SemanticHasher.prototype, 'generate').mockImplementationOnce(() => {
      project.write('.qa/modules/nuevo/selectors.json', '{"selectors":{"a":"#a-mano"}}');
      return { hash: 'x' } as ReturnType<SemanticHasher['generate']>;
    });
    expect(await project.project('module_update_apply', { module_key: 'nuevo', confirmation_token })).toMatchObject(stale('.qa/modules/nuevo/selectors.json'));
    expect(project.read('.qa/modules/nuevo/selectors.json')).toContain('#a-mano');
  });

  it('no crea el centinela del bloqueo a través de un enlace colgante', async () => {
    project.write('.qa/cache/backups/checkout/2026-01-10T09-00-00-000Z/context.yaml', CONTEXT);
    const outside = join(project.base, 'fuera');
    mkdirSync(project.path('.qa/cache/locks'));
    symlinkSync(outside, project.path('.qa/cache/locks/checkout.target'), 'junction');
    const listed = await project.project('module_backups', { module_key: 'checkout' });
    expect(await project.project('module_rollback', { module_key: 'checkout', backup_id: listed.selected, confirmation_token: listed.confirmation_token }))
      .toMatchObject({ isError: true, code: 'project_path_unsafe' });
    expect(existsSync(outside)).toBe(false);
  });
});
