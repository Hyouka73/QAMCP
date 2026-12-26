import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ProcessingBudget, ProcessingLimitError, type ModuleSelectors } from '@qap/engine';
import { normalizeSlug, type AuthProfile, type RuleEntry } from '@qap/shared';
import lockfile from 'proper-lockfile';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { generateModuleCandidates } from '../candidate-generator.js';
import { detectarDocumentosProyecto } from '../document-detector.js';
import { detectCycles } from '../graph/cycle-detector.js';
import { DependencyGraphResolver, type TestNode } from '../graph/dependency-graph.js';
import { SemanticHasher } from '../hasher/semantic-hasher.js';
import { generateBvaCases } from '../plan/bva-generator.js';
import { generateRbacNegativeCases } from '../plan/rbac-generator.js';
import { FileSystemStorage } from '../storage/file-storage.js';

/** Un reloj que avanza 1 ms por consulta: el corte depende de cuánto trabajo se declara, no de la máquina. */
function ticking(): { clock: () => number; reads: () => number } {
  let now = 0;
  return { clock: () => now++, reads: () => now };
}
const frozen = (): number => 0;
const MB = 2 ** 20;
/** La memoria del proceso es holgada hasta la medida `from`, que ya supera el tope por defecto, como las siguientes. No se asigna nada. */
const heap = (from = Infinity): { memory: () => { used: number; limit: number }; measures: () => number } => {
  let measures = 0;
  return { memory: () => ({ used: (measures += 1) >= from ? 1_024 * MB + 1 : MB, limit: 4_096 * MB }), measures: () => measures };
};
const failure = (run: () => unknown): ProcessingLimitError => {
  try { run(); } catch (error) {
    expect(error).toBeInstanceOf(ProcessingLimitError);
    const limit = error as ProcessingLimitError;
    expect(limit.message.length).toBeLessThan(200);
    expect(limit.message).not.toContain('SECRETO');
    return limit;
  }
  throw new Error('No se detuvo.');
};

const rule = (id: string, extra: Partial<RuleEntry> = {}): RuleEntry =>
  ({ id, field: 'SECRETO', status: 'confirmed', source: 'user', category: 'campo', description: 'entre 2 y 9', ...extra });
const selectors = (fields: readonly string[]): ModuleSelectors => ({
  selectors: { submit: '#s', success: '#o', error: '#e', ...Object.fromEntries(fields.map((field) => [field, '#f'])) },
  metadata: { generated_at: '', source: 'x' },
});
const RULES = 900;
const ranges = Array.from({ length: RULES }, (_, index) => rule(`r${index}`, { field: `f${index}` }));
const rangeSelectors = selectors(ranges.map(({ field }) => field as string));
const generateRanges = (budget?: ProcessingBudget) => generateBvaCases('m', ranges, rangeSelectors, '/', { budget });

describe('900 reglas de rango', () => {
  it('caben en los límites por defecto y dan cinco casos cada una', () => {
    const budget = new ProcessingBudget({}, frozen);
    const cases = generateRanges(budget);
    expect(cases).toHaveLength(5 * RULES);
    expect(new Set(cases.map(({ id }) => id)).size).toBe(5 * RULES);
    expect(cases.slice(0, 5).map(({ name }) => name)).toEqual(['under_min', 'min', 'nominal', 'max', 'over_max'].map((type) => `BVA_r0_${type}`));
    expect(DependencyGraphResolver.resolveOrder(cases as unknown as TestNode[], { budget }).orderedNodes).toEqual(cases);
  });

  it('el volumen se corta en el elemento exacto: una regla y sus cinco casos son seis', () => {
    expect(generateRanges(new ProcessingBudget({ items: 6 * RULES }, frozen))).toHaveLength(5 * RULES);
    expect(failure(() => generateRanges(new ProcessingBudget({ items: 6 * RULES - 1 }, frozen)))).toMatchObject({ code: 'VOLUME_EXCEEDED', limit: 'items', max: 6 * RULES - 1 });
  });

  it.each([1, 500, 2_000, 5_000])('un plazo de %i ms se corta en la primera comprobación que lo encuentra vencido', (timeout_ms) => {
    const { clock, reads } = ticking();
    expect(failure(() => generateRanges(new ProcessingBudget({ timeout_ms }, clock)))).toMatchObject({ code: 'TIME_EXCEEDED', max: timeout_ms });
    expect(reads()).toBe(timeout_ms + 2);
  });

  it.each([1, 500, 5_000])('la memoria se corta en la primera medida que la encuentra por encima del tope (la %i.ª)', (from) => {
    // Con un reloj que avanza en cada lectura, cada comprobación del presupuesto mide.
    const probe = heap(from);
    expect(failure(() => generateRanges(new ProcessingBudget({ timeout_ms: 60_000 }, ticking().clock, probe.memory))))
      .toMatchObject({ code: 'MEMORY_EXCEEDED', limit: 'memory_mb', max: 1_024, message: 'Se superan los 1024 MB de memoria del proceso (casos de valores límite).' });
    expect(probe.measures()).toBe(from);
  });

  it('con memoria holgada, medirla en cada comprobación no cambia el resultado', () => {
    const probe = heap();
    expect(generateRanges(new ProcessingBudget({ timeout_ms: 60_000 }, ticking().clock, probe.memory))).toEqual(generateRanges(new ProcessingBudget({}, frozen)));
    expect(probe.measures()).toBeGreaterThanOrEqual(6 * RULES);
  });
});

describe('entrada hostil', () => {
  it('una longitud enorme se rechaza antes de crear el texto', () => {
    expect(failure(() => generateBvaCases('m', [rule('SECRETO', { description: 'mínimo de 530000000 caracteres' })], selectors(['SECRETO']))))
      .toMatchObject({ code: 'VOLUME_EXCEEDED', limit: 'characters' });
  });

  it('una serie de puntos en una cifra no se recorre una vez por punto', () => {
    const dots = '.'.repeat(200_000);
    const generate = (description: string) => generateBvaCases('m', [rule('r', { description })], selectors(['SECRETO']));
    expect(generate(`mínimo de 1${dots}x`)).toEqual([]);
    expect(generate(`mínimo de 5${dots}`).map(({ steps }) => steps[1]?.value)).toEqual(['4', '5', '6']);
    expect(generate(`entre 1${dots}x y 9`)).toEqual([]);
  });

  it('un id con cientos de miles de guiones bajos', () => {
    const underscores = '_'.repeat(300_000);
    expect(normalizeSlug(`${underscores}a${underscores}b${underscores}`)).toBe(`a${underscores}b`);
    expect(normalizeSlug(underscores)).toBe('');
    expect(generateBvaCases('m', [rule(`a${underscores}b`)], selectors(['SECRETO']))).toHaveLength(5);
  });

  it('miles de «<» sin cerrar en package.json', () => {
    const root = mkdtempSync(join(tmpdir(), 'qap-limites-'));
    try {
      const text = '<'.repeat(200_000);
      writeFileSync(join(root, 'package.json'), JSON.stringify({ name: text, description: text }));
      mkdirSync(join(root, 'app'));
      writeFileSync(join(root, 'app', 'package.json'), JSON.stringify({ name: text }));
      const found = detectarDocumentosProyecto(root);
      expect(found.package_json).toEqual({ name: '<'.repeat(80), description: '<'.repeat(200) });
      expect(found.subproyectos).toEqual([{ path: 'app', name: '<'.repeat(80), framework: 'node' }]);
      expect(failure(() => detectarDocumentosProyecto(root, { budget: new ProcessingBudget({ items: 2 }, frozen) })).code).toBe('VOLUME_EXCEEDED');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  describe('dependencias', () => {
    const chain = (length: number): TestNode[] =>
      Array.from({ length }, (_, index) => ({ id: `n${index}`, depends_on: index + 1 < length ? [`n${index + 1}`] : [] }));

    it('una cadena de 50 000 casos se ordena sin agotar la pila', () => {
      const nodes = chain(50_000);
      expect(DependencyGraphResolver.resolveOrder(nodes).orderedNodes.map(({ id }) => id)).toEqual(nodes.map(({ id }) => id).reverse());
    });

    it('una más larga de lo que cabe se rechaza por volumen', () => {
      expect(failure(() => DependencyGraphResolver.resolveOrder(chain(100_000))).code).toBe('VOLUME_EXCEEDED');
    });

    it('no enumera un número cuadrático de ciclos', () => {
      const ids = Array.from({ length: 1_000 }, (_, index) => `n${index}`);
      expect(failure(() => detectCycles(new Map(ids.map((id) => [id, ids])))).code).toBe('VOLUME_EXCEEDED');
    });
  });

  describe('roles y reglas de actor', () => {
    const actor = (id: string, extra: Partial<RuleEntry> = {}): RuleEntry => rule(id, { category: 'actor', description: 'solo admin', ...extra });
    const names = (count: number): string[] => ['admin', ...Array.from({ length: count - 1 }, (_, index) => `rol${index}`)];
    const profiles = (roles: readonly string[]): AuthProfile[] => roles.map((role) => ({ id: `${role}-1`, role })) as unknown as AuthProfile[];
    const context = { observable_denial: true, base_route: '/m' };

    it('una combinación masiva se rechaza', () => {
      const rules = Array.from({ length: 300 }, (_, index) => actor(`a${index}`));
      expect(failure(() => generateRbacNegativeCases('m', names(1_000), context, rules, []))).toMatchObject({ code: 'VOLUME_EXCEEDED', limit: 'items' });
    });

    it('muchos roles y perfiles dan un caso por rol no autorizado', () => {
      const roles = names(1_500);
      const cases = generateRbacNegativeCases('m', roles, context, [actor('a')], profiles(roles));
      expect(cases.map(({ steps }) => steps[0]?.auth_profile)).toEqual(roles.slice(1).map((role) => `${role}-1`));
    });

    it('el plazo también corta dentro de una sola regla', () => {
      const { clock, reads } = ticking();
      const text = 'no permite rol0, '.repeat(5_000);
      expect(failure(() => generateRbacNegativeCases('m', names(5), context, [actor('a', { description: text })], [], { budget: new ProcessingBudget({ timeout_ms: 100 }, clock) })).code)
        .toBe('TIME_EXCEEDED');
      expect(reads()).toBe(102);
    });

    it('una regla con miles de restricciones o de espacios no es cuadrática', () => {
      const roles = ['admin', 'lector'];
      const generate = (extra: Partial<RuleEntry>) => generateRbacNegativeCases('m', roles, context, [actor('a', extra)], profiles(roles)).map(({ name }) => name.split("'")[1]);
      expect(generate({ description: `${'bloquea '.repeat(25_000)}. solo admin` })).toEqual(['lector']);
      expect(generate({ description: `${'bloquea '.repeat(25_000)}lector` })).toEqual(['lector']);
      expect(generate({ description: 'x', tags: [`role:${' '.repeat(200_000)}admin\nx`, 'role: admin'] })).toEqual(['lector']);
    });

    it('un rol de longitud absurda se rechaza sin buscarlo', () => {
      expect(failure(() => generateRbacNegativeCases('m', ['a'.repeat(1_001)], context, [actor('a')], []))).toMatchObject({ code: 'VOLUME_EXCEEDED', max: 1_000 });
    });
  });

  it('un dato muy anidado no agota la pila al calcular la huella', () => {
    let nested: unknown = 'SECRETO';
    for (let level = 0; level < 100_000; level += 1) nested = [nested];
    expect(failure(() => new SemanticHasher().computeHash({ selectors: { nested } as never }))).toMatchObject({ code: 'DEPTH_EXCEEDED', limit: 'depth' });
  });

  it('las rutas cuentan igual que los selectores, y las que caben conservan su huella', () => {
    let nested: unknown = 'SECRETO';
    for (let level = 0; level < 100_000; level += 1) nested = [nested];
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    for (const routes of [[nested], [cyclic]] as never[]) {
      expect(failure(() => new SemanticHasher().computeHash({ routes }))).toMatchObject({ code: 'DEPTH_EXCEEDED', limit: 'depth' });
    }
    const wide = [Array(50).fill('/a')] as never;
    expect(failure(() => new SemanticHasher().computeHash({ routes: wide }, { budget: new ProcessingBudget({ items: 50 }, frozen) })).code).toBe('VOLUME_EXCEEDED');
    const hash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
    expect(new SemanticHasher().computeHash({ routes: ['/b', '/a'] })).toBe(hash('{"routes":["/a","/b"],"selectors":{}}'));
    // Las claves de una ruta escrita como objeto nunca se han ordenado: hacerlo volvería obsoletos los planes guardados.
    expect(new SemanticHasher().computeHash({ routes: [{ path: '/a', name: 'x' }] as never })).toBe(hash('{"routes":[{"path":"/a","name":"x"}],"selectors":{}}'));
  });

  it('los candidatos a módulo consumen el presupuesto', () => {
    const repoMap = { rutas: Array.from({ length: 50 }, (_, index) => ({ path: `/r${index}` })) } as never;
    expect(failure(() => generateModuleCandidates({ rawDocContent: '', repoMap }, { budget: new ProcessingBudget({ items: 49 }, frozen) })).code).toBe('VOLUME_EXCEEDED');
  });
});

describe('writeFiles', () => {
  const DIRECTORY = '.qa/modules/m/tests/cases';
  let root: string;
  let storage: FileSystemStorage;
  const files = new Map(Array.from({ length: 20 }, (_, index) => [`c${index}.yaml`, `contenido ${index}\n`]));
  const onDisk = (): Record<string, string> => Object.fromEntries(readdirSync(join(root, DIRECTORY)).map((name) => [name, readFileSync(join(root, DIRECTORY, name), 'utf8')]));

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'qap-lote-'));
    storage = new FileSystemStorage({ rootDir: root });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('escribe todos los archivos y se puede repetir', async () => {
    await storage.writeFiles(DIRECTORY, files);
    await storage.writeFiles(DIRECTORY, files);
    expect(onDisk()).toEqual(Object.fromEntries(files));
    expect(readdirSync(join(root, '.qa/cache/locks'))).toEqual([]);
  });

  it('si vence el plazo, deja archivos completos, dice cuántos y repetir lo termina', async () => {
    // Una consulta al crearlo, una por el número de archivos, una por el tamaño de cada uno, una antes del bloqueo y una antes de escribir cada uno.
    const budget = new ProcessingBudget({ timeout_ms: 1 + files.size + 1 + 5 }, ticking().clock);
    await expect(storage.writeFiles(DIRECTORY, files, { budget })).rejects.toMatchObject({ name: 'ProcessingLimitError', code: 'TIME_EXCEEDED', completed: 5 });
    expect(onDisk()).toEqual(Object.fromEntries([...files].slice(0, 5)));
    expect(readdirSync(join(root, '.qa/cache/locks'))).toEqual([]);
    await storage.writeFiles(DIRECTORY, files);
    expect(onDisk()).toEqual(Object.fromEntries(files));
  });

  it('si se supera la memoria entre dos archivos, deja archivos completos, dice cuántos y repetir lo termina', async () => {
    // Una medida por el número de archivos, una por el tamaño de cada uno, una antes del bloqueo y una antes de escribir cada uno.
    const probe = heap(1 + files.size + 1 + 5 + 1);
    const budget = new ProcessingBudget({}, ticking().clock, probe.memory);
    await expect(storage.writeFiles(DIRECTORY, files, { budget })).rejects.toMatchObject({
      name: 'ProcessingLimitError', code: 'MEMORY_EXCEEDED', limit: 'memory_mb', max: 1_024, completed: 5,
      message: 'Se superan los 1024 MB de memoria del proceso (escritura de archivos).',
    });
    expect(onDisk()).toEqual(Object.fromEntries([...files].slice(0, 5)));
    expect(readdirSync(join(root, '.qa/cache/locks'))).toEqual([]);
    await storage.writeFiles(DIRECTORY, files);
    expect(onDisk()).toEqual(Object.fromEntries(files));
  });

  it('si la memoria ya está por encima al empezar, no escribe nada', async () => {
    await expect(storage.writeFiles(DIRECTORY, files, { budget: new ProcessingBudget({}, frozen, heap(1).memory) })).rejects.toMatchObject({ code: 'MEMORY_EXCEEDED' });
    expect(existsSync(join(root, '.qa'))).toBe(false);
  });

  it.each([{ items: 19 }, { characters: 100 }])('un lote que no cabe en %j no escribe nada', async (limits) => {
    await expect(storage.writeFiles(DIRECTORY, files, { budget: new ProcessingBudget(limits, frozen) })).rejects.toMatchObject({ code: 'VOLUME_EXCEEDED' });
    expect(existsSync(join(root, '.qa'))).toBe(false);
  });

  it.each(['', '.', '..', '../x', 'a/b', 'a\\b', 'c:x'])('no admite %j como nombre de archivo', async (name) => {
    await expect(storage.writeFiles(DIRECTORY, new Map([[name, 'x']]))).rejects.toThrow('Invalid batch filename');
    expect(existsSync(join(root, '.qa'))).toBe(false);
  });

  it('un bloqueo que no se puede crear falla sin esperar a que venza el plazo', async () => {
    mkdirSync(join(root, '.qa/cache'), { recursive: true });
    writeFileSync(join(root, '.qa/cache/locks'), 'x');
    await expect(storage.writeFiles(DIRECTORY, files, { budget: new ProcessingBudget({ timeout_ms: 60_000 }) })).rejects.toMatchObject({ code: expect.stringMatching(/^E(NOENT|NOTDIR|EXIST)$/) as string });
    expect(onDisk()).toEqual({});
  }, 15_000);

  describe('si se pierde el bloqueo', () => {
    /** Lo que hace proper-lockfile: avisa por `onCompromised` y desde entonces `release` rechaza. */
    const losable = (): { lose: () => void } => {
      const lock = lockfile.lock.bind(lockfile);
      let lose = (): void => undefined;
      vi.spyOn(lockfile, 'lock').mockImplementation(async (file, options) => {
        const release = await lock(file, options);
        let lost = false;
        lose = () => {
          lost = true;
          options?.onCompromised?.(Object.assign(new Error('Unable to update lock within the stale threshold'), { code: 'ECOMPROMISED' }));
        };
        return async () => {
          await release();
          if (lost) throw Object.assign(new Error('Lock is already released'), { code: 'ERELEASED' });
        };
      });
      return { lose: () => lose() };
    };
    afterEach(() => { vi.restoreAllMocks(); });
    /** Consultas del reloj antes de escribir el primero: crearlo, número de archivos, tamaño de cada uno y toma del bloqueo. */
    const BEFORE = 1 + 1 + files.size + 1;

    // El segundo turno se cede antes del archivo 17; perderlo al escribir el último solo se ve al terminar.
    it.each([[5, 5], [20, 20]])('mientras escribe el archivo %i, lo dice con su propio mensaje y cuántos quedaron', async (at, completed) => {
      const guard = losable();
      let reads = 0;
      const budget = new ProcessingBudget({}, () => { reads += 1; if (reads === BEFORE + at) guard.lose(); return 0; });
      await expect(storage.writeFiles(DIRECTORY, files, { budget })).rejects.toMatchObject({
        code: 'ECOMPROMISED', completed, message: `Se perdió el bloqueo de la carpeta mientras se escribía: quedaron ${completed} de 20 archivos escritos, todos completos.`,
      });
      expect(onDisk()).toEqual(Object.fromEntries([...files].slice(0, completed)));
    });

    it('y además vence el plazo, no se pierde cuántos quedaron', async () => {
      const guard = losable();
      let reads = 0;
      const budget = new ProcessingBudget({}, () => { reads += 1; if (reads === BEFORE + 5) guard.lose(); return reads >= BEFORE + 5 ? 10_001 : 0; });
      await expect(storage.writeFiles(DIRECTORY, files, { budget })).rejects.toMatchObject({ name: 'ProcessingLimitError', code: 'TIME_EXCEEDED', completed: 4 });
    });
  });

  it('dos lotes simultáneos sobre la misma carpeta terminan los dos', async () => {
    const other = new FileSystemStorage({ rootDir: root });
    await Promise.all([storage.writeFiles(DIRECTORY, files), other.writeFiles(DIRECTORY, files)]);
    expect(onDisk()).toEqual(Object.fromEntries(files));
  });
});
