import { rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { callLocalQapTool } from '@qap/mcp';
import { FileSystemStorage, generateBvaCases } from '@qap/knowledge';
import { SchemaValidator, type RuleEntry } from '@qap/shared';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import YAML from 'yaml';

import { handlePlan } from '../commands/plan.js';
import { ExitCode, type CliError } from '../errors.js';
import { OutOfTimeError, ParseBudget } from '../lib/project-tool.js';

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

    describe('nunca escribe un caso que después rechaza', () => {
        const CASES = '.qa/modules/checkout/tests/cases';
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
            const METADATA = { generated_at: '', source: 'x' };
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

        it('un YAML que agota su tiempo de análisis detiene el plan con un código de la lista', async () => {
            const slow = vi.spyOn(ParseBudget.prototype, 'run').mockImplementationOnce(() => new ParseBudget(50, 50).run(() => { for (;;) { /* No termina. */ } }));
            const [code, message] = await failure();
            slow.mockRestore();
            expect([code, message]).toEqual([ExitCode.DATA_ERROR, `project_file_too_large: ${MODULE}/context.yaml tarda más de 5 s en analizarse.`]);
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
