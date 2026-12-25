import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { MAX_PROCESSING_LIMITS, ProcessingBudget, ProcessingLimitError, type ProcessingLimits, type TestCase } from '@qap/engine';
import { FileSystemStorage, generateBvaCases } from '@qap/knowledge';
import type { RuleEntry } from '@qap/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ToolDispatcher } from '../dispatcher.js';
import { PlanHandler, computeCasesFingerprint, planBudget, verifyPlanIntegrity } from '../handlers/plan.handler.js';
import { OutOfTimeError, ParseBudget } from '../handlers/status.handler.js';
import { TestHandler, type TestHandlerOptions } from '../handlers/test.handler.js';
import { handleGapReportTools, handleInterviewTools } from '../index.js';

import { createAuthorizedMcpServer } from './fixtures/authorized-host.js';

type Data = Record<string, unknown>;
const MODULE = '.qa/modules/checkout';
const PLAN = `${MODULE}/tests/plan.json`;
const LIMIT = 'test_case_limit_exceeded';

let root: string;
let parseClock: ReturnType<typeof parseWithoutClock>;
const closers: Array<() => Promise<void>> = [];
const put = (path: string, content: string): void => {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
};
const read = (path: string): string => readFileSync(join(root, path), 'utf8');
const answer = ({ isError, content: [item] }: Pick<CallToolResult, 'isError' | 'content'>): Data & { isError: boolean } =>
  ({ ...(JSON.parse(item.type === 'text' ? item.text : '') as Data), isError: isError === true });
const testCase = (id: string, extra: Data = {}): Data => ({ id, name: `caso ${id}`, tags: ['b', 'a'], steps: [{ type: 'navigate', url: '/' }], ...extra });
const plan = async (options?: ConstructorParameters<typeof PlanHandler>[1]) => answer(await new PlanHandler({ projectRoots: [root] }, options)
  .execute({ targetPath: root, module: 'checkout' }, { requestId: 1, signal: new AbortController().signal }));
/** Cada lectura del reloj es un milisegundo, así que un plazo de N corta exactamente en la comprobación N + 1. */
const ticking = () => { let now = 0; return { clock: () => now++, reads: () => now }; };
/**
 * Analiza los YAML de verdad, pero sin el reloj real de `ParseBudget`, que `planLimits` no cubre. Su corte crea un hilo de V8 por
 * archivo: 0,4 ms sin carga, 4 ms con 12 procesos ocupando la CPU y 90 ms con 20. Con 4500 casos, solo eso agotaba los 15 s de la
 * llamada. Ese corte se prueba en status-corrupt-project-files.test.ts.
 */
const parseWithoutClock = () => vi.spyOn(ParseBudget.prototype, 'run').mockImplementation(work => work());
/** Para lo que no depende de los archivos: el módulo tiene esos casos sin escribir uno por cada uno, simulando el listado y la lectura. */
const virtualCases = (cases: readonly Data[]): void => {
  const original = FileSystemStorage.prototype.read;
  const files = new Map(cases.map((item, index) => [`${MODULE}/tests/cases/c${index}.yaml`, JSON.stringify(item)]));
  mkdirSync(join(root, MODULE, 'tests'));
  vi.spyOn(FileSystemStorage.prototype, 'listTestCases').mockResolvedValue(cases.map((_, index) => `c${index}`));
  vi.spyOn(FileSystemStorage.prototype, 'read').mockImplementation(function (this: FileSystemStorage, path: string) {
    const content = files.get(path);
    return content === undefined ? original.call(this, path) : Promise.resolve(content);
  });
};
/** El límite se supera en las etapas que cumplen `matches`. */
const exceed = (matches: (stage: string) => boolean = () => true) => {
  const original = ProcessingBudget.prototype.checkTime;
  return vi.spyOn(ProcessingBudget.prototype, 'checkTime').mockImplementation(function (this: ProcessingBudget, stage: string) {
    if (matches(stage)) throw new ProcessingLimitError('TIME_EXCEEDED', 'Tope (prueba).', { limit: 'timeout_ms', max: this.limits.timeout_ms });
    original.call(this, stage);
  });
};
async function connect(options: Parameters<typeof createAuthorizedMcpServer>[0] = {}): Promise<(name: string, args?: Data) => Promise<Data & { isError: boolean }>> {
  const server = createAuthorizedMcpServer({ projectRoots: [root], ...options });
  const client = new Client({ name: 'limits', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  closers.push(async () => { await client.close(); await server.close(); });
  return async (name, args = {}) => answer(await client.request({ method: 'tools/call', params: { name, arguments: { targetPath: root, ...args } } }, CallToolResultSchema));
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'qap-limits-')));
  put('.qa/project/context.yaml', "_version: '1'\nproject_name: Tienda\nobjective: Vender entradas para conciertos\nobjective_source: inferred\n");
  put('.qa/project/environments.yaml', "_version: '1'\ndefault: local\nenvironments:\n  local:\n    url: https://example.test\n");
  put(`${MODULE}/context.yaml`, 'objective: pagar\nroutes:\n  - /checkout\n');
  put(`${MODULE}/selectors.json`, '{"selectors":{"submit":"#s"}}');
  parseClock = parseWithoutClock();
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) await close();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

describe('plazo total de qap_plan', () => {
  const seed = (): void => {
    put(`${MODULE}/tests/TC-A.yaml`, JSON.stringify(testCase('TC-A')));
    put(`${MODULE}/tests/cases/pago-1.yaml`, JSON.stringify(testCase('B', { depends_on: ['TC-A'] })));
    put(`${MODULE}/tests/cases/pago-2.yaml`, JSON.stringify(testCase('C', { depends_on: ['B'] })));
  };

  it('venza donde venza, responde con código y no toca el plan anterior', async () => {
    seed();
    const free = ticking();
    expect(await plan({ clock: free.clock })).toMatchObject({ isError: false, total_cases: 3 });
    const checks = free.reads();
    expect(checks).toBeGreaterThan(20);
    put(PLAN, 'plan anterior');
    // La primera lectura del reloj fija el plazo: las demás son comprobaciones.
    for (let timeout_ms = 1; timeout_ms < checks - 1; timeout_ms += 1) {
      expect(await plan({ limits: { timeout_ms }, clock: ticking().clock })).toEqual({
        isError: true, status: 'error', code: LIMIT, persisted: false,
        message: `Calcular el plan del módulo tarda más de ${timeout_ms / 1000} s. Reparte sus casos en varios módulos. No se ha guardado ningún plan nuevo.`,
      });
      expect(read(PLAN)).toBe('plan anterior');
    }
    expect(await plan({ limits: { timeout_ms: checks - 1 }, clock: ticking().clock })).toMatchObject({ isError: false, persisted: true });
    expect(JSON.parse(read(PLAN))).toMatchObject({ matrix: { cases: ['TC-A', 'B', 'C'] } });
    // Son 80 planes completos: 2 s sin carga y hasta 76 s con 20 procesos ocupando la CPU. Solo evita que se cuelgue.
  }, 240_000);

  it('por defecto son 30 s desde que empieza la llamada', async () => {
    seed();
    // Las dos primeras lecturas son la que fija el plazo y la posterior a comprobar los enlaces, que tiene su propio mensaje.
    const at = (elapsed: number) => { let reads = 0; return () => { reads += 1; return reads > 2 ? elapsed : 0; }; };
    expect(await plan({ clock: at(30_000) })).toMatchObject({ isError: false });
    expect(await plan({ clock: at(30_001) })).toMatchObject({ isError: true, code: LIMIT, message: expect.stringContaining('más de 30 s') as string });
  });

  it('si lo agota la comprobación de los enlaces, lo dice y no aconseja repartir casos', async () => {
    seed();
    let first = true;
    const clock = () => { const now = first ? 0 : 30_001; first = false; return now; };
    const reply = await plan({ clock });
    expect(reply).toMatchObject({ isError: true, code: LIMIT, persisted: false });
    expect(reply.message).toMatch(/^Comprobar los enlaces de \.qa\/ ha agotado los 30 s/);
    expect(reply.message).not.toContain('Reparte');
  });

  it('un plan que no cabría en lo que se lee después no se guarda', async () => {
    // Un carácter de control ocupa seis bytes en JSON: el plan pasa igual de 8 MB con id seis veces más cortos, y ordenarlos no tarda segundos.
    for (let index = 0; index < 80; index += 1) put(`${MODULE}/tests/TC-${index}.yaml`, JSON.stringify(testCase(`${index}${'\u0001'.repeat(20_000)}`)));
    expect(await plan({ clock: () => 0 })).toMatchObject({ isError: true, code: LIMIT, message: expect.stringContaining('ocuparía más de 8 MB') as string });
    expect(existsSync(join(root, PLAN))).toBe(false);
  }, 60_000);

  it('la huella semántica no se traga el tope ni guarda un plan sin ella', async () => {
    seed();
    put(`${MODULE}/selectors.json`, JSON.stringify({ selectors: Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`s${index}`, '#x'])) }));
    expect(await plan({ limits: { items: 100 } })).toMatchObject({ isError: true, code: LIMIT, message: expect.stringContaining('huella semántica') as string });
    expect(existsSync(join(root, PLAN))).toBe(false);
  });

  it.each<[ProcessingLimits, string]>([
    [{ timeout_ms: MAX_PROCESSING_LIMITS.timeout_ms + 1 }, 'timeout_ms'], [{ timeout_ms: 0 }, 'timeout_ms'], [{ timeout_ms: 1.5 }, 'timeout_ms'],
    [{ items: MAX_PROCESSING_LIMITS.items + 1 }, 'items'],
  ])('%o se rechaza al crear el servidor, no en la primera llamada', (planLimits, limit) => {
    const invalid = expect.objectContaining({ code: 'INVALID_LIMITS', limit }) as unknown;
    expect(() => new PlanHandler({ projectRoots: [root] }, { limits: planLimits })).toThrow(invalid);
    expect(() => createAuthorizedMcpServer({ projectRoots: [root], planLimits })).toThrow(invalid);
  });

  it('un límite sin definir es el del plan, y uno nulo se rechaza', () => {
    expect(planBudget({ timeout_ms: undefined, items: undefined }).limits).toEqual(planBudget().limits);
    expect(planBudget({ timeout_ms: undefined, items: 7 }).limits).toMatchObject({ timeout_ms: 30_000, items: 7 });
    expect(() => planBudget({ items: null } as unknown as ProcessingLimits)).toThrow(expect.objectContaining({ code: 'INVALID_LIMITS' }) as Error);
  });

  it('comprobar un plan antes de ejecutarlo tiene el mismo tope', async () => {
    seed();
    await plan();
    const storage = new FileSystemStorage({ rootDir: root });
    expect(await verifyPlanIntegrity(storage, 'checkout')).toMatchObject({ validity: 'valid' });
    const { clock } = ticking();
    expect(await verifyPlanIntegrity(storage, 'checkout', { budget: new ProcessingBudget({ timeout_ms: 5 }, clock) }))
      .toEqual({ validity: 'unverifiable', is_fresh: false, code: LIMIT, reason: 'Comprobar el plan del módulo tarda más de 0.005 s. Reparte sus casos en varios módulos.' });
  });
});

describe('las respuestas no crecen con la entrada', () => {
  const ID = 'x'.repeat(4_000);
  const short = `${'x'.repeat(120)}…`;

  it('una dependencia ausente repetida 60 000 veces en un caso de id largo', async () => {
    put(`${MODULE}/tests/TC-A.yaml`, `id: ${ID}\nname: a\nsteps: [{type: navigate, url: /}]\ndepends_on: [${'a,'.repeat(59_999)}a]\n`);
    const reply = await plan();
    expect(reply).toMatchObject({ isError: true, code: 'missing_dependencies', missing_dependencies_total: 60_000 });
    expect(reply.missing_dependencies).toEqual(Array.from({ length: 20 }, () => ({ case_id: short, missing_dependency: 'a' })));
    expect(reply.message).toMatch(/ y 59980 más$/);
    expect(JSON.stringify(reply).length).toBeLessThan(10_000);
    exceed(stage => stage === 'dependencias de los casos');
    expect(await plan()).toMatchObject({ isError: true, code: LIMIT, persisted: false });
  });

  it('muchos id repetidos', async () => {
    virtualCases(Array.from({ length: 60 }, (_, index) => testCase(`${index % 30}${ID}`)));
    const reply = await plan();
    expect(reply).toMatchObject({ isError: true, code: 'duplicate_case_ids', duplicate_ids_total: 30 });
    expect(reply.duplicate_ids).toHaveLength(20);
    expect(JSON.stringify(reply).length).toBeLessThan(10_000);
  });

  it.each([['un ciclo de 60 casos', (index: number) => [(index + 1) % 60], 1], ['30 ciclos', (index: number) => [index ^ 1], 30]])('%s protegidos', async (_text, next, total) => {
    const id = (index: number) => `${index}${ID}`;
    virtualCases(Array.from({ length: 60 }, (_, index) => testCase(id(index), { depends_on: next(index).map(id), manually_edited: true })));
    const reply = await plan();
    expect(reply).toMatchObject({ isError: true, code: 'cyclic_dependency', cycles_total: total, total_cases: 60, preserved_cases_total: 60 });
    expect([reply.cases, reply.preserved_cases].map(list => (list as string[]).length)).toEqual([20, 20]);
    expect((reply.cycles as string[][]).length).toBe(Math.min(total, 20));
    expect(JSON.stringify(reply).length).toBeLessThan(70_000);
  });

  it.each([true, false])('casos protegidos sin pasos con un id enorme o que no es texto (con otro ejecutable: %s)', async (executable) => {
    if (executable) put(`${MODULE}/tests/TC-A.yaml`, JSON.stringify(testCase('TC-A')));
    const kept = 'name: x\nmanually_edited: true\nsteps: []\n';
    put(`${MODULE}/tests/TC-1.yaml`, `id: [&x "${'a'.repeat(20_000)}"${', *x'.repeat(99)}]\n${kept}`);
    put(`${MODULE}/tests/TC-2.yaml`, `id: ${'b'.repeat(250_000)}\n${kept}`);
    put(`${MODULE}/tests/TC-3.yaml`, `id: 7\n${kept}`);
    put(`${MODULE}/tests/TC-4.yaml`, `id: normal\n${kept}`);
    const reply = await plan();
    expect(reply).toMatchObject({ isError: false, ...(executable ? { status: 'success', persisted: true } : { status: 'empty', code: 'no_executable_test_cases' }),
      preserved_cases: ['TC-1', `${'b'.repeat(128)}…`, 'TC-3', 'normal'], preserved_cases_total: 4 });
    expect(JSON.stringify(reply).length).toBeLessThan(3_000);
  });

  it('los id largos se recortan en la respuesta y no en el plan guardado', async () => {
    const long = `\u0001${ID}`;
    put(`${MODULE}/tests/TC-A.yaml`, JSON.stringify(testCase(long, { manually_edited: true })));
    put(`${MODULE}/tests/TC-B.yaml`, JSON.stringify(testCase('B', { depends_on: [long] })));
    const reply = await plan();
    const cut = `\uFFFD${'x'.repeat(127)}…`;
    expect(reply).toMatchObject({ isError: false, total_cases: 2, cases: [cut, 'B'], order: [cut, 'B'], ordered_nodes: [cut, 'B'], preserved_cases: [cut] });
    expect(JSON.parse(read(PLAN))).toMatchObject({ matrix: { cases: [long, 'B'] } });
  });

  it('la respuesta se prepara antes de guardar: si no se puede formar, no queda un plan nuevo', async () => {
    put(`${MODULE}/tests/TC-A.yaml`, JSON.stringify(testCase('TC-A')));
    const stringify = JSON.stringify;
    vi.spyOn(JSON, 'stringify').mockImplementation(((value: unknown, ...rest: []) => {
      if ((value as Data | null)?.status === 'success') throw new RangeError('Invalid string length');
      return stringify(value, ...rest);
    }) as typeof JSON.stringify);
    expect(await plan()).toMatchObject({ isError: true, code: 'project_state_unreadable' });
    expect(existsSync(join(root, PLAN))).toBe(false);
  });
});

describe('un fallo al guardar dice si el plan cambió', () => {
  beforeEach(() => put(`${MODULE}/tests/TC-A.yaml`, JSON.stringify(testCase('TC-A'))));

  it('si falla después de reemplazar plan.json, el plan está guardado', async () => {
    const write = FileSystemStorage.prototype.writeJson;
    vi.spyOn(FileSystemStorage.prototype, 'writeJson').mockImplementationOnce(async function (this: FileSystemStorage, path, data) {
      await write.call(this, path, data);
      throw Object.assign(new Error('Lock is not acquired/owned by you'), { code: 'ENOTACQUIRED' });
    });
    const reply = await plan();
    expect(reply).toMatchObject({ isError: false, status: 'success', persisted: true });
    expect(JSON.parse(read(PLAN))).toMatchObject({ cases_fingerprint: reply.cases_fingerprint });
  });

  it('si falla antes, sigue el plan anterior, aunque sea del mismo contenido', async () => {
    await plan();
    const before = read(PLAN).replace(/"timestamp": "[^"]*"/, '"timestamp": "2020-01-01T00:00:00.000Z"');
    put(PLAN, before);
    vi.spyOn(FileSystemStorage.prototype, 'writeJson').mockRejectedValueOnce(new Error('EACCES'));
    expect(await plan()).toMatchObject({ isError: true, code: 'persistence_failed', persisted: false });
    expect(read(PLAN)).toBe(before);
  });
});

describe('qap_test comprueba el plan con los límites de qap_plan', () => {
  const run = async (options: TestHandlerOptions = {}) => answer(await new TestHandler({ projectRoots: [root] }, options)
    .execute({ targetPath: root, module: 'checkout' }, { requestId: 1, signal: new AbortController().signal }));
  beforeEach(async () => {
    for (const id of ['TC-A', 'TC-B', 'TC-C']) put(`${MODULE}/tests/${id}.yaml`, JSON.stringify(testCase(id)));
    expect(await plan()).toMatchObject({ isError: false });
  });

  it.each([
    ['tests/TC-B.yaml', 256 * 1024, '256 KB'], ['context.yaml', 256 * 1024, '256 KB'], ['selectors.json', 8 * 1024 * 1024, '8 MB'], ['tests/plan.json', 8 * 1024 * 1024, '8 MB'],
  ])('%s demasiado grande se rechaza sin leerlo', async (name, limit, text) => {
    put(`${MODULE}/${name}`, read(`${MODULE}/${name}`).padEnd(limit + 1));
    const reads = vi.spyOn(FileSystemStorage.prototype, 'read');
    const message = `${MODULE}/${name} supera el tamaño máximo admitido (${text}).`;
    expect(await run()).toMatchObject({ isError: true, status: 'blocked', code: 'project_file_too_large', message });
    expect(reads.mock.calls.map(([path]) => path.replaceAll('\\', '/'))).not.toContain(`${MODULE}/${name}`);
    if (name !== 'tests/plan.json') expect(await plan()).toMatchObject({ isError: true, code: 'project_file_too_large', message });
  });

  it('con planLimits, el del host', async () => {
    const limited = { isError: true, status: 'blocked', code: LIMIT, message: expect.stringContaining('Se superan los 2 elementos') as string };
    expect(await run({ planLimits: { items: 2 } })).toMatchObject(limited);
    expect((await run()).code).not.toBe(LIMIT);
    expect(() => new TestHandler({ projectRoots: [root] }, { planLimits: { items: 0 } })).toThrow(expect.objectContaining({ code: 'INVALID_LIMITS' }) as Error);
  });

  it('y el servidor se lo pasa', async () => {
    const call = await connect({ planLimits: { items: 2 } });
    expect(await call('qap_test', { module: 'checkout', environment: 'local' })).toMatchObject({ isError: true, status: 'blocked', code: LIMIT });
  });

  const spent = (at: number) => {
    let calls = 0;
    return vi.spyOn(ParseBudget.prototype, 'run').mockImplementation((work) => {
      calls += 1;
      if (calls === at) throw new OutOfTimeError('tarda más de 5 s en analizarse');
      return work();
    });
  };
  /**
   * Para las pruebas de cuatro o cinco llamadas completas a las herramientas: 0,15 s sin carga y hasta 9 s con 20 procesos ocupando
   * la CPU, por encima de los 5 s de Vitest. Solo evita que se cuelguen: ningún resultado depende de este plazo.
   */
  const SEVERAL_CALLS_MS = 60_000;
  const yaml = ['tests/TC-A.yaml', 'tests/TC-B.yaml', 'tests/TC-C.yaml', 'context.yaml'];

  it.each([['qap_plan', 'error'], ['qap_test', 'blocked']])('agotar el tiempo de análisis en cualquier YAML lo dice, no lo da por ausente ni por roto (%s)', async (name, status) => {
    const tool = name === 'qap_plan' ? plan : run;
    const before = read(PLAN);
    const named: unknown[] = [];
    for (let at = 1; at <= yaml.length; at += 1) {
      const spy = spent(at);
      const reply = await tool();
      spy.mockRestore();
      expect(reply).toMatchObject({ isError: true, status, code: 'project_file_too_large' });
      named.push(reply.message);
    }
    expect(named.sort()).toEqual(yaml.map(file => `${MODULE}/${file} tarda más de 5 s en analizarse.`).sort());
    const spy = spent(yaml.length + 1);
    expect((await tool()).code).not.toBe('project_file_too_large');
    expect(spy).toHaveBeenCalledTimes(yaml.length);
    spy.mockRestore();
    expect({ ...JSON.parse(read(PLAN)) as Data, timestamp: '' }).toEqual({ ...JSON.parse(before) as Data, timestamp: '' });
  }, SEVERAL_CALLS_MS);

  // La pila se agota hacia los 1500 niveles: 10 000 la agotan siempre, en una décima parte del tiempo que 100 000.
  const unparsable = [['los alias repetidos', `a: &a x\nzz: [${'*a,'.repeat(200)}*a]\n`], ['la profundidad', `zz: ${'['.repeat(10_000)}${']'.repeat(10_000)}\n`]];
  it.each(unparsable.flatMap(([text, content]) => ['context.yaml', 'tests/TC-B.yaml'].map(name => [text, name, content])))('lo mismo si lo que no admite el analizador es %s (%s)', async (_text, name, content) => {
    parseClock.mockRestore(); // Con el analizador tal como se usa.
    put(`${MODULE}/${name}`, content);
    for (const tool of [plan, run]) expect(await tool()).toMatchObject({ isError: true, code: 'project_file_too_large', message: `${MODULE}/${name} anida o repite con alias demasiados elementos para analizarlo.` });
  });

  it('un tope superado al listar los casos tampoco se da por un caso roto', async () => {
    const storage = new FileSystemStorage({ rootDir: root });
    vi.spyOn(storage, 'listTestCases').mockRejectedValue(new ProcessingLimitError('VOLUME_EXCEEDED', 'Tope (prueba).'));
    expect(await verifyPlanIntegrity(storage, 'checkout')).toMatchObject({ validity: 'unverifiable', code: LIMIT });
  });

  it.each([['mal escrito', () => put(`${MODULE}/context.yaml`, 'a: [')], ['ausente', () => rmSync(join(root, MODULE, 'context.yaml'))]])('un contexto %s sigue contando como vacío', async (_text, change) => {
    put(`${MODULE}/context.yaml`, 'routes: [/checkout]\n');
    expect(await plan()).toMatchObject({ isError: false });
    change();
    expect(await run()).toMatchObject({ code: 'config_mismatch' });
    expect(await plan()).toMatchObject({ isError: false });
    expect(await verifyPlanIntegrity(new FileSystemStorage({ rootDir: root }), 'checkout')).toMatchObject({ validity: 'valid' });
  }, SEVERAL_CALLS_MS);

  const HUGE = 'h'.repeat(1_000_000);
  it.each<[string, string, (saved: Data) => unknown]>([
    ['_version', 'incompatible_version', saved => ({ ...saved, _version: HUGE })],
    ['_version de otro tipo', 'incompatible_version', saved => ({ ...saved, _version: [HUGE] })],
    ['cases_fingerprint_version', 'incompatible_version', saved => ({ ...saved, cases_fingerprint_version: HUGE })],
    ['cases_fingerprint_version de otro tipo', 'incompatible_version', saved => ({ ...saved, cases_fingerprint_version: { a: HUGE } })],
    ['module', 'module_mismatch', saved => ({ ...saved, module: HUGE })],
    ['matrix.environment', 'environment_mismatch', saved => ({ ...saved, matrix: { ...saved.matrix as Data, environment: HUGE } })],
    ['checksum', 'config_mismatch', saved => ({ ...saved, checksum: HUGE })],
    ['checksum sin huella', 'historical_plan', saved => ({ ...saved, checksum: HUGE, cases_fingerprint: undefined })],
    ['cases_fingerprint', 'cases_mismatch', saved => ({ ...saved, cases_fingerprint: HUGE })],
    ['un plan que no es un objeto', 'corrupt_plan', () => null],
  ])('%s de plan.json no agranda la respuesta', async (_field, code, change) => {
    put(PLAN, JSON.stringify(change(JSON.parse(read(PLAN)) as Data)));
    const reply = await run();
    expect(reply).toMatchObject({ isError: true, status: 'blocked', code });
    expect(JSON.stringify(reply).length).toBeLessThan(2_000);
  });

  it('una versión anidada sin fin en plan.json se rechaza sin agotar la pila', async () => {
    put(PLAN, `{"_version":${'['.repeat(200_000)}${']'.repeat(200_000)}}`);
    expect(await run()).toMatchObject({ isError: true, status: 'blocked', code: 'incompatible_version' });
  });

  it('un caso con un id que no es texto se nombra como corrupto', async () => {
    put(`${MODULE}/tests/TC-B.yaml`, JSON.stringify(testCase('TC-B', { id: 7 })));
    expect(await run()).toMatchObject({ isError: true, status: 'blocked', code: 'corrupt_test_case' });
  });
});

describe('huella de los casos', () => {
  const cases = [
    testCase('B', { steps: [{ value: 'ñ\u0001"', type: 'fill', nested: { z: [1, null, { b: 1, a: undefined }], a: true } }] }),
    testCase('a', { tags: undefined, depends_on: ['z', 'B'], manually_edited: true }), testCase('Á', { name: undefined }),
  ] as unknown as TestCase[];

  it('es la misma que se calculaba de una vez, para que los planes guardados sigan vigentes', () => {
    const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted)
      : typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => x < y ? -1 : 1).map(([key, item]) => [key, sorted(item)])) : value;
    for (const list of [cases, cases.slice(1), []]) {
      const whole = JSON.stringify({ _version: '1', cases: [...list].sort((x, y) => x.id.localeCompare(y.id)).map(item => {
        const { id, name, depends_on, tags, manually_edited, steps } = item as unknown as Record<string, unknown[] | undefined>;
        return { id, name: name ?? '', depends_on: [...depends_on ?? []].sort(), tags: (tags ?? []).map(String).sort(), manually_edited: Boolean(manually_edited), steps: sorted(steps ?? []) };
      }) });
      expect(computeCasesFingerprint(list).cases_fingerprint).toBe(createHash('sha256').update(whole).digest('hex'));
    }
  });

  it('un caso pequeño cuyos alias se expanden sin fin se rechaza por volumen, sin esperar al plazo', () => {
    let bomb: unknown = { value: 'x' };
    for (let level = 0; level < 40; level += 1) bomb = [bomb, bomb];
    const run = () => computeCasesFingerprint([testCase('A', { steps: [bomb] })] as unknown as TestCase[], { budget: new ProcessingBudget({ items: 10_000 }, () => 0) });
    expect(run).toThrow(expect.objectContaining({ code: 'VOLUME_EXCEEDED', limit: 'items' }) as Error);
  });

  it.each(['name', 'tags', 'depends_on'])('lo que repiten los alias en %s también cuenta', (field) => {
    const item = testCase('A', { [field]: Array.from({ length: 99 }, () => 'x'.repeat(1_000)) });
    expect(() => computeCasesFingerprint([item] as unknown as TestCase[], { budget: new ProcessingBudget({ characters: 50_000 }, () => 0) }))
      .toThrow(expect.objectContaining({ code: 'VOLUME_EXCEEDED', limit: 'characters' }) as Error);
  });

  it('un caso que se contiene a sí mismo se rechaza por profundidad, sin agotar la pila', () => {
    const loop: Data = {};
    loop.self = loop;
    expect(() => computeCasesFingerprint([testCase('A', { steps: [loop] })] as unknown as TestCase[]))
      .toThrow(expect.objectContaining({ code: 'DEPTH_EXCEEDED' }) as Error);
  });
});

describe('900 reglas de rango', () => {
  const rules = Array.from({ length: 900 }, (_, index) => ({ id: `r${index}`, field: `f${index}`, status: 'confirmed', source: 'user', category: 'campo', description: 'entre 2 y 9' })) as unknown as RuleEntry[];
  const generated = (): TestCase[] => generateBvaCases('checkout', rules,
    { selectors: { submit: '#s', success: '#o', error: '#e', ...Object.fromEntries(rules.map(({ field }) => [field, '#f'])) }, metadata: { generated_at: '', source: 'x' } });

  it('sus 4500 casos caben en el volumen por defecto y se planifican enteros', async () => {
    const cases = generated();
    expect(cases).toHaveLength(4_500);
    mkdirSync(join(root, MODULE, 'tests/cases'), { recursive: true });
    for (const [index, item] of cases.entries()) writeFileSync(join(root, MODULE, `tests/cases/c${index}.yaml`), JSON.stringify(item));
    // Aquí se prueba el volumen. Con el reloj del presupuesto parado el plazo no corta, y el de analizar los YAML tampoco (parseWithoutClock).
    // Se leen los mismos archivos, pero de forma síncrona: cada lectura asíncrona espera turno varias veces, y con la CPU ocupada eran minutos.
    let reads = 0;
    vi.spyOn(FileSystemStorage.prototype, 'read').mockImplementation((path) => { reads += 1; return Promise.resolve(read(path)); });
    expect(await plan({ clock: () => 0 })).toMatchObject({ isError: false, total_cases: 4_500, persisted: true });
    const { matrix, cases_fingerprint } = JSON.parse(read(PLAN)) as { matrix: { cases: string[] }; cases_fingerprint: string };
    expect(new Set(matrix.cases)).toEqual(new Set(cases.map(({ id }) => id)));
    expect(cases_fingerprint).toMatch(/^[a-f0-9]{64}$/);
    // Y si el plazo vence al leer el último, el plan recién guardado sigue igual.
    const before = read(PLAN);
    reads = 0;
    expect(await plan({ clock: () => (reads >= 4_499 ? 30_001 : 0) })).toMatchObject({ isError: true, code: LIMIT });
    expect(reads).toBe(4_499);
    expect(read(PLAN)).toBe(before);
    // Escribir y leer 4500 archivos reales: 25 s sin carga y hasta 300 s con 20 procesos ocupando la CPU. Solo evita que se cuelgue.
  }, 600_000);
});

describe('el tope nunca sale como un fallo sin explicar', () => {
  const failure = { isError: true, status: 'error', code: 'processing_limit_exceeded', message: expect.stringMatching(/^Tope \(prueba\)\. Lo que la herramienta/) as string };

  it('una herramienta registrada que no lo trata', async () => {
    const dispatcher = new ToolDispatcher().register({ definition: { name: 'lenta', description: 'x', inputSchema: { type: 'object' } },
      execute: () => { throw new ProcessingLimitError('TIME_EXCEEDED', 'Tope (prueba).'); } }).seal();
    expect(answer(await dispatcher.dispatch({ name: 'lenta' }, { requestId: 1, signal: new AbortController().signal }))).toEqual(failure);
  });

  it('las herramientas de entrevista y de brechas', () => {
    exceed();
    for (const reply of [
      handleInterviewTools('generate_next_interview_batch', { context: { module: 'm', view: 'default', route: '', forms: [], buttons: [] } }),
      handleInterviewTools('compute_coverage', {}),
      handleGapReportTools('compute_session_gap_summary', { sessionId: 's', plan: [], modules: {}, moduleRules: {} }),
      handleGapReportTools('generate_session_gap_report', { sessionId: 's', plan: [], modules: {}, moduleRules: {} }),
    ]) expect(answer(reply)).toEqual(failure);
  });

  it('guardar el contexto termina aunque no se puedan buscar documentos, y lo avisa', async () => {
    const call = await connect();
    exceed(stage => stage.startsWith('detección'));
    const reply = await call('qap_context_set', { objective: 'Vender entradas para teatro y conciertos', source: 'user' });
    expect(reply).toMatchObject({ isError: false, status: 'success', advertencias: expect.arrayContaining(['No se han buscado todos los documentos y servicios del proyecto. Tope (prueba).']) as unknown });
    expect(read('.qa/project/context.yaml')).toContain('teatro');
  });

  it('las herramientas que aún viven en server.ts', async () => {
    const call = await connect();
    exceed(stage => stage.startsWith('detección'));
    expect(await call('qap_init')).toMatchObject({ isError: false, status: 'success', advertencias: expect.arrayContaining(['No se han buscado todos los documentos y servicios del proyecto. Tope (prueba).']) as unknown });
  });

  it('qap_plan a través del servidor', async () => {
    put(`${MODULE}/tests/TC-A.yaml`, JSON.stringify(testCase('TC-A')));
    const call = await connect();
    exceed(stage => stage === 'huella de los casos');
    expect(await call('qap_plan', { module: 'checkout' })).toMatchObject({ isError: true, status: 'error', code: LIMIT, persisted: false });
    expect(existsSync(join(root, PLAN))).toBe(false);
  });
});
