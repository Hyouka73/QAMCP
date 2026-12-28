import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { ProcessingBudget, ProcessingLimitError } from '@qap/engine';
import { FileSystemStorage } from '@qap/knowledge';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';

import { ApplicationServiceError } from '../application/application-service.js';
import { McpToolError } from '../dispatcher.js';
import { OutOfTimeError, ParseBudget, StatusHandler, watchdog } from '../handlers/status.handler.js';
import { acquireProjectOperation, ProjectOperationError } from '../project-reset.js';

import { createAuthorizedMcpServer, testHost } from './fixtures/authorized-host.js';
import { answersDeletion } from './helpers/deletion-answer.js';

/**
 * Trabajo de cada consulta que no depende del contenido de los archivos de `.qa/`: lanzar git, inspeccionar el resto del
 * proyecto y comprobar enlaces. Con `repeated`, las miles de consultas de la especificación reutilizan el primer resultado
 * o lo omiten; el resto de las pruebas de este archivo y las del CLI lo ejecutan completo.
 */
const shortcuts = vi.hoisted(() => ({ git: false, repeated: false, cache: new Map<string, unknown>(), crowded: 0 }));
vi.mock('../version-diagnostic.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../version-diagnostic.js')>();
  return { ...actual, getVersionDiagnostic: (...args: Parameters<typeof actual.getVersionDiagnostic>) =>
    shortcuts.git ? Promise.resolve({ status: 'omitido' }) : actual.getVersionDiagnostic(...args) };
});
const once = <T>(key: string, compute: () => T): T => {
  if (!shortcuts.repeated) return compute();
  if (!shortcuts.cache.has(key)) shortcuts.cache.set(key, compute());
  return structuredClone(shortcuts.cache.get(key)) as T;
};
vi.mock('@qap/knowledge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@qap/knowledge')>();
  return { ...actual,
    generarScan: (root: string) => once(`scan ${root}`, () => actual.generarScan(root)),
    detectarDocumentosProyecto: (root: string) => once(`docs ${root}`, () => actual.detectarDocumentosProyecto(root)),
    detectarServiciosConEvidencia: (root: string) => once(`servicios ${root}`, () => actual.detectarServiciosConEvidencia(root)) };
});
vi.mock('../handlers/state-services.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../handlers/state-services.js')>();
  return { ...actual, projectRoot: (...args: Parameters<typeof actual.projectRoot>) =>
    once(`raíz ${JSON.stringify((args[0] as { targetPath?: string }).targetPath)}`, () => actual.projectRoot(...args)) };
});
// Crear miles de archivos tarda más que toda la suite: se simula el listado de una carpeta.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const readdirSync = (path: string, options?: { withFileTypes: true }) => shortcuts.crowded && options && path.endsWith('evidencias')
    ? Array.from({ length: shortcuts.crowded }, (_, index) => ({ name: `${index}.png`, isDirectory: () => false, isSymbolicLink: () => false }))
    : options ? actual.readdirSync(path, options) : actual.readdirSync(path);
  return { ...actual, default: actual, readdirSync };
});

const CONTEXT = '.qa/project/context.yaml';
const ENVIRONMENTS = '.qa/project/environments.yaml';
const LIFECYCLE = '.qa/project/lifecycle.json';
const PROFILES = '.qa/project/auth/profiles.json';
const VALID_CONTEXT = "_version: '1'\nproject_name: Tienda\n";
const lifecycle = (phase: string, extra: Record<string, unknown> = {}): string => JSON.stringify({
  _version: '1', phase, session: { id: '', started_at: '', plan: [] }, modules: {}, history: [], ...extra,
});

/**
 * Ninguna prueba de este archivo trata de la memoria real del proceso: las que prueban ese tope lo inyectan (`exceeded`).
 * `ProcessingBudget` compara con su tope el heap usado de V8, que incluye la basura que el motor aún no ha recolectado: depende
 * de la máquina y de cuándo recolecta. Tras los YAML costosos quedan cientos de MB sin recolectar; en el CI pasaron de 1024 MB
 * y `qap_status` añadió avisos de memoria a listas que aquí se afirman exactas. Forzar la recolección solo lo haría menos
 * probable, porque se seguiría midiendo el proceso. Por eso aquí no se mide; se repone antes de cada prueba porque varios
 * `afterEach` restauran todas las sustituciones.
 */
beforeEach(() => {
  vi.spyOn(ProcessingBudget.prototype as unknown as { measureMemory(stage: string): void }, 'measureMemory').mockImplementation(() => {});
});

it('la memoria real del proceso no decide el resultado de las pruebas de este archivo', () => {
  // Si el presupuesto dejara de medir por donde se sustituye, este archivo volvería a depender del heap sin que nada lo dijera.
  const full = new ProcessingBudget({}, () => 0, () => ({ used: Infinity, limit: 0 }));
  expect(() => { full.checkTime('prueba'); full.checkMemory('prueba'); }).not.toThrow();
});

describe('qap_status con archivos de proyecto corruptos', () => {
  let root: string;
  let client: Client;
  let close: () => Promise<void>;

  const put = (path: string, content: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  const seedModule = (): void => put('.qa/modules/checkout/context.yaml', 'objective: pagar\nroutes:\n  - /checkout\n');
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await client.request(
      { method: 'tools/call', params: { name, arguments: { targetPath: root, ...args } } }, CallToolResultSchema);
    const item = response.content[0];
    if (item.type !== 'text') throw new Error('Expected text');
    return { isError: Boolean(response.isError), data: JSON.parse(item.text) as Record<string, unknown> };
  };

  beforeEach(async () => {
    shortcuts.git = true;
    root = realpathSync(mkdtempSync(join(tmpdir(), 'qap-corrupt-')));
    put(CONTEXT, VALID_CONTEXT);
    put(ENVIRONMENTS, "_version: '1'\ndefault: local\nenvironments: {}\n");
    const server = createAuthorizedMcpServer({ projectRoots: [root], managed: true, provisionalInventory: true });
    client = new Client({ name: 'corrupt-files-test', version: '1' });
    answersDeletion(client);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    close = async () => { await client.close(); await server.close(); };
  });
  afterEach(async () => {
    shortcuts.git = false;
    await close();
    rmSync(root, { recursive: true, force: true });
  });

  const contexts = [
    { caso: 'YAML roto', contenido: 'project_name: [sin cerrar', motivo: 'no es YAML válido', nombre: undefined },
    { caso: 'archivo vacío', contenido: '', motivo: 'está vacío', nombre: undefined },
    { caso: 'clave extra', contenido: `${VALID_CONTEXT}extra: secreto-7c75\n`,
      motivo: "no cumple el esquema: Propiedad no permitida 'extra' en '(root)'", nombre: 'Tienda' },
    { caso: 'sin _version', contenido: 'project_name: Tienda\n',
      motivo: "no cumple el esquema: Falta el campo requerido '_version'", nombre: 'Tienda' },
    { caso: 'tech_stack como texto', contenido: `${VALID_CONTEXT}tech_stack: node\n`,
      motivo: "no cumple el esquema: El campo 'tech_stack' debe ser de tipo 'array'", nombre: 'Tienda' },
    { caso: 'project_name numérico', contenido: "_version: '1'\nproject_name: 7\n",
      motivo: "no cumple el esquema: El campo 'project_name' debe ser de tipo 'string'", nombre: undefined },
  ];
  const matrix = [{ fase: 'ONBOARDING', modulos: 0 }, { fase: 'WORKING', modulos: 1 }]
    .flatMap(state => contexts.map(context => ({ ...state, ...context })));

  it.each(matrix)('context.yaml, $fase con $modulos módulo(s): $caso', async ({ fase, modulos, contenido, motivo, nombre }) => {
    if (modulos) seedModule();
    put(CONTEXT, contenido);

    const { isError, data } = await call('qap_status');

    expect(isError).toBe(false);
    expect(data).toMatchObject({
      status: 'success', initialized: true, fase, context_state: 'incompatible', stats: { modules: modulos },
      advertencias: ['legacy_context_unreadable_or_incompatible'],
      project_name_source: nombre ? 'context' : 'directory',
      projectName: nombre ?? root.split(/[\\/]/).at(-1),
    });
    expect(data.advertencias_archivos).toEqual([
      { codigo: 'legacy_context_unreadable_or_incompatible', archivo: CONTEXT, motivo },
    ]);
    expect(data.siguiente_accion).toBeTruthy();
    expect(JSON.stringify(data)).not.toContain('secreto-7c75');
    expect(readFileSync(join(root, CONTEXT), 'utf8')).toBe(contenido);
  });

  it('un proyecto válido no emite advertencias', async () => {
    shortcuts.git = false;
    put(LIFECYCLE, lifecycle('ONBOARDING'));
    put(PROFILES, JSON.stringify({ _version: '1', profiles: [] }));

    expect((await call('qap_status')).data).toMatchObject({
      status: 'success', context_state: 'available', projectName: 'Tienda', project_name_source: 'context',
      advertencias: [], advertencias_archivos: [],
    });
  });

  const lifecycleCode = 'legacy_lifecycle_unreadable_or_incompatible';
  it.each([
    ['environments.yaml roto', ENVIRONMENTS, 'a: [b', 'legacy_environment_unreadable', 'no es YAML válido'],
    ['lifecycle.json roto', LIFECYCLE, '{', lifecycleCode, 'no es JSON válido'],
    ['lifecycle.json vacío', LIFECYCLE, '', lifecycleCode, 'está vacío'],
    ['lifecycle.json null', LIFECYCLE, 'null', lifecycleCode, 'no contiene un objeto'],
    ['fase desconocida', LIFECYCLE, lifecycle('OTRA'), lifecycleCode, "'phase' no es una fase conocida"],
    ['plan con null', LIFECYCLE, lifecycle('SCOPING', { session: { id: 's', plan: [null] } }), lifecycleCode,
      "'session.plan' no es una lista de módulos"],
    ['módulo null', LIFECYCLE, lifecycle('WORKING', { modules: { a: null } }), lifecycleCode, "'modules' no es un mapa de estados"],
    ['módulo con ruta', LIFECYCLE, lifecycle('WORKING', { modules: { '../a': { state: 'observed' } } }), lifecycleCode,
      "'modules' contiene un nombre no válido"],
    ['módulo del plan con ruta', LIFECYCLE, lifecycle('WORKING', { session: { id: 's', plan: [{ module: '../a' }] } }), lifecycleCode,
      "'session.plan' contiene un nombre de módulo no válido"],
    ['sesión con ruta', LIFECYCLE, lifecycle('WRAP_UP', { session: { id: '../a', plan: [] } }), lifecycleCode, "'session.id' no es válido"],
    ['revisiones numéricas', LIFECYCLE, lifecycle('ONBOARDING', { plan_revisions: 5 }), lifecycleCode, "'plan_revisions' no es una lista"],
    ['profiles.json roto', PROFILES, '{', 'legacy_profiles_unreadable', 'no es JSON válido'],
    ['perfil null', PROFILES, '{"profiles":[null]}', 'legacy_profiles_unreadable', "'profiles' no es una lista de perfiles con 'id'"],
    ['índice con ruta', '.qa/modules/index.json', '[{"name":"../a"}]', 'legacy_module_index_unreadable',
      "no es una lista de módulos con 'name' válido"],
    ['candidatos rotos', '.qa/project/module-candidates.json', '{', 'legacy_module_candidates_unreadable', 'no es JSON válido'],
  ])('%s degrada con aviso', async (_caso, archivo, contenido, codigo, motivo) => {
    put(archivo, contenido);

    const { isError, data } = await call('qap_status');

    expect(isError).toBe(false);
    expect(data).toMatchObject({ status: 'success', fase: 'ONBOARDING', projectName: 'Tienda', advertencias: [codigo] });
    expect(data.advertencias_archivos).toEqual([{ codigo, archivo, motivo }]);
  });

  /** Contenido que crea una carpeta en lugar del archivo. */
  const FOLDER = Symbol('carpeta');
  type Case = readonly [caso: string, contenido: string | typeof FOLDER, motivo: string];
  const plan = (phase: string, module: unknown): string => lifecycle(phase, { session: { id: 's', plan: [{ module }] } });
  const unreadable = (format: 'YAML' | 'JSON', suffix = ''): Case[] => [
    ['carpeta', FOLDER, `no es un archivo${suffix}`],
    ['sintaxis rota', format === 'YAML' ? 'a: [b' : '{', `no es ${format} válido${suffix}`],
    ['vacío', '', `está vacío${suffix}`],
  ];
  const notObject = (format: 'YAML' | 'JSON', motivo: string): Case[] => [
    ['raíz lista', format === 'YAML' ? '- 1\n' : '[]', motivo], ['raíz null', 'null', motivo], ['raíz escalar', '5', motivo],
  ];
  const type = (field: string, expected: string): string => `no cumple el esquema: El campo '${field}' debe ser de tipo '${expected}'`;
  const NOT_PROFILES = "'profiles' no es una lista de perfiles con 'id'";
  const NOT_INDEX = "no es una lista de módulos con 'name' válido";
  const NOT_CANDIDATES = "'candidates' no es una lista de candidatos con 'nombre'";
  const CANDIDATE_FIELD = "'candidates' contiene un 'id', 'ruta' o 'flujos' de tipo no válido";
  const NOT_RULES = "'rules' no es una lista de reglas con campos de texto";
  const NOT_WAIVERS = "'category_waivers' no es una lista de exenciones con campos de texto";
  const NO_FORMS = '; la vista se trata como si no tuviera formularios ni botones';
  const NOT_FORMS = `'selectors.forms' no es una lista de formularios con campos válidos${NO_FORMS}`;
  const NOT_BUTTONS = `'selectors.buttons' no es una lista de botones válidos${NO_FORMS}`;
  const NO_SESSION = '; se supone que la vista no usa una sesión guardada';
  const index: Case[] = [
    ...unreadable('JSON'), ['raíz objeto', '{}', NOT_INDEX], ['raíz null', 'null', NOT_INDEX], ['raíz escalar', '5', NOT_INDEX],
    ['elemento null', '[null]', NOT_INDEX], ['nombre numérico', '[{"name":7}]', NOT_INDEX], ['nombre con ruta', '[{"name":"../a"}]', NOT_INDEX],
  ];
  // Una entrada por fila de la tabla "Archivos corruptos" de packages/cli/docs/mcp-unification.md.
  const files: ReadonlyArray<{ archivo: string; codigo: string; modulo?: true; casos: Case[] }> = [
    { archivo: CONTEXT, codigo: 'legacy_context_unreadable_or_incompatible', casos: [
      ...unreadable('YAML'), ...notObject('YAML', type('(root)', 'object')),
      ['elemento null', `${VALID_CONTEXT}roles: [null]\n`, type('roles/0', 'object')],
      ['nombre numérico', "_version: '1'\nproject_name: 7\n", type('project_name', 'string')],
    ] },
    { archivo: ENVIRONMENTS, codigo: 'legacy_environment_unreadable', casos: [
      ...unreadable('YAML'), ...notObject('YAML', type('(root)', 'object')),
      ['entorno null', "_version: '1'\ndefault: a\nenvironments: {a: null}\n", type('environments/a', 'object')],
      ['url numérica', "_version: '1'\ndefault: a\nenvironments: {a: {url: 5}}\n", type('environments/a/url', 'string')],
      ...['{a: 1}', '[a]', '5', 'null'].map((value): Case =>
        [`default ${value}`, `_version: '1'\ndefault: ${value}\nenvironments: {}\n`, "'default' no es un texto"]),
    ] },
    { archivo: LIFECYCLE, codigo: lifecycleCode, casos: [
      ...unreadable('JSON'), ...notObject('JSON', 'no contiene un objeto'),
      ['sesión numérica', lifecycle('ONBOARDING', { session: 5 }), "'session' no es un objeto"],
      ['módulo del plan null', lifecycle('ONBOARDING', { session: { id: 's', plan: [null] } }), "'session.plan' no es una lista de módulos"],
      ['módulo del plan numérico', plan('ONBOARDING', 7), "'session.plan' no es una lista de módulos"],
      ['estado numérico', lifecycle('ONBOARDING', { modules: { a: { state: 5 } } }), "'modules' no es un mapa de estados"],
      ['módulo con ruta', lifecycle('ONBOARDING', { modules: { '../a': { state: 'observed' } } }), "'modules' contiene un nombre no válido"],
      ['módulo del plan con ruta', plan('ONBOARDING', '../a'), "'session.plan' contiene un nombre de módulo no válido"],
      ['sesión con ruta', lifecycle('ONBOARDING', { session: { id: '../a', plan: [] } }), "'session.id' no es válido"],
    ] },
    { archivo: PROFILES, codigo: 'legacy_profiles_unreadable', casos: [
      ...unreadable('JSON'), ...notObject('JSON', NOT_PROFILES), ['sin lista', '{}', NOT_PROFILES],
      ['perfil null', '{"profiles":[null]}', NOT_PROFILES], ['id numérico', '{"profiles":[{"id":7}]}', NOT_PROFILES],
      ['id con ruta', '{"profiles":[{"id":"../a"}]}', "'profiles' contiene un 'id' no válido"],
    ] },
    { archivo: '.qa/modules/index.json', codigo: 'legacy_module_index_unreadable', casos: index },
    { archivo: '.qa/index.json', codigo: 'legacy_module_index_unreadable', casos: index },
    { archivo: '.qa/project/module-candidates.json', codigo: 'legacy_module_candidates_unreadable', casos: [
      ...unreadable('JSON'), ...notObject('JSON', NOT_CANDIDATES), ['sin lista', '{}', NOT_CANDIDATES],
      ['candidato null', '{"candidates":[null]}', NOT_CANDIDATES], ['nombre numérico', '{"candidates":[{"nombre":7}]}', NOT_CANDIDATES],
      ['ruta como objeto', '{"candidates":[{"nombre":"a","ruta":{}}]}', CANDIDATE_FIELD],
      ['flujo null', '{"candidates":[{"nombre":"a","flujos":[null]}]}', CANDIDATE_FIELD],
      ['nombre con ruta', '{"candidates":[{"nombre":"../a"}]}', "'candidates' contiene un 'nombre' con ruta"],
    ] },
    { archivo: '.qa/modules/checkout/rules.yaml', codigo: 'legacy_module_rules_unreadable', modulo: true, casos: [
      ...unreadable('YAML'), ...notObject('YAML', 'no contiene un objeto'),
      ['reglas numéricas', 'rules: 5\n', NOT_RULES], ['regla null', 'rules: [null]\n', NOT_RULES],
      ['id numérico', 'rules: [{id: 5}]\n', NOT_RULES], ['exenciones numéricas', 'category_waivers: 4\n', NOT_WAIVERS],
      ['exención null', 'category_waivers: [null]\n', NOT_WAIVERS],
    ] },
    { archivo: '.qa/modules/checkout/views/default/selectors.json', codigo: 'legacy_module_selectors_unreadable', modulo: true, casos: [
      ...unreadable('JSON', NO_FORMS), ...notObject('JSON', `no contiene un objeto${NO_FORMS}`),
      ['sin selectors', '{"forms": 5}', `'selectors' no es un objeto${NO_FORMS}`],
      ['selectors null', '{"selectors":null}', `'selectors' no es un objeto${NO_FORMS}`],
      ['forms numérico', '{"selectors":{"forms":5}}', NOT_FORMS], ['formulario null', '{"selectors":{"forms":[null]}}', NOT_FORMS],
      ['campo null', '{"selectors":{"forms":[{"inputs":[null]}]}}', NOT_FORMS],
      ['nombre de campo numérico', '{"selectors":{"forms":[{"inputs":[{"name":5}]}]}}', NOT_FORMS],
      ['buttons numérico', '{"selectors":{"buttons":5}}', NOT_BUTTONS], ['botón null', '{"selectors":{"buttons":[null]}}', NOT_BUTTONS],
      ['texto de botón numérico', '{"selectors":{"buttons":[{"text":5}]}}', NOT_BUTTONS],
    ] },
    { archivo: '.qa/modules/checkout/views/default/context.yaml', codigo: 'legacy_module_view_context_unreadable', modulo: true, casos: [
      ...unreadable('YAML', NO_SESSION), ...notObject('YAML', `no contiene un objeto${NO_SESSION}`),
      ['sesión como texto', 'storage_state_used: si\n', `'storage_state_used' no es un booleano${NO_SESSION}`],
    ] },
  ];
  const cells = files.flatMap(({ casos, ...file }) => casos.map(([caso, contenido, motivo]) => ({ ...file, caso, contenido, motivo })));

  it.each(cells)('matriz: $archivo, $caso', async ({ archivo, codigo, modulo, contenido, motivo }) => {
    if (modulo) seedModule();
    if (contenido === FOLDER) {
      rmSync(join(root, archivo), { force: true });
      mkdirSync(join(root, archivo), { recursive: true });
    } else put(archivo, contenido as string);

    const { isError, data } = await call('qap_status');

    expect(isError).toBe(false);
    expect(data).toMatchObject({ status: 'success', fase: modulo ? 'WORKING' : 'ONBOARDING', advertencias: [codigo] });
    expect(data.advertencias_archivos).toEqual([{ codigo, archivo, motivo }]);
    expect(data.siguiente_accion).toBeTruthy();
  });

  it.each([
    ['nombre de proyecto con ruta', CONTEXT, "_version: '1'\nproject_name: '../a'\n"],
    ['entorno con ruta', ENVIRONMENTS, "default: '../a'\nenvironments: {'../a': {url: 'http://127.0.0.1'}}\n"],
    ['default ausente', ENVIRONMENTS, 'environments: {}\n'],
    ['default vacío', ENVIRONMENTS, "default: ''\nenvironments: {}\n"],
    ['default que no existe', ENVIRONMENTS, "default: qa\nenvironments: {a: {url: 'http://127.0.0.1'}}\n"],
    ['browser_mode numérico', ENVIRONMENTS, "default: a\nenvironments: {a: {url: 'http://127.0.0.1', browser_mode: 5}}\n"],
    ['historial numérico', LIFECYCLE, lifecycle('ONBOARDING', { history: 5 })],
    ['estado de módulo desconocido', LIFECYCLE, lifecycle('ONBOARDING', { modules: { a: { state: 'otro' } } })],
    ['otro campo del perfil', PROFILES, '{"profiles":[{"id":"a","env":5}]}'],
    ['contexto de módulo', '.qa/modules/checkout/context.yaml', 'routes: [sin cerrar'],
    ['rutas del contexto de vista', '.qa/modules/checkout/views/default/context.yaml', 'routes: 5\n'],
    ['caso de prueba', '.qa/modules/checkout/tests/TC-1.yaml', 'a: [b'],
    ['ejecución', '.qa/executions/a.json', '{'],
    ['package.json del proyecto', 'package.json', '{'],
  ])('límite documentado, sin aviso: %s', async (_caso, archivo, contenido) => {
    put(archivo, contenido);

    const { isError, data } = await call('qap_status');

    expect(isError).toBe(false);
    expect(data).toMatchObject({ status: 'success', advertencias: [], advertencias_archivos: [] });
  });

  it.each([
    [CONTEXT, 'legacy_context_unreadable_or_incompatible', `${VALID_CONTEXT}#`, '256 KB'],
    [ENVIRONMENTS, 'legacy_environment_unreadable', 'environments: {}\n#', '256 KB'],
    [PROFILES, 'legacy_profiles_unreadable', '{"profiles":[]}', '1 MB'],
  ])('%s de más de 1 MB avisa', async (archivo, codigo, contenido, limite) => {
    put(archivo, contenido.padEnd(1_100_000));

    expect((await call('qap_status')).data.advertencias_archivos).toEqual([
      { codigo, archivo, motivo: `supera el tamaño máximo admitido (${limite})` },
    ]);
  });

  it('.qa/index.json no se lee si existe .qa/modules/index.json', async () => {
    put('.qa/modules/index.json', '[]');
    put('.qa/index.json', '{');

    expect((await call('qap_status')).data).toMatchObject({ advertencias_archivos: [] });
  });

  it('un default no válido no descarta los entornos legibles', async () => {
    put(ENVIRONMENTS, "default: {a: 1}\nenvironments: {qa: {url: 'http://127.0.0.1:9'}}\n");

    const { data } = await call('qap_status');

    expect(data).toMatchObject({ environments: ['qa'], advertencias: ['legacy_environment_unreadable'] });
    expect((data.faltantes as Array<{ campo: string }>).map(item => item.campo)).not.toContain('environments');
  });

  it.each(['SCOPING', 'WRAP_UP'])('un módulo del plan con ruta avisa sin perder la fase %s', async (fase) => {
    put(LIFECYCLE, plan(fase, '../a'));

    expect((await call('qap_status')).data).toMatchObject({ fase, advertencias: [lifecycleCode] });
  });

  describe('archivos de vista de un módulo en entrevista', () => {
    const SELECTORS = '.qa/modules/checkout/views/default/selectors.json';
    const VIEW = '.qa/modules/checkout/views/default/context.yaml';
    const categories = async () => {
      const { data } = await call('qap_status');
      return { data, applicable: (data.siguiente_accion as { categorias_aplicables: string[] }).categorias_aplicables };
    };

    it.each([
      ['formularios y botones con campos opcionales ausentes o null', JSON.stringify({ selectors: {
        forms: [{ id: 'f', inputs: [{ name: 'correo', label: null, required: true, maxlength: 5 }] }], buttons: [{ key: 'b', text: 'Pagar' }] } }),
        ['proposito', 'actor', 'campo', 'error', 'accion', 'dato', 'sensibilidad']],
      ['mapa plano de nombre a selector', '{"selectors":{"pagar":"#pagar"}}', ['proposito', 'actor']],
    ])('válidos, sin aviso: %s', async (_caso, contenido, esperadas) => {
      seedModule();
      put(SELECTORS, contenido);
      put(VIEW, 'storage_state_used: true\n');
      put('.qa/modules/checkout/rules.yaml', 'rules: [{id: r, description: d, view: null}]\n');

      const { data, applicable } = await categories();

      expect(data.advertencias_archivos).toEqual([]);
      expect(applicable).toEqual(esperadas);
    });

    it('si ambos fallan avisa de los dos y aplica lo que dicen los motivos', async () => {
      seedModule();
      put(SELECTORS, '{"selectors":{"forms":[{"inputs":[{"name":"correo"}]}],"buttons":5}}');
      put(VIEW, 'storage_state_used: 5\n');

      const { data, applicable } = await categories();

      expect(data.advertencias).toEqual(['legacy_module_selectors_unreadable', 'legacy_module_view_context_unreadable']);
      expect(applicable).toEqual(['proposito']);
    });

    it('no se comprueban en los módulos posteriores al primero incompleto', async () => {
      seedModule();
      put('.qa/modules/ventas/context.yaml', 'routes: [/ventas]\n');
      put('.qa/modules/ventas/views/default/selectors.json', '{');

      const { data } = await categories();

      expect(data).toMatchObject({ siguiente_accion: { module: 'checkout' }, advertencias_archivos: [] });
    });

    it('no se comprueban si el módulo no está en entrevista', async () => {
      seedModule();
      put(LIFECYCLE, lifecycle('WORKING', { modules: { checkout: { state: 'closed' } } }));
      put(SELECTORS, '{');
      put(VIEW, 'a: [b');
      put('.qa/modules/checkout/rules.yaml', 'a: [b');

      expect((await call('qap_status')).data).toMatchObject({ fase: 'WORKING', advertencias_archivos: [] });
    });
  });

  it('un candidato null no aborta en SCOPING', async () => {
    put(LIFECYCLE, lifecycle('SCOPING'));
    put('.qa/project/module-candidates.json', '{"candidates":[null]}');

    expect(await call('qap_status')).toMatchObject({ isError: false, data: {
      fase: 'SCOPING', advertencias: ['legacy_module_candidates_unreadable'],
    } });
  });

  it.each([
    ['rules.yaml', 'rules: 5\n', 'legacy_module_rules_unreadable'],
    ['rules.yaml', 'rules: []\ncategory_waivers: 4\n', 'legacy_module_rules_unreadable'],
    ['views/default/selectors.json', '{"selectors":{"buttons":5}}', 'legacy_module_selectors_unreadable'],
  ])('%s de un módulo con contenido %j degrada con aviso', async (name, contenido, codigo) => {
    seedModule();
    const archivo = `.qa/modules/checkout/${name}`;
    put(archivo, contenido);

    const { isError, data } = await call('qap_status');

    expect(isError).toBe(false);
    expect(data).toMatchObject({ status: 'success', fase: 'WORKING', advertencias: [codigo], stats: { modules: 1 } });
    expect(data.advertencias_archivos).toEqual([{ codigo, archivo, motivo: expect.any(String) as string }]);
  });

  it('con la ubicación registrada, el contexto y los perfiles corruptos tampoco abortan', async () => {
    expect((await call('qap_start', { base_url: 'http://127.0.0.1:9/' })).isError).toBe(false);
    put(CONTEXT, 'project_name: [sin cerrar');
    put(PROFILES, '{');

    const { isError, data } = await call('qap_status');

    expect(isError).toBe(false);
    expect(data).toMatchObject({ status: 'success', fase: 'ONBOARDING',
      advertencias: ['legacy_context_unreadable_or_incompatible', 'legacy_profiles_unreadable'] });
    // Registra el proyecto y consulta dos veces con el servidor completo: hasta 1,5 s sin carga y 5,7 s con la máquina ocupada.
  }, 30_000);
});

const CANDIDATES = '.qa/project/module-candidates.json';
const INDEX = '.qa/modules/index.json';
const RULES = '.qa/modules/checkout/rules.yaml';
const SELECTORS = '.qa/modules/checkout/views/default/selectors.json';
const VIEW = '.qa/modules/checkout/views/default/context.yaml';
const NET = 'legacy_project_state_unreadable';
const PHASES = ['ONBOARDING', 'SCOPING', 'WORKING', 'WRAP_UP'] as const;
type Data = Record<string, unknown> & { advertencias_archivos: Array<{ codigo: string; archivo: string; motivo: string }> };

/** Proyecto temporal con un servidor real. Sin preparación del workspace cada consulta es varias veces más rápida. */
async function openProject(managed: boolean) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'qap-spec-')));
  const put = (path: string, content: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  put(CONTEXT, VALID_CONTEXT);
  put(ENVIRONMENTS, "_version: '1'\ndefault: local\nenvironments: {}\n");
  put('.qa/modules/checkout/context.yaml', 'objective: pagar\nroutes:\n  - /checkout\n');
  const server = createAuthorizedMcpServer({ projectRoots: [root], managed, provisionalInventory: managed });
  const client = new Client({ name: 'corrupt-files-spec', version: '1' });
  answersDeletion(client);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name = 'qap_status', args: Record<string, unknown> = {}) => {
    const response = await client.request(
      { method: 'tools/call', params: { name, arguments: { targetPath: root, ...args } } }, CallToolResultSchema);
    const item = response.content[0];
    if (item.type !== 'text') throw new Error('Expected text');
    return { isError: Boolean(response.isError), data: JSON.parse(item.text) as Data };
  };
  /** El manejador real sin el servidor: solo cambia la vista, que aquí es fija. Una excepción equivale a `execution_failed`. */
  const handler = new StatusHandler({ projectRoots: [root], browser: () => Promise.resolve({ disponible: true }), view: (_root, module, view, route) =>
    ({ module, view, route, forms: [{ id: 'f', selector: 'form', fields: [{ key: 'c', type: 'text' }] }], buttons: [{ key: 'b', text: 'Pagar', selector: '#b' }] }) });
  const query = async (): Promise<{ isError: boolean; data: Data }> => {
    try {
      const { isError, content: [item] } = await handler.execute({ targetPath: root });
      if (item.type !== 'text') throw new Error('Expected text');
      return { isError: Boolean(isError), data: JSON.parse(item.text) as Data };
    } catch (error) {
      return { isError: true, data: { code: String(error), advertencias_archivos: [] } };
    }
  };
  const close = async (): Promise<void> => {
    await client.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  };
  return { root, put, call, query, close };
}

/** Comprueba, afirmación por afirmación, "Archivos corruptos en `qap status`" de packages/cli/docs/mcp-unification.md. */
describe('especificación de archivos corruptos', () => {
  let project: Awaited<ReturnType<typeof openProject>>;
  beforeEach(async () => { Object.assign(shortcuts, { git: true, repeated: true }); project = await openProject(false); });
  afterEach(async () => {
    Object.assign(shortcuts, { git: false, repeated: false, crowded: 0 });
    shortcuts.cache.clear();
    vi.restoreAllMocks();
    await project.close();
  });
  /** Los archivos de la vista los lee además el cargador del servidor. */
  const askFor = (archivo: string) => archivo === SELECTORS || archivo === VIEW ? project.call : project.query;

  type Row = readonly [caso: string, contenido: string, motivo: RegExp | null];
  /** Cada fila sustituye el archivo; con `null` no debe haber ningún aviso. */
  const check = async (archivo: string, rows: readonly Row[]): Promise<void> => {
    const observed: unknown[] = [];
    for (const [caso, contenido, motivo] of rows) {
      project.put(archivo, contenido);
      const { isError, data } = await askFor(archivo)();
      const avisos = data.advertencias_archivos ?? [];
      const ok = !isError && (motivo === null ? avisos.length === 0
        : avisos.length === 1 && avisos[0].archivo === archivo && motivo.test(avisos[0].motivo));
      if (!ok) observed.push({ caso, isError, avisos });
      expect(JSON.stringify(avisos)).not.toContain('SECRETO');
    }
    expect(observed).toEqual([]);
  };
  const invalidNames = ['', '.', '..', '../a', 'a/b', 'a\\b', 'c:x', 'a\u0007b', 'a\u001fb', 'a'.repeat(129)];
  const validNames = ['a b', '..a', 'ñandú', 'a\u009bb', 'a'.repeat(128)];
  const json = JSON.stringify;

  it('context.yaml: todo lo que rechaza su esquema', async () => {
    interface Schema { type?: string; enum?: string[]; properties?: Record<string, Schema>; items?: Schema; required?: string[] }
    const schema = JSON.parse(readFileSync(new URL('../../../shared/schemas/project-context.schema.json', import.meta.url), 'utf8')) as Schema;
    const sample = (node: Schema): unknown => node.enum?.[0] ?? (node.type === 'array' ? [sample(node.items ?? {})]
      : node.type === 'boolean' ? true : node.type === 'object'
        ? Object.fromEntries(Object.entries(node.properties ?? {}).map(([key, child]) => [key, sample(child)])) : 'texto');
    const broken = (node: Schema, path: string): Array<[string, unknown]> => [
      [`${path}: tipo`, 5], [`${path}: null`, null], ...(node.enum ? [[`${path}: enum`, 'SECRETO'] as [string, unknown]] : []),
      ...(node.type === 'array' ? broken(node.items ?? {}, `${path}[]`).map(([name, value]): [string, unknown] => [name, [value]]) : []),
      ...(node.type === 'object' ? [
        [`${path}: clave`, { ...(sample(node) as object), otra: 'SECRETO' }] as [string, unknown],
        ...Object.entries(node.properties ?? {}).flatMap(([key, child]) => broken(child, `${path}.${key}`)
          .map(([name, value]): [string, unknown] => [name, { ...(sample(node) as object), [key]: value }])),
        ...(node.required ?? []).map((key): [string, unknown] =>
          [`${path}: sin ${key}`, Object.fromEntries(Object.entries(sample(node) as object).filter(([name]) => name !== key))]),
      ] : []),
    ];
    const cases = broken(schema, '');
    expect(cases.length).toBeGreaterThan(80);
    await check(CONTEXT, [
      ['válido', YAML.stringify(sample(schema)), null],
      ['nombre vacío', "_version: '1'\nproject_name: ''\n", /project_name/],
      ...cases.map(([caso, value]): Row => [caso, YAML.stringify(value), /^no cumple el esquema: /]),
    ]);
  }, 120_000);

  it('environments.yaml: formas no válidas y límites', () => check(ENVIRONMENTS, [
    ['environments ausente', 'default: qa\n', /^no cumple el esquema: .*'environments'/],
    ...['[1]', '5', 'null', 'SECRETO'].map((value): Row => [`environments ${value}`, `environments: ${value}\n`, /^no cumple el esquema/]),
    ...['null', '5', 'SECRETO', '[1]'].map((value): Row => [`entorno ${value}`, `environments: {a: ${value}}\n`, /environments\/a/]),
    ...['5', 'null', '{b: 1}'].map((value): Row => [`url ${value}`, `environments: {a: {url: ${value}}}\n`, /environments\/a\/url/]),
    ...['5', 'null', 'true', '[a]', '{a: 1}'].map((value): Row => [`default ${value}`, `default: ${value}\nenvironments: {}\n`, /^'default' no es un texto$/]),
    ['sin _version', 'default: qa\nenvironments: {}\n', null],
    ['claves desconocidas', "default: a\nenvironments: {a: {url: 'http://x', zz: 5}}\nyy: 1\n", null],
  ]), 60_000);

  const profile = (fields: Record<string, unknown>): string => json({ profiles: [{ id: 'a', ...fields }] });
  it('profiles.json: formas no válidas y límites', () => check(PROFILES, [
    ...[5, null, 'SECRETO', {}].map((value): Row => [`profiles ${json(value)}`, json({ profiles: value }), /^'profiles' no es una lista de perfiles con 'id'$/]),
    ...[null, 5, 'SECRETO', [1], {}].map((value): Row => [`perfil ${json(value)}`, json({ profiles: [value] }), /^'profiles' no es una lista/]),
    ...invalidNames.map((id): Row => [`id ${json(id)}`, profile({ id }), /^'profiles' contiene un 'id' no válido$/]),
    ...validNames.map((id): Row => [`id ${json(id)}`, profile({ id }), null]),
    ...['env', 'role', 'verified', 'login_origin', 'verified_route'].flatMap(key => [5, null, {}, []].map((value): Row =>
      [`${key} ${json(value)}`, profile({ [key]: value }), null])),
  ]), 60_000);

  const indexRows: Row[] = [
    ...[null, 5, 'checkout', [1], {}].map((value): Row => [`elemento ${json(value)}`, json([value]), /^no es una lista de módulos/]),
    ...[...invalidNames, 7, null, { a: 1 }].map((name): Row => [`nombre ${json(name)}`, json([{ name }]), /^no es una lista de módulos/]),
  ];
  it('los dos índices de módulos: formas no válidas', async () => {
    await check('.qa/index.json', indexRows);
    project.put('.qa/index.json', '{');
    await check(INDEX, [...indexRows, ...validNames.map((name): Row => [`nombre ${json(name)}`, json([{ name, otra: 5 }]), null])]);
  }, 60_000);

  const candidate = (fields: Record<string, unknown>): string => json({ candidates: [{ nombre: 'a', ...fields }] });
  it('module-candidates.json: formas no válidas y límites', () => check(CANDIDATES, [
    ...[5, null, 'SECRETO', {}].map((value): Row => [`candidates ${json(value)}`, json({ candidates: value }), /^'candidates' no es una lista/]),
    ...[null, 5, 'SECRETO', [1], {}].map((value): Row => [`candidato ${json(value)}`, json({ candidates: [value] }), /^'candidates' no es una lista/]),
    ...[5, null, {}].map((nombre): Row => [`nombre ${json(nombre)}`, candidate({ nombre }), /^'candidates' no es una lista/]),
    ...['..', '../a', 'a\\..\\b', 'a/..'].map((nombre): Row => [`nombre ${nombre}`, candidate({ nombre }), /'nombre' con ruta$/]),
    ...[{ id: 5 }, { ruta: {} }, { flujos: 5 }, { flujos: null }, { flujos: [null] }, { flujos: 'SECRETO' }].map((fields): Row =>
      [json(fields), candidate(fields), /'id', 'ruta' o 'flujos' de tipo no válido$/]),
    ...[{ nombre: 'a/b' }, { nombre: 'a..b' }, { id: null, ruta: null }, { otra: 5 }].map((fields): Row => [json(fields), candidate(fields), null]),
  ]), 60_000);

  const wrongText = [5, true, [], {}];
  it('rules.yaml: cada campo, elemento y lista', () => check(RULES, [
    ...(['rules', 'category_waivers'] as const).flatMap(list => [
      ...[5, null, 'SECRETO', {}].map((value): Row => [`${list} ${json(value)}`, json({ [list]: value }), new RegExp(`^'${list}'`)]),
      ...[null, 5, 'SECRETO', [1]].map((value): Row => [`${list}[] ${json(value)}`, json({ [list]: [value] }), new RegExp(`^'${list}'`)]),
      ...(list === 'rules' ? ['id', 'description', 'view', 'category', 'status', 'source', 'field'] : ['view', 'category', 'reason']).flatMap(field => [
        ...wrongText.map((value): Row => [`${list}.${field} ${json(value)}`, json({ [list]: [{ [field]: value }] }), new RegExp(`^'${list}'`)]),
        [`${list}.${field} null`, json({ [list]: [{ [field]: null }] }), null] as Row,
      ]),
    ]),
    ['sin listas', 'otra: 1\n', null], ['otros campos', 'rules: [{id: a, tags: 7, borrador: {}}]\ncategory_waivers: [{otra: []}]\n', null],
  ]), 60_000);

  it('selectors.json: cada campo, elemento y lista', () => {
    const others = { required: {}, minlength: 'z', maxlength: [], hidden: 5, options: 7 };
    const form = (value: unknown): string => json({ selectors: { forms: value } });
    const button = (value: unknown): string => json({ selectors: { buttons: value } });
    const groups: Array<[string, (value: unknown) => string, string[]]> = [
      ['forms', form, ['id', 'selector']], ['buttons', button, ['key', 'text', 'selector']],
      ...['inputs', 'fields'].map((list): [string, (value: unknown) => string, string[]] =>
        [list, value => form([{ [list]: value }]), ['key', 'name', 'id', 'type', 'label', 'pattern']]),
    ];
    return check(SELECTORS, [
      ...[undefined, null, 5, []].map((value): Row => [`selectors ${json(value)}`, json({ selectors: value }), /^'selectors' no es un objeto; la vista/]),
      ['otros campos', json({ selectors: { forms: [{ otra: 5, inputs: [{ name: 'c', ...others }] }], buttons: [{ text: 'Pagar', otra: 5 }], otra: 5 } }), null],
      ...groups.flatMap(([list, wrap, fields]) => [
        ...[5, null, 'SECRETO', {}].map((value): Row => [`${list} ${json(value)}`, wrap(value), /^'selectors\.(forms|buttons)' .*; la vista/]),
        ...[null, 5, 'SECRETO', [1]].map((value): Row => [`${list}[] ${json(value)}`, wrap([value]), /^'selectors\.(forms|buttons)' .*; la vista/]),
        ...fields.flatMap(field => [
          ...wrongText.map((value): Row => [`${list}.${field} ${json(value)}`, wrap([{ [field]: value }]), /^'selectors\.(forms|buttons)' .*; la vista/]),
          [`${list}.${field} null`, wrap([{ [field]: null }]), null] as Row,
        ]),
      ]),
    ]);
  }, 60_000);

  it('context.yaml de la vista: storage_state_used', () => check(VIEW, [
    ...['si', '5', 'null', '[]', '{}'].map((value): Row => [value, `storage_state_used: ${value}\n`, /^'storage_state_used' no es un booleano; se supone/]),
    ['ausente', 'routes: 5\n', null], ['booleano', 'storage_state_used: false\n', null],
  ]));

  it('lifecycle.json: formas que avisan y que no, en cada fase', async () => {
    const rows = PHASES.flatMap((phase): Row[] => {
      const session = (fields: Record<string, unknown>): string => lifecycle(phase, { session: { id: 's', plan: [], ...fields } });
      const item = (fields: Record<string, unknown>): string => session({ plan: [{ module: 'checkout', path: '/', priority: 'high', ...fields }] });
      const module = (fields: Record<string, unknown>): string => lifecycle(phase, { modules: { checkout: { state: 'closed', ...fields } } });
      const row = (caso: string, contenido: string, motivo: RegExp | null): Row => [`${phase}: ${caso}`, contenido, motivo];
      return [
        ...[null, 5, []].map(value => row(`session ${json(value)}`, lifecycle(phase, { session: value }), /^'session' no es un objeto$/)),
        ...[null, 5, {}, [null], [5], [[1]]].map(value => row(`plan ${json(value)}`, session({ plan: value }), /^'session.plan' no es una lista/)),
        ...['module', 'name', 'path', 'priority'].flatMap(key => [5, null, {}].map(value =>
          row(`plan.${key} ${json(value)}`, item({ [key]: value }), /^'session.plan' no es una lista/))),
        ...[null, 5, []].map(value => row(`modules ${json(value)}`, lifecycle(phase, { modules: value }), /^'modules' no es un mapa/)),
        ...[null, 5, [], {}].map(value => row(`módulo ${json(value)}`, lifecycle(phase, { modules: { a: value } }), /^'modules' no es un mapa/)),
        ...[5, null, {}].map(state => row(`state ${json(state)}`, module({ state }), /^'modules' no es un mapa/)),
        ...[5, null, {}].map(value => row(`plan_revisions ${json(value)}`, lifecycle(phase, { plan_revisions: value }), /^'plan_revisions'/)),
        ...[5, 'SECRETO', true, []].map(auth => row(`auth ${json(auth)}`, session({ auth }), /^'session.auth' no es un objeto$/)),
        ...[5, null, 'SECRETO'].map(required => row(`auth.required ${json(required)}`, session({ auth: { required } }), /^'session.auth.required'/)),
        ...['profile', 'method', 'source'].flatMap(key => wrongText.map(value =>
          row(`auth.${key} ${json(value)}`, session({ auth: { required: true, [key]: value } }), /^'session.auth' contiene/))),
        ...[5, 'SECRETO', {}, [5], [null]].map(roles => row(`auth.roles ${json(roles)}`, session({ auth: { required: false, roles } }), /^'session.auth.roles'/)),
        ...invalidNames.map(name => row(`módulo ${json(name)}`, lifecycle(phase, { modules: { [name]: { state: 'closed' } } }), /^'modules' contiene un nombre no válido$/)),
        ...invalidNames.map(name => row(`módulo del plan ${json(name)}`, item({ module: name }), /^'session.plan' contiene un nombre/)),
        ...[...invalidNames.filter(Boolean), null, 0, 7, false, {}].map(id => row(`session.id ${json(id)}`, session({ id }), /^'session.id' no es válido$/)),
        row('module ausente', item({ module: undefined }), phase === 'WORKING' ? /^'session.plan' contiene un nombre/ : null),
        ...['', undefined, ...validNames].map(id => row(`session.id ${json(id)}`, session({ id }), null)),
        ...[null, { required: true, profile: null, method: null, source: null, roles: null }, { required: true, method: 'otro', source: 'otro' }]
          .map(auth => row(`auth ${json(auth)}`, session({ auth }), null)),
        ...[5, null, 'x', [5]].map(history => row(`history ${json(history)}`, lifecycle(phase, { history }), null)),
        row('state desconocido', module({ state: 'otro' }), null), row('updated_at', module({ updated_at: {} }), null),
        row('_version', lifecycle(phase, { _version: 5 }), null), row('started_at', session({ started_at: 5 }), null),
        row('status del plan', item({ status: {} }), null), row('revisiones', lifecycle(phase, { plan_revisions: [null, 5] }), null),
      ];
    });
    await check(LIFECYCLE, [...rows, ['sin phase', '{}', /^'phase' no es una fase conocida$/], ['phase desconocida', lifecycle('SECRETO'), /^'phase'/]]);
  }, 180_000);

  it('sin lifecycle.json utilizable, la fase sale del índice o de las entradas de .qa/modules', async () => {
    const modules = async () => {
      const { data } = await project.query();
      return [data.fase, Object.keys(data.estados_modulos as object), data.advertencias_archivos.map(({ archivo }) => archivo)];
    };
    project.put(RULES, 'rules: 5\n');
    project.put(SELECTORS, '{');
    expect(await modules()).toEqual(['WORKING', ['checkout'], [RULES, SELECTORS]]);
    project.put(INDEX, '[]');
    expect(await modules()).toEqual(['ONBOARDING', [], []]);
    project.put(INDEX, '[{"name":"../a"}]');
    expect(await modules()).toEqual(['ONBOARDING', [], [INDEX]]);
    project.put(INDEX, '[{"name":"ventas"},{"name":"../a"}]');
    expect(await modules()).toEqual(['WORKING', ['ventas'], [INDEX]]);
    project.put(INDEX, `[{"name":"ventas","zz":${'['.repeat(150)}${']'.repeat(150)}}]`);
    expect(await modules()).toEqual(['WORKING', ['ventas'], [INDEX]]);
    for (const content of ['[null]', '{', '{}']) {
      project.put(INDEX, content);
      expect(await modules()).toEqual(['WORKING', ['checkout'], [INDEX, RULES, SELECTORS]]);
    }
    rmSync(join(project.root, INDEX));
    project.put(LIFECYCLE, '{');
    expect(await modules()).toEqual(['WORKING', ['checkout'], [LIFECYCLE, RULES, SELECTORS]]);
    project.put('.qa/modules/notas.txt', 'x');
    project.put('.qa/modules/.oculto', 'x');
    expect((await modules())[1]).toEqual(['checkout', 'notas.txt']);
  }, 30_000);

  it.each([
    ['session.id', 'ONBOARDING', 'ONBOARDING'], ['session.id', 'SCOPING', 'SCOPING'], ['session.id', 'WORKING', 'WORKING'], ['session.id', 'WRAP_UP', 'ONBOARDING'],
    ['plan', 'ONBOARDING', 'ONBOARDING'], ['plan', 'SCOPING', 'SCOPING'], ['plan', 'WORKING', 'ONBOARDING'], ['plan', 'WRAP_UP', 'WRAP_UP'],
    ['auth', 'SCOPING', 'ONBOARDING'], ['auth', 'WORKING', 'ONBOARDING'], ['auth', 'WRAP_UP', 'ONBOARDING'],
  ])('un %s no válido en %s deja la fase %s', async (campo, fase, esperada) => {
    project.put(INDEX, '[]');
    project.put(LIFECYCLE, lifecycle(fase, { session: { id: campo === 'session.id' ? '../a' : 's',
      plan: campo === 'plan' ? [{ module: '../a' }] : [], ...(campo === 'auth' ? { auth: 5 } : {}) } }));
    expect((await project.query()).data).toMatchObject({ fase: esperada, advertencias: ['legacy_lifecycle_unreadable_or_incompatible'] });
  });

  it('rules.yaml se comprueba en observed e interviewing, en cualquier fase, y en ningún otro estado', async () => {
    project.put(RULES, 'rules: 5\n');
    for (const phase of PHASES) for (const state of ['observed', 'interviewing', 'planned', 'consolidated', 'closed', 'waived']) {
      project.put(LIFECYCLE, lifecycle(phase, { modules: { checkout: { state } } }));
      const { data } = await project.query();
      expect([phase, state, data.advertencias]).toEqual([phase, state,
        ['observed', 'interviewing'].includes(state) ? ['legacy_module_rules_unreadable'] : []]);
    }
  }, 30_000);

  it('las reglas y exenciones bien formadas se siguen usando aunque otras no lo estén', async () => {
    const covered = async () => ((await project.call()).data.siguiente_accion as { cobertura: { categorias_cubiertas: string[] } }).cobertura.categorias_cubiertas;
    const waiver = { view: 'default', category: 'actor', reason: 'no aplica a este módulo público' };
    const rule = { id: 'r', category: 'proposito', status: 'confirmed', source: 'user', description: 'Permite pagar un pedido con tarjeta' };
    project.put(VIEW, 'storage_state_used: true\n');
    project.put(SELECTORS, json({ selectors: { forms: [{ inputs: [{ name: 'a' }] }] } }));
    project.put(RULES, json({ rules: [rule, 5, { id: 5 }], category_waivers: [null, waiver] }));
    expect(await covered()).toEqual(['proposito', 'actor']);
    project.put(RULES, `rules: [${json(rule)}]\notra: !foo x\n`);
    expect(await covered()).toEqual(['proposito']);
    project.put(RULES, 'rules: []\n');
    expect(await covered()).toEqual([]);
  });

  it('las vistas se comprueban en el orden del plan y se detienen en el primer módulo sin context.yaml', async () => {
    project.put(SELECTORS, '{');
    project.put('.qa/modules/aaa/context.yaml', 'routes: []\n');
    const modules = { aaa: { state: 'observed' }, checkout: { state: 'observed' } };
    const avisos = async () => (await project.query()).data.advertencias_archivos.map(({ archivo }) => archivo);
    project.put(LIFECYCLE, lifecycle('WORKING', { modules }));
    expect(await avisos()).toEqual([]);
    project.put(LIFECYCLE, lifecycle('WORKING', { modules, session: { id: 's', plan: [{ module: 'checkout' }] } }));
    expect(await avisos()).toEqual([SELECTORS]);
    rmSync(join(project.root, '.qa/modules/aaa'), { recursive: true });
    project.put(LIFECYCLE, lifecycle('WORKING', { modules }));
    expect(await avisos()).toEqual([]);
    for (const phase of ['ONBOARDING', 'SCOPING', 'WRAP_UP']) {
      project.put(LIFECYCLE, lifecycle(phase, { modules: { checkout: { state: 'observed' } } }));
      expect(await avisos()).toEqual([]);
    }
  });

  const VALID: ReadonlyArray<[archivo: string, contenido: string]> = [
    [LIFECYCLE, lifecycle('WORKING', { modules: { checkout: { state: 'observed' } } })], [INDEX, '[{"name":"checkout"}]'], ['.qa/index.json', '[]'],
    [CANDIDATES, '{"candidates":[]}'], [RULES, 'rules: []\n'], [SELECTORS, '{"selectors":{}}'], [VIEW, 'routes: []\n'],
  ];
  it.each(VALID)('%s admite hasta 256 KB si es YAML y 8 MB si es JSON, con el mismo criterio válido o no', async (archivo, contenido) => {
    const yaml = archivo.endsWith('.yaml');
    const limit = yaml ? 256 * 1024 : 8 * 1024 * 1024;
    const pad = (text: string): string => text.padEnd(yaml ? limit : 1_200_000);
    await check(archivo, [['válido', pad(contenido), null],
      ['sintaxis', pad(yaml ? 'a: [b' : '{'), yaml ? /^no es YAML válido/ : /^no es JSON válido/],
      ['forma', pad('5'), /^(no contiene un objeto|no es una lista|'candidates' no es)/],
      ['límite exacto', contenido.padEnd(limit), null],
      ['un byte más', contenido.padEnd(limit + 1), yaml ? /^supera el tamaño máximo admitido \(256 KB\)/ : /^supera el tamaño máximo admitido \(8 MB\)/]]);
  }, 30_000);

  it.each([
    [CONTEXT, `${VALID_CONTEXT}#`, 262_144, /^supera el tamaño máximo admitido \(256 KB\)$/],
    [ENVIRONMENTS, 'environments: {}\n#', 262_144, /^supera el tamaño máximo admitido \(256 KB\)$/],
    [PROFILES, '{"profiles":[]}', 1_048_576, /^supera el tamaño máximo admitido \(1 MB\)$/],
  ])('%s admite hasta su límite exacto', async (archivo, contenido, limite, motivo) => {
    await check(archivo, [['límite', contenido.padEnd(limite), null],
      ['un byte más', contenido.padEnd(limite + 1), motivo],
      ['roto dentro del límite', '['.padEnd(limite), /^no es (YAML|JSON) válido$/]]);
  });

  it.each([CONTEXT, ENVIRONMENTS, RULES, VIEW])('%s: 2000 claves por objeto y ninguna repetida', async (archivo) => {
    const base: Record<string, string> = { [CONTEXT]: VALID_CONTEXT, [ENVIRONMENTS]: 'environments: {}\n', [RULES]: 'rules: []\n', [VIEW]: 'routes: []\n' };
    const map = (keys: number): string => `${base[archivo]}zz:\n${Array.from({ length: keys }, (_, index) => `  k${index}: 1\n`).join('')}`;
    await check(archivo, [
      ['en el límite', map(2000), archivo === CONTEXT ? /^no cumple el esquema/ : null],
      ['una más', map(2001), /^contiene un objeto con más de 2000 claves/],
      ['repetida', 'a: 1\na: 2\n', /^no es YAML válido/], ['repetida anidada', 'a: [{b: 1, b: 2}]\n', /^no es YAML válido/],
    ]);
  });

  describe('el coste de analizar un YAML está acotado por reloj', () => {
    const LIMIT = 256 * 1024;
    const forever = (): never => { for (;;) { /* Contenido que la librería no terminaría de analizar. */ } };

    it('corta cualquier trabajo síncrono al vencer el plazo del archivo y el de la consulta', () => {
      const budget = new ParseBudget(250, 100);
      const reasons = [1, 2, 3, 4].map(() => { try { return budget.run(forever); } catch (error) { return (error as Error).message; } });
      expect(reasons[0]).toBe('tarda más de 5 s en analizarse');
      expect(reasons.at(-1)).toMatch(/^no se ha analizado: se agotaron los 15 s de análisis de la consulta/);
      const started = performance.now();
      expect(() => budget.run(() => 1)).toThrow(/^no se ha analizado/);
      expect(performance.now() - started).toBeLessThan(100);
    });

    it('conserva los errores, los resultados y la configuración de las trazas', () => {
      const { stackTraceLimit } = Error;
      const error = new SyntaxError('x');
      expect(new ParseBudget().run(() => 7)).toBe(7);
      expect(() => new ParseBudget().run(() => { throw error; })).toThrow(error);
      expect(Error.stackTraceLimit).toBe(stackTraceLimit);
    });

    describe('en un lote, con un solo vigilante para todos sus archivos', () => {
      const FILE_SPENT = 'tarda más de 5 s en analizarse';
      const CALL_SPENT = 'no se ha analizado: se agotaron los 15 s de análisis de la consulta; tampoco los YAML siguientes';
      /** El reloj con el que `ParseBudget` mide: el vigilante corta con el real. */
      const clock = () => { const time = { now: 0 }; vi.spyOn(watchdog, 'now').mockImplementation(() => time.now); return time; };
      afterEach(() => { vi.restoreAllMocks(); });

      it('corta el trabajo que no termina al vencer el plazo de la consulta, y la deja agotada', () => {
        const { stackTraceLimit } = Error;
        const opened = vi.spyOn(watchdog, 'run');
        const budget = new ParseBudget(250, 100);
        let current = 0;
        expect(() => budget.batch(() => { for (; current < 5; current += 1) budget.run(current === 2 ? forever : () => 1); })).toThrow(OutOfTimeError);
        expect([current, opened.mock.calls.map(([, timeout]) => timeout), Error.stackTraceLimit]).toEqual([2, [250], stackTraceLimit]);
        // Fuera del lote vuelve a tener su vigilante, con el milisegundo que pueda quedar.
        expect(() => budget.run(forever)).toThrow(new OutOfTimeError(CALL_SPENT));
        expect(() => budget.batch(forever)).toThrow(new OutOfTimeError(CALL_SPENT));
      });

      it.each([[99, CALL_SPENT], [100, FILE_SPENT]])('del archivo cortado cuando llevaba %i ms de sus 100 dice: %s', (elapsed, reason) => {
        const time = clock();
        const budget = new ParseBudget(250, 100);
        expect(() => budget.batch(() => { budget.run(() => 1); budget.run(() => { time.now += elapsed; return forever(); }); })).toThrow(new OutOfTimeError(reason));
      });

      it('el archivo lento que termina se rechaza como fuera de un lote, también si termina con un error', () => {
        const time = clock();
        const opened = vi.spyOn(watchdog, 'run');
        const error = new SyntaxError('x');
        const taking = (elapsed: number, work: () => unknown) => () => {
          const budget = new ParseBudget();
          return budget.batch(() => [budget.run(() => 1), budget.run(() => { time.now += elapsed; return work(); })]);
        };
        expect(taking(5_000, () => 7)()).toEqual([1, 7]);
        expect(taking(5_000, () => { throw error; })).toThrow(error);
        expect(taking(5_001, () => 7)).toThrow(new OutOfTimeError(FILE_SPENT));
        expect(taking(5_001, () => { throw error; })).toThrow(new OutOfTimeError(FILE_SPENT));
        expect(opened).toHaveBeenCalledTimes(4);
      });

      it('muchos archivos rápidos que juntos agotan el plazo de la consulta', () => {
        clock();
        const opened = vi.spyOn(watchdog, 'run');
        const budget = new ParseBudget(200, 100);
        let files = 0;
        expect(() => budget.batch(() => { for (;;) budget.run(() => { files += 1; }); })).toThrow(new OutOfTimeError(CALL_SPENT));
        expect([files > 0, opened.mock.calls.length]).toEqual([true, 1]);
      });

      it('conserva los errores, los resultados y la configuración de las trazas, y no abre otro dentro ni ninguno sin plazo', () => {
        const { stackTraceLimit } = Error;
        const opened = vi.spyOn(watchdog, 'run');
        const error = new SyntaxError('x');
        const budget = new ParseBudget();
        expect(budget.batch(() => [budget.run(() => 7), budget.batch(() => budget.run(() => Error.stackTraceLimit))])).toEqual([7, 0]);
        expect(() => budget.batch(() => budget.run(() => { throw error; }))).toThrow(error);
        expect([opened.mock.calls.length, Error.stackTraceLimit]).toEqual([2, stackTraceLimit]);
        expect(budget.run(() => 8)).toBe(8);
        expect(opened).toHaveBeenCalledTimes(3);
        expect(() => new ParseBudget(0).batch(() => 1)).toThrow(new OutOfTimeError(CALL_SPENT));
        expect(opened).toHaveBeenCalledTimes(3);
      });
    });

    const COSTLY: ReadonlyArray<readonly [string, string]> = [
      ['un error por carácter', `a: ${'}'.repeat(LIMIT - 3)}`], ['escapes no válidos', `z: "${'\\x'.repeat(LIMIT / 2 - 3)}"`],
      ['comas sueltas', `[${','.repeat(LIMIT - 2)}]`], ['anclas repetidas', '& '.repeat(LIMIT / 2)],
    ];
    it.each([CONTEXT, ENVIRONMENTS, RULES, VIEW].flatMap(archivo => COSTLY.map(([caso, contenido]) => ({ archivo, caso, contenido }))))(
      '$archivo de 256 KB con $caso', async ({ archivo, contenido }) => {
        expect(contenido.length).toBeGreaterThan(LIMIT - 10);
        await check(archivo, [['costoso', contenido, /^(no es YAML válido|tarda más de 5 s en analizarse)/]]);
      }, 60_000);

    it('con el total de la consulta agotado responde y avisa una sola vez, con el nombre del primero', async () => {
      const spent = new ParseBudget(0);
      const original = ParseBudget.prototype.run;
      // Solo el presupuesto de los YAML, que es el primero que se usa: los de buscar documentos y preparar la guía son otros.
      const run = vi.spyOn(ParseBudget.prototype, 'run').mockImplementation(function <T>(this: ParseBudget, work: () => T): T {
        return original.call(this === run.mock.contexts[0] ? spent : this, work) as T;
      });
      const { isError, data } = await project.call();
      run.mockRestore();
      expect(isError).toBeFalsy();
      expect(data.advertencias_archivos).toEqual([{ codigo: 'legacy_context_unreadable_or_incompatible', archivo: CONTEXT,
        motivo: 'no se ha analizado: se agotaron los 15 s de análisis de la consulta; tampoco los YAML siguientes' }]);
    });

    it('un cargador de la vista que no termina se corta y la vista se trata como vacía', async () => {
      const handler = new StatusHandler({ projectRoots: [project.root], browser: () => Promise.resolve({ disponible: true }), view: forever });
      project.put(VIEW, 'routes: []\n');
      const { isError, content: [item] } = await handler.execute({ targetPath: project.root });
      const data = JSON.parse(item.type === 'text' ? item.text : '') as Data;
      expect([isError ?? false, data.advertencias_archivos]).toEqual([false, [{ codigo: 'legacy_module_view_context_unreadable', archivo: VIEW,
        motivo: 'tarda más de 5 s en analizarse; la vista se trata como si estuviera vacía' }]]);
    }, 30_000);

    describe('trabajo posterior al análisis', () => {
      const text = '<'.repeat(240_000);
      /** Los textos ya se limpian en tiempo lineal: para llegar al plazo hace falta un trabajo que no termina. */
      const stuck = (matches: (stage: string) => boolean) => vi.spyOn(ProcessingBudget.prototype, 'checkTime')
        .mockImplementation((stage) => { if (matches(stage)) for (;;); });
      const searching = (stage: string) => stage.startsWith('detección');
      const exceeded = (code: 'TIME_EXCEEDED' | 'VOLUME_EXCEEDED' | 'MEMORY_EXCEEDED') => vi.spyOn(ProcessingBudget.prototype, 'checkTime')
        .mockImplementation(() => { throw new ProcessingLimitError(code, 'Tope (prueba).'); });
      afterEach(() => { vi.restoreAllMocks(); });
      const SLOW = 'contiene textos que tardan demasiado en procesarse (más de 5 s)';
      it.each([
        [RULES, `rules:\n  - {id: a, source: dom, status: inferred, category: campo, description: "${text}"}\n`],
        [SELECTORS, JSON.stringify({ selectors: { forms: [{ id: 'f', selector: 'form', inputs: [{ key: 'k', type: 'email', label: text }] }], buttons: [{ key: 'b', text }] } })],
      ])('un texto caro de limpiar en %s se procesa entero, y si el trabajo no termina se corta y avisa', async (archivo, contenido) => {
        project.put(VIEW, 'routes: []\n');
        project.put(archivo, contenido);
        expect((await project.call()).data.advertencias_archivos).toEqual([]);
        stuck(stage => !searching(stage));
        const { isError, data } = await project.call();
        expect(isError).toBeFalsy();
        expect(data.advertencias_archivos).toEqual([{ codigo: 'legacy_project_state_unreadable', archivo: '.qa/modules/checkout', motivo: SLOW }]);
      }, 30_000);

      it.each([
        ['TIME_EXCEEDED', 'tardan más de 10 s en examinarse'], ['VOLUME_EXCEEDED', 'son demasiados para examinarlos'],
        ['MEMORY_EXCEEDED', 'no se pueden examinar con la memoria que el proceso tiene disponible'],
      ] as const)('%s al buscar documentos avisa', async (code, motivo) => {
        exceeded(code);
        const { isError, data } = await project.query();
        expect([isError, data.advertencias_archivos.filter(({ codigo }) => codigo === 'project_scan_skipped')]).toEqual([false, [{
          codigo: 'project_scan_skipped', archivo: 'package.json',
          motivo: `o los documentos del proyecto ${motivo}; no se buscan documentos ni servicios del proyecto` }]]);
      });

      it.each([
        ['VOLUME_EXCEEDED', 'contiene demasiados datos'], ['MEMORY_EXCEEDED', 'no se puede procesar con la memoria que el proceso tiene disponible'],
      ] as const)('superar un límite al preparar la entrevista avisa (%s)', async (code, motivo) => {
        project.put(VIEW, 'routes: []\n');
        project.put(RULES, 'rules:\n  - {id: a, source: dom, status: inferred, category: campo, description: x}\n');
        vi.spyOn(ProcessingBudget.prototype, 'checkTime').mockImplementation((stage) => {
          if (!searching(stage)) throw new ProcessingLimitError(code, 'Tope (prueba).');
        });
        const { isError, data } = await project.query();
        expect([isError, data.advertencias_archivos]).toEqual([false, [{ codigo: 'legacy_project_state_unreadable', archivo: '.qa/modules/checkout',
          motivo: `${motivo}. Tope (prueba).` }]]);
      });

      it('un package.json caro de examinar se procesa entero, y si el trabajo no termina se corta y avisa', async () => {
        writeFileSync(join(project.root, 'package.json'), JSON.stringify({ name: text }));
        expect((await project.call()).data.advertencias_archivos).toEqual([]);
        shortcuts.cache.clear();
        stuck(searching);
        const { isError, data } = await project.call();
        expect(isError).toBeFalsy();
        expect(data.advertencias_archivos).toEqual([{ codigo: 'project_scan_skipped', archivo: 'package.json',
          motivo: 'o los documentos del proyecto tardan más de 10 s en examinarse; no se buscan documentos ni servicios del proyecto' }]);
      }, 40_000);
    });

    it('más de 100 etiquetas no reconocidas no llegan al cargador de la vista', () => check(VIEW, [
      ['100', `routes:\n${'- !x a\n'.repeat(100)}`, /^contiene una etiqueta o directiva YAML no reconocida/],
      ['101', `routes:\n${'- !x a\n'.repeat(101)}`, /^contiene más de 100 etiquetas o directivas YAML no reconocidas; la vista se trata/],
    ]));
  });

  describe('lo que supera un límite no llega a ningún otro lector', () => {
    const many = (prefix = 'm'): string[] => Array.from({ length: 20_001 }, (_, index) => `${prefix}${index}`);

    it.each([
      ['demasiado grande', '[{"name":"ventas"}]'.padEnd(8 * 1024 * 1024 + 1), 'supera el tamaño máximo admitido (8 MB)'],
      ['demasiados módulos', json(many().map(name => ({ name }))), 'contiene más de 20000 módulos'],
    ])('índice con %s: los módulos salen de las carpetas', async (_caso, contenido, motivo) => {
      project.put(INDEX, contenido);
      const list = vi.spyOn(FileSystemStorage.prototype, 'listModules');
      const { data } = await project.query();
      expect(list).not.toHaveBeenCalled();
      expect(data).toMatchObject({ fase: 'WORKING', stats: { modules: 1 }, advertencias_archivos: [{ archivo: INDEX, motivo }] });
    });

    it('lifecycle.json con más de 20000 módulos avisa', () => check(LIFECYCLE, [
      ['modules', lifecycle('WORKING', { modules: Object.fromEntries(many().map(name => [name, { state: 'closed' }])) }), /^'modules' contiene más de 20000 módulos$/],
      ['plan', lifecycle('SCOPING', { session: { id: 's', plan: many().map(module => ({ module })) } }), /^'session.plan' contiene más de 20000 módulos$/],
    ]));

    it.each([
      [VIEW, 'routes: []\n'.padEnd(256 * 1024 + 1)], [SELECTORS, '{"selectors":{}}'.padEnd(8 * 1024 * 1024 + 1)],
      [VIEW, Array.from({ length: 2001 }, (_, index) => `k${index}: 1\n`).join('')],
    ])('%s: no se llama al cargador de la vista (%#)', async (archivo, contenido) => {
      project.put(archivo, contenido);
      const view = vi.fn(() => { throw new Error('no debe leerse'); });
      const handler = new StatusHandler({ projectRoots: [project.root], browser: () => Promise.resolve({ disponible: true }), view });
      const { isError, content: [item] } = await handler.execute({ targetPath: project.root });
      const data = JSON.parse(item.type === 'text' ? item.text : '') as Data;
      expect(view).not.toHaveBeenCalled();
      expect([isError ?? false, data.advertencias_archivos.map(entry => [entry.archivo, entry.motivo.endsWith('; la vista se trata como si estuviera vacía')])])
        .toEqual([false, [[archivo, true]]]);
    });

    it.each(['package.json', '.env.example', 'vite.config.ts', 'web/docker-compose.dev.yml'])('%s: no se inspecciona el resto del proyecto', async (archivo) => {
      project.put(archivo, ' '.repeat(8 * 1024 * 1024 + 1));
      const { isError, data } = await project.query();
      expect([isError, data.advertencias_archivos]).toEqual([false, [{ codigo: 'project_scan_skipped', archivo,
        motivo: 'supera el tamaño máximo admitido (8 MB); no se buscan documentos ni servicios del proyecto' }]]);
      expect(data.scan).toMatchObject({ documentos: [], subproyectos: [], servicios: [] });
    });
  });

  it('solo espacios está vacío y una marca BOM no es JSON válido', async () => {
    for (const [archivo, contenido] of [[CONTEXT, VALID_CONTEXT], [ENVIRONMENTS, 'environments: {}\n'], [PROFILES, '{"profiles":[]}'], ...VALID]) {
      // El índice secundario solo se lee sin el principal; `VALID` deja el principal delante.
      if (archivo === '.qa/index.json') rmSync(join(project.root, INDEX), { force: true });
      await check(archivo, [['espacios', ' \n\n', /^está vacío/],
        ...(archivo.endsWith('.json') ? [['BOM', `\ufeff${contenido}`, /^no es JSON válido/] as Row] : []), ['válido', contenido, null]]);
    }
  }, 30_000);

  it('una etiqueta o directiva YAML no reconocida avisa sin que la librería escriba el valor', async () => {
    const emit = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    const IGNORED = /^contiene una etiqueta o directiva YAML no reconocida, que se ignora$/;
    await check(ENVIRONMENTS, [['directiva', '%FOO SECRETO\n---\nenvironments: {}\n', IGNORED],
      ['etiqueta', "default: !foo SECRETO\nenvironments: {qa: {url: 'http://127.0.0.1:9'}}\n", IGNORED]]);
    expect((await project.call()).data.environments).toEqual(['qa']);
    project.put(ENVIRONMENTS, 'environments: {}\n');
    await check(CONTEXT, [['etiqueta', `${VALID_CONTEXT}description: !foo SECRETO\n`, IGNORED]]);
    expect((await project.call()).data).toMatchObject({ context_state: 'available', projectName: 'Tienda' });
    project.put(CONTEXT, VALID_CONTEXT);
    await check(RULES, [['etiqueta', 'rules: [{id: !foo SECRETO}]\n', IGNORED],
      ['clave compuesta', '{[SECRETO]: 1}: 1\nrules: []\n', null]]);
    expect(emit).not.toHaveBeenCalled();
    project.put(RULES, 'rules: []\n');
    await check(VIEW, [['etiqueta', 'storage_state_used: true\nroutes: !foo x\n', /que se ignora; se supone que la vista no usa una sesión guardada$/]]);
  });

  it('un candidato descartado descarta la lista entera', async () => {
    project.put(LIFECYCLE, lifecycle('SCOPING'));
    project.put(CANDIDATES, json({ candidates: [{ nombre: 'Uno', ruta: '/u' }, { nombre: 'Dos', ruta: '/d' }] }));
    expect(json((await project.call()).data.siguiente_accion)).toContain('Uno');
    project.put(CANDIDATES, json({ candidates: [{ nombre: 'Uno', ruta: '/u' }, { nombre: '../a' }] }));
    expect(json((await project.call()).data.siguiente_accion)).not.toContain('Uno');
  });

  it('del informe de sesión solo importa que exista y sea un archivo', async () => {
    const report = '.qa/project/sessions/s1.report.md';
    project.put(LIFECYCLE, lifecycle('WRAP_UP', { session: { id: 's1', plan: [] } }));
    for (const content of ['', '\u0000basura']) {
      project.put(report, content);
      expect((await project.call()).data).toMatchObject({ closure_state: 'closed', advertencias: [] });
    }
    rmSync(join(project.root, report));
    mkdirSync(join(project.root, report));
    expect((await project.call()).data).toMatchObject({ closure_state: 'incomplete', advertencias: [] });
  });

  it('la respuesta solo copia del plan y de sus revisiones los campos validados', async () => {
    const item = { module: 'checkout', name: 'Pago', path: '/', priority: 'high', status: 'planned', acceso: true, flujos: ['pagar'],
      provenance: { source: 'plan', candidate_id: 'c', module_id: 'm' } };
    const session_plan = async (plan: unknown[], id: unknown = 'r') => {
      project.put(LIFECYCLE, lifecycle('SCOPING', { session: { id: 's', plan }, plan_revisions: [{ session_id: 's', id }] }));
      const { data } = await project.query();
      expect(data.advertencias_archivos).toEqual([]);
      return [data.session_plan, data.plan_revision_id];
    };
    expect(await session_plan([item])).toEqual([[item], 'r']);
    expect(await session_plan([{ ...item, otra: { a: 1 }, provenance: { ...item.provenance, otra: [] } }], { a: 1 })).toEqual([[item], undefined]);
    expect(await session_plan([{ module: 'checkout', status: 5, acceso: 'no', flujos: [5], provenance: 'x' }], ['r'])).toEqual([[{ module: 'checkout' }], undefined]);
  });

  describe('estructura hostil', () => {
    const DEEP = /^tiene una estructura demasiado profunda \(más de 100 niveles\)/;
    const LARGE = /^tiene una estructura demasiado grande \(más de 500000 elementos\)/;
    const nested = (levels: number): string => '['.repeat(levels) + ']'.repeat(levels);
    const plan = [{ module: 'checkout', path: '/', priority: 'high', provenance: { source: 'plan' } }];
    const BASES: ReadonlyArray<[archivo: string, base: object]> = [
      ...PHASES.map((phase): [string, object] => [LIFECYCLE, { phase, session: { id: 's', plan, auth: { required: true, roles: ['a'] } },
        modules: { checkout: { state: 'interviewing', accepted_gaps: {} } }, plan_revisions: [{ id: 'r', session_id: 's', plan }], history: [{ from: 'a' }] }]),
      [CONTEXT, { _version: '1', project_name: 'Tienda', roles: [{ name: 'a', source: 'user' }] }],
      [ENVIRONMENTS, { environments: { a: { url: 'http://127.0.0.1:9' } } }], [PROFILES, { profiles: [{ id: 'a' }] }],
      ['.qa/index.json', [{ name: 'checkout' }]], [INDEX, [{ name: 'checkout' }]], [CANDIDATES, { candidates: [{ nombre: 'a', ruta: null, flujos: ['f'] }] }],
      [RULES, { rules: [{ id: 'r' }], category_waivers: [{ view: 'default' }] }],
      [SELECTORS, { selectors: { forms: [{ inputs: [{ name: 'c' }] }], buttons: [{ text: 'b' }] } }], [VIEW, { routes: ['/a'], storage_state_used: true }],
    ];
    /** Un texto por cada objeto o lista del archivo, con `extra` como contenido añadido en ese nivel. */
    const inject = (value: unknown, extra: string): string[] => {
      if (value === null || typeof value !== 'object') return [];
      const entries = Object.entries(value);
      const wrap = (parts: string[]): string => Array.isArray(value) ? `[${parts.join(',')}]` : `{${parts.join(',')}}`;
      const part = ([key, child]: [string, unknown], text = json(child)): string => Array.isArray(value) ? text : `${json(key)}:${text}`;
      return [wrap([...entries.map(entry => part(entry)), part(['zz', null], extra)]), ...entries.flatMap(([key, child], index) =>
        inject(child, extra).map(text => wrap(entries.map((entry, position) => position === index ? part([key, null], text) : part(entry)))))];
    };

    it.each(BASES)('%s: contenido muy anidado añadido en cada nivel (%#)', async (archivo, base) => {
      const yaml = archivo.endsWith('.yaml');
      const depths = yaml ? [150] : [150, 5_000, 20_000];
      await check(archivo, depths.flatMap(depth => inject(base, nested(depth)).map((text, index): Row => [`${depth} niveles, posición ${index}`, text, DEEP])));
      if (yaml) await check(archivo, [['5000 niveles', json(base).replace(/}$/, `,"zz":${nested(5_000)}}`), /^(no es YAML válido|tiene una estructura)/]]);
    }, 60_000);

    it('el tope de profundidad es exacto', () => check(LIFECYCLE, [
      ['100 niveles', `{"phase":"SCOPING","history":${nested(99)}}`, null], ['101 niveles', `{"phase":"SCOPING","history":${nested(100)}}`, DEEP],
      ['100 niveles de objetos', `{"phase":"SCOPING","history":${'{"a":'.repeat(99)}1${'}'.repeat(99)}}`, null],
      ['101 niveles de objetos', `{"phase":"SCOPING","history":${'{"a":'.repeat(100)}1${'}'.repeat(100)}}`, DEEP],
    ]));

    it.each(BASES.slice(3).filter(([archivo]) => archivo.endsWith('.json')))('%s: una lista enorme', async (archivo, base) => {
      const large = `[${'0,'.repeat(500_000)}0]`;
      await check(archivo, [['lista enorme', inject(base, large)[0], LARGE]]);
    }, 30_000);

    it.each([CONTEXT, ENVIRONMENTS, RULES, VIEW])('%s: ciclos y expansión de alias', async (archivo) => {
      const nines = (name: string): string => `[${Array.from({ length: 9 }, () => `*${name}`).join(', ')}]`;
      await check(archivo, [
        ['ciclo en la raíz', '&c\nzz: *c\n', DEEP], ['ciclo anidado', 'zz: &c [{a: *c}]\n', DEEP], ['fusión cíclica', 'zz: &c {a: {<<: *c}}\n', /./],
        ['conjunto anidado', `zz: !!set {? ${nested(150)}}\n`, DEEP], ['mapa ordenado anidado', `zz: !!omap [a: ${nested(150)}]\n`, DEEP],
        ['alias repetidos', `a: &a [${'0,'.repeat(20_000)}0]\nzz: [${Array.from({ length: 40 }, () => '*a').join(', ')}]\n`, LARGE],
        ['alias exponenciales', `a: &a [x, x, x, x, x, x, x, x, x]\nb: &b ${nines('a')}\nc: &c ${nines('b')}\nd: &d ${nines('c')}\nzz: ${nines('d')}\n`, /^no es YAML válido/],
      ]);
    }, 60_000);
  });

  describe('mutación sistemática', () => {
    type Path = readonly string[];
    const paths = (value: unknown, path: Path = []): Path[] => [path,
      ...(value !== null && typeof value === 'object' ? Object.entries(value).flatMap(([key, child]) => paths(child, [...path, key])) : [])];
    const replace = (value: unknown, [key, ...rest]: Path, next: unknown): unknown => {
      if (key === undefined) return next;
      const copy = (Array.isArray(value) ? [...(value as unknown[])] : { ...(value as object) }) as Record<string, unknown>;
      copy[key] = replace(copy[key], rest, next);
      return copy;
    };
    const wrong = [null, 5, 'texto', true, [], {}, '', '../x', [null], { a: 1 }, undefined];
    const item = (module: string) => ({ module, name: module, path: `/${module}`, priority: 'high', status: 'planned', acceso: false,
      flujos: ['pagar'], provenance: { source: 'plan', candidate_id: 'c' } });
    const state = (phase: string, auth: Record<string, unknown>, plan = [item('checkout')]) => ({
      _version: '1', phase, session: { id: 's1', started_at: 'x', plan, auth },
      modules: { checkout: { state: 'interviewing', updated_at: 'x', accepted_gaps: { reason: 'x', categories: ['actor'], deferred_rules: ['r'] } },
        ventas: { state: phase === 'WORKING' ? 'planned' : 'waived', waived_reason: 'x', updated_at: 'x' } },
      plan_revisions: [{ id: 'r1', session_id: 's1', recorded_at: 'x', plan: [] }], history: [{ from: 'a', to: 'b', at: 'x', reason: 'x', module: 'checkout' }],
    });
    const required = { required: true, method: 'handoff', source: 'user', profile: 'admin', roles: ['admin'] };
    const isPublic = { required: false, source: 'user', profile: 'admin', method: 'handoff', roles: ['admin'] };
    const complete = { _version: '1', project_name: 'Tienda', objective: 'Vender productos a clientes finales', objective_source: 'user',
      roles: [{ name: 'admin', source: 'user' }, { name: 'operador', source: 'user' }], critical_flows: [{ name: 'pagar', description: 'd', source: 'user' }],
      source_of_truth: { type: 'notes', declared: true, notes: 'n', ref: 'PRD.md', source: 'user' }, base_url: 'http://127.0.0.1:9' };
    const environments = { _version: '1', default: 'local', environments: { local: { url: 'http://127.0.0.1:9', browser_mode: 'headless' } } };
    const profiles = { _version: '1', profiles: [{ id: 'admin', role: 'admin', env: 'local', verified: true, login_origin: 'http://127.0.0.1:9', verified_route: '/x' }] };
    const candidates = { candidates: [{ id: 'c1', nombre: 'Uno', ruta: '/u', flujos: ['f'] }, { id: 'c2', nombre: 'Dos', ruta: '/d', flujos: [] }] };
    const rules = { rules: [{ id: 'r1', description: 'una regla', view: 'default', category: 'campo', status: 'inferred', source: 'dom', field: 'c' }],
      category_waivers: [{ view: 'default', category: 'actor', reason: 'no aplica a este módulo' }] };
    const selectors = { selectors: { forms: [{ id: 'f', selector: 'form', inputs: [{ key: 'c', name: 'c', id: 'c', type: 'text', label: 'L', required: true,
      minlength: 1, maxlength: 5, pattern: 'x' }] }], buttons: [{ key: 'b', text: 'Pagar', selector: '#b' }] } };
    const view = { routes: ['/checkout'], storage_state_used: true };
    const seed = (phase: string, auth = required, plan?: ReturnType<typeof item>[]): void => {
      const files: Array<[string, unknown]> = [[LIFECYCLE, state(phase, auth, plan)], [CONTEXT, complete], [ENVIRONMENTS, environments], [PROFILES, profiles],
        [RULES, rules], [SELECTORS, selectors], [VIEW, view]];
      for (const [archivo, value] of files) project.put(archivo, json(value));
    };

    /** Ninguna mutación falla, llega a la red de seguridad ni cambia la fase sin avisar del archivo mutado. */
    const mutate = async (archivo: string, base: unknown, only: (path: Path) => boolean = () => true): Promise<number> => {
      project.put(archivo, json(base));
      const initial = await askFor(archivo)();
      expect(initial).toMatchObject({ isError: false, data: { status: 'success', advertencias_archivos: [] } });
      const failures: unknown[] = [];
      let total = 0;
      for (const path of paths(base).filter(only)) for (const value of wrong) {
        if (!path.length && value === undefined) continue;
        project.put(archivo, json(replace(base, path, value)));
        const { isError, data } = await askFor(archivo)();
        const avisos = data.advertencias_archivos ?? [];
        total += 1;
        if (isError || data.status !== 'success' || avisos.some(aviso => aviso.archivo !== archivo || aviso.codigo === NET) ||
          (!avisos.length && data.fase !== initial.data.fase)) {
          failures.push({ path: path.join('.'), value, code: data.code, fase: data.fase, avisos });
        }
      }
      expect(failures).toEqual([]);
      project.put(archivo, json(base));
      return total;
    };

    it.each(PHASES)('lifecycle.json en %s', async (phase) => {
      seed(phase);
      expect(await mutate(LIFECYCLE, state(phase, required))).toBe(582);
    }, 300_000);

    it.each([
      ['sin login', 'SCOPING', isPublic, undefined, 220], ['plan vacío', 'SCOPING', required, [], 88], ['onboarding completo sin login', 'ONBOARDING', isPublic, undefined, 220],
    ])('session.auth y plan: %s', async (_caso, phase, auth, plan, total) => {
      seed(phase, auth, plan);
      expect(await mutate(LIFECYCLE, state(phase, auth, plan), ([first, second]) => first === 'session' && (second === 'plan' || second === 'auth'))).toBe(total);
    }, 120_000);

    it.each([
      [CONTEXT, complete, 'ONBOARDING', 263], [ENVIRONMENTS, environments, 'ONBOARDING', 76], [PROFILES, profiles, 'SCOPING', 109],
      [RULES, rules, 'WORKING', 164], [SELECTORS, selectors, 'WORKING', 241], [VIEW, view, 'WORKING', 43], [INDEX, [{ name: 'checkout' }, { name: 'ventas' }], 'WORKING', 54],
    ])('%s', async (archivo, base, phase, total) => {
      seed(phase);
      expect(await mutate(archivo, base)).toBe(total);
    }, 120_000);

    it('module-candidates.json', async () => {
      seed('SCOPING', required, []);
      // Los nombres vacíos o repetidos los rechaza el validador de preguntas, que solo lanza bajo vitest.
      const lifecycleBase = state('ONBOARDING', required, []);
      project.put(LIFECYCLE, json(lifecycleBase));
      project.put(CONTEXT, VALID_CONTEXT);
      expect(await mutate(CANDIDATES, candidates)).toBe(142);
    }, 120_000);
  });

  describe('red de seguridad', () => {
    type Dependencies = ConstructorParameters<typeof StatusHandler>[0];
    const run = async (overrides: Partial<Dependencies> = {}) => {
      const handler = new StatusHandler({ projectRoots: [project.root], browser: () => Promise.resolve({ disponible: true }),
        view: (_root, module, view, route) => ({ module, view, route, forms: [], buttons: [] }), ...overrides });
      const response = await handler.execute({ targetPath: project.root });
      const [content] = response.content;
      if (content.type !== 'text') throw new Error('Expected text');
      return { isError: response.isError ?? false, data: JSON.parse(content.text) as Data };
    };
    const MOTIVO = 'contiene datos que no se pueden interpretar';
    const degraded = (archivo: string, fase: string) => ({ isError: false, data: {
      status: 'success', fase, projectName: 'Tienda', environments: ['qa'], advertencias: [NET],
      advertencias_archivos: [{ codigo: NET, archivo, motivo: MOTIVO }],
      siguiente_accion: { tipo: 'trabajo', tool: 'qap_status' },
    } });
    beforeEach(() => project.put(ENVIRONMENTS, "default: qa\nenvironments: {qa: {url: 'http://127.0.0.1:9'}}\n"));

    it('un fallo al interpretar un módulo degrada, nombra el módulo y no propone un paso de la fase', async () => {
      expect(await run({ view: () => { throw new TypeError('SECRETO'); } })).toMatchObject(degraded('.qa/modules/checkout', 'WORKING'));
    });

    it('un fallo al deducir la fase o al elegir la guía degrada con el aviso genérico', async () => {
      const list = vi.spyOn(FileSystemStorage.prototype, 'listModules').mockRejectedValue(new Error('SECRETO'));
      expect(await run()).toMatchObject(degraded('.qa/project', 'ONBOARDING'));
      list.mockRestore();
      // Bajo vitest el validador de preguntas lanza con opciones repetidas: un fallo real dentro de la guía.
      project.put(LIFECYCLE, lifecycle('SCOPING'));
      project.put(CANDIDATES, json({ candidates: [{ id: 'x', nombre: 'a' }, { id: 'x', nombre: 'b' }] }));
      expect(await run()).toMatchObject(degraded('.qa/project', 'SCOPING'));
    });

    // Con el servidor de prueba no se llega al manejador; con el ejecutable lo comprueba status-command.test.ts.
    const lastDiagnostic = (): Record<string, unknown> => {
      const log = join(process.env.QAP_MCP_HOST_DATA_DIR ?? join(homedir(), '.qap'), 'diagnostics', 'technical_errors.log');
      return JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1) ?? '') as Record<string, unknown>;
    };
    it.each([
      [new TypeError("Cannot read properties of null (reading 'id')"), 'TypeError', "Cannot read properties of null (reading 'id')"],
      [new TypeError("Cannot create property 'x' on string 'SECRETO'"), 'TypeError', "Cannot create property 'x' on string"],
      [new TypeError("Cannot use 'in' operator to search for 'x' in SECRETO"), 'TypeError', "Cannot use 'in' operator"],
      [new SyntaxError('Unexpected token S, "SECRETO" is not valid JSON'), 'SyntaxError', 'mensaje omitido: puede citar el archivo'],
    ])('el error original queda en el registro técnico del host sin valores del archivo: %s', async (error, name, message) => {
      await run({ view: () => { throw error; } });
      expect(lastDiagnostic()).toMatchObject({ event: 'project_state_interpretation_failed', tool: 'qap_status', targetPath: project.root,
        implicated: '.qa/modules/checkout', error: { name, message, stack: expect.stringMatching(/^\s+at /) as string } });
      expect(json(lastDiagnostic())).not.toContain('SECRETO');
    });

    it('un fallo al serializar la respuesta degrada y conserva lo que se pudo leer', async () => {
      const stringify = JSON.stringify;
      vi.spyOn(JSON, 'stringify').mockImplementation((value: unknown, ...rest: unknown[]) => {
        if (value !== null && typeof value === 'object' && 'session_plan' in value) throw new RangeError('Maximum call stack size exceeded');
        return Reflect.apply(stringify, JSON, [value, ...rest]) as string;
      });
      expect(await run()).toMatchObject(degraded('.qa/project', 'WORKING'));
    });

    it('más de 20 000 entradas en .qa/ bloquean con la causa, la carpeta y el límite', async () => {
      project.put('.qa/executions/evidencias/a.png', '');
      await run();
      const others = readdirSync(join(project.root, '.qa'), { recursive: true }).length - 1;
      shortcuts.crowded = 20_000 - others;
      expect((await run()).data).toMatchObject({ status: 'success', advertencias: [] });
      shortcuts.crowded += 1;
      expect(await run()).toMatchObject({ isError: true, data: { status: 'blocked', code: 'project_entry_limit_exceeded',
        razon: '.qa/ contiene más de 20000 archivos y carpetas; la mayoría está en .qa/executions' } });
    });

    it('un error de la comprobación de enlaces que no es el límite no se convierte en otro', async () => {
      Object.assign(shortcuts, { repeated: false });
      mkdirSync(join(project.root, 'fuera'));
      symlinkSync(join(project.root, 'fuera'), join(project.root, '.qa/modules/enlace'), 'junction');
      await expect(run()).rejects.toMatchObject({ code: 'invalid_arguments' });
    });

    it('profiles.json como enlace duro no se puede usar', async () => {
      project.put('perfiles.json', '{"profiles":[]}');
      mkdirSync(dirname(join(project.root, PROFILES)), { recursive: true });
      linkSync(join(project.root, 'perfiles.json'), join(project.root, PROFILES));
      expect((await run()).data.advertencias_archivos).toEqual([
        { codigo: 'legacy_profiles_unreadable', archivo: PROFILES, motivo: 'no se puede usar' }]);
    });

    it.each(['.qa/modules', '.qa/executions'])('un archivo en el lugar de %s avisa', async (archivo) => {
      rmSync(join(project.root, archivo), { recursive: true, force: true });
      project.put(archivo, 'x');
      expect((await run()).data).toMatchObject({ stats: { modules: archivo === '.qa/modules' ? 0 : 1, executions: 0 },
        advertencias_archivos: [{ codigo: NET, archivo, motivo: 'no es una carpeta legible' }] });
    });

    it('no traga un bloqueo que aparece dentro: McpToolError', async () => {
      const error = new McpToolError('invalid_arguments');
      await expect(run({ view: () => { throw error; } })).rejects.toBe(error);
    });

    // Relanzados, el despachador los reduciría a `execution_failed`: se responden con su propio código.
    it.each([
      new ProjectOperationError('project_storage_busy'), new ApplicationServiceError('capability_access_revoked', 'x'),
    ])('no traga un bloqueo que aparece dentro y conserva su código: $name $code', async (error) => {
      const { isError, data } = await run({ view: () => { throw error; } });
      expect({ isError, data }).toMatchObject({ isError: true, data: { status: 'blocked', code: error.code } });
      expect(data).not.toHaveProperty('fase');
    });

    it.each(['findActiveProjectByRoot', 'getTombstoneByRoot'] as const)('no traga un fallo del host: %s', async (method) => {
      const { service } = testHost();
      const error = new Error('SQLITE_BUSY');
      vi.spyOn(service, method).mockImplementation(() => { throw error; });
      const { isError, data } = await run({ applicationService: service });
      expect({ isError, data }).toMatchObject({ isError: true, data: { status: 'blocked', code: 'project_state_unreadable', razon: 'error inesperado (Error)' } });
      expect(data).not.toHaveProperty('fase');
      expect(lastDiagnostic()).toMatchObject({ event: 'project_state_unreadable', error: { name: 'Error', stack: expect.stringMatching(/^\s+at /) as string } });
    });

    describe('envoltura de último nivel', () => {
      const system = (code: string, path?: string) => Object.assign(new Error(`${code}: denied, scandir`), { code, syscall: 'scandir', ...(path ? { path } : {}) });
      it.each(['EPERM', 'EACCES', 'ENOENT', 'EISDIR', 'EMFILE'])('%s: bloqueo con el código del sistema y la ruta relativa', async (code) => {
        const { service } = testHost();
        vi.spyOn(service, 'findActiveProjectByRoot').mockImplementation(() => { throw system(code, join(project.root, '.qa', 'reports')); });
        expect(await run({ applicationService: service })).toMatchObject({ isError: true, data: { status: 'blocked', code: 'project_state_unreadable', razon: `${code} en .qa/reports` } });
      });

      it.each([
        ['fuera del proyecto', () => system('EPERM', join(tmpdir(), 'ajena')), 'EPERM'], ['sin ruta', () => system('EPERM'), 'EPERM'],
        ['sin código', () => new TypeError('SECRETO'), 'error inesperado (TypeError)'],
      ])('%s: la causa no muestra la ruta ajena ni el mensaje', async (_caso, make, razon) => {
        const { service } = testHost();
        vi.spyOn(service, 'findActiveProjectByRoot').mockImplementation(() => { throw make(); });
        const { data } = await run({ applicationService: service });
        expect(data).toMatchObject({ code: 'project_state_unreadable', razon });
        expect(json(data)).not.toMatch(/SECRETO|ajena/);
      });
    });
  });
});

describe('lo que bloquea sigue bloqueando aunque lifecycle.json esté mal formado', () => {
  let project: Awaited<ReturnType<typeof openProject>>;
  beforeEach(async () => {
    project = await openProject(true);
    project.put(LIFECYCLE, lifecycle('SCOPING', { session: { id: 's', plan: [], auth: { required: true, profile: 5 } } }));
    expect(await project.call()).toMatchObject({ isError: false, data: { status: 'success',
      advertencias: ['legacy_lifecycle_unreadable_or_incompatible'] } });
  });
  afterEach(() => project.close());

  it('raíz sin autorizar', async () => {
    const other = realpathSync(mkdtempSync(join(tmpdir(), 'qap-otra-')));
    const { data } = await project.call('qap_status', { targetPath: other });
    rmSync(other, { recursive: true, force: true });
    expect(data).toMatchObject({ status: 'blocked' });
  });

  it('enlace dentro de .qa/', async () => {
    mkdirSync(join(project.root, 'fuera'));
    symlinkSync(join(project.root, 'fuera'), join(project.root, '.qa/modules/enlace'), 'junction');
    const { isError, data } = await project.call();
    expect(data).not.toHaveProperty('fase');
    expect(isError || data.status === 'blocked').toBe(true);
  });

  it('proyecto borrado', async () => {
    const project_id = (await project.call()).data.project_id as string;
    const preview = (await project.call('qap_project', { action: 'delete_preview', project_id, targetPath: undefined })).data;
    const confirmation_token = preview.confirmation_token ?? (preview.preview as Record<string, unknown> | undefined)?.confirmation_token;
    expect((await project.call('qap_project', { action: 'delete_confirm', project_id, confirmation_token, decision: 'confirm_delete', targetPath: undefined })).data)
      .toMatchObject({ status: 'deleted' });
    // El borrado también revoca la autorización de este host de prueba; el código que ve el usuario lo fija status-command.test.ts.
    const { data } = await project.call();
    expect(data).toMatchObject({ status: 'blocked' });
    expect(data).not.toHaveProperty('fase');
  }, 30_000);

  it('almacenamiento ocupado', async () => {
    const release = acquireProjectOperation(testHost().directory);
    try {
      expect((await project.call()).data).toMatchObject({ status: 'blocked', code: 'project_storage_busy' });
    } finally { release(); }
  }, 20_000);
});
