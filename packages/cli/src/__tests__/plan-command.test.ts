import { createHash } from 'node:crypto';
import { rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { ProcessingBudget, ProcessingLimitError } from '@qap/engine';
import { callLocalQapTool } from '@qap/mcp';
import { FileSystemStorage, generateBvaCases } from '@qap/knowledge';
import { SchemaValidator, normalizeSlug, type RuleEntry } from '@qap/shared';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import YAML from 'yaml';

import { handlePlan } from '../commands/plan.js';
import { ExitCode, type CliError } from '../errors.js';
import { OutOfTimeError, ParseBudget, type ProjectFile } from '../lib/project-tool.js';

import { authorizeProject, makeProject } from './helpers/authorized-project.js';

// Espía sobre el cliente real: qap_plan se ejecuta en el servidor de @qap/mcp.
vi.mock('@qap/mcp', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@qap/mcp')>();
    return { ...actual, callLocalQapTool: vi.fn(actual.callLocalQapTool) };
});

describe('qap plan (S6-001)', { timeout: 30_000 }, () => {
    let originalCwd: string;
    let tempDir: string;

    beforeEach(() => {
    originalCwd = process.cwd();
    tempDir = makeProject('qap-plan-');
    process.chdir(tempDir);
    authorizeProject(tempDir);
    vi.mocked(callLocalQapTool).mockClear();
  });

    afterEach(() => {
        process.chdir(originalCwd);
        rmSync(tempDir, { recursive: true, force: true });
    });

    function seedModule (moduleName: string): void {
        const moduleDir = join(tempDir, '.qa', 'modules', moduleName);
        mkdirSync(moduleDir, { recursive: true });
        writeFileSync(
            join(moduleDir, 'context.yaml'),
            'objective: probar checkout\nroutes:\n  - /checkout\n  - /checkout/pay\nmanually_edited: false\n'
        );
        writeFileSync(
            join(moduleDir, 'selectors.json'),
            JSON.stringify({ selector: { payButton: '#pay'}})
        );
    }

    it('debe fallar con un mensaje claro si el modulo no existe', async () => {
        await expect(handlePlan('inexistente')).rejects.toThrow(/no existe en \.qa\/modules/);
    });

    it('debe generar tests/plan.json con un checksum SHA-256 valido', async () => {
        seedModule('checkout');

        await handlePlan('checkout');

        const planPath = join(tempDir, '.qa', 'modules', 'checkout', 'tests','plan.json');
        expect(existsSync(planPath)).toBe(true);

        const plan = JSON.parse(readFileSync(planPath, 'utf8')) as {
            module: string;
            checksum: string;
            algorithm: string;
        };

        expect(plan.module).toBe('checkout');
        expect(plan.checksum).toMatch(/^[a-f0-9]{64}$/);
        expect(plan.algorithm).toBe('sha256');
    });

        it('debe producir el mismo checksum si la configuracion no cambia (deteccion de obsolescencia)', async () => {
        seedModule('checkout');

        await handlePlan('checkout');
        const planPath = join(tempDir, '.qa', 'modules', 'checkout', 'tests', 'plan.json');
        const first = JSON.parse(readFileSync(planPath, 'utf-8')) as { checksum: string };

        await handlePlan('checkout');
        const second = JSON.parse(readFileSync(planPath, 'utf-8')) as { checksum: string };

        expect(first.checksum).toBe(second.checksum);
    });

    it ('debe producir un checksum distinto si cambian las rutas del modulo', async () => {
        seedModule('checkout');
        await handlePlan('checkout');
        const planPath = join(tempDir, '.qa', 'modules', 'checkout', 'tests', 'plan.json');
        const before = JSON.parse(readFileSync(planPath, 'utf-8')) as { checksum: string };

        writeFileSync(
            join(tempDir, '.qa', 'modules', 'checkout', 'context.yaml'),
            'objective: probar checkout\nroutes:\n  - /checkout\n  - /checkout/pay\n  - /checkout/confirm\nmanually_edited: false\n'
        );
        await handlePlan('checkout');
        const after = JSON.parse(readFileSync(planPath, 'utf-8')) as { checksum: string};

        expect(before.checksum).not.toBe(after.checksum);
    });

        it('con --preview no escribe archivos', async () => {
        seedModule('checkout');

        await handlePlan('checkout', { preview: true });

        const planPath = join(tempDir, '.qa', 'modules', 'checkout', 'tests', 'plan.json');
        expect(existsSync(planPath)).toBe(false);
        expect(existsSync(join(tempDir, '.qa', 'modules', 'checkout', 'tests', 'cases'))).toBe(false);
        expect(callLocalQapTool).not.toHaveBeenCalled();
    });

    it('genera el caso happy path en tests/cases/<slug>-<hash6>.yaml y lo lista en plan.json', async () => {
        seedModule('checkout');

        await handlePlan('checkout');

        const casesDir = join(tempDir, '.qa', 'modules', 'checkout', 'tests', 'cases');
        const files = readdirSync(casesDir);
        expect(files.length).toBeGreaterThanOrEqual(1);
        expect(files.every((file) => /^[a-z0-9_-]+-[a-f0-9]{6}\.yaml$/.test(file))).toBe(true);

        const plan = JSON.parse(readFileSync(join(tempDir, '.qa', 'modules', 'checkout', 'tests', 'plan.json'), 'utf8')) as {
            matrix: { cases: string[] };
        };
        const ids = files.map((file) => (YAML.parse(readFileSync(join(casesDir, file), 'utf8')) as { id: string }).id);
        expect([...plan.matrix.cases].sort()).toEqual(ids.sort());
    });

    it('conserva un caso con manually_edited: true al volver a planificar', async () => {
        seedModule('checkout');
        await handlePlan('checkout');

        const casesDir = join(tempDir, '.qa', 'modules', 'checkout', 'tests', 'cases');
        const file = readdirSync(casesDir)[0];
        const filePath = join(casesDir, file);
        writeFileSync(filePath, readFileSync(filePath, 'utf8') + 'manually_edited: true\nnotes: editado a mano\n');

        await handlePlan('checkout');

        expect(readFileSync(filePath, 'utf8')).toContain('editado a mano');
    });
        it('conserva un UUID como id dentro del archivo y el caso guardado valida en AJV', async () => {
        seedModule('checkout');

        await handlePlan('checkout');

        const casesDir = join(tempDir, '.qa', 'modules', 'checkout', 'tests', 'cases');
        const file = readdirSync(casesDir)[0];
        const saved = YAML.parse(readFileSync(join(casesDir, file), 'utf8')) as { id: string };

        expect(saved.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(new SchemaValidator().validateTcCase(saved).valid).toBe(true);
    });

    it('delega el plan en qap_plan, que registra la huella que exige qap_test', async () => {
        seedModule('checkout');

        await handlePlan('checkout');

        expect(vi.mocked(callLocalQapTool).mock.calls.map(([, tool, args]) => [tool, args])).toEqual([
            ['qap_plan', { targetPath: tempDir, module: 'checkout' }],
        ]);
        const plan = JSON.parse(readFileSync(join(tempDir, '.qa', 'modules', 'checkout', 'tests', 'plan.json'), 'utf8')) as Record<string, unknown>;
        expect(plan).toMatchObject({ _version: '1', cases_fingerprint_version: '1', matrix: { environment: 'local' } });
        expect(plan.cases_fingerprint).toMatch(/^[a-f0-9]{64}$/);
    });

    it('sin autorización del host falla, no registra plan y es repetible tras autorizar', async () => {
        const root = makeProject('qap-plan-sin-permiso-');
        const authorized = tempDir;
        tempDir = root;
        process.chdir(root);
        try {
            seedModule('checkout');
            const testsDir = join(root, '.qa', 'modules', 'checkout', 'tests');

            await expect(handlePlan('checkout')).rejects.toMatchObject({
                exitCode: ExitCode.UNAVAILABLE,
                message: expect.stringContaining('workspace_persistent_authority_required') as string,
            });
            expect(existsSync(join(testsDir, 'plan.json'))).toBe(false);
            const cases = readdirSync(join(testsDir, 'cases'));

            authorizeProject(root);
            await handlePlan('checkout');
            expect(existsSync(join(testsDir, 'plan.json'))).toBe(true);
            expect(readdirSync(join(testsDir, 'cases'))).toEqual(cases);
        } finally {
            process.chdir(authorized);
            tempDir = authorized;
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('no anuncia éxito si qap_plan responde sin registrar el plan', async () => {
        seedModule('checkout');
        vi.mocked(callLocalQapTool).mockResolvedValueOnce({ isError: false,
            payload: { status: 'empty', code: 'no_executable_test_cases', message: 'Sin pasos ejecutables.' } });

        await expect(handlePlan('checkout')).rejects.toThrow('no_executable_test_cases: Sin pasos ejecutables.');
    });

    it('propaga como error de datos el rechazo de qap_plan sobre casos existentes', async () => {
        seedModule('checkout');
        const testsDir = join(tempDir, '.qa', 'modules', 'checkout', 'tests');
        mkdirSync(testsDir, { recursive: true });
        writeFileSync(join(testsDir, 'TC-1.yaml'),
            YAML.stringify({ id: 'TC-1', name: 'manual', tags: [], depends_on: ['TC-ausente'], steps: [{ type: 'navigate', url: '/' }] }));

        await expect(handlePlan('checkout')).rejects.toMatchObject({
            exitCode: ExitCode.DATA_ERROR,
            message: expect.stringContaining('missing_dependencies') as string,
        });
        expect(existsSync(join(testsDir, 'plan.json'))).toBe(false);
    });

    it('miles de dependencias ausentes de un caso con id largo: código 65 y un mensaje corto', async () => {
        seedModule('checkout');
        const tests = join(tempDir, '.qa/modules/checkout/tests');
        mkdirSync(tests, { recursive: true });
        writeFileSync(join(tests, 'TC-A.yaml'), `id: ${'x'.repeat(4_000)}\nname: a\nsteps: [{type: navigate, url: /}]\ndepends_on: [${'a,'.repeat(59_999)}a]\n`);
        const error = await handlePlan('checkout').then(() => undefined, (reason: unknown) => reason as CliError);
        expect(error?.exitCode).toBe(ExitCode.DATA_ERROR);
        expect(error?.message).toMatch(/^missing_dependencies: [^]* y 59980 más$/);
        expect(error?.message.length).toBeLessThan(5_000);
    });

    describe('nunca escribe un caso que después rechaza', () => {
        const CASES = '.qa/modules/checkout/tests/cases';
        const METADATA = { generated_at: '', source: 'x' };
        const rule = (id: string, description: string, extra: Record<string, unknown> = {}) =>
            ({ id, field: 'c', status: 'confirmed', source: 'user', category: 'campo', description, ...extra });
        const seed = (rules: unknown[], selectors: Record<string, string> = { c: '#c' }): void => {
            seedModule('checkout');
            const module = join(tempDir, '.qa/modules/checkout');
            writeFileSync(join(module, 'rules.yaml'), YAML.stringify({ rules }));
            writeFileSync(join(module, 'selectors.json'), JSON.stringify({ selectors: { submit: '#s', success: '#o', error: '#e', ...selectors } }));
        };
        const failure = (): Promise<string | undefined> => handlePlan('checkout').then(() => undefined, (error: unknown) => (error as CliError).message);
        const written = (): string[] => existsSync(join(tempDir, CASES)) ? readdirSync(join(tempDir, CASES)) : [];

        it.each([
            'máximo de 10485760 caracteres', 'mínimo de 530000000 caracteres', 'entre 5 y 300000000 letras', 'entre 300000000 caracteres y 400000000',
            'entre 300000 y 400000 caracteres', 'mínimo de 53e7 caracteres', 'máximo de 262143 caracteres (ticket 99999999)',
        ])('una regla de «%s» se rechaza igual las dos veces, sin escribir nada', async (description) => {
            seed([rule('r1', description)]);
            for (let attempt = 0; attempt < 2; attempt += 1) {
                expect(await failure()).toBe("test_case_limit_exceeded: la regla 'r1' de 'checkout' daría un caso de prueba que no cabe en 256 KB. Corrige la longitud que pide o quita la confirmación de la regla.");
            }
            expect(written()).toEqual([]);
            expect(callLocalQapTool).not.toHaveBeenCalled();
        });

        it.each(['minlength="530000000"', "maxlength = '10485760'", 'maxlength: 10485760'])('también en un atributo: %s', async (evidence) => {
            seed([rule('r1', 'x', { evidence })]);
            expect(await failure()).toMatch(/^test_case_limit_exceeded: la regla 'r1'/);
        });

        describe('cada redacción se decide con el generador, no con una lista de frases', () => {
            const PHRASES: ReadonlyArray<(a: string, b: string) => Record<string, string>> = [
                (a, b) => ({ description: `entre ${a} y ${b} caracteres` }), (a, b) => ({ description: `entre ${a} caracteres y ${b}` }),
                (a, b) => ({ description: `Entre ${a} letras y ${b} letras.` }), (a, b) => ({ condition: `entre ${a} y ${b} letra` }),
                (a, b) => ({ description: `entre ${a} y ${b}` }), (a, b) => ({ description: `entre +${a} y +${b}caracteres` }),
                (a) => ({ description: `mínimo de ${a} caracteres` }), (a) => ({ description: `minimo ${a} letras` }), (a) => ({ description: `mínima de ${a}caracteres` }),
                (a) => ({ description: `mínimo ${a}` }), (_a, b) => ({ description: `como máximo ${b} caracteres` }), (_a, b) => ({ description: `maxima de ${b} letras` }),
                (_a, b) => ({ description: `máximo ${b}` }), (a, b) => ({ description: `mínimo de ${a} caracteres y máximo de ${b} caracteres` }),
                (a, b) => ({ description: `máximo de ${b} caracteres y mínimo de ${a}` }), (a, b) => ({ description: `mínimo de ${a} caracteres`, condition: `máximo de ${b} letras` }),
                (a, b) => ({ description: 'x', evidence: `minlength="${a}" maxlength='${b}'` }), (a, b) => ({ description: 'x', evidence: `maxlength=${b}, minlength: ${a}` }),
                (a, b) => ({ description: `mínimo de ${a} caracteres`, evidence: `maxlength=${b}` }), (a, b) => ({ description: 'x', evidence: `min="${a}" max="${b}"` }),
                (a, b) => ({ description: `de ${a} a ${b} caracteres` }), (a) => ({ description: `al menos ${a} caracteres` }), (a) => ({ description: `exactamente ${a} caracteres` }),
                (a, b) => ({ description: `más de ${a} y menos de ${b} caracteres` }), (a, b) => ({ description: `mínimo de -${a} caracteres y máximo de ${b} caracteres` }),
            ];
            /** 262144 es el tope: las cifras de alrededor son las que una sustitución podría confundir. */
            const PAIRS = [['300000', '400000'], ['400000', '300000'], ['3', '400000'], ['300000', '9'], ['300000', '300000'], ['300000.0', '4e5'], ['300000.5', '400000'],
                ['300000', '262143'], ['300000', '262144'], ['300000', '262145'], ['262143', '300000'], ['262144', '300000'], ['262145', '300000'],
                ['262144', '262144'], ['262145', '262144'], ['262145', '262145'], ['262146', '262145'], ['262144.5', '262145'], ['200000', '210000']] as const;
            /** Lo exigido: se rechaza si, y solo si, el generador da con la regla original un caso que no cabe. */
            const expectSameAsGenerator = async (fields: Record<string, unknown>, all: Record<string, string>): Promise<boolean> => {
                const only = rule('r1', '', fields);
                const oversized = generateBvaCases('checkout', [only as RuleEntry], { selectors: all, metadata: METADATA })
                    .some((generated) => Buffer.byteLength(YAML.stringify(generated)) > 262_144);
                seed([only], all);
                const message = await handlePlan('checkout', { preview: true }).then(() => 'planificado', (error: unknown) => (error as CliError).message.split(' ')[0]);
                expect([fields, all, message]).toEqual([fields, all, oversized ? 'test_case_limit_exceeded:' : 'planificado']);
                return oversized;
            };

            it.each([{}, { error: '' }, { success: '' }])('con los selectores %j', async (selectors) => {
                const all = { c: '#c', submit: '#s', success: '#o', error: '#e', ...selectors };
                const outcomes: boolean[] = [];
                for (const phrase of PHRASES) for (const [a, b] of PAIRS) outcomes.push(await expectSameAsGenerator(phrase(a, b), all));
                expect(outcomes.filter(Boolean).length).toBeGreaterThan(100);
                expect(outcomes.filter((oversized) => !oversized).length).toBeGreaterThan(100);
            }, 90_000);

            it.each([
                { description: 'mínimo de 3e5.0 caracteres' }, { description: 'mínimo de 300000.0.0 caracteres' }, { description: 'mínimo de 3e5e1 caracteres' },
                { description: 'entre 3e5.0 y 4e5.0 caracteres' }, { description: 'máximo de 300000.000.000 caracteres' }, { description: 'x', evidence: 'maxlength="3e5.0"' },
                { description: 'mínimo de 0e300000.0 caracteres y máximo de 300000 caracteres' },
            ])('una cifra mal escrita que el generador rechaza no detiene el plan: %j', async (fields) => {
                expect(await expectSameAsGenerator(fields, { c: '#c', submit: '#s', success: '#o', error: '#e' })).toBe(false);
            });

            it('combinaciones de frases, atributos y cifras, también mal escritas, con semilla fija', async () => {
                let state = 20_261_223;
                const pick = <T>(items: readonly T[]): T => {
                    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
                    return items[(state >>> 16) % items.length];
                };
                const number = () => pick(['5', '2.5', '200000', '262142', '262143', '262144', '262145', '262146', '300000', '300000.0', '3e5', '300000.5', '4e5', '0300000',
                    '3000000e-1', '-300000', '1e400', '300.000', '300,000',
                    '3e5.0', '4e5.5', '3e5e1', '300000.0.0', '300000.000.000', '300000e', '300000-', '300000/400000']);
                const unit = () => pick(['', ' caracteres', ' letras']);
                const phrase = () => pick([() => `entre ${number()}${unit()} y ${number()}${unit()}`, () => `mínimo de ${number()}${unit()}`,
                    () => `máximo ${number()}${unit()}`, () => `al menos ${number()} caracteres`, () => `ref ${number()}`])();
                const attribute = () => pick([() => `minlength=${number()}`, () => `maxlength="${number()}"`, () => `max=${number()}`, () => `step=${number()}`])();
                let oversized = 0;
                for (let index = 0; index < 2_000; index += 1) {
                    const fields = { description: pick([phrase, () => `${phrase()}, ${phrase()}`])(), ...pick([() => ({}), () => ({ evidence: `${attribute()} ${attribute()}` }), () => ({ condition: phrase() })])() };
                    const all = { c: '#c', submit: '#s', ...pick([{ success: '#o', error: '#e' }, { success: '#o' }, { error: '#e' }]) };
                    if (await expectSameAsGenerator(fields, { success: '', error: '', ...all })) oversized += 1;
                }
                expect(oversized).toBeGreaterThan(100);
                expect(oversized).toBeLessThan(1_900);
            }, 90_000);

            it('una regla que no cabe se nombra aunque otra del mismo campo la contradiga', async () => {
                seed([rule('r1', 'mínimo de 8 caracteres'), rule('r2', 'mínimo de 300000 caracteres')]);
                expect(await failure()).toMatch(/^test_case_limit_exceeded: la regla 'r2' de 'checkout' daría un caso de prueba que no cabe en 256 KB/);
                expect(written()).toEqual([]);
            });
        });

        it('el total se mide en los bytes que verá qap_plan: 32 MB justos pasan dos veces y uno más no escribe nada', async () => {
            const LIMIT = 32 * 1024 * 1024;
            const tests = join(tempDir, '.qa/modules/checkout/tests');
            const pad = (bytes: number): void => {
                mkdirSync(tests, { recursive: true });
                for (let index = 0; index < 4; index += 1) {
                    const size = Math.floor(bytes / 4) + (index < bytes % 4 ? 1 : 0);
                    writeFileSync(join(tests, `TC-${index}.yaml`), JSON.stringify({ id: `TC-${index}`, name: 'á', steps: [{ type: 'navigate', url: '/' }] }).padEnd(size - 1));
                }
            };
            const bytes = (): number => written().reduce((sum, name) => sum + statSync(join(tempDir, CASES, name)).size, 0);
            seed(Array.from({ length: 51 }, (_, index) => rule(`r${index}`, 'entre 2 y 260000 caracteres', { field: `f${index}` })),
                Object.fromEntries(Array.from({ length: 51 }, (_, index) => [`f${index}`, '#f'])));
            pad(4_000);
            expect(await failure()).toBeUndefined();
            const room = LIMIT - bytes();
            expect(room).toBeGreaterThan(4_000);
            expect(room).toBeLessThan(1_000_000);

            pad(room);
            expect(await failure()).toBeUndefined();
            expect(await failure()).toBeUndefined();

            pad(room + 1);
            rmSync(join(tempDir, CASES), { recursive: true });
            vi.mocked(callLocalQapTool).mockClear();
            for (let attempt = 0; attempt < 2; attempt += 1) {
                expect(await failure()).toMatch(/^test_case_limit_exceeded: los casos de 'checkout' sumarían más de 32 MB/);
                expect(written()).toEqual([]);
            }
            expect(callLocalQapTool).not.toHaveBeenCalled();
        }, 120_000);

        it('los textos cuentan una vez: 71 millones de caracteres caben en 128', async () => {
            const rules = Array.from({ length: 60 }, (_, index) => rule(`r${index}`, 'entre 249998 y 250000 caracteres', { field: `f${index}` }));
            const fields = Object.fromEntries(rules.map(({ field }) => [field, '#f']));
            seed(rules, fields);
            // Los casos ya están, protegidos y cortos: los generados no se escriben, así que solo cuenta lo que piden las reglas.
            const generated = generateBvaCases('checkout', rules as unknown as RuleEntry[], { selectors: { submit: '#s', success: '#o', error: '#e', ...fields }, metadata: METADATA });
            const characters = generated.reduce((sum, { steps }) => sum + steps.reduce((total, { value }) => total + (typeof value === 'string' ? value.length : 0), 0), 0);
            expect(characters).toBeGreaterThan(64 * 1024 * 1024);
            expect(characters).toBeLessThan(128 * 1024 * 1024);
            mkdirSync(join(tempDir, CASES), { recursive: true });
            for (const { id, name } of generated) {
                writeFileSync(join(tempDir, CASES, `${normalizeSlug(name)}-${createHash('sha256').update(id).digest('hex').slice(0, 6)}.yaml`),
                    JSON.stringify({ id, name, manually_edited: true, steps: [{ type: 'navigate', url: '/' }] }));
            }
            expect(await failure()).toBeUndefined();
            expect(written()).toHaveLength(generated.length + 1);
        });

        it('dos reglas con el mismo id: queda el último caso, y repetir el plan no cambia nada', async () => {
            const rules = [rule('r1', 'entre 2 y 9 caracteres'), rule('r1', 'entre 3 y 7 caracteres', { field: 'd' })];
            seed(rules, { c: '#c', d: '#d' });
            const last = new Map(generateBvaCases('checkout', rules as unknown as RuleEntry[], { selectors: { submit: '#s', success: '#o', error: '#e', c: '#c', d: '#d' }, metadata: METADATA })
                .map((testCase) => [testCase.id, testCase.steps]));
            const state = (): unknown => {
                const plan = JSON.parse(readFileSync(join(tempDir, '.qa/modules/checkout/tests/plan.json'), 'utf8')) as Record<string, unknown>;
                return [plan.cases_fingerprint, plan.matrix, Object.fromEntries(written().map((name) => [name, readFileSync(join(tempDir, CASES, name), 'utf8')]))];
            };
            expect(await failure()).toBeUndefined();
            const first = state();
            const bva = written().filter((name) => name.startsWith('bva_')).map((name) => YAML.parse(readFileSync(join(tempDir, CASES, name), 'utf8')) as { id: string; steps: unknown });
            expect(bva).toHaveLength(last.size);
            for (const { id, steps } of bva) expect(steps).toEqual(last.get(id));
            for (let attempt = 0; attempt < 2; attempt += 1) {
                expect(await failure()).toBeUndefined();
                expect(state()).toEqual(first);
            }
        });

        it('un caso protegido no se reescribe', async () => {
            seed([rule('r1', 'entre 2 y 9')]);
            expect(await failure()).toBeUndefined();
            const path = join(tempDir, CASES, written().find((name) => name.startsWith('bva_'))!);
            const edited = `# nota del equipo\n${readFileSync(path, 'utf8').replace('manually_edited: false', 'manually_edited: true')}`;
            writeFileSync(path, edited);
            expect(await failure()).toBeUndefined();
            expect(readFileSync(path, 'utf8')).toBe(edited);
        });

        it.each([200_000, 261_000])('una longitud grande que cabe (%i) se planifica dos veces', async (length) => {
            seed([rule('r1', `máximo de ${length} caracteres`)]);
            expect(await failure()).toBeUndefined();
            expect(written()).toHaveLength(4);
            for (const name of written()) expect(statSync(join(tempDir, CASES, name)).size).toBeLessThanOrEqual(262_144);
            expect(await failure()).toBeUndefined();
        });

        it('una longitud que solo cabe sin el resto del caso se rechaza', async () => {
            seed([rule('r1', 'máximo de 262100 caracteres')]);
            expect(await failure()).toMatch(/^test_case_limit_exceeded: un caso de la regla 'r1' de 'checkout' ocuparía más de 256 KB/);
            expect(written()).toEqual([]);
        });

        it.each([
            ['un importe', [rule('r1', 'importe máximo de 10485760 y mínimo de 300000000 euros')], { c: '#c' }],
            ['una regla sin confirmar', [rule('r1', 'máximo de 530000000 caracteres', { status: 'inferred' })], { c: '#c' }],
            ['un campo sin selector', [rule('r1', 'máximo de 530000000 caracteres', { field: 'otro' })], { c: '#c' }],
        ])('una cifra grande en %s no impide planificar', async (_caso, rules, selectors) => {
            seed(rules, selectors);
            expect(await failure()).toBeUndefined();
        });

        it('más de 5000 casos entre los generados y los existentes', async () => {
            seed(Array.from({ length: 1_100 }, (_, index) => rule(`r${index}`, 'entre 2 y 9', { field: `f${index}` })),
                Object.fromEntries(Array.from({ length: 1_100 }, (_, index) => [`f${index}`, '#f'])));
            expect(await failure()).toBe("test_case_limit_exceeded: 'checkout' tendría 5501 casos de prueba con los que generan sus reglas y roles, y se admiten 5000. Repártelos en varios módulos.");
            expect(written()).toEqual([]);
        });

        it.each([
            [60, 130_000, 140_000, 'los casos de .checkout. sumarían más de 32 MB'], [140, 250_000, 260_000, 'los textos que piden las reglas'],
        ])('%i reglas de entre %i y %i caracteres', async (count, min, max, text) => {
            seed(Array.from({ length: count }, (_, index) => rule(`r${index}`, `entre ${min} y ${max} caracteres`, { field: `f${index}` })),
                Object.fromEntries(Array.from({ length: count }, (_, index) => [`f${index}`, '#f'])));
            expect(await failure()).toMatch(new RegExp(`^test_case_limit_exceeded: ${text}`));
            expect(written()).toEqual([]);
        });

        it.each([['a'.repeat(250), true], [`a${'_'.repeat(200_000)}b`, true], ['a'.repeat(212), false]])('un id de regla largo (%#) no deja casos a medias', async (id, rejected) => {
            seed([rule(id, 'entre 2 y 9')]);
            const message = await failure();
            if (rejected) expect(message).toMatch(/^test_case_limit_exceeded: un caso de la regla '[a_]{80}' de 'checkout' tendría un nombre de archivo demasiado largo/);
            else expect(message).toBeUndefined();
            expect(written()).toHaveLength(rejected ? 0 : 6);
        }, 20_000);

        it('demasiadas combinaciones de roles y reglas de actor', async () => {
            seed(Array.from({ length: 401 }, (_, index) => rule(`a${index}`, 'solo admin', { category: 'actor' })));
            mkdirSync(join(tempDir, '.qa/project'), { recursive: true });
            writeFileSync(join(tempDir, '.qa/project/context.yaml'), YAML.stringify({ _version: '1', project_name: 'x', roles: Array.from({ length: 250 }, (_, index) => ({ name: `rol${index}` })) }));
            expect(await failure()).toMatch(/^test_case_limit_exceeded: 'checkout' combina 250 roles con 401 reglas de actor/);
        });

        it.each([
            [new OutOfTimeError(), 'generar los casos de .checkout. con sus reglas y roles tarda más de 10 s'],
            [new RangeError('Invalid string length'), 'las reglas de .checkout. piden casos demasiado grandes'],
        ])('un generador que falla por %s no culpa a los permisos ni a los tipos', async (error, text) => {
            seed([]);
            const original = ParseBudget.prototype.run;
            const run = vi.spyOn(ParseBudget.prototype, 'run').mockImplementation(function <T>(this: ParseBudget, work: () => T): T {
                const value = original.call(this, work) as T;
                if (Array.isArray(value)) throw error; // Los generadores devuelven una lista; el lector de YAML, un objeto.
                return value;
            });
            const message = await failure();
            run.mockRestore();
            expect(message).toMatch(new RegExp(`^test_case_limit_exceeded: ${text}`));
        });
    });

    describe('900 reglas de rango', () => {
        const CASES = '.qa/modules/checkout/tests/cases';
        const seed = (count: number): void => {
            seedModule('checkout');
            const module = join(tempDir, '.qa/modules/checkout');
            const rules = Array.from({ length: count }, (_, index) => ({ id: `r${index}`, field: `f${index}`, status: 'confirmed', source: 'user', category: 'campo', description: 'entre 2 y 9' }));
            writeFileSync(join(module, 'rules.yaml'), YAML.stringify({ rules }));
            writeFileSync(join(module, 'selectors.json'), JSON.stringify({ selectors: { submit: '#s', success: '#o', error: '#e', ...Object.fromEntries(rules.map(({ field }) => [field, '#f'])) } }));
        };
        const failure = (options = {}): Promise<CliError | undefined> => handlePlan('checkout', options).then(() => undefined, (error: unknown) => error as CliError);
        /** Se supera un tope en la comprobación número `after` de las etapas que cumplen `matches`, sin depender de la máquina. */
        const exceed = (limit: (budget: ProcessingBudget, stage: string) => ProcessingLimitError) => (matches: (stage: string) => boolean, after: number) => {
            const original = ProcessingBudget.prototype.checkTime;
            let checks = 0;
            return vi.spyOn(ProcessingBudget.prototype, 'checkTime').mockImplementation(function (this: ProcessingBudget, stage: string) {
                if (matches(stage) && (checks += 1) >= after) throw limit(this, stage);
                original.call(this, stage);
            });
        };
        const expire = exceed((budget) => new ProcessingLimitError('TIME_EXCEEDED', 'x', { limit: 'timeout_ms', max: budget.limits.timeout_ms }));
        /** El error que da el presupuesto cuando la memoria del proceso supera el tope. No se asigna nada. */
        const outOfMemory = (stage: string): ProcessingLimitError =>
            new ProcessingLimitError('MEMORY_EXCEEDED', `Se superan los 1024 MB de memoria del proceso (${stage}).`, { limit: 'memory_mb', max: 1_024 });
        const exhaust = exceed((_budget, stage) => outOfMemory(stage));

        it('se generan, validan y miden dentro de los límites', async () => {
            seed(900);
            const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
            const error = await failure({ preview: true });
            const [first] = log.mock.calls[0] as [string];
            log.mockRestore();
            expect(error).toBeUndefined();
            expect(first).toBe("[Preview] 4501 caso(s) planificados para 'checkout':");
        });

        it.each(['casos de valores límite', 'normalización de los casos', 'validación de los casos'])('si vence el plazo en «%s», no escribe nada', async (stage) => {
            seed(900);
            const spy = expire((name) => name === stage, 900);
            const error = await failure();
            spy.mockRestore();
            expect([error?.exitCode, error?.message]).toEqual([ExitCode.DATA_ERROR,
                "test_case_limit_exceeded: generar los casos de 'checkout' con sus reglas y roles tarda más de 10 s. Repártelos en varios módulos."]);
            expect(existsSync(join(tempDir, CASES))).toBe(false);
            expect(callLocalQapTool).not.toHaveBeenCalled();
        });

        it('si vence al escribir, deja casos completos, lo dice y repetir el comando termina', async () => {
            seed(2);
            // Once casos: una comprobación por el número de archivos, once por su tamaño, una antes del bloqueo y una antes de escribir cada uno.
            const spy = expire((name) => name === 'escritura de archivos', 1 + 11 + 1 + 5);
            const error = await failure();
            spy.mockRestore();
            expect([error?.exitCode, error?.message]).toEqual([ExitCode.DATA_ERROR, "test_case_limit_exceeded: preparar y escribir los casos de 'checkout' tarda más de 30 s. " +
                'Quedaron 4 de 11 archivos escritos, todos completos, y el plan anterior no ha cambiado. Repite el comando o reparte las reglas en varios módulos.']);
            const written = readdirSync(join(tempDir, CASES));
            expect(written).toHaveLength(4);
            for (const name of written) expect(new SchemaValidator().validateTcCase(YAML.parse(readFileSync(join(tempDir, CASES, name), 'utf8'))).valid).toBe(true);
            expect(existsSync(join(tempDir, '.qa/modules/checkout/tests/plan.json'))).toBe(false);
            expect(callLocalQapTool).not.toHaveBeenCalled();

            expect(await failure()).toBeUndefined();
            expect(readdirSync(join(tempDir, CASES))).toHaveLength(11);
        });

        it('si la memoria se agota al escribir, no dice que tarda: deja casos completos, lo dice y repetir el comando termina', async () => {
            seed(2);
            const spy = exhaust((name) => name === 'escritura de archivos', 1 + 11 + 1 + 5);
            const error = await failure();
            spy.mockRestore();
            expect([error?.exitCode, error?.message]).toEqual([ExitCode.DATA_ERROR, "test_case_limit_exceeded: no se pueden escribir los casos de 'checkout'. " +
                'Se superan los 1024 MB de memoria del proceso (escritura de archivos). ' +
                'Quedaron 4 de 11 archivos escritos, todos completos, y el plan anterior no ha cambiado. Repite el comando o reparte las reglas en varios módulos.']);
            const written = readdirSync(join(tempDir, CASES));
            expect(written).toHaveLength(4);
            for (const name of written) expect(new SchemaValidator().validateTcCase(YAML.parse(readFileSync(join(tempDir, CASES, name), 'utf8'))).valid).toBe(true);
            expect(existsSync(join(tempDir, '.qa/modules/checkout/tests/plan.json'))).toBe(false);
            expect(callLocalQapTool).not.toHaveBeenCalled();

            expect(await failure()).toBeUndefined();
            expect(readdirSync(join(tempDir, CASES))).toHaveLength(11);
        });

        it.each([
            'casos de valores límite', 'normalización de los casos', 'validación de los casos', 'lectura de los casos', 'orden de los casos', 'formato de los casos', 'tamaño de los casos',
        ])('si la memoria se agota en «%s», lo dice con su código y no escribe nada', async (stage) => {
            seed(2);
            const existing = '.qa/modules/checkout/tests/TC-A.yaml';
            mkdirSync(join(tempDir, existing, '..'), { recursive: true });
            writeFileSync(join(tempDir, existing), JSON.stringify({ id: 'TC-A', name: 'a', steps: [{ type: 'navigate', url: '/' }] }));
            const spy = exhaust((name) => name === stage, 1);
            const error = await failure();
            spy.mockRestore();
            expect([error?.exitCode, error?.message]).toEqual([ExitCode.DATA_ERROR, "test_case_limit_exceeded: los casos de 'checkout' no caben en la memoria del proceso. " +
                `Se superan los 1024 MB de memoria del proceso (${stage}). No se ha escrito ninguno. Reparte sus reglas y roles en varios módulos.`]);
            expect(existsSync(join(tempDir, CASES))).toBe(false);
            expect(callLocalQapTool).not.toHaveBeenCalled();
        });

        it('si se pierde el bloqueo al escribir, dice cuántos casos quedaron', async () => {
            seed(2);
            const write = vi.spyOn(FileSystemStorage.prototype, 'writeFiles').mockRejectedValue(Object.assign(new Error('x'), { code: 'ECOMPROMISED', completed: 4 }));
            const error = await failure();
            write.mockRestore();
            expect([error?.exitCode, error?.message]).toEqual([ExitCode.UNAVAILABLE, 'project_files_unusable: se perdió el bloqueo de la carpeta de casos mientras se escribía. ' +
                'Quedaron 4 de 11 archivos escritos, todos completos, y el plan anterior no ha cambiado. Comprueba que no haya otro comando en marcha y repítelo.']);
        });

        it('repetir el comando solo escribe lo que falta o ha cambiado', async () => {
            seed(2);
            const write = vi.spyOn(FileSystemStorage.prototype, 'writeFiles');
            expect(await failure()).toBeUndefined();
            const plan = (): unknown => (JSON.parse(readFileSync(join(tempDir, '.qa/modules/checkout/tests/plan.json'), 'utf8')) as { matrix: unknown }).matrix;
            const first = plan();
            const [missing, stale] = readdirSync(join(tempDir, CASES));
            const original = readFileSync(join(tempDir, CASES, stale), 'utf8');
            rmSync(join(tempDir, CASES, missing));
            writeFileSync(join(tempDir, CASES, stale), original.replace(/^name: .*$/m, 'name: otro'));
            expect(await failure()).toBeUndefined();
            expect(await failure()).toBeUndefined();
            const batches = write.mock.calls.map(([, files]) => [...files.keys()].sort());
            write.mockRestore();
            expect(batches.map((names) => names.length)).toEqual([11, 2, 0]);
            expect(batches[1]).toEqual([missing, stale].sort());
            expect(readFileSync(join(tempDir, CASES, stale), 'utf8')).toBe(original);
            expect(plan()).toEqual(first);
        });

        it.each(['lectura de los casos', 'orden de los casos', 'formato de los casos', 'tamaño de los casos'])('si el plazo del comando vence en «%s», no escribe nada', async (stage) => {
            seed(2);
            const existing = '.qa/modules/checkout/tests/TC-A.yaml';
            mkdirSync(join(tempDir, existing, '..'), { recursive: true });
            writeFileSync(join(tempDir, existing), JSON.stringify({ id: 'TC-A', name: 'a', steps: [{ type: 'navigate', url: '/' }] }));
            const spy = expire((name) => name === stage, 1);
            const error = await failure();
            spy.mockRestore();
            expect([error?.exitCode, error?.message]).toEqual([ExitCode.DATA_ERROR,
                "test_case_limit_exceeded: leer y preparar los casos de 'checkout' tarda más de 30 s. No se ha escrito ninguno. Repite el comando o repártelos en varios módulos."]);
            expect(existsSync(join(tempDir, CASES))).toBe(false);
            expect(callLocalQapTool).not.toHaveBeenCalled();
        });

        it('si qap_plan agota su plazo, los casos quedan escritos, el plan anterior no cambia y el código es el mismo', async () => {
            seed(2);
            expect(await failure()).toBeUndefined();
            const path = join(tempDir, '.qa/modules/checkout/tests/plan.json');
            const before = readFileSync(path, 'utf8');
            const spy = expire((name) => name === 'huella de los casos', 1);
            const error = await failure();
            spy.mockRestore();
            expect([error?.exitCode, error?.message]).toEqual([ExitCode.DATA_ERROR,
                'test_case_limit_exceeded: Calcular el plan del módulo tarda más de 30 s. Reparte sus casos en varios módulos. No se ha guardado ningún plan nuevo.']);
            expect(readFileSync(path, 'utf8')).toBe(before);
            expect(readdirSync(join(tempDir, CASES))).toHaveLength(11);
        });

        it.each([
            ['en una comprobación del plan', 'huella de los casos', () => exhaust((name) => name === 'huella de los casos', 1)],
            // El comando no mide la memoria por su cuenta fuera de las comprobaciones: la primera medida aparte es la de qap_plan antes de analizar el primer caso.
            ['entre dos casos que analiza', 'lectura de los casos', () => vi.spyOn(ProcessingBudget.prototype, 'checkMemory').mockImplementation((stage) => { throw outOfMemory(stage); })],
        ] as const)('si a qap_plan no le cabe el plan en la memoria %s, los casos quedan escritos, el plan anterior no cambia y el código es el mismo', async (_where, stage, exhausted) => {
            seed(2);
            expect(await failure()).toBeUndefined();
            const path = join(tempDir, '.qa/modules/checkout/tests/plan.json');
            const before = readFileSync(path, 'utf8');
            const spy = exhausted();
            const error = await failure();
            spy.mockRestore();
            expect([error?.exitCode, error?.message]).toEqual([ExitCode.DATA_ERROR, 'test_case_limit_exceeded: Calcular el plan del módulo no cabe en la memoria del proceso. ' +
                `Se superan los 1024 MB de memoria del proceso (${stage}). Reparte sus casos en varios módulos. No se ha guardado ningún plan nuevo.`]);
            expect(readFileSync(path, 'utf8')).toBe(before);
            expect(readdirSync(join(tempDir, CASES))).toHaveLength(11);
        });
    });

    describe('bloqueos con código, antes de escribir o de llamar a qap_plan', () => {
        const MODULE = '.qa/modules/checkout';
        const put = (path: string, content: string): void => {
            mkdirSync(join(tempDir, path, '..'), { recursive: true });
            writeFileSync(join(tempDir, path), content);
        };
        const large = (content: string): string => content.padEnd(262_145);
        const failure = async (options = {}): Promise<[number | undefined, string | undefined]> => {
            const error = await handlePlan('checkout', options).then(() => undefined, (reason: unknown) => reason as CliError);
            return [error?.exitCode, error?.message.split('\n')[0]];
        };
        beforeEach(() => seedModule('checkout'));

        it.each([
            [`${MODULE}/context.yaml`, large('a: 1\n'), '256 KB'], [`${MODULE}/rules.yaml`, large('rules: []\n'), '256 KB'],
            [`${MODULE}/tests/TC-1.yaml`, large('id: x\n'), '256 KB'], ['.qa/project/context.yaml', large('a: 1\n'), '256 KB'],
            [`${MODULE}/selectors.json`, '{}'.padEnd(8 * 1024 * 1024 + 1), '8 MB'], ['.qa/project/auth/profiles.json', '{}'.padEnd(8 * 1024 * 1024 + 1), '8 MB'],
        ])('%s demasiado grande', async (path, content, limit) => {
            put(path, content);
            expect(await failure()).toEqual([ExitCode.DATA_ERROR, `project_file_too_large: ${path} supera el tamaño máximo admitido (${limit}).`]);
            expect(callLocalQapTool).not.toHaveBeenCalled();
            expect(existsSync(join(tempDir, MODULE, 'tests', 'cases'))).toBe(false);
        });

        it.each([['id', { id: 5 }], ['depends_on', { depends_on: 5 }]])('caso con %s de otro tipo', async (_campo, fields) => {
            put(`${MODULE}/tests/TC-1.yaml`, YAML.stringify({ id: 'x', name: 'x', tags: [], steps: [{ type: 'navigate', url: '/' }], ...fields }));
            expect(await failure()).toEqual([ExitCode.DATA_ERROR,
                `corrupt_test_case: ${MODULE}/tests/TC-1.yaml tiene un 'id' que no es texto o un 'depends_on' que no es una lista.`]);
            expect(callLocalQapTool).not.toHaveBeenCalled();
        });

        const HOSTILE_FIELDS: ReadonlyArray<Record<string, unknown>> = [
            { tags: [{ toString: 5 }] }, { tags: [[{ toString: null }]] }, { tags: [null] }, { tags: ['a', { a: 1 }] },
            { depends_on: [{ toString: 5 }, { a: 1 }] }, { depends_on: [{ valueOf: 5 }] }, { depends_on: [5] }, { depends_on: [null] }, { depends_on: [['x']] },
        ];
        it.each(HOSTILE_FIELDS.map((fields) => [JSON.stringify(fields), fields] as const))('caso con %s', async (_texto, fields) => {
            put(`${MODULE}/tests/TC-1.yaml`, JSON.stringify({ id: 'x', name: 'x', steps: [{ type: 'navigate', url: '/' }], ...fields }));
            const [code, message] = await failure();
            expect([code, message]).toEqual([ExitCode.DATA_ERROR,
                expect.stringMatching(/^corrupt_test_case: \.qa\/modules\/checkout\/tests\/TC-1\.yaml tiene en '(tags|depends_on)' un elemento que no es /)]);
            expect(callLocalQapTool).not.toHaveBeenCalled();
        });

        it('más de 5000 casos terminan antes de escribir', async () => {
            const list = vi.spyOn(FileSystemStorage.prototype, 'listTestCases').mockResolvedValue(Array.from({ length: 5_001 }, (_, index) => `k${index}`));
            const [code, message] = await failure();
            list.mockRestore();
            expect([code, message?.split(':')[0]]).toEqual([ExitCode.DATA_ERROR, 'test_case_limit_exceeded']);
            expect(existsSync(join(tempDir, MODULE, 'tests', 'cases'))).toBe(false);
        });

        it.each([['un error por carácter', `a: ${'}'.repeat(262_141)}`], ['escapes no válidos', `z: "${'\\x'.repeat(131_069)}"`]])(
            'YAML de 256 KB con %s en cada lector', async (_caso, content) => {
                for (const path of [`${MODULE}/context.yaml`, `${MODULE}/rules.yaml`, '.qa/project/context.yaml']) {
                    put(path, content);
                    await expect(handlePlan('checkout')).resolves.toBeUndefined();
                }
                put(`${MODULE}/tests/TC-1.yaml`, content);
                expect((await failure())[1]).toMatch(/^corrupt_test_case: /);
            }, 90_000);

        describe('los casos que ya hay no se acumulan en memoria', () => {
            /** Todo lo que devuelve el analizador, sin espiarlo: un espía retendría lo que se quiere ver liberado. */
            const watch = (): { parsed: Array<WeakRef<object>>; restore: () => void } => {
                const prototype = ParseBudget.prototype;
                const original = prototype.run;
                const parsed: Array<WeakRef<object>> = [];
                prototype.run = function <T>(this: ParseBudget, work: () => T): T {
                    const file = original.call(this, work) as T;
                    const { value } = (file ?? {}) as ProjectFile;
                    if (typeof value === 'object' && value !== null && 'steps' in value) parsed.push(new WeakRef(value));
                    return file;
                };
                return { parsed, restore: () => { prototype.run = original; } };
            };
            const step = { type: 'navigate', url: '/' };

            it('deja de leer en cuanto suman más de 32 MB', async () => {
                // 128 archivos de 256 KB son 32 MB justos.
                for (let index = 0; index < 140; index += 1) {
                    put(`${MODULE}/tests/TC-${index}.yaml`, JSON.stringify({ id: `TC-${index}`, name: 'x', steps: [step] }).padEnd(256 * 1024));
                }
                const { parsed, restore } = watch();
                const [code, message] = await failure().finally(restore);
                expect([code, message]).toEqual([ExitCode.DATA_ERROR, "test_case_limit_exceeded: los casos de 'checkout' sumarían más de 32 MB. Repártelos en varios módulos."]);
                expect(parsed).toHaveLength(128);
                expect(callLocalQapTool).not.toHaveBeenCalled();
                expect(existsSync(join(tempDir, MODULE, 'tests', 'cases'))).toBe(false);
            });

            it('al escribir no queda ninguno retenido, tampoco los que se comparan', async () => {
                expect(await failure()).toEqual([undefined, undefined]);
                const [generated] = readdirSync(join(tempDir, MODULE, 'tests', 'cases'));
                const path = `${MODULE}/tests/cases/${generated}`;
                put(path, readFileSync(join(tempDir, path), 'utf8').replace('manually_edited: false', 'manually_edited: true'));
                for (let index = 0; index < 5; index += 1) put(`${MODULE}/tests/TC-${index}.yaml`, JSON.stringify({ id: `TC-${index}`, name: 'x', steps: [step] }));
                setFlagsFromString('--expose-gc');
                const collect = runInNewContext('gc') as () => void;
                const { parsed, restore } = watch();
                let retained: number | undefined;
                const write = vi.spyOn(FileSystemStorage.prototype, 'writeFiles').mockImplementation(async () => {
                    await new Promise((resolve) => setImmediate(resolve));
                    collect();
                    retained = parsed.filter((reference) => reference.deref() !== undefined).length;
                });
                expect(await failure().finally(() => { restore(); write.mockRestore(); })).toEqual([undefined, undefined]);
                expect([parsed.length, retained]).toEqual([6, 0]);
            });
        });

        it('un YAML que agota su tiempo de análisis detiene el plan con un código de la lista', async () => {
            const slow = vi.spyOn(ParseBudget.prototype, 'run').mockImplementationOnce(() => new ParseBudget(50, 50).run(() => { for (;;) { /* No termina. */ } }));
            const [code, message] = await failure();
            slow.mockRestore();
            expect([code, message]).toEqual([ExitCode.DATA_ERROR, `project_file_too_large: ${MODULE}/context.yaml tarda más de 5 s en analizarse.`]);
        });

        const TOO_NESTED = 'anida o repite con alias demasiados elementos para analizarlo.';
        const EXHAUSTING: ReadonlyArray<readonly [string, string]> = [
            ['100 alias', `zz: &e SECRETO\nzy: [${Array(100).fill('*e').join(', ')}]\n`],
            ['100 000 niveles', `zz: ${'['.repeat(100_000)}${']'.repeat(100_000)}\n`],
        ];
        it.each([`${MODULE}/rules.yaml`, `${MODULE}/context.yaml`, `${MODULE}/views/default/context.yaml`, '.qa/project/context.yaml', `${MODULE}/tests/TC-1.yaml`]
            .flatMap((path) => EXHAUSTING.map(([name, content]) => [path, name, content] as const)))('%s con %s detiene el plan, no cuenta como vacío', async (path, _caso, content) => {
            put(path, content);
            expect(await failure()).toEqual([ExitCode.DATA_ERROR, `project_file_too_large: ${path} ${TOO_NESTED}`]);
            expect(callLocalQapTool).not.toHaveBeenCalled();
            expect(existsSync(join(tempDir, MODULE, 'tests', 'cases'))).toBe(false);
        });

        it.each(EXHAUSTING)('un caso con el nombre de uno generado y %s es un límite, no un caso roto', async (_caso, content) => {
            expect(await failure()).toEqual([undefined, undefined]);
            const [generated] = readdirSync(join(tempDir, MODULE, 'tests', 'cases'));
            const path = `${MODULE}/tests/cases/${generated}`;
            put(path, content);
            const expected = [ExitCode.DATA_ERROR, `project_file_too_large: ${path} ${TOO_NESTED}`];
            expect(await failure()).toEqual(expected);
            expect(await failure({ preview: true })).toEqual(expected);
            expect(readFileSync(join(tempDir, path), 'utf8')).toBe(content);
        });

        it('99 alias, los que admite qap_plan, dan lo mismo que el texto repetido', async () => {
            const rule = (index: number, text: string): string =>
                `  - {id: r${index}, field: f${index}, status: confirmed, source: user, category: campo, description: ${text}}\n`;
            const rules = (text: string): string => Array.from({ length: 99 }, (_, index) => rule(index, text)).join('');
            put(`${MODULE}/selectors.json`, JSON.stringify({ selectors: { submit: '#s', success: '#o', error: '#e', ...Object.fromEntries(Array.from({ length: 99 }, (_, index) => [`f${index}`, '#f'])) } }));
            const preview = async (content: string): Promise<unknown[]> => {
                put(`${MODULE}/rules.yaml`, content);
                const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
                const result = await failure({ preview: true });
                const lines = log.mock.calls.flat();
                log.mockRestore();
                expect(result).toEqual([undefined, undefined]);
                return lines;
            };
            const aliased = await preview(`e: &e entre 2 y 9\nrules:\n${rules('*e')}`);
            expect(aliased[0]).toBe("[Preview] 496 caso(s) planificados para 'checkout':");
            expect(aliased).toEqual(await preview(`rules:\n${rules('entre 2 y 9')}`));
        });

        it('un caso existente con 60 alias se planifica, como en qap_plan', async () => {
            put(`${MODULE}/tests/TC-1.yaml`, `id: TC-1\nname: x\ntags: []\nurl: &u /a\nsteps:\n${'  - {type: navigate, url: *u }\n'.repeat(60)}`);
            expect(await failure()).toEqual([undefined, undefined]);
        });

        it('la vista previa recorta lo que muestra de un caso protegido y admite un nombre que no es texto', async () => {
            expect(await failure()).toEqual([undefined, undefined]);
            const [generated] = readdirSync(join(tempDir, MODULE, 'tests', 'cases'));
            const path = `${MODULE}/tests/cases/${generated}`;
            const original = YAML.parse(readFileSync(join(tempDir, path), 'utf8')) as Record<string, unknown>;
            const preview = async (fields: Record<string, unknown>): Promise<[unknown, string[]]> => {
                put(path, JSON.stringify({ ...original, manually_edited: true, ...fields }));
                const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
                const result = await failure({ preview: true });
                const lines = log.mock.calls.flat() as string[];
                log.mockRestore();
                return [result, lines];
            };
            const base = generated.replace('.yaml', '');
            for (const [category, shown] of [['happy_path', 'happy_path'], [undefined, 'sin categoría'], [`\u001b[31m${'a'.repeat(200_000)}`, `[31m${'a'.repeat(75)}`], [['a'.repeat(200_000)], 'no válida']]) {
                const [result, lines] = await preview({ case_category: category });
                expect(result).toEqual([undefined, undefined]);
                expect(lines.at(-1)).toBe(`  - ${base}  (${String(shown)})`);
            }
            for (const name of [['x'], 5, undefined]) {
                const [result, lines] = await preview({ name });
                expect(result).toEqual([undefined, undefined]);
                expect(lines.at(-1)).toBe(`  - caso-${base.slice(-6)}  (happy_path)`);
            }
        });

        it('caso roto: lo rechaza qap_plan, y si es uno de los generados, no se sobrescribe', async () => {
            put(`${MODULE}/tests/TC-1.yaml`, 'a: [SECRETO');
            const [code, message] = await failure();
            expect([code, message?.split(':')[0], message?.includes('SECRETO')]).toEqual([ExitCode.DATA_ERROR, 'corrupt_test_case', false]);
            rmSync(join(tempDir, MODULE, 'tests', 'TC-1.yaml'));

            const [generated] = readdirSync(join(tempDir, MODULE, 'tests', 'cases'));
            put(`${MODULE}/tests/cases/${generated}`, 'a: [SECRETO');
            expect(await failure()).toEqual([ExitCode.DATA_ERROR, `corrupt_test_case: ${MODULE}/tests/cases/${generated} no es YAML válido.`]);
            expect(readFileSync(join(tempDir, MODULE, 'tests', 'cases', generated), 'utf8')).toBe('a: [SECRETO');
        });

        it('dependencia circular entre los casos', async () => {
            put(`${MODULE}/tests/TC-1.yaml`, YAML.stringify({ id: 'x', name: 'x', tags: [], depends_on: ['x'], steps: [{ type: 'navigate', url: '/' }] }));
            const [code, message] = await failure();
            expect([code, message?.split(':')[0]]).toEqual([ExitCode.DATA_ERROR, 'cyclic_dependency']);
        });

        it.each([`${MODULE}/tests`, `${MODULE}/tests/cases`, '.qa/cache/locks'])('un archivo en el lugar de %s', async (path) => {
            put(path, 'x');
            const [code, message] = await failure();
            expect(code).toBe(ExitCode.UNAVAILABLE);
            expect(message).toMatch(/^project_files_unusable: E[A-Z]+ en \.qa\//);
        });

        it('plan.json como carpeta', async () => {
            mkdirSync(join(tempDir, MODULE, 'tests', 'plan.json'), { recursive: true });
            const [code, message] = await failure();
            expect([code, message?.split(':')[0]]).toEqual([ExitCode.DATA_ERROR, 'persistence_failed']);
        });

        it('--preview no comprueba los casos', async () => {
            put(`${MODULE}/tests/TC-1.yaml`, 'a: [');
            await expect(handlePlan('checkout', { preview: true })).resolves.toBeUndefined();
        });
    });
});
