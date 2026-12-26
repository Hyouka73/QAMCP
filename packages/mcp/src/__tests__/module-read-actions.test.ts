import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { searchSelectors } from '../handlers/module-operations.js';
import { ProjectHandler } from '../handlers/project.handler.js';
import { withAuthorizedRoot } from '../handlers/root-operation.js';
import { acquireProjectOperation } from '../project-reset.js';

import { createAuthorizedMcpServer } from './fixtures/authorized-host.js';
import { LocalProject } from './helpers/local-project.js';
import { toolText } from './helpers/tool-result.js';

const HOSTILE_NAMES = ['..', '.', '../fuera', 'a/b', 'a\\b', 'C:x', '/etc', 'x'.repeat(200), 'x'.repeat(300), 'a\u0001b'];
const TOKEN = 'a'.repeat(64);

describe('qap_project: consultas sobre módulos', { timeout: 30_000 }, () => {
  let project: LocalProject;
  beforeEach(() => { project = new LocalProject(); });
  afterEach(() => { project.dispose(); });
  const module = (name: string, context: string | null, selectors?: Record<string, unknown>) => {
    if (context !== null) project.write(`.qa/modules/${name}/context.yaml`, context);
    if (selectors) project.write(`.qa/modules/${name}/selectors.json`, JSON.stringify({ selectors }));
  };

  describe('module_context', () => {
    it('devuelve los datos del módulo con las variables como texto, sin escribir ni registrar el proyecto', async () => {
      module('checkout', 'description: Pago\nbase_url: https://a.test\nroutes: [/pago, { alias: a, path: /b }, null]\nrules: [{ id: R1 }]\nvariables: { TOPE: .nan, N: 3, V: null }\n');
      const before = project.tree();

      expect(await project.project('module_context', { module_key: 'checkout' })).toEqual({
        isError: false, status: 'success', read_only: true, module: 'checkout', description: 'Pago', base_url: 'https://a.test',
        routes: ['/pago', { alias: 'a', path: '/b' }, null], rules: [{ id: 'R1' }],
        variables: [{ name: 'TOPE', value: 'NaN' }, { name: 'N', value: '3' }, { name: 'V', value: 'null' }],
      });
      expect(project.tree()).toEqual(before);
      expect(project.withService(service => service.listProjects({ includeDeleted: true }).projects)).toEqual([]);
    });

    it('prefiere la vista default, pero exige el context.yaml de la raíz', async () => {
      project.write('.qa/modules/checkout/views/default/context.yaml', 'description: vista\n');
      expect(await project.project('module_context', { module_key: 'checkout' })).toMatchObject({ code: 'module_context_not_found' });
      module('checkout', 'description: raíz\n');
      expect(await project.project('module_context', { module_key: 'checkout' })).toMatchObject({ description: 'vista' });
    });

    it.each([['lista', '- uno\n'], ['escalar', 'texto\n']])('una raíz %s da los valores por defecto', async (_name, content) => {
      module('checkout', content);
      expect(await project.project('module_context', { module_key: 'checkout' })).toMatchObject({
        isError: false, description: '', base_url: '', routes: [], rules: [], variables: [] });
    });

    it('una lista de variables usa sus índices como nombres', async () => {
      module('checkout', 'variables: [x, y]\n');
      expect((await project.project('module_context', { module_key: 'checkout' })).variables).toEqual([
        { name: '0', value: 'x' }, { name: '1', value: 'y' }]);
    });

    it('omite las reglas vacías, avisa y sigue redactando las variables', async () => {
      const secrets = ['Clave-G2-0001', 'TokG2abcd0002'];
      module('checkout', [
        'description: Pago',
        'rules:',
        '  -',
        '  - { id: R1, description: ok }',
        '  - null',
        '  - texto libre',
        'variables:',
        '  usuario: ana',
        `  password: "${secrets[0]}"`,
        `  cabecera: "Bearer ${secrets[1]}"`,
        '',
      ].join('\n'));
      const before = project.tree();

      const answer = await project.project('module_context', { module_key: 'checkout' });

      expect(answer).toEqual({
        isError: false, status: 'success', read_only: true, module: 'checkout', description: 'Pago', base_url: '', routes: [],
        rules: [{ id: 'R1', description: 'ok' }, 'texto libre'],
        variables: [{ name: 'usuario', value: 'ana' }, { name: 'password', value: '[REDACTED]' }, { name: 'cabecera', value: '[REDACTED]' }],
        advertencias_archivos: [{ codigo: 'module_context_rules_invalid', archivo: '.qa/modules/checkout/context.yaml',
          motivo: "'rules' tiene 2 elemento(s) vacío(s), que se omiten" }],
      });
      for (const secret of secrets) expect(JSON.stringify(answer)).not.toContain(secret);
      expect(project.tree()).toEqual(before);
    });

    it('con solo una regla vacía deja la lista vacía, y el aviso nombra el archivo que se leyó', async () => {
      const warning = (archivo: string) => [{ codigo: 'module_context_rules_invalid', archivo, motivo: "'rules' tiene 1 elemento(s) vacío(s), que se omiten" }];
      module('checkout', 'rules: [null]\n');
      expect(await project.project('module_context', { module_key: 'checkout' })).toMatchObject({
        isError: false, rules: [], advertencias_archivos: warning('.qa/modules/checkout/context.yaml') });
      project.write('.qa/modules/checkout/views/default/context.yaml', 'rules: [~, { id: V1 }]\n');
      expect(await project.project('module_context', { module_key: 'checkout' })).toMatchObject({
        isError: false, rules: [{ id: 'V1' }], advertencias_archivos: warning('.qa/modules/checkout/views/default/context.yaml') });
    });

    it('redacta variables sensibles por nombre o patrón de secreto sin ocultar las variables operativas', async () => {
      const sentinels = [
        'S3cr3t-Pass-Alpha!',
        'tok_session_beta_9911',
        'key_api_gamma_8822',
        'sec_client_delta_7733',
        'cookie_val_epsilon_6644',
        'storage_zeta_5555',
        'clave_eta_4466',
        'pin_9384',
        'Bearer_theta_3377_secret',
        ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', 'eyJzdWIiOiJpb3RhIn0', 'sig_iota_2288'].join('.'),
        'kappa_url_pass_1199',
        'lambda_query_tok_1010',
        'mu_inline_pwd_2020',
        ['sk', 'test', 'fixtureNu3030'].join('_'),
        'nested_xi_secret_5050',
      ];
      module('checkout', [
        'description: Pago',
        'base_url: https://tienda.example.com',
        'variables:',
        '  usuario: comprador@example.com',
        '  moneda: MXN',
        '  status_code: 200',
        '  countryCode: MX',
        '  key_count: 4',
        '  author: qa-team',
        `  password: "${sentinels[0]}"`,
        `  session_token: "${sentinels[1]}"`,
        `  API_KEY: "${sentinels[2]}"`,
        `  clientSecret: "${sentinels[3]}"`,
        `  set-cookie: "${sentinels[4]}"`,
        `  storage_state: "${sentinels[5]}"`,
        `  contraseña: "${sentinels[6]}"`,
        `  pin: "${sentinels[7]}"`,
        '  private_key: null',
        `  cabecera_http: "Bearer ${sentinels[8]}"`,
        `  carga_jwt: "${sentinels[9]}"`,
        `  webhook_interno: "https://admin:${sentinels[10]}@staging.example.com/hook"`,
        `  callback_url: "https://staging.example.com/cb?access_token=${sentinels[11]}&modo=qa"`,
        `  cuerpo_json: '{"user":"ana","password":"${sentinels[12]}"}'`,
        `  proveedor_pago: "${sentinels[13]}"`,
        '  estructura_anidada:',
        '    rol: buyer',
        `    token: "${sentinels[14]}"`,
        '',
      ].join('\n'));

      const answer = await project.project('module_context', { module_key: 'checkout' });
      const serialized = JSON.stringify(answer);

      for (const sentinel of sentinels) {
        expect(serialized).not.toContain(sentinel);
      }
      expect(answer).toMatchObject({
        isError: false,
        status: 'success',
        read_only: true,
        module: 'checkout',
        variables: [
          { name: 'usuario', value: 'comprador@example.com' },
          { name: 'moneda', value: 'MXN' },
          { name: 'status_code', value: '200' },
          { name: 'countryCode', value: 'MX' },
          { name: 'key_count', value: '4' },
          { name: 'author', value: 'qa-team' },
          { name: 'password', value: '[REDACTED]' },
          { name: 'session_token', value: '[REDACTED]' },
          { name: 'API_KEY', value: '[REDACTED]' },
          { name: 'clientSecret', value: '[REDACTED]' },
          { name: 'set-cookie', value: '[REDACTED]' },
          { name: 'storage_state', value: '[REDACTED]' },
          { name: 'contraseña', value: '[REDACTED]' },
          { name: 'pin', value: '[REDACTED]' },
          { name: 'private_key', value: '[REDACTED]' },
          { name: 'cabecera_http', value: '[REDACTED]' },
          { name: 'carga_jwt', value: '[REDACTED]' },
          { name: 'webhook_interno', value: '[REDACTED]' },
          { name: 'callback_url', value: '[REDACTED]' },
          { name: 'cuerpo_json', value: '[REDACTED]' },
          { name: 'proveedor_pago', value: '[REDACTED]' },
          { name: 'estructura_anidada', value: '[REDACTED]' },
        ],
      });
    });

    it('distingue un archivo inválido, vacío, demasiado grande y uno que no es un archivo, sin citar su contenido', async () => {
      const label = '.qa/modules/checkout/context.yaml';
      const answer = () => project.project('module_context', { module_key: 'checkout' });
      const invalid = { isError: true, status: 'error', code: 'module_file_invalid', mensaje: `El archivo ${label} no se puede interpretar.` };
      module('checkout', 'clave: [SECRETO\n');
      expect(await answer()).toEqual(invalid);
      module('checkout', '');
      expect(await answer()).toEqual(invalid);
      module('checkout', `# ${'x'.repeat(256 * 1024)}\n`);
      expect(await answer()).toEqual({ isError: true, status: 'error', code: 'module_file_too_large', mensaje: `El archivo ${label} supera los límites de lectura.` });
      project.write('.qa/modules/otro/context.yaml/dentro.txt', '');
      expect(await project.project('module_context', { module_key: 'otro' })).toEqual({ isError: true, status: 'error',
        code: 'module_operation_failed', mensaje: 'No se pudo completar la operación (EISDIR en .qa/modules/otro/context.yaml).' });
    });
  });

  describe('search_selectors', () => {
    beforeEach(() => {
      module('login', null, { email: '#correo', Clave: '[data-test=pass]' });
      module('checkout', null, { total: '.EMAIL-total', numero: 7 });
    });

    it('busca en clave y expresión sin distinguir mayúsculas, en todos los módulos o en uno', async () => {
      const before = project.tree();
      expect(await project.project('search_selectors', { query: 'Email' })).toEqual({
        isError: false, status: 'success', read_only: true, modules_searched: 2, modules_skipped: 0, total: 2, truncated: false,
        matches: [{ module: 'checkout', key: 'total', selector: '.EMAIL-total' }, { module: 'login', key: 'email', selector: '#correo' }],
      });
      expect(await project.project('search_selectors', { query: '', module_key: 'checkout' })).toMatchObject({
        total: 2, matches: [{ key: 'total' }, { key: 'numero', selector: '7' }] });
      expect(project.tree()).toEqual(before);
    });

    it('omite y cuenta los módulos sin selectores legibles', async () => {
      project.write('.qa/modules/roto/selectors.json', '{');
      project.write('.qa/modules/nulo/selectors.json', 'null');
      project.write('.qa/modules/enorme/selectors.json', Buffer.alloc(8 * 1024 * 1024 + 1, 32));
      mkdirSync(project.path('.qa/modules/vacio'));
      expect(await project.project('search_selectors', { query: 'email' })).toMatchObject({ isError: false, modules_searched: 6, modules_skipped: 4, total: 2 });
      expect(await project.project('search_selectors', { query: 'email', module_key: 'no-existe' })).toMatchObject({ isError: false, modules_searched: 1, modules_skipped: 1, total: 0 });
    });

    it('respeta el índice de módulos, y un nombre hostil en él no sale de la carpeta', async () => {
      project.write('.qa/fuera/selectors.json', JSON.stringify({ selectors: { email: 'SECRETO' } }));
      project.write('.qa/modules/index.json', JSON.stringify([{ name: 'login' }, { name: '../fuera' }, { name: 5 }]));
      expect(await project.project('search_selectors', { query: 'email' })).toMatchObject({
        modules_searched: 3, modules_skipped: 2, matches: [{ module: 'login', key: 'email', selector: '#correo' }] });
    });

    it('sin módulos responde cero', async () => {
      const empty = { isError: false, modules_searched: 0, total: 0, matches: [] };
      project.write('.qa/modules/index.json', '[]');
      expect(await project.project('search_selectors', { query: 'email' })).toMatchObject(empty);
    });

    it('al agotarse el plazo deja de leer, y cuenta como omitidos los módulos que faltan', async () => {
      const scope = { root: project.root, authority: { generation: 'g', grant_id: 'c' } };
      expect(await searchSelectors(scope, 'email', undefined, 0)).toMatchObject({
        status: 'success', modules_searched: 2, modules_skipped: 2, matches: [], total: 0, truncated: true });
      expect(await searchSelectors(scope, 'email')).toMatchObject({ modules_skipped: 0, total: 2, truncated: false });
    });

    it('acota las coincidencias y conserva el total', async () => {
      module('enorme', null, Object.fromEntries(Array.from({ length: 20_005 }, (_, index) => [`campo${index}`, '#x'])));
      const answer = await project.project('search_selectors', { query: 'campo' });
      expect(answer).toMatchObject({ total: 20_005, truncated: true });
      expect(answer.matches).toHaveLength(20_000);
    });
  });

  describe('nombres y argumentos', () => {
    it('un nombre imposible se trata como un módulo que no existe', async () => {
      project.write('.qa/fuera/context.yaml', 'description: SECRETO\n');
      for (const module_key of HOSTILE_NAMES) {
        expect(await project.project('module_context', { module_key }), module_key).toMatchObject({ isError: true, code: 'module_context_not_found', mensaje: `El módulo '${module_key}' no existe en .qa/modules/` });
      }
      const [module_key] = HOSTILE_NAMES;
      expect(await project.project('module_update_preview', { module_key })).toMatchObject({ code: 'module_not_found' });
      expect(await project.project('module_backups', { module_key })).toMatchObject({ code: 'backups_not_found' });
      expect(await project.project('module_rollback', { module_key, backup_id: '../x', confirmation_token: TOKEN })).toMatchObject({ code: 'backups_not_found' });
    });

    it('un nombre muy largo no agranda la respuesta', async () => {
      const { mensaje } = await project.project('module_context', { module_key: 'x'.repeat(100_000) });
      expect((mensaje as string).length).toBeLessThan(1_200);
    });

    it.each(['con', 'NUL', 'com1.txt', 'punto.', 'espacio '])('el nombre reservado o ambiguo %j se trata como un módulo que no existe', async (module_key) => {
      module('punto', 'description: SECRETO\n', { email: 'SECRETO' });
      expect(await project.project('module_context', { module_key })).toEqual({ isError: true, status: 'error', code: 'module_context_not_found',
        mensaje: `El módulo '${module_key}' no existe en .qa/modules/` });
      expect(await project.project('module_update_preview', { module_key })).toMatchObject({ isError: true, code: 'module_not_found' });
      expect(await project.project('module_backups', { module_key })).toMatchObject({ isError: true, code: 'backups_not_found' });
      expect(await project.project('search_selectors', { module_key, query: '' })).toMatchObject({ isError: false, modules_searched: 1, modules_skipped: 1, matches: [] });
    });

    it('no sigue una unión en la carpeta del módulo', async () => {
      const outside = join(project.base, 'fuera');
      mkdirSync(outside);
      writeFileSync(join(outside, 'context.yaml'), 'description: SECRETO\n');
      writeFileSync(join(outside, 'selectors.json'), '{"selectors":{"email":"SECRETO"}}');
      mkdirSync(project.path('.qa/modules'));
      symlinkSync(outside, project.path('.qa/modules/enlace'), 'junction');

      for (const [action, args] of [['module_context', {}], ['search_selectors', { query: '' }], ['module_update_preview', {}]] as const) {
        const answer = await project.project(action, { module_key: 'enlace', ...args });
        expect(answer, action).toMatchObject({ isError: true, code: 'project_path_unsafe' });
        expect(JSON.stringify(answer)).not.toContain('SECRETO');
      }
      expect(await project.project('search_selectors', { query: '' })).toMatchObject({ isError: false, modules_skipped: 1, matches: [] });
    });

    it('solo admite las claves de cada acción', () => {
      const valid = new ProjectHandler({}).validateArguments.bind(new ProjectHandler({}));
      const targetPath = project.root;
      const accepted = [
        { action: 'module_context', module_key: 'm' },
        { action: 'search_selectors', query: '' }, { action: 'search_selectors', query: 'x', module_key: 'm' },
        { action: 'module_update_preview', module_key: 'm', include_protected: true },
        { action: 'module_update_apply', module_key: 'm', confirmation_token: TOKEN },
        { action: 'module_backups', backup_id: 'b' }, { action: 'module_backups', module_key: 'm' },
        { action: 'module_rollback', module_key: 'm', backup_id: 'b', confirmation_token: TOKEN },
      ];
      for (const args of accepted) {
        expect(valid({ targetPath, ...args }), JSON.stringify(args)).toBe(true);
        expect(valid(args), 'sin targetPath').toBe(false);
        for (const foreign of [{ project_id: 'p' }, { canonical_root: targetPath }, { limit: 1 }, { otra: 1 }]) {
          expect(valid({ targetPath, ...args, ...foreign }), JSON.stringify(foreign)).toBe(false);
        }
      }
      for (const args of [
        { action: 'module_context' }, { action: 'module_context', module_key: '' }, { action: 'module_context', module_key: 1 },
        { action: 'module_context', module_key: 'm', query: 'x' }, { action: 'search_selectors' }, { action: 'search_selectors', query: 'x'.repeat(4097) },
        { action: 'module_update_preview', module_key: 'm', include_protected: 'true' }, { action: 'module_update_preview', module_key: 'm', confirmation_token: TOKEN },
        { action: 'module_update_apply', module_key: 'm' }, { action: 'module_update_apply', module_key: 'm', confirmation_token: 'A'.repeat(64) },
        { action: 'module_backups' }, { action: 'module_backups', backup_id: '' },
        { action: 'module_rollback', module_key: 'm', confirmation_token: TOKEN }, { action: 'module_rollback', backup_id: 'b', confirmation_token: TOKEN },
        { action: 'create', query: 'x' }, { action: 'create', include_protected: true }, { action: 'create', backup_id: 'b' },
      ]) expect(valid({ targetPath, ...args }), JSON.stringify(args)).toBe(false);
    });

    it('responde invalid_arguments a través del servidor', async () => {
      expect(await project.project('module_backups')).toMatchObject({ isError: true, code: 'invalid_arguments' });
    });
  });

  describe('autorización', () => {
    it('sin concesión no lee ni crea nada', async () => {
      project.dispose();
      project = new LocalProject({ authorized: false });
      module('checkout', 'description: SECRETO\n');
      const before = project.tree();
      for (const [action, args] of [['module_context', { module_key: 'checkout' }], ['search_selectors', { query: '' }],
        ['module_update_preview', { module_key: 'checkout' }], ['module_backups', { module_key: 'checkout' }]] as const) {
        const answer = await project.project(action, args);
        expect(answer, action).toMatchObject({ isError: true, status: 'blocked', code: 'workspace_persistent_authority_required' });
        expect(JSON.stringify(answer)).not.toContain('SECRETO');
      }
      expect(project.tree()).toEqual(before);
    });

    it('un proyecto registrado sin acceso responde el código del permiso', async () => {
      project.register({ access: false });
      expect(await project.project('module_context', { module_key: 'checkout' })).toMatchObject({ isError: true, status: 'blocked', code: 'capability_access_revoked' });
    });

    it('el bloqueo del host ocupado se informa como reintentable', async () => {
      const service = { release: acquireProjectOperation(project.hostDirectory) };
      try {
        expect(await project.project('module_context', { module_key: 'checkout' })).toMatchObject({ isError: true, code: 'project_storage_busy' });
      } finally { service.release(); }
    });

    it('la operación comprueba por sí misma la concesión, el permiso y el bloqueo, aunque el servidor no lo hiciera', async () => {
      const run = vi.fn(() => ({ status: 'success' }));
      const ask = async (dependencies: Parameters<typeof withAuthorizedRoot>[0]) =>
        JSON.parse(toolText(await withAuthorizedRoot(dependencies, project.root, 'module_operation_failed', run))) as Record<string, unknown>;
      const required = { status: 'blocked', code: 'workspace_persistent_authority_required' };
      const { QapApplicationService } = await import('../application/application-service.js');
      const service = new QapApplicationService({ hostRootDir: join(project.base, 'host', 'application'), projectOperationDirectory: project.hostDirectory });
      try {
        const registered = { applicationService: service, isRegisteredProjectRoot: () => true };
        expect(await ask({})).toEqual(required);
        expect(await ask({ applicationService: service })).toEqual(required);
        expect(await ask({ applicationService: service, isRegisteredProjectRoot: () => false })).toEqual(required);
        const validate = vi.spyOn(service, 'validateRootAuthorizationReference').mockReturnValueOnce(false);
        expect(await ask(registered)).toEqual(required);
        validate.mockRestore();
        const release = acquireProjectOperation(project.hostDirectory);
        try { expect(await ask(registered)).toEqual({ status: 'blocked', code: 'project_storage_busy', retryable: true }); } finally { release(); }
        project.register({ access: false });
        expect(await ask(registered)).toEqual({ status: 'blocked', code: 'capability_access_revoked' });
        expect(run).not.toHaveBeenCalled();
      } finally { service.close(); }
      const handler = new ProjectHandler({ projectRoots: [join(project.base, 'otra')], applicationService: service, isRegisteredProjectRoot: () => true });
      expect(JSON.parse(toolText(await handler.execute({ action: 'module_context', targetPath: project.root, module_key: 'm' })))).toMatchObject({
        code: 'workspace_authorization_required' });
      expect(JSON.parse(toolText(await new ProjectHandler({ applicationService: service }).execute({ action: 'module_context', targetPath: project.root, module_key: 'm' })))).toMatchObject({
        code: 'workspace_authorization_required' });
    });

    it('en un servidor con el proyecto vinculado, una consulta solo añade su registro', async () => {
      module('checkout', 'description: Pago\n');
      const client = new Client({ name: 'prueba', version: '1' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await createAuthorizedMcpServer({ projectRoots: [project.root], managed: true }).connect(serverTransport);
      await client.connect(clientTransport);
      const call = async (name: string, args: Record<string, unknown>) =>
        JSON.parse(toolText(await client.callTool({ name, arguments: { targetPath: project.root, ...args } }))) as Record<string, unknown>;
      await call('qap_start', { base_url: 'http://127.0.0.1:4100/' });
      const withoutLogs = () => Object.entries(project.tree()).filter(([path]) => !path.startsWith('.qa/logs'));
      const before = withoutLogs();
      expect(await call('qap_project', { action: 'module_context', module_key: 'checkout' })).toMatchObject({ status: 'success', description: 'Pago' });
      expect(await call('qap_prune', { dryRun: true, includeExecutions: true })).toMatchObject({ status: 'success', read_only: true });
      expect(withoutLogs()).toEqual(before);
      await client.close();
    });
  });
});
