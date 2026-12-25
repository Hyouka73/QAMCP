import { linkSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseHostCapabilities } from '../capability-config.js';
import type { HostCapabilities } from '../capability-runtime.js';
import { loadHostComposition } from '../host-composition.js';

import { closeAll, onClose, temporaryDirectory } from './fixtures/capability-tools.js';

const SHOP = resolve('proyectos', 'tienda');
const TOOLS_DIR = resolve('herramientas');
const GENERATOR = join(TOOLS_DIR, 'generador.exe');
const ADB = resolve('android', 'adb.exe');
const ALL_INVALID = { utcp: 'invalid', mobile: 'invalid', documentValidation: 'invalid' };

type Section = Record<string, any>;
const http = (): Section => ({
  allowed_origins: ['https://api.qa.ejemplo.test', 'http://127.0.0.1:8080'], allowed_methods: ['GET', 'HEAD'], allow_private: ['127.0.0.1:8080'],
  timeout_ms: 30_000, max_response_bytes: 1_048_576,
});
const cli = (): Section => ({
  cwd: TOOLS_DIR, commands: { generador: { executable: GENERATOR, args_prefix: ['reporte', '--json'], allowed_options: ['--folio'] } },
  inherit_env: ['SystemRoot'], timeout_ms: 30_000, max_output_bytes: 1_048_576,
});
const utcp = (over: Section = {}): Section => ({ project_roots: [SHOP], http: http(), cli: cli(), sensitive_names: ['folio_interno'], expose_output: false, ...over });
const mobile = (over: Section = {}): Section => ({
  project_roots: [SHOP], adb_path: ADB, allowed_devices: ['emulator-5554'], artifact_directory: '.qa/evidence/mobile', ...over,
});
const documents = (over: Section = {}): Section => ({
  timeout_ms: 10_000, max_heap_mb: 512, max_concurrent: 2, max_file_bytes: 52_428_800, trust_stale_formula_cache: false, ...over,
});
const parse = (sections: Section): HostCapabilities => parseHostCapabilities(JSON.stringify({ version: 1, ...sections }));

afterEach(async () => {
  vi.restoreAllMocks();
  await closeAll();
});

describe('capabilities.json', () => {
  it('traduce el ejemplo completo', () => {
    expect(parse({ utcp: utcp(), mobile: mobile(), document_validation: documents() })).toEqual({
      utcp: {
        port: {
          http: { followRedirects: false, allowPrivate: ['127.0.0.1:8080'], timeoutMs: 30_000, maxResponseBytes: 1_048_576 },
          cli: {
            cwd: TOOLS_DIR, commands: { generador: { executable: GENERATOR, argsPrefix: ['reporte', '--json'] } },
            inheritEnv: ['SystemRoot'], timeoutMs: 30_000, maxOutputBytes: 1_048_576,
          },
          sensitiveNames: ['folio_interno'],
        },
        projectRoots: [SHOP], allowedOrigins: ['https://api.qa.ejemplo.test', 'http://127.0.0.1:8080'], allowedMethods: ['GET', 'HEAD'],
        allowedCliOptions: { generador: ['--folio'] }, exposeOutput: false,
      },
      mobile: { port: { adbPath: ADB, artifactDirectory: '.qa/evidence/mobile' }, projectRoots: [SHOP], allowedDevices: ['emulator-5554'] },
      documentValidation: { isolation: { timeoutMs: 10_000, maxHeapMb: 512, maxConcurrent: 2 }, limits: { maxFileBytes: 52_428_800 }, trustStaleFormulaCache: false },
    });
  });

  it('aplica los valores por defecto seguros y omite lo que no se indica', () => {
    expect(parse({})).toEqual({});
    expect(parse({ utcp: { project_roots: [SHOP], http: { allowed_origins: ['https://a.test'] } }, document_validation: {} })).toStrictEqual({
      utcp: {
        port: { http: { followRedirects: false } }, projectRoots: [SHOP], allowedOrigins: ['https://a.test'], allowedMethods: ['GET', 'HEAD'],
        allowedCliOptions: {}, exposeOutput: false,
      },
      documentValidation: { isolation: {} },
    });
    expect(parse({ utcp: { project_roots: [SHOP], cli: { cwd: TOOLS_DIR, commands: { x: { executable: GENERATOR, args_prefix: [] } } } } })).toMatchObject({
      utcp: { allowedOrigins: [], allowedCliOptions: { x: [] }, port: { cli: { commands: { x: { argsPrefix: [] } } } } },
    });
  });

  it.each([
    ['JSON ilegible', '{'], ['no es un objeto', '[]'], ['nulo', 'null'], ['sin versión', '{}'], ['otra versión', '{"version":2}'], ['versión textual', '{"version":"1"}'],
    ['clave raíz desconocida', JSON.stringify({ version: 1, mobile: mobile(), servidor: {} })], ['demasiado grande', `{"version":1}${' '.repeat(262_144)}`],
  ])('%s invalida las tres secciones', (_name, text) => {
    expect(parseHostCapabilities(text)).toEqual(ALL_INVALID);
  });

  const command = (over: Section): Section => utcp({ cli: { ...cli(), commands: { x: { executable: GENERATOR, args_prefix: [], ...over } } } });
  it.each<[string, Section]>([
    ['no es un objeto', []], ['clave desconocida', utcp({ headers: {} })], ['sin http ni cli', { project_roots: [SHOP] }],
    ['clave desconocida en http', utcp({ http: { ...http(), proxy: 'x' } })], ['follow_redirects', utcp({ http: { ...http(), follow_redirects: false } })],
    ['clave desconocida en cli', utcp({ cli: { ...cli(), shell: true } })], ['env', utcp({ cli: { ...cli(), env: { A: 'b' } } })],
    ['clave desconocida en un comando', command({ env: {} })],
    ['sin project_roots', utcp({ project_roots: undefined })], ['project_roots vacía', utcp({ project_roots: [] })], ['project_roots relativa', utcp({ project_roots: ['tienda'] })],
    ['sin orígenes', utcp({ http: {} })], ['orígenes vacíos', utcp({ http: { allowed_origins: [] } })],
    ...['https://a.test/', 'https://a.test/api', 'https://u:p@a.test', 'https://A.test', 'https://a.test:443', 'ftp://a.test', 'a.test', '*'].map((origin): [string, Section] =>
      [`origen ${origin}`, utcp({ http: { allowed_origins: [origin] } })]),
    ['método desconocido', utcp({ http: { ...http(), allowed_methods: ['TRACE'] } })], ['método en minúsculas', utcp({ http: { ...http(), allowed_methods: ['get'] } })],
    ['plazo excesivo', utcp({ http: { ...http(), timeout_ms: 60_001 } })], ['respuesta excesiva', utcp({ http: { ...http(), max_response_bytes: 8_388_609 } })],
    ['cwd relativa', utcp({ cli: { ...cli(), cwd: 'x' } })], ['sin comandos', utcp({ cli: { ...cli(), commands: {} } })],
    ['comando sin args_prefix', command({ args_prefix: undefined })], ['opción sin guion', command({ allowed_options: ['folio'] })], ['ejecutable ausente', command({ executable: undefined })],
    ['inherit_env con valor', utcp({ cli: { ...cli(), inherit_env: ['A=b'] } })], ['salida excesiva', utcp({ cli: { ...cli(), max_output_bytes: 8_388_609 } })],
    ['expose_output textual', utcp({ expose_output: 'true' })],
  ])('utcp inválida no afecta a las demás: %s', (_name, section) => {
    const parsed = parse({ utcp: section, mobile: mobile(), document_validation: documents() });
    expect(parsed.utcp).toBe('invalid');
    expect(parsed.mobile).toMatchObject({ allowedDevices: ['emulator-5554'] });
    expect(parsed.documentValidation).toMatchObject({ isolation: { timeoutMs: 10_000 } });
  });

  it.each<[string, Section]>([
    ['clave desconocida', mobile({ base_args: [] })], ['sin adb_path', mobile({ adb_path: undefined })], ['sin allowed_devices', mobile({ allowed_devices: undefined })],
    ['allowed_devices vacía', mobile({ allowed_devices: [] })], ['comodín', mobile({ allowed_devices: ['*'] })], ['opción como dispositivo', mobile({ allowed_devices: ['-s'] })],
    ['sin project_roots', mobile({ project_roots: undefined })], ['project_roots vacía', mobile({ project_roots: [] })], ['project_roots relativa', mobile({ project_roots: ['x'] })],
  ])('mobile inválida: %s', (_name, section) => {
    const parsed = parse({ utcp: utcp(), mobile: section });
    expect(parsed.mobile).toBe('invalid');
    expect(parsed.utcp).toMatchObject({ projectRoots: [SHOP] });
  });

  it.each<[string, Section]>([
    ['plazo', { timeout_ms: 10_001 }], ['heap', { max_heap_mb: 513 }], ['heap por debajo del mínimo', { max_heap_mb: 31 }], ['procesos', { max_concurrent: 3 }], ['tamaño', { max_file_bytes: 52_428_801 }],
    ['cero', { timeout_ms: 0 }], ['fracción', { max_heap_mb: 100.5 }], ['clave desconocida', { max_output_bytes: 1 }], ['booleano textual', { trust_stale_formula_cache: 'no' }],
  ])('los topes de documentos no se relajan: %s', (_name, over) => {
    expect(parse({ document_validation: documents(over) })).toEqual({ documentValidation: 'invalid' });
  });
});

describe('composición del host', () => {
  /** Con el directorio del host como lo dejaría el operador. */
  async function load(prepare: (directory: string) => void): Promise<{ config: HostCapabilities | undefined; warnings: string }> {
    const base = temporaryDirectory();
    const directory = join(base, 'workspaces');
    mkdirSync(directory);
    prepare(directory);
    const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const composition = await loadHostComposition({
      NODE_ENV: 'test', QAP_DISABLE_INTERACTIVE_AUTH: '1', QAP_MCP_HOST_DATA_DIR: base, QAP_MCP_WORKSPACE_HOST_DIR: directory, QAP_MCP_APP_SERVICE_DIR: join(base, 'application'),
    });
    onClose(() => composition.close());
    return { config: composition.options.capabilities?.config, warnings: warn.mock.calls.flat().map(String).filter((line) => line.includes('capabilities.json')).join('\n') };
  }
  const valid = JSON.stringify({ version: 1, mobile: mobile() });

  it('sin archivo no configura nada', async () => {
    expect(await load(() => undefined)).toEqual({ config: {}, warnings: '' });
  });

  it('lee un archivo válido', async () => {
    const { config, warnings } = await load((directory) => writeFileSync(join(directory, 'capabilities.json'), valid));
    expect(config).toMatchObject({ mobile: { port: { adbPath: ADB }, allowedDevices: ['emulator-5554'] } });
    expect(warnings).toBe('');
  });

  it('una sección inválida se avisa por su nombre, sin citar el contenido', async () => {
    const { config, warnings } = await load((directory) =>
      writeFileSync(join(directory, 'capabilities.json'), JSON.stringify({ version: 1, mobile: mobile({ allowed_devices: ['*secreto*'] }), document_validation: {} })));
    expect(config).toEqual({ mobile: 'invalid', documentValidation: { isolation: {} } });
    expect(warnings).toContain('mobile');
    expect(warnings).not.toMatch(/secreto|document_validation/);
  });

  it('un archivo corrupto no impide arrancar', async () => {
    const { config, warnings } = await load((directory) => writeFileSync(join(directory, 'capabilities.json'), '{'));
    expect(config).toEqual(ALL_INVALID);
    expect(warnings).toContain('utcp, mobile, document_validation');
  });

  it('un enlace duro no se admite', async () => {
    const { config } = await load((directory) => {
      writeFileSync(join(directory, 'original.json'), valid);
      linkSync(join(directory, 'original.json'), join(directory, 'capabilities.json'));
    });
    expect(config).toEqual(ALL_INVALID);
  });
});
