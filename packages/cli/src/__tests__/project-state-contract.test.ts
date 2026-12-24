import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ExitCode } from '../errors.js';
import { ERROR_CODES } from '../lib/project-tool.js';

import { authorizeProject, makeProject } from './helpers/authorized-project.js';

/**
 * Contrato de `qap status` y `qap plan`, el de "Cómo terminan `status` y `plan`" de docs/mcp-unification.md: sea cual sea el
 * estado del proyecto, terminan con código 0 o con un bloqueo de la lista cerrada. Cada fila es un estado y no dice cómo
 * termina: para añadir un escenario basta otra fila. Lo que imprime cada caso concreto lo fijan los demás archivos.
 */
const ENTRYPOINT = fileURLToPath(new URL('../../dist/entrypoint.js', import.meta.url));
const DOCUMENT = fileURLToPath(new URL('../../docs/mcp-unification.md', import.meta.url));
/** Los emite el ejecutable antes de cargar el comando, con código 1. */
const STARTUP_CODES = ['project_storage_busy', 'project_reset_incomplete', 'project_not_initialized', 'reset_state_invalid', 'unsafe_storage_path'];
/** Están en la lista para que nada quede sin código, pero ningún estado conocido debe producirlos. */
const UNFORESEEN = ['mcp_tool_failed', 'unexpected_error'];

type Undo = () => void;
type Prepare = (root: string) => Undo | void;
interface Run { code: number | null; stdout: string; stderr: string }

const DIRECTORY = null;
const put = (root: string, path: string, content: string | Buffer | null): void => {
  const target = join(root, path);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(content === DIRECTORY ? target : dirname(target), { recursive: true });
  if (content !== DIRECTORY) writeFileSync(target, content);
};
const junction = (root: string, path: string, broken: boolean): void => {
  mkdirSync(join(root, 'fuera'), { recursive: true });
  rmSync(join(root, path), { recursive: true, force: true });
  mkdirSync(dirname(join(root, path)), { recursive: true });
  symlinkSync(join(root, 'fuera'), join(root, path), 'junction');
  if (broken) rmSync(join(root, 'fuera'), { recursive: true });
};

const PROJECT = '.qa/project';
const MODULE = '.qa/modules/checkout';
const VIEW = `${MODULE}/views/default`;
const MARKER = '.qa/runtime/runs/r1/.qap-publication-pending';
const pending = JSON.stringify({ operationId: 'qap-provisional-a', runId: 'r1', pid: 1, aborted: true, executionId: 'e1' });
const YAML_FILES = [`${PROJECT}/context.yaml`, `${PROJECT}/environments.yaml`, `${MODULE}/context.yaml`, `${MODULE}/rules.yaml`, `${VIEW}/context.yaml`, `${MODULE}/tests/TC-1.yaml`];
const JSON_FILES = [`${PROJECT}/lifecycle.json`, `${PROJECT}/auth/profiles.json`, `${PROJECT}/module-candidates.json`, '.qa/modules/index.json', '.qa/index.json',
  `${VIEW}/selectors.json`, `${MODULE}/selectors.json`, `${MODULE}/tests/plan.json`];
const FILES = [...YAML_FILES, ...JSON_FILES];
const FOLDERS = ['.qa', PROJECT, `${PROJECT}/auth`, '.qa/modules', MODULE, `${MODULE}/tests`, `${MODULE}/tests/cases`, `${MODULE}/views`, '.qa/executions',
  '.qa/cache', '.qa/cache/locks', '.qa/plans', '.qa/logs', '.qa/runtime', '.qa/runtime/runs'];
const testCase = (id: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ id, name: `caso ${id}`, tags: [], steps: [{ type: 'navigate', url: '/' }], ...extra });
const every = (paths: readonly string[], content: string | Buffer | null): Prepare => (root) => { for (const path of paths) put(root, path, content); };
/** Reglas confirmadas que hacen trabajar a los generadores de `plan`, con un selector por campo. */
const rules = (count: number, description: string, extra: Record<string, unknown> = {}): Prepare => (root) => {
  const list = Array.from({ length: count }, (_, index) => ({ id: `r${index}`, field: `f${index}`, status: 'confirmed', description, ...extra }));
  put(root, `${MODULE}/rules.yaml`, `rules:\n${list.map((rule) => `  - ${JSON.stringify(rule)}\n`).join('')}`);
  put(root, `${VIEW}/selectors.json`, JSON.stringify({ selectors: { submit: '#s', success: '#o', error: '#e', ...Object.fromEntries(list.map(({ field }) => [field, '#f'])) } }));
};
const database = (...statements: string[]): Prepare => (root) => {
  mkdirSync(join(root, '.qa/runtime'), { recursive: true });
  const store = new DatabaseSync(join(root, '.qa/runtime/qap.sqlite'));
  for (const statement of statements) store.exec(statement);
  return () => store.close();
};
/** Marcador de una publicación interrumpida junto a un `qap.sqlite` en el estado que deje `prepare`. */
const interrupted = (prepare: Prepare, marker = pending): Prepare => (root) => { put(root, MARKER, marker); return prepare(root); };
const closed = (prepare: Prepare): Prepare => (root) => { prepare(root)?.(); };

/** `registered`: el proyecto ya se había consultado antes de llegar a ese estado. */
const STATES: ReadonlyArray<readonly [state: string, prepare: Prepare, registered?: 'registered']> = [
  ['en orden', () => undefined],
  // Archivos truncados, vacíos, de otro tipo o con otra codificación: todos a la vez, y cada uno por separado como carpeta.
  ...(['', '{', 'a: [b', 'null', '5', '[null]', '{"a":{"b":[1]}}', '\u0000\u0001'] as const).map((content) =>
    [`todos los archivos con ${JSON.stringify(content)}`, every(FILES, content)] as const),
  ['todos los archivos en UTF-16', every(FILES, Buffer.from('\ufeff{"a": 1}', 'utf16le'))],
  ...FILES.map((path) => [`carpeta en ${path}`, every([path], DIRECTORY)] as const),
  // Un archivo donde va una carpeta.
  ...FOLDERS.map((path) => [`archivo en ${path}`, every([path], 'x')] as const),
  // Uniones, también rotas.
  ...[`${PROJECT}/context.yaml`, `${PROJECT}/lifecycle.json`, '.qa/.gitignore', '.qa/modules', '.qa/runtime', '.qa/reports', `${MODULE}/tests`].flatMap((path) =>
    [false, true].map((broken) => [`unión${broken ? ' rota' : ''} en ${path}`, (root: string) => junction(root, path, broken)] as const)),
  // Volumen.
  ['todos los YAML de 12 MB', every(YAML_FILES, '- a\n'.repeat(3_000_000))],
  ['todos los JSON de 12 MB', every(JSON_FILES, `[${'0,'.repeat(6_000_000)}0]`)],
  ['YAML con 20 000 claves', every(YAML_FILES, Array.from({ length: 20_000 }, (_, index) => `k${index}: 1\n`).join(''))],
  ['YAML con alias cíclicos', every(YAML_FILES, '&a\nzz: *a\n')],
  ['todos los YAML con un error por carácter', every(YAML_FILES, `a: ${'}'.repeat(262_141)}`)],
  ['todos los YAML con escapes no válidos', every(YAML_FILES, `z: "${'\\x'.repeat(131_069)}"`)],
  ...[[1, 'mínimo de 530000000 caracteres'], [1, 'máximo de 10485760 caracteres'], [1, 'máximo de 262100 caracteres'], [1, 'máximo de 261000 caracteres'],
    [1, 'entre 300000 y 400000 caracteres'], [414, 'entre 2 y 31500 caracteres'], [30, 'entre 200000 y 210000 caracteres'], [100, 'entre 200000 y 210000 caracteres'], [1_900, 'entre 2 y 9']].map(([count, text]) =>
    [`${String(count)} reglas de «${String(text)}»`, rules(Number(count), String(text))] as const),
  ['muchos roles y reglas de actor', (root) => {
    put(root, `${PROJECT}/context.yaml`, `_version: '1'\nproject_name: T\nroles:\n${Array.from({ length: 14_000 }, (_, index) => `  - {name: r${index}}\n`).join('')}`);
    put(root, `${MODULE}/context.yaml`, 'routes: [/a]\nobservable_denial: true\n');
    return rules(2_000, 'solo x', { category: 'actor' })(root);
  }],
  ['textos caros de limpiar en todos los archivos', (root) => {
    const text = '<'.repeat(200_000);
    put(root, 'package.json', JSON.stringify({ name: text, description: text }));
    put(root, `${PROJECT}/context.yaml`, `_version: '1'\nproject_name: T\nobjective: "${text}"\n`);
    put(root, `${VIEW}/context.yaml`, 'routes: [/a]\n');
    put(root, `${VIEW}/selectors.json`, JSON.stringify({ selectors: { forms: [{ id: 'f', inputs: [{ key: 'k', label: text }] }], buttons: [{ key: 'b', text }] } }));
    put(root, `${MODULE}/rules.yaml`, `rules:\n  - {id: a, source: dom, status: inferred, category: campo, description: "${text}"}\n`);
  }],
  ['casos con objetos hostiles', (root) => {
    put(root, `${MODULE}/tests/TC-1.yaml`, testCase('X', { tags: [{ toString: 5 }], depends_on: [{ toString: 5 }, { a: 1 }] }));
  }],
  ['JSON muy anidados', every(JSON_FILES, `{"zz":${'['.repeat(20_000)}${']'.repeat(20_000)}}`)],
  // Casos y archivos del módulo editados a mano.
  ['caso roto', every([`${MODULE}/tests/TC-1.yaml`], 'a: [')],
  ['identificadores repetidos', every([`${MODULE}/tests/TC-A.yaml`, `${MODULE}/tests/TC-B.yaml`], testCase('X'))],
  ['dependencia ausente', every([`${MODULE}/tests/TC-A.yaml`], testCase('X', { depends_on: ['Y'] }))],
  ['dependencia circular', every([`${MODULE}/tests/TC-A.yaml`], testCase('X', { depends_on: ['X'] }))],
  ['id numérico', every([`${MODULE}/tests/TC-A.yaml`], testCase('X', { id: 5 }))],
  ['depends_on numérico', every([`${MODULE}/tests/TC-A.yaml`], testCase('X', { depends_on: 5 }))],
  ['reglas y perfiles con campos de otro tipo', (root) => {
    put(root, `${MODULE}/rules.yaml`, '{rules: [null, {id: 5, field: 5, category: actor, status: confirmed, source: user, description: 5}]}');
    put(root, `${PROJECT}/auth/profiles.json`, '{"profiles":[null,{"id":5}]}');
    put(root, `${PROJECT}/context.yaml`, "_version: '1'\nproject_name: T\nroles: [null, {name: 5}, {name: admin}]\n");
    put(root, `${MODULE}/selectors.json`, '{"selectors":{"forms":[null,{"inputs":[null,{"key":5,"maxlength":"x"}]}]}}');
  }],
  ['sin módulo', (root) => { rmSync(join(root, MODULE), { recursive: true }); }],
  ['sin inicializar', (root) => { rmSync(join(root, '.qa'), { recursive: true }); }],
  // Publicaciones interrumpidas: solo se recuperan con el proyecto registrado.
  ...([
    ['marcador null', interrupted(() => undefined, 'null')],
    ['sin qap.sqlite', interrupted(() => undefined)],
    ['qap.sqlite que no es una base de datos', interrupted(every(['.qa/runtime/qap.sqlite'], 'basura '.repeat(500)))],
    ['qap.sqlite truncado', interrupted((root) => {
      closed(database('CREATE TABLE runs(run_id)', "INSERT INTO runs VALUES ('r1')"))(root);
      const path = join(root, '.qa/runtime/qap.sqlite');
      writeFileSync(path, readFileSync(path).subarray(0, 5_000));
    })],
    ['qap.sqlite como carpeta', interrupted(every(['.qa/runtime/qap.sqlite'], DIRECTORY))],
    ['otra tabla runs', interrupted(closed(database('CREATE TABLE runs(x)')))],
    ['qap.sqlite bloqueado por otro proceso', interrupted(database('CREATE TABLE runs(run_id)', 'BEGIN EXCLUSIVE'))],
    ['.qap-committed como carpeta', interrupted((root) => {
      closed(database('CREATE TABLE runs(run_id)', "INSERT INTO runs VALUES ('r1')"))(root);
      put(root, '.qa/runtime/runs/r1/.qap-committed', DIRECTORY);
    })],
    ['runs como archivo', every(['.qa/runtime/runs'], 'x')],
    ['runtime como unión', (root: string) => junction(root, '.qa/runtime', false)],
  ] as ReadonlyArray<readonly [string, Prepare]>).map(([state, prepare]) => [`registrado: ${state}`, prepare, 'registered'] as const),
];

describe('contrato de terminación de qap status y qap plan', () => {
  const cleanups: Undo[] = [];
  afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

  /** Un proyecto autorizado con su propio host: los dos comandos se ejecutan a la vez sin compartir nada. */
  const open = (): { root: string; run: (...args: string[]) => Promise<Run> } => {
    const root = makeProject('qap-contrato-');
    const host = realpathSync(mkdtempSync(join(process.env.QAP_TEST_WORKER_HOME ?? '', 'host-')));
    cleanups.push(() => { for (const path of [root, host]) rmSync(path, { recursive: true, force: true, maxRetries: 3 }); });
    put(root, `${PROJECT}/context.yaml`, "_version: '1'\nproject_name: Tienda\n");
    put(root, `${PROJECT}/environments.yaml`, "_version: '1'\ndefault: local\nenvironments:\n  local:\n    url: http://127.0.0.1:9\n");
    put(root, `${MODULE}/context.yaml`, 'objective: pagar\nroutes:\n  - /checkout\n');
    vi.stubEnv('QAP_MCP_HOST_DATA_DIR', host);
    try { authorizeProject(root); } finally { vi.unstubAllEnvs(); }
    return { root, run: (...args) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [ENTRYPOINT, ...args], { cwd: root, windowsHide: true,
        env: { ...process.env, VITEST: undefined, NODE_ENV: undefined, QAP_MCP_HOST_DATA_DIR: host, QAP_DISABLE_INTERACTIVE_AUTH: '1' } });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += String(chunk); });
      child.stderr.on('data', (chunk) => { stderr += String(chunk); });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    }) };
  };

  /** Lo que incumple el contrato; vacío si termina como debe. */
  const violations = ({ code, stdout, stderr }: Run): string[] => {
    const errors = [...stderr.matchAll(/^qap: error: ([^:\s]*)/gm)].map(([, name]) => name);
    const [name] = errors;
    const expected = STARTUP_CODES.includes(name) && code === ExitCode.GENERAL_ERROR ? code
      : Object.hasOwn(ERROR_CODES, name ?? '') ? ERROR_CODES[name][0] : 'código documentado';
    return [
      ...(code === 0 ? errors.map((error) => `código 0 con error ${error}`) : []),
      ...(code !== 0 && (errors.length !== 1 || code !== expected) ? [`código ${code}, esperado ${expected}, con [${errors.join()}]`] : []),
      ...(UNFORESEEN.includes(name) ? [`fallo no previsto: ${name}`] : []),
      ...(/execution_failed|internal_tool_error|heap out of memory/.test(stdout + stderr) ? ['fallo sin tipar'] : []),
      ...(/^\s+at .+[:(]/m.test(stdout + stderr) ? ['traza'] : []),
    ];
  };

  it.each(STATES.map(([state, prepare, registered]) => ({ state, prepare, registered })))('$state', async ({ prepare, registered }) => {
    const outcomes = await Promise.all([['status'], ['plan', 'checkout']].map(async (args) => {
      const { root, run } = open();
      if (registered) expect(await run('status')).toMatchObject({ code: 0 });
      const undo = prepare(root);
      if (undo) cleanups.push(undo);
      const outcome = await run(...args);
      return { command: args[0], violations: violations(outcome), stderr: outcome.stderr };
    }));
    expect(outcomes.filter((outcome) => outcome.violations.length)).toEqual([]);
  }, 60_000);

  it('dos consultas simultáneas de un proyecto sin registrar', async () => {
    const { run } = open();
    const outcomes = await Promise.all([run('status'), run('status')]);
    expect(outcomes.map(violations)).toEqual([[], []]);
  }, 60_000);

  it('el documento enumera exactamente los códigos del CLI y los del arranque', () => {
    const section = readFileSync(DOCUMENT, 'utf8').split('\n## Cómo terminan `status` y `plan`')[1].split('\n## ')[0];
    const rows = [...section.matchAll(/^\| `([a-z_]+)` \| ([\d y]+) \|/gm)].map(([, name, codes]) => `${name} ${codes}`);
    const startup = (name: string) => STARTUP_CODES.includes(name);
    expect(rows.sort()).toEqual([
      ...Object.entries(ERROR_CODES).map(([name, [code]]) => `${name} ${startup(name) ? `1 y ${code}` : code}`),
      ...STARTUP_CODES.filter((name) => !Object.hasOwn(ERROR_CODES, name)).map((name) => `${name} 1`),
    ].sort());
  });

  it('el ejecutable probado existe', () => expect(existsSync(ENTRYPOINT)).toBe(true));
});
