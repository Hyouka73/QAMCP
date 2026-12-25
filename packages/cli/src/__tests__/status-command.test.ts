import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { ProcessingBudget } from '@qap/engine';
import { acquireProjectOperation, callLocalQapTool, resetHostDirectory, withLocalQapClient } from '@qap/mcp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ExitCode, type CliError } from '../errors.js';
import { ParseBudget } from '../lib/project-tool.js';
import { createProgram } from '../program.js';

import { authorizeProject, makeProject } from './helpers/authorized-project.js';

// Espía sobre el cliente real: las llamadas llegan al servidor de @qap/mcp.
vi.mock('@qap/mcp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@qap/mcp')>();
  return { ...actual, callLocalQapTool: vi.fn(actual.callLocalQapTool) };
});

const call = vi.mocked(callLocalQapTool);

describe('qap status (cliente de qap_status)', () => {
  let root: string;
  let original: string;
  let log: ReturnType<typeof vi.spyOn>;

  const write = (relative: string, content: string): void => {
    const file = join(root, '.qa', ...relative.split('/'));
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, content);
  };
  const seedProject = (): void => {
    write('project/context.yaml',
      "_version: '1'\nproject_name: Tienda\ndescription: d\ntech_stack: []\nbase_url: http://localhost:3000\n");
    write('project/environments.yaml',
      "_version: '1'\ndefault: staging\nenvironments:\n  local:\n    url: http://localhost:3000\n  staging:\n    url: http://localhost:4000\n");
    write('modules/checkout/context.yaml', 'objective: pagar\nroutes:\n  - /checkout\n  - /pago\n');
  };
  const status = (...args: string[]) => createProgram().parseAsync(['status', ...args], { from: 'user' });
  const output = (): string => log.mock.calls.map((entry: unknown[]) => entry.join(' ')).join('\n');

  beforeEach(() => {
    original = process.cwd();
    root = makeProject('qap-status-');
    process.chdir(root);
    call.mockClear();
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    process.chdir(original);
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it('obtiene la cabecera de qap_status y conserva la tabla de módulos', async () => {
    seedProject();
    authorizeProject(root);

    await status();

    expect(call.mock.calls.map(([, tool, args]) => [tool, args])).toEqual([['qap_status', { targetPath: root }]]);
    expect(output()).toContain('Proyecto: Tienda');
    expect(output()).toContain('Entorno por defecto: staging');
    expect(output()).toContain('Perfiles de autenticacion: Ninguno');
    expect(output()).toMatch(/│ checkout\s+│ 2\s+│ 0\s+│ 0\s+│/);
  }, 30_000);

  it('muestra los datos que devuelve la herramienta, no una lectura propia', async () => {
    seedProject();
    call.mockResolvedValueOnce({ isError: false, payload: {
      status: 'success', projectName: 'Nombre del servidor', stats: { authProfiles: 3 }, advertencias: [],
    } });

    await status();

    expect(output()).toContain('Proyecto: Nombre del servidor');
    expect(output()).toContain('Perfiles de autenticacion registrados: 3');
  });

  it('avisa si la configuración o los perfiles son ilegibles', async () => {
    seedProject();
    write('project/context.yaml', 'project_name: [sin cerrar');
    write('project/auth/profiles.json', '{');
    authorizeProject(root);

    await status();

    expect(output()).toContain('Error al leer la configuracion del proyecto.');
    expect(output()).toContain('Perfiles de autenticacion: Error de lectura');
    expect(output()).not.toContain('Proyecto: ');
  }, 30_000);

  describe('en ONBOARDING, recién creado con qap init y sin módulos', () => {
    const NO_MODULES = 'No se encontraron módulos en .qa/modules/.';
    const valid = "_version: '1'\nproject_name: Tienda\n";
    const init = async (): Promise<void> => {
      writeFileSync(join(root, 'init.json'), JSON.stringify({ _version: '1', projectName: 'Tienda', environments: ['local'] }));
      await createProgram().parseAsync(['init', '--config', 'init.json'], { from: 'user' });
      authorizeProject(root);
      log.mockClear();
    };
    const lines = (): string[] => output().split('\n').filter((line) => /^(Aviso|Error|Proyecto|Entorno|Perfiles)/.test(line));

    it.each([
      { caso: 'YAML roto', contenido: 'project_name: [sin cerrar', motivo: 'no es YAML válido', nombre: undefined },
      { caso: 'archivo vacío', contenido: '', motivo: 'está vacío', nombre: undefined },
      { caso: 'clave extra', contenido: `${valid}extra: 1\n`,
        motivo: "no cumple el esquema: Propiedad no permitida 'extra' en '(root)'", nombre: 'Tienda' },
      { caso: 'sin _version', contenido: 'project_name: Tienda\n',
        motivo: "no cumple el esquema: Falta el campo requerido '_version'", nombre: 'Tienda' },
    ])('context.yaml con $caso: avisa y muestra el resto', async ({ contenido, motivo, nombre }) => {
      await init();
      write('project/context.yaml', contenido);

      await expect(status()).resolves.toBeDefined();

      expect(lines()).toEqual([
        'Proyecto inicializado correctamente.',
        'Error al leer la configuracion del proyecto.',
        `Aviso: .qa/project/context.yaml ${motivo}.`,
        ...(nombre ? [`Proyecto: ${nombre}`] : []),
        'Entorno por defecto: local',
        'Perfiles de autenticacion: Ninguno',
      ]);
      expect(output()).toContain('=== Estado General del Proyecto QA ===');
      expect(output()).toContain(NO_MODULES);
      expect(output()).not.toContain('execution_failed');
    }, 30_000);

    it('avisa de environments.yaml y lifecycle.json corruptos y conserva el nombre', async () => {
      await init();
      write('project/environments.yaml', 'default: [sin cerrar');
      write('project/lifecycle.json', 'null');

      await status();

      expect(lines()).toEqual([
        'Proyecto inicializado correctamente.',
        'Error al leer la configuracion del proyecto.',
        'Aviso: .qa/project/environments.yaml no es YAML válido.',
        'Aviso: .qa/project/lifecycle.json no contiene un objeto.',
        'Proyecto: Tienda',
        'Entorno por defecto: Error de lectura',
        'Perfiles de autenticacion: Ninguno',
      ]);
      expect(output()).toContain(NO_MODULES);
    }, 30_000);

    it.each([
      ['YAML roto', 'project_name: [sin cerrar', 'Aviso: .qa/project/context.yaml no es YAML válido.'],
      ['clave extra', `${valid}extra: 1\n`, "Aviso: .qa/project/context.yaml no cumple el esquema: Propiedad no permitida 'extra'"],
    ])('el ejecutable termina con código 0 con %s', async (_caso, contenido, aviso) => {
      await init();
      write('project/context.yaml', contenido);
      const entrypoint = fileURLToPath(new URL('../../dist/entrypoint.js', import.meta.url));

      const result = spawnSync(process.execPath, [entrypoint, 'status'], {
        cwd: root, encoding: 'utf8', env: { ...process.env, QAP_DISABLE_INTERACTIVE_AUTH: '1' },
      });

      expect(result.stdout).toContain(aviso);
      expect(result.stdout).toContain(NO_MODULES);
      expect(result.stdout + result.stderr).not.toContain('execution_failed');
      expect(result.status).toBe(0);
    }, 60_000);
  });

  it('un índice de módulos con nombres que no son texto no aborta la tabla', async () => {
    seedProject();
    write('modules/index.json', '[{"name":7}]');
    authorizeProject(root);

    await status();

    expect(output()).toContain("Aviso: .qa/modules/index.json no es una lista de módulos con 'name' válido.");
    expect(output()).toMatch(/│ 7\s+│ ERROR/);
  }, 30_000);

  describe('archivos mal formados con el comando real', () => {
    const NO_FORMS = 'la vista se trata como si no tuviera formularios ni botones';
    const SELECTORS = 'modules/checkout/views/default/selectors.json';
    const NOT_INDEX = "no es una lista de módulos con 'name' válido";
    const run = () => spawnSync(process.execPath, [fileURLToPath(new URL('../../dist/entrypoint.js', import.meta.url)), 'status'], {
      cwd: root, encoding: 'utf8', env: { ...process.env, QAP_DISABLE_INTERACTIVE_AUTH: '1' },
    });

    it.each([
      [SELECTORS, '{', `no es JSON válido; ${NO_FORMS}`, 'staging'],
      [SELECTORS, '', `está vacío; ${NO_FORMS}`, 'staging'],
      [SELECTORS, '{"forms": 5}', `'selectors' no es un objeto; ${NO_FORMS}`, 'staging'],
      ['index.json', '{}', NOT_INDEX, 'staging'],
      ['index.json', '[null]', NOT_INDEX, 'staging'],
      ['index.json', '[{"name":7}]', NOT_INDEX, 'staging'],
      ['index.json', '[{"name":"../a"}]', NOT_INDEX, 'staging'],
      ['project/environments.yaml', "_version: '1'\ndefault: {a: 1}\nenvironments: {}\n", "'default' no es un texto", 'no válido'],
    ])('%s con %j: código 0 y aviso', (archivo, contenido, motivo, entorno) => {
      seedProject();
      write(archivo, contenido);
      authorizeProject(root);

      const result = run();

      expect(result.stdout.split('\n').filter((line) => line.startsWith('Aviso'))).toEqual([`Aviso: .qa/${archivo} ${motivo}.`]);
      expect(result.stdout).toContain(`Entorno por defecto: ${entorno}\n`);
      expect(result.stdout).toMatch(/│ checkout\s+│ 2\s+│ 0\s+│ 0\s+│/);
      expect(result.stdout + result.stderr).not.toMatch(/\[object Object\]|execution_failed/);
      expect(result.status).toBe(0);
    }, 60_000);

    it('un índice con nombres que son objetos o rutas muestra filas ERROR y no sigue la ruta', () => {
      seedProject();
      write('modules/index.json', '[{"name":{"a":1}},{"name":"../modules/checkout"}]');
      authorizeProject(root);

      const result = run();

      expect(result.stdout).toContain(`Aviso: .qa/modules/index.json ${NOT_INDEX}.`);
      expect(result.stdout).toMatch(/│ \(no válido\)\s+│ ERROR/);
      expect(result.stdout).toMatch(/│ \.\.\/modules\/checkout\s+│ ERROR/);
      expect(result.stdout).not.toContain('[object Object]');
      expect(result.status).toBe(0);
    }, 60_000);
  });

  it('sin autorización del host falla con UNAVAILABLE y no escribe en el proyecto', async () => {
    seedProject();
    const before = readdirSync(join(root, '.qa'), { recursive: true });

    await expect(status()).rejects.toMatchObject({
      exitCode: ExitCode.UNAVAILABLE,
      message: expect.stringMatching(/^workspace_persistent_authority_required[\s\S]*qap-authorize-workspace\.mjs/) as string,
    });
    expect(readdirSync(join(root, '.qa'), { recursive: true })).toEqual(before);
  }, 30_000);

  it.each([
    ['ausente', () => rmSync(join(root, '.qa/modules/checkout'), { recursive: true }), 'module_not_found: El módulo'],
    ['con context.yaml roto', () => write('modules/checkout/context.yaml', 'a: [SECRETO'), 'project_file_invalid: .qa/modules/checkout/context.yaml no es YAML válido.'],
    ['con context.yaml vacío', () => write('modules/checkout/context.yaml', ''), 'project_file_invalid: .qa/modules/checkout/context.yaml está vacío.'],
    ['con context.yaml enorme', () => write('modules/checkout/context.yaml', 'a: 1\n'.padEnd(262_145)), 'project_file_invalid: .qa/modules/checkout/context.yaml supera el tamaño máximo admitido (256 KB).'],
  ])('status <module> con el módulo %s termina con código 65', async (_caso, prepare, message) => {
    seedProject();
    prepare();
    const error = await status('checkout').then(() => undefined, (reason: unknown) => reason as CliError);
    expect([error?.exitCode, error?.message.slice(0, message.length)]).toEqual([ExitCode.DATA_ERROR, message]);
  });

  it.each([
    ['50 alias', `zz: &e SECRETO\nzy: [${Array(50).fill('*e').join(', ')}]\n`],
    ['100 000 niveles', `zz: ${'['.repeat(100_000)}${']'.repeat(100_000)}\n`],
  ])('un YAML con %s supera un límite: no se da por mal escrito ni se ignora en silencio', async (_caso, content) => {
    const problem = 'anida o repite con alias demasiados elementos para analizarlo.';
    seedProject();
    write('modules/checkout/tests/TC-9.yaml', content);
    await status('checkout');
    expect(output()).toContain(`Aviso: .qa/modules/checkout/tests/TC-9.yaml ${problem}`);
    write('modules/checkout/context.yaml', content);
    await expect(status('checkout')).rejects.toMatchObject({ exitCode: ExitCode.DATA_ERROR, message: `project_file_invalid: .qa/modules/checkout/context.yaml ${problem}` });
  });

  it('status <module> no necesita selectors.json', async () => {
    seedProject();
    await status('checkout');
    expect(output()).toMatch(/Selectors Registrados\s+│ 0/);
  });

  describe('permiso no vigente en la primera llamada', () => {
    const revoked = { isError: true, payload: { status: 'blocked', code: 'capability_access_revoked', mensaje: 'Renueva el acceso.' } };
    it('repite la consulta una vez y muestra su resultado', async () => {
      seedProject();
      call.mockResolvedValueOnce(revoked).mockResolvedValueOnce({ isError: false, payload: { status: 'success', projectName: 'Segunda' } });
      await status();
      expect(call).toHaveBeenCalledTimes(2);
      expect(output()).toContain('Proyecto: Segunda');
    });
    it('un permiso revocado de verdad se sigue mostrando, sin más intentos', async () => {
      seedProject();
      call.mockResolvedValueOnce(revoked).mockResolvedValueOnce(revoked);
      await expect(status()).rejects.toMatchObject({ exitCode: ExitCode.UNAVAILABLE, message: 'capability_access_revoked: Renueva el acceso.' });
      expect(call).toHaveBeenCalledTimes(2);
    });
  });

  it.each([
    ['execution_failed', 'mcp_tool_failed: qap_status terminó con un fallo no previsto (execution_failed).'],
    ['codigo_nuevo', 'mcp_tool_failed: qap_status terminó con un fallo no previsto (codigo_nuevo).'],
    ['project_state_unreadable', 'project_state_unreadable: EPERM en .qa/reports'],
  ])('una respuesta bloqueada con %s termina con un código de la lista', async (code, message) => {
    seedProject();
    call.mockResolvedValueOnce({ isError: true, payload: { status: 'blocked', code, razon: 'EPERM en .qa/reports' } });
    const error = await status().then(() => undefined, (reason: unknown) => reason as CliError);
    expect([error?.exitCode, error?.message.split('\n')[0]]).toEqual([ExitCode.UNAVAILABLE, message]);
  });

  it.each([
    [() => Object.assign(new Error('SECRETO'), { code: 'EPERM', path: join(root, '.qa', 'modules') }), 'project_files_unusable: EPERM en .qa/modules'],
    [() => Object.assign(new Error('SECRETO'), { code: 'ELOCKED' }), 'project_files_unusable: ELOCKED'],
    [() => Object.assign(new Error('SECRETO'), { code: 'project_storage_busy' }), 'project_storage_busy: otro proceso de QAP está usando el almacenamiento'],
    [() => new TypeError('SECRETO'), 'unexpected_error: error interno (TypeError). Repite con --debug para ver el detalle.'],
  ])('un error sin tipar se convierte en uno de la lista sin mostrar su mensaje (%#)', async (make, message) => {
    seedProject();
    call.mockRejectedValueOnce(make());
    const error = await status().then(() => undefined, (reason: unknown) => reason as CliError);
    expect([error?.exitCode, error?.message.split('\n')[0]]).toEqual([ExitCode.UNAVAILABLE, message]);
    expect(error?.message).not.toContain('SECRETO');
  });

  it('una carpeta sin inicializar no invoca el MCP ni queda inicializada', async () => {
    await status();

    expect(output()).toContain('El proyecto no esta inicializado');
    expect(call).not.toHaveBeenCalled();
    expect(existsSync(join(root, '.qa'))).toBe(false);
  });

  it('un proyecto con solo qa.config.json conserva la lectura local', async () => {
    write('project/qa.config.json', JSON.stringify({ name: 'Historico', defaultEnv: 'qa' }));

    await status();

    expect(output()).toContain('Proyecto: Historico');
    expect(output()).toContain('Entorno por defecto: qa');
    expect(call).not.toHaveBeenCalled();
    expect(existsSync(join(root, '.qa', 'project', 'context.yaml'))).toBe(false);
  });

  it('qa.config.json y perfiles con valores que no son texto no imprimen objetos', async () => {
    write('project/qa.config.json', '{"name":{"a":1},"defaultEnv":{"a":1}}');
    write('project/auth/profiles.json', '{"profiles":5}');

    await status();

    expect(output()).toContain('Proyecto: no válido');
    expect(output()).toContain('Entorno por defecto: no válido');
    expect(output()).toContain('Perfiles de autenticacion: Error de lectura');
    expect(output()).not.toContain('[object Object]');
  });

  it('status <module> sigue siendo local', async () => {
    seedProject();
    write('modules/checkout/selectors.json', JSON.stringify({ selectors: { pagar: '#pagar' }, metadata: { generated_at: '', source: 'prueba' } }));

    await status('checkout');

    expect(output()).toMatch(/Rutas Mapeadas\s+│ 2/);
    expect(output()).toMatch(/Selectors Registrados\s+│ 1/);
    expect(call).not.toHaveBeenCalled();
  });

  /** Comprueba lo que imprime el comando según "Archivos corruptos en `qap status`" de docs/mcp-unification.md. */
  describe('especificación de lo que imprime con archivos corruptos', () => {
    const ERROR = 'Error al leer la configuracion del proyecto.';
    const PROFILES_ERROR = 'Perfiles de autenticacion: Error de lectura';
    const FULL = /│ checkout\s+│ 2\s+│ 0\s+│ 0\s+│/;
    const FAILED = /│ checkout\s+│ ERROR\s+│ ERROR\s+│ ERROR\s+│/;
    const routes = (count: number): RegExp => new RegExp(`│ checkout\\s+│ ${count}\\s+│ 0\\s+│ 0\\s+│`);
    const VIEW = 'modules/checkout/views/default/context.yaml';
    const MODULE = 'modules/checkout/context.yaml';
    const DIRECTORY = null;
    type Content = string | null;
    interface Row { archivo: string; contenido: Content; aviso: boolean; muestra?: Array<string | RegExp>; oculta?: string[]; ademas?: Record<string, string> }

    const place = (archivo: string, contenido: Content): void => {
      const path = join(root, '.qa', ...archivo.split('/'));
      rmSync(path, { recursive: true, force: true });
      if (contenido === DIRECTORY) mkdirSync(path, { recursive: true });
      else write(archivo, contenido);
    };
    const show = async (): Promise<string> => {
      log.mockClear();
      await status();
      return output();
    };
    const avisos = (text: string): string[] => text.split('\n').filter((line) => line.startsWith('Aviso'));
    /** El ejecutable como lo lanza el usuario: el validador de preguntas se comporta distinto si detecta vitest. */
    const run = () => spawnSync(process.execPath, [fileURLToPath(new URL('../../dist/entrypoint.js', import.meta.url)), 'status'], {
      cwd: root, encoding: 'utf8',
      // En Windows, vitest pasa a mayúsculas las claves del entorno: `npm_lifecycle_event` se quita sin distinguirlas.
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'npm_lifecycle_event')),
        VITEST: undefined, NODE_ENV: undefined, QAP_DISABLE_INTERACTIVE_AUTH: '1' },
    });
    /** Cada fila parte del proyecto válido; se restaura al terminar. */
    const check = async (rows: readonly Row[]): Promise<void> => {
      seedProject();
      authorizeProject(root);
      const failures: unknown[] = [];
      for (const { archivo, contenido, aviso, muestra = [], oculta = [], ademas = {} } of rows) {
        for (const [path, content] of Object.entries(ademas)) write(path, content);
        place(archivo, contenido);
        const text = await show();
        const warned = avisos(text);
        const problems = [
          ...(warned.length === (aviso ? 1 : 0) && warned.every((line) => line.startsWith(`Aviso: .qa/${archivo} `)) ? [] : [warned]),
          ...muestra.filter((part) => typeof part === 'string' ? !`${text}\n`.includes(`${part}\n`) : !part.test(text)).map((part) => `falta ${String(part)}`),
          ...oculta.filter((part) => text.includes(part)).map((part) => `sobra ${part}`),
          ...(contenido !== DIRECTORY && readFileSync(join(root, '.qa', archivo), 'utf8') !== contenido ? ['archivo modificado'] : []),
        ];
        if (problems.length) failures.push({ archivo, contenido: String(contenido).slice(0, 80), problems, text });
        for (const path of [archivo, ...Object.keys(ademas)]) rmSync(join(root, '.qa', path), { recursive: true, force: true });
        seedProject();
      }
      expect(failures).toEqual([]);
    };

    it.each([
      ['roles de texto', { required: false, roles: 'admin' }, [{ module: 'checkout' }], "'session.auth.roles' no es una lista de textos"],
      ['roles numérico', { required: false, roles: 5 }, [{ module: 'checkout' }], "'session.auth.roles' no es una lista de textos"],
      ['profile numérico', { required: true, profile: 5 }, [{ module: 'checkout' }], "'session.auth' contiene un 'profile', 'method' o 'source' que no es texto"],
      ['profile numérico y plan vacío', { required: true, profile: 5 }, [], "'session.auth' contiene un 'profile', 'method' o 'source' que no es texto"],
    ])('el ejecutable no aborta en SCOPING con session.auth: %s', (_caso, auth, plan, motivo) => {
      seedProject();
      write('project/lifecycle.json', JSON.stringify({ _version: '1', phase: 'SCOPING', session: { id: 's', started_at: '', plan, auth }, modules: {}, history: [] }));
      authorizeProject(root);

      const { stdout, stderr, status: code } = run();

      expect({ code, stderr, avisos: avisos(stdout) }).toEqual({ code: 0, stderr: '', avisos: [`Aviso: .qa/project/lifecycle.json ${motivo}.`] });
      expect(stdout).toContain('Proyecto: Tienda\nEntorno por defecto: staging\nPerfiles de autenticacion: Ninguno\n');
      expect(stdout).toMatch(FULL);
    }, 60_000);

    it('context.yaml: el nombre solo aparece si se puede leer y es un texto no vacío', () => check([
      ...['a: [b', '', ' \n', '[1]', 'null', "_version: '1'\nproject_name: 7\n", "_version: '1'\nproject_name: ''\n", DIRECTORY, 'project_name: Tienda\n#'.padEnd(1_100_000)]
        .map((contenido): Row => ({ archivo: 'project/context.yaml', contenido, aviso: true, muestra: [ERROR, 'Entorno por defecto: staging', FULL], oculta: ['Proyecto: '] })),
      ...['project_name: Tienda\n', "_version: '1'\nproject_name: Tienda\notra: 1\n"]
        .map((contenido): Row => ({ archivo: 'project/context.yaml', contenido, aviso: true, muestra: [ERROR, 'Proyecto: Tienda'] })),
      { archivo: 'project/context.yaml', contenido: "_version: '1'\nproject_name: ../a\n", aviso: false, muestra: ['Proyecto: ../a'], oculta: [ERROR] },
    ]), 120_000);

    it('environments.yaml: qué entorno muestra', () => {
      const row = (contenido: Content, entorno: string, aviso = true): Row => ({ archivo: 'project/environments.yaml', contenido, aviso,
        muestra: [`Entorno por defecto: ${entorno}`, 'Proyecto: Tienda', FULL, ...(aviso ? [ERROR] : [])], oculta: aviso ? [] : [ERROR] });
      return check([
        ...['a: [b', '', DIRECTORY, 'environments: 5\n', "default: ''\nenvironments: 5\n"].map((contenido) => row(contenido, 'Error de lectura')),
        ...['environments: 5\n', '', 'environments: {a: 5}\n', 'environments: {a: {url: 5}}\n'].map((rest) => row(`default: qa\n${rest}`, 'qa')),
        ...['5', 'null', 'true', '[a]', '{a: 1}'].map((value) => row(`default: ${value}\nenvironments: {}\n`, 'no válido')),
        row('default: !foo qa\nenvironments: {}\n', 'qa'),
        row('environments: {}\n', 'local', false), row("default: ''\nenvironments: {}\n", 'local', false),
        row("default: zz\nenvironments: {'../a': {url: 'http://x', browser_mode: 5, zz: 1}}\nyy: 1\n", 'zz', false),
      ]);
    }, 120_000);

    it('profiles.json: error de lectura, o el número que devuelve la herramienta', async () => {
      await check(['{', '', '{}', '{"profiles":[{"id":"../a"}]}', DIRECTORY].map((contenido) => ({
        archivo: 'project/auth/profiles.json', contenido, aviso: true, muestra: [PROFILES_ERROR, 'Proyecto: Tienda'] })));
      place('project/auth/profiles.json', '{"profiles":[{"id":"a","env":5,"role":{},"verified":"x","login_origin":5,"verified_route":[]}]}');
      call.mockClear();
      const text = await show();
      const returned = (await call.mock.results[0].value as { payload: { stats: { authProfiles: number } } }).payload.stats.authProfiles;
      expect(avisos(text)).toEqual([]);
      expect(text).toContain(returned ? `Perfiles de autenticacion registrados: ${returned}` : 'Perfiles de autenticacion: Ninguno');

      const file = join(root, '.qa/project/auth/profiles.json');
      rmSync(file);
      writeFileSync(join(root, 'perfiles.json'), '{"profiles":[]}');
      linkSync(join(root, 'perfiles.json'), file);
      const linked = await show();
      expect(avisos(linked)).toEqual(['Aviso: .qa/project/auth/profiles.json no se puede usar.']);
      expect(linked).toContain(PROFILES_ERROR);
    }, 60_000);

    it('índices de módulos: la tabla sale del principal si es una lista sin null; si no, de las carpetas', () => check([
      ...['{', '', '{}', '[null]', '[{"name":"x"},null]', DIRECTORY].map((contenido): Row => ({ archivo: 'modules/index.json', contenido, aviso: true, muestra: [FULL] })),
      { archivo: 'modules/index.json', contenido: '[{"name":"checkout"},{"name":7},{},"x"]', aviso: true,
        muestra: [FULL, /│ 7\s+│ ERROR/, /(│ \(no válido\)\s+│ ERROR[^\n]*\n){2}/] },
      { archivo: 'modules/index.json', contenido: '[{"name":"ventas"}]', aviso: false, muestra: [/│ ventas\s+│ ERROR/], oculta: ['checkout'] },
      ...['{', '[{"name":"ventas"}]'].map((contenido): Row => ({ archivo: 'index.json', contenido, aviso: contenido === '{', muestra: [FULL], oculta: ['ventas'] })),
      { archivo: 'index.json', contenido: '{', aviso: false, muestra: [FULL], ademas: { 'modules/index.json': '[{"name":"checkout"}]' } },
    ]), 60_000);

    it('el nombre de módulo se acepta con el mismo criterio que el servidor', async () => {
      seedProject();
      authorizeProject(root);
      const names = ['', '.', '..', '../modules/checkout', 'modules/checkout', 'a\\b', 'c:x', 'a\u0007b', 'a\u001fb', 'a'.repeat(129), 7, null, { a: 1 },
        'a b', '..a', 'ñandú', 'a\u009bb', 'a'.repeat(128)];
      const observed: unknown[] = [];
      const expected: unknown[] = [];
      for (const name of names) {
        // Con la carpeta real, solo el criterio del nombre puede producir la fila ERROR.
        if (typeof name === 'string' && /[^.]/.test(name) && !/[\\/:]/.test(name) && ![...name].some((c) => c < ' ')) write(`modules/${name}/context.yaml`, 'routes: [/a]\n');
        write('modules/index.json', JSON.stringify([{ name }]));
        const text = await show();
        const rejected = avisos(text).length > 0;
        observed.push([name, rejected, /│ ERROR /.test(text)]);
        expected.push([name, names.indexOf(name) < 13, names.indexOf(name) < 13]);
      }
      expect(observed).toEqual(expected);
    }, 60_000);

    it('module-candidates.json, lifecycle.json, rules.yaml y selectors.json solo añaden el aviso', async () => {
      const files = ['project/module-candidates.json', 'project/lifecycle.json', 'modules/checkout/rules.yaml', 'modules/checkout/views/default/selectors.json'];
      await check(files.flatMap((archivo) => ['[1]', DIRECTORY].map((contenido): Row => ({ archivo, contenido, aviso: true,
        muestra: ['Proyecto: Tienda', 'Entorno por defecto: staging', 'Perfiles de autenticacion: Ninguno', FULL], oculta: [ERROR] }))));
      expect((await show()).split('\n').filter((line) => /^(Aviso|Error)/.test(line))).toEqual([]);
    }, 60_000);

    it('context.yaml del módulo y de la vista: fila ERROR o número de rutas', () => {
      const failing = [DIRECTORY, 'a: [b', '', 'null', '# x\n'];
      return check([
        ...failing.map((contenido): Row => ({ archivo: MODULE, contenido, aviso: false, muestra: [FAILED] })),
        ...failing.map((contenido): Row => ({ archivo: VIEW, contenido, aviso: true, muestra: [FAILED] })),
        ...['- 1\n', '5'].flatMap((contenido): Row[] => [
          { archivo: MODULE, contenido, aviso: false, muestra: [routes(0)] }, { archivo: VIEW, contenido, aviso: true, muestra: [routes(0)] }]),
        { archivo: VIEW, contenido: 'storage_state_used: 5\nroutes: [/a]\n', aviso: true, muestra: [routes(1)] },
        ...[MODULE, VIEW].flatMap((archivo): Row[] => [{ archivo, contenido: 'routes: 5\n', aviso: false, muestra: [routes(0)] },
          { archivo, contenido: 'routes: [null, null, null]\n', aviso: false, muestra: [routes(3)] }]),
        { archivo: VIEW, contenido: 'a: [b', aviso: false, muestra: [FAILED],
          ademas: { 'project/lifecycle.json': '{"phase":"WORKING","modules":{"checkout":{"state":"closed"}}}' } },
        { archivo: 'modules/checkout/views', contenido: 'x', aviso: false, muestra: [FULL] },
      ]);
    }, 120_000);

    it('casos de prueba y ejecuciones ilegibles no avisan', () => {
      const counted = (manual: number): RegExp => new RegExp(`│ checkout\\s+│ 2\\s+│ 1\\s+│ ${manual}\\s+│`);
      return check([
        ...[DIRECTORY, 'a: [b', '', '5', 'null'].map((contenido): Row => ({ archivo: 'modules/checkout/tests/TC-1.yaml', contenido, aviso: false, muestra: [counted(0)] })),
        { archivo: 'modules/checkout/tests/TC-1.yaml', contenido: 'manually_edited: true\n', aviso: false, muestra: [counted(1)] },
        ...['{', ''].map((contenido): Row => ({ archivo: 'executions/a.json', contenido, aviso: false, muestra: [FULL] })),
      ]);
    }, 60_000);

    it('registros de QAP, carpeta auth y archivos sueltos del proyecto ilegibles no avisan', async () => {
      seedProject();
      authorizeProject(root);
      write('runtime/qap-version-diagnostics.jsonl', '{\n');
      write('logs/x.log', '\u0000');
      write('project/auth', 'x');
      for (const name of ['package.json', '.env.example', 'vite.config.ts', 'docker-compose.yml', 'README.md']) {
        for (const contenido of ['{\u0000', '']) {
          writeFileSync(join(root, name), contenido);
          const text = await show();
          expect([name, avisos(text), text.includes('Perfiles de autenticacion: Ninguno'), FULL.test(text)]).toEqual([name, [], true, true]);
        }
      }
    }, 60_000);

    it.each(['.qa', '.qa/project'])('%s como archivo equivale a un proyecto sin inicializar', async (path) => {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), 'x');
      expect(await show()).toContain('El proyecto no esta inicializado.');
      expect(call).not.toHaveBeenCalled();
    });

    it('ningún texto de los archivos llega a la terminal con caracteres de control', async () => {
      seedProject();
      authorizeProject(root);
      const dirty = '\u001b[31mA\u0007\u009b2J\u007f\u2028';
      write('project/context.yaml', `_version: '1'\nproject_name: ${JSON.stringify(dirty)}\n${JSON.stringify(dirty)}: 1\n`);
      write('project/environments.yaml', `default: ${JSON.stringify(dirty)}\nenvironments: {}\n`);
      write('modules/index.json', JSON.stringify([{ name: dirty }, { name: '\u0007' }, { name: 'x\u009by' }]));
      const text = await show();
      expect(text.replaceAll('\n', '')).not.toMatch(/[\p{Cc}\u2028]/u);
      expect(text).toContain('Proyecto: [31mA2J\nEntorno por defecto: [31mA2J\n');
      expect(text).toMatch(/│ \[31mA2J\s+│ ERROR[^\n]*\n│ \(no válido\)\s+│ ERROR[^\n]*\n│ xy\s+│ ERROR/);

      rmSync(join(root, '.qa/project/context.yaml'));
      write('project/qa.config.json', JSON.stringify({ name: dirty, defaultEnv: dirty }));
      expect((await show()).replaceAll('\n', '')).not.toMatch(/\p{Cc}/u);
    }, 30_000);

    it('las etiquetas YAML no reconocidas solo filtran su valor a stderr en el archivo del límite conocido', () => {
      seedProject();
      authorizeProject(root);
      write('project/context.yaml', "_version: '1'\nproject_name: Tienda\ndescription: !foo SECRETO\n");
      write('project/environments.yaml', 'default: qa\nenvironments: {}\notra: !foo SECRETO\n');
      write('modules/checkout/context.yaml', 'routes: [/a]\nobjective: !foo SECRETO\n');
      write('modules/checkout/rules.yaml', 'rules: [{id: !foo SECRETO}]\n');
      const clean = run();
      expect([clean.status, clean.stderr, avisos(clean.stdout).length]).toEqual([0, '', 3]);
      expect(clean.stdout).not.toContain('SECRETO');
      expect(clean.stdout).toContain('Proyecto: Tienda\nEntorno por defecto: qa\n');

      seedProject();
      rmSync(join(root, '.qa/modules/checkout/rules.yaml'));
      write(VIEW, 'routes: [/a]\notra: !foo SECRETO\n');
      const view = run();
      expect([view.status, avisos(view.stdout).length, view.stdout.includes('SECRETO'), view.stderr.includes('SECRETO')]).toEqual([0, 1, false, true]);
      rmSync(join(root, '.qa', VIEW));
      write('modules/checkout/tests/TC-1.yaml', 'title: !foo SECRETO\n');
      const testCase = run();
      expect([testCase.status, avisos(testCase.stdout), testCase.stderr]).toEqual([0, [], '']);
    }, 60_000);

    it.each(['ONBOARDING', 'SCOPING'])('candidatos repetidos o vacíos no avisan en %s', (phase) => {
      seedProject();
      authorizeProject(root);
      write('project/lifecycle.json', JSON.stringify({ phase, session: { plan: [] } }));
      write('project/module-candidates.json', '{"candidates":[{"nombre":"","id":""},{"nombre":"a","id":"x"},{"nombre":"a","id":"x"}]}');
      const { status: code, stdout } = run();
      expect([code, avisos(stdout)]).toEqual([0, []]);
      expect(stdout).toMatch(FULL);
    }, 30_000);

    it('la vista filtra también a stderr las directivas y las claves que son listas; el resto de los archivos, no', () => {
      seedProject();
      authorizeProject(root);
      for (const contenido of ['%SECRETO x\n---\nroutes: [/a]\n', 'routes: [/a]\n? [SECRETO, b]\n: 1\n']) {
        write(VIEW, contenido);
        const { status: code, stdout, stderr } = run();
        expect([code, stdout.includes('SECRETO'), stderr.includes('SECRETO')]).toEqual([0, false, true]);
        rmSync(join(root, '.qa', VIEW));
        for (const path of ['modules/checkout/tests/TC-1.yaml', MODULE, 'modules/checkout/rules.yaml']) write(path, contenido);
        expect(run()).toMatchObject({ status: 0, stderr: '' });
        seedProject();
        for (const path of ['modules/checkout/tests', 'modules/checkout/rules.yaml']) rmSync(join(root, '.qa', path), { recursive: true });
      }
    }, 90_000);

    it('avisa después de la tabla de los archivos del módulo que superan un límite, una vez cada uno', () => check([
      { archivo: MODULE, contenido: 'routes: [/a]\n'.padEnd(262_145), aviso: true, muestra: [FAILED, 'Aviso: .qa/modules/checkout/context.yaml supera el tamaño máximo admitido (256 KB).'] },
      { archivo: MODULE, contenido: 'routes: [/a]\n'.padEnd(262_144), aviso: false, muestra: [routes(1)] },
      { archivo: VIEW, contenido: 'routes: [/a]\n'.padEnd(262_145), aviso: true, muestra: [FAILED] },
      { archivo: 'modules/checkout/tests/TC-1.yaml', contenido: 'manually_edited: true\n'.padEnd(262_145), aviso: true, muestra: [/│ checkout\s+│ 2\s+│ 1\s+│ 0\s+│/] },
      { archivo: 'modules/checkout/tests/TC-1.yaml', contenido: Array.from({ length: 2_001 }, (_, index) => `k${index}: 1\n`).join(''), aviso: true,
        muestra: ['Aviso: .qa/modules/checkout/tests/TC-1.yaml contiene un objeto con más de 2000 claves.'] },
      { archivo: 'project/environments.yaml', contenido: 'default: qa\nenvironments: {}\n'.padEnd(262_145), aviso: true, muestra: ['Entorno por defecto: Error de lectura', FULL] },
      { archivo: 'modules/index.json', contenido: '[{"name":"ventas"}]'.padEnd(8 * 1024 * 1024 + 1), aviso: true, muestra: [FULL], oculta: ['ventas'] },
    ]), 90_000);

    it.each([['un error por carácter', `a: ${'}'.repeat(262_141)}`], ['escapes no válidos', `z: "${'\\x'.repeat(131_069)}"`]])(
      'YAML de 256 KB con %s en cada lector: termina y muestra el resto', async (_caso, contenido) => {
        const started = performance.now();
        await check([
          { archivo: 'project/context.yaml', contenido, aviso: true, muestra: [ERROR, FULL] },
          { archivo: 'project/environments.yaml', contenido, aviso: true, muestra: ['Entorno por defecto: Error de lectura', FULL] },
          { archivo: 'modules/checkout/rules.yaml', contenido, aviso: true, muestra: [FULL] },
          { archivo: VIEW, contenido, aviso: true, muestra: [FAILED] }, { archivo: MODULE, contenido, aviso: false, muestra: [FAILED] },
          { archivo: 'modules/checkout/tests/TC-1.yaml', contenido, aviso: false, muestra: [/│ checkout\s+│ 2\s+│ 1\s+│ 0\s+│/] },
        ]);
        expect(performance.now() - started).toBeLessThan(60_000);
      }, 180_000);

    it('un package.json caro de examinar no retiene el comando', async () => {
      seedProject();
      authorizeProject(root);
      writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '<'.repeat(262_144) }));
      // Se limpia en tiempo lineal, así que se examina entero. Para llegar al plazo hace falta un trabajo que no termina.
      expect(avisos(await show())).toEqual([]);
      const stuck = vi.spyOn(ProcessingBudget.prototype, 'checkTime').mockImplementation((stage) => { if (stage.startsWith('detección')) for (;;); });
      const text = await show();
      stuck.mockRestore();
      expect(avisos(text)).toEqual(['Aviso: package.json o los documentos del proyecto tardan más de 10 s en examinarse; no se buscan documentos ni servicios del proyecto.']);
      expect(text).toMatch(FULL);
    }, 40_000);

    it('con el total del comando agotado termina, avisa una sola vez y no inventa el entorno', async () => {
      seedProject();
      authorizeProject(root);
      const spent = new ParseBudget(0);
      const original = ParseBudget.prototype.run;
      vi.spyOn(ParseBudget.prototype, 'run').mockImplementation((work) => original.call(spent, work));
      const text = await show();
      expect(avisos(text)).toEqual([expect.stringMatching(/^Aviso: \.qa\/modules\/checkout\/\S+\.yaml no se ha analizado: se agotaron los 15 s de análisis del comando; tampoco los YAML siguientes\.$/)]);
      expect(text).toContain('Entorno por defecto: Error de lectura');
      expect(text).toMatch(FAILED);
    }, 30_000);

    it('más de 1 MB: mismo motivo que con cualquier otro tamaño si el archivo no llega a su límite', () => {
      seedProject();
      authorizeProject(root);
      write('project/lifecycle.json', '{'.padEnd(1_100_000));
      write('modules/index.json', '{'.padEnd(1_100_000));
      write('project/module-candidates.json', '{"candidates":[]}'.padEnd(1_100_000));
      const { status: code, stdout } = run();
      expect([code, avisos(stdout)]).toEqual([0,
        ['Aviso: .qa/modules/index.json no es JSON válido.', 'Aviso: .qa/project/lifecycle.json no es JSON válido.']]);
    }, 30_000);

    it.each([
      ['{', ERROR], ['5', ERROR], ['[1]', ERROR], ['null', ERROR], ['', ERROR],
      ...['{}', '{"name":null,"defaultEnv":null}', '{"name":"","defaultEnv":""}'].map((value) => [value, 'Proyecto: Sin nombre\nEntorno por defecto: local']),
      ...['0', 'false', '[]', '{}'].map((value) => [`{"name":${value},"defaultEnv":${value}}`, 'Proyecto: no válido\nEntorno por defecto: no válido']),
    ])('qa.config.json sin context.yaml con %s', async (contenido, esperado) => {
      write('project/qa.config.json', contenido);
      write('project/auth/profiles.json', '{');
      const text = await show();
      expect(text).toContain(`Proyecto inicializado correctamente.\n${esperado}\n${PROFILES_ERROR}\n`);
      expect(avisos(text)).toEqual([]);
      expect(call).not.toHaveBeenCalled();
    });

    it('el ejecutable avisa, y no aborta, con claves extra muy anidadas en lifecycle.json', () => {
      seedProject();
      authorizeProject(root);
      const nested = (levels: number): string => '['.repeat(levels) + ']'.repeat(levels);
      const item = '"module":"checkout","path":"/","priority":"high"';
      for (const contenido of [
        ...['ONBOARDING', 'SCOPING', 'WORKING', 'WRAP_UP'].map((phase) => `{"phase":"${phase}","session":{"id":"s","plan":[{${item},"x":${nested(5_000)}}]},"modules":{}}`),
        `{"phase":"SCOPING","session":{"id":"s","plan":[]},"modules":{},"plan_revisions":[{"session_id":"s","id":${nested(20_000)}}]}`,
      ]) {
        write('project/lifecycle.json', contenido);
        const { status: code, stdout, stderr } = run();
        expect({ code, stderr, avisos: avisos(stdout) }).toEqual({ code: 0, stderr: '',
          avisos: ['Aviso: .qa/project/lifecycle.json tiene una estructura demasiado profunda (más de 100 niveles).'] });
        expect(stdout).toMatch(FULL);
      }
    }, 90_000);

    it('el contenido ilegible de .qa/runtime que no bloquea no avisa, con el proyecto ya registrado', async () => {
      await check([{ archivo: 'runtime/qap.sqlite', contenido: 'basura', aviso: false, muestra: [FULL] }]);
      for (const contenido of ['5', '{', '', '[]', '{}', DIRECTORY]) {
        place('runtime/runs/r1/.qap-publication-pending', contenido);
        expect(avisos(await show())).toEqual([]);
      }
      place('runtime', 'x');
      expect(avisos(await show())).toEqual([]);
    }, 60_000);

    it('presenta el bloqueo por número de entradas con la causa y la carpeta', async () => {
      seedProject();
      // El servidor real lo produce con 20 001 archivos; status-corrupt-project-files.test.ts fija la respuesta.
      call.mockResolvedValueOnce({ isError: true, payload: { status: 'blocked', code: 'project_entry_limit_exceeded',
        razon: '.qa/ contiene más de 20000 archivos y carpetas; la mayoría está en .qa/executions', desbloquear_con: { descripcion: 'Archiva o borra.' } } });
      await expect(status()).rejects.toMatchObject({ exitCode: ExitCode.UNAVAILABLE,
        message: 'project_entry_limit_exceeded: .qa/ contiene más de 20000 archivos y carpetas; la mayoría está en .qa/executions\nArchiva o borra.' });
    });

    describe('lo que bloquea el comando, con lifecycle.json mal formado', () => {
      const PREPARATION = 'workspace_preparation_failed';
      /** `message` es el inicio exacto de lo que se muestra; `hint`, la línea que añade el CLI. */
      const blocked = async (message: string, hint?: string): Promise<void> => {
        const error = await status().then(() => undefined, (reason: unknown) => reason as CliError);
        expect(error).toMatchObject({ exitCode: ExitCode.UNAVAILABLE });
        expect(error?.message.slice(0, message.length)).toBe(message);
        expect(error?.message.split('Revisa en el proyecto:\n')[1]).toBe(hint && `- ${hint}`);
      };
      const link = (path: string): void => {
        mkdirSync(join(root, 'fuera'), { recursive: true });
        rmSync(join(root, path), { recursive: true, force: true });
        mkdirSync(join(root, path, '..'), { recursive: true });
        symlinkSync(join(root, 'fuera'), join(root, path), 'junction');
      };
      const linkHard = (path: string): void => {
        const file = join(root, ...path.split('/'));
        if (!existsSync(file)) writeFileSync(file, '*\n');
        linkSync(file, join(root, 'enlace-duro'));
      };
      const occupy = (path: string): void => {
        rmSync(join(root, path), { recursive: true, force: true });
        writeFileSync(join(root, path), 'x');
      };
      beforeEach(() => {
        seedProject();
        write('project/lifecycle.json', JSON.stringify({ phase: 'SCOPING', session: { plan: [], auth: { required: true, profile: 5 } } }));
      });

      it('raíz sin autorizar', () => blocked('workspace_persistent_authority_required'), 30_000);

      it('proyecto borrado', async () => {
        authorizeProject(root);
        await withLocalQapClient(async (client) => {
          const tool = async (name: string, args: Record<string, unknown>) => (await callLocalQapTool(client, name, args)).payload;
          const { project_id } = await tool('qap_status', { targetPath: root });
          const preview = await tool('qap_project', { action: 'delete_preview', project_id });
          const confirmation_token = preview.confirmation_token ?? (preview.preview as Record<string, unknown> | undefined)?.confirmation_token;
          expect(await tool('qap_project', { action: 'delete_confirm', project_id, confirmation_token, decision: 'confirm_delete' })).toMatchObject({ status: 'deleted' });
        }, { workspaceRoot: root });
        seedProject();
        await blocked('project_deleted_tombstone');
      }, 60_000);

      it('unión dentro de .qa/', async () => {
        authorizeProject(root);
        mkdirSync(join(root, 'fuera'));
        symlinkSync(join(root, 'fuera'), join(root, '.qa', 'modules', 'enlace'), 'junction');
        await blocked('invalid_arguments');
      }, 30_000);

      it.each(['.qa/project/context.yaml', '.qa/project/environments.yaml', '.qa/project/lifecycle.json', '.qa/.gitignore'])('unión en el lugar de %s', async (path) => {
        authorizeProject(root);
        link(path);
        await blocked(`${PREPARATION}: Unsafe bootstrap path`, `${path} es un enlace`);
        rmSync(join(root, 'fuera'), { recursive: true });
        // Rota, el servidor intenta crear el archivo a través de ella; `lifecycle.json` no se crea si existe `context.yaml`.
        if (path.endsWith('lifecycle.json')) await expect(status()).resolves.toBeDefined();
        else await blocked(`${PREPARATION}: EISDIR`, `${path} es un enlace`);
      }, 30_000);

      it('unión rota en el lugar de .qa/modules', async () => {
        authorizeProject(root);
        link('.qa/modules');
        rmSync(join(root, 'fuera'), { recursive: true });
        await blocked(`${PREPARATION}: ENOENT`, '.qa/modules es un enlace');
      }, 30_000);

      it.each(['.qa/project/context.yaml', '.qa/project/environments.yaml', '.qa/project/lifecycle.json', '.qa/.gitignore'])('enlace duro en %s', async (path) => {
        authorizeProject(root);
        linkHard(path);
        await blocked(`${PREPARATION}: Unsafe bootstrap path`, `${path} tiene un enlace duro`);
      }, 30_000);

      it.each(['.qa/modules', '.qa/executions', '.qa/cache', '.qa/plans'])('archivo en el lugar de %s', async (path) => {
        authorizeProject(root);
        occupy(path);
        await blocked(`${PREPARATION}: EEXIST`, `${path} no es una carpeta`);
      }, 30_000);

      it.each(['.qa/project', '.qa/modules', '.qa/executions', '.qa/cache', '.qa/plans'])('unión en el lugar de %s', async (path) => {
        authorizeProject(root);
        if (path === '.qa/project') cpSync(join(root, path), join(root, 'fuera'), { recursive: true });
        link(path);
        await blocked(`${PREPARATION}: Unsafe bootstrap path`, `${path} es un enlace`);
      }, 30_000);

      it('unión en el lugar de .qa', async () => {
        authorizeProject(root);
        renameSync(join(root, '.qa'), join(root, 'fuera'));
        symlinkSync(join(root, 'fuera'), join(root, '.qa'), 'junction');
        await blocked(`${PREPARATION}: Unsafe`, '.qa es un enlace');
      }, 30_000);

      it.each(['.qa/runtime', '.qa/runtime/runs'])('unión en el lugar de %s: otro código desde que el proyecto está registrado', async (path) => {
        authorizeProject(root);
        link(path);
        await blocked('invalid_arguments: Invalid tool arguments.');
        rmSync(join(root, path));
        await status();
        link(path);
        await blocked(`${PREPARATION}: Unsafe symbolic link or reparse point rejected: `, `${path} es un enlace`);
      }, 60_000);

      describe('recuperación de una publicación interrumpida, con el proyecto ya registrado', () => {
        const MARKER = 'runtime/runs/r1/.qap-publication-pending';
        const PENDING = 'es una publicación pendiente; al recuperarla se lee también .qa/runtime/qap.sqlite';
        const valid = JSON.stringify({ operationId: 'qap-provisional-a', runId: 'r1', pid: 1, aborted: true, executionId: 'e1' });
        const database = (...statements: string[]): void => {
          mkdirSync(join(root, '.qa/runtime'), { recursive: true });
          const store = new DatabaseSync(join(root, '.qa/runtime/qap.sqlite'));
          for (const statement of statements) store.exec(statement);
          store.close();
        };
        beforeEach(async () => {
          authorizeProject(root);
          await status();
        });

        it.each(['runtime/runs/r1', 'runtime/runs/.qap-recovery-qap-provisional-a'])('marcador null en %s', async (directory) => {
          write(`${directory}/.qap-publication-pending`, 'null');
          await blocked(`${PREPARATION}: Cannot read properties of null (reading 'operationId')\nError técnico durante la preparación del espacio de trabajo: Cannot read properties of null (reading 'operationId'). Revisa diagnostics/technical_errors.log en el directorio del host.\n`,
            `.qa/${directory}/.qap-publication-pending ${PENDING}`);
        }, 30_000);

        it.each([
          ['corrupto', () => write('runtime/qap.sqlite', 'basura '.repeat(500)), 'file is not a database'],
          ['como carpeta', () => place('runtime/qap.sqlite', DIRECTORY), 'unable to open database file'],
          ['con otra tabla runs', () => database('CREATE TABLE runs(x)'), 'no such column: run_id'],
        ])('marcador válido y qap.sqlite %s', async (_caso, prepare, message) => {
          write(MARKER, valid);
          prepare();
          await blocked(`${PREPARATION}: ${message}\n`, `.qa/${MARKER} ${PENDING}`);
        }, 30_000);

        it('publicación confirmada y .qap-committed como carpeta', async () => {
          write(MARKER, valid);
          database('CREATE TABLE runs(run_id)', "INSERT INTO runs VALUES ('r1')");
          place('runtime/runs/r1/.qap-committed', DIRECTORY);
          await blocked(`${PREPARATION}: EISDIR`, `.qa/${MARKER} ${PENDING}`);
        }, 30_000);

        it('con más de cinco rutas que revisar, muestra cinco y cuántas faltan', async () => {
          const paths = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'].map((run) => `runtime/runs/${run}/.qap-publication-pending`);
          for (const path of paths) write(path, 'null');
          await blocked(`${PREPARATION}: `, [...paths.slice(0, 5).map((path) => `.qa/${path} ${PENDING}`), 'y 2 más'].join('\n- '));
        }, 30_000);

        it('.qa/runtime/runs como archivo', async () => {
          place('runtime/runs', 'x');
          await blocked(`${PREPARATION}: ENOTDIR`, '.qa/runtime/runs no es una carpeta');
        }, 30_000);
      });

      it('almacenamiento ocupado: 69 durante la consulta y 1 al empezar', async () => {
        authorizeProject(root);
        await status();
        const release = acquireProjectOperation(resetHostDirectory());
        try {
          await blocked('project_storage_busy');
          const { status: code, stderr } = run();
          expect([code, stderr]).toEqual([1, expect.stringContaining('project_storage_busy')]);
        } finally { release(); }
      }, 60_000);
    });
  });
});
