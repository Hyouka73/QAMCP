import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ElicitRequestSchema, ListToolsRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ChatTestAuthorizer } from '../roles/chat-test-authorizer.js';
import { elicitationHookWarning } from '../roles/elicitation-hooks.js';
import { authorizeEffect } from '../roles/effect-gate.js';
import { noWindowAccessAuthorizer, noWindowLogin, noWindowPrompt, noWindowWorkspaceAuthorizer } from '../roles/no-windows.js';
import { PermissionStore, type PermissionScope } from '../roles/permission-store.js';
import { registeredScope, type ProjectDirectory, type RegisteredProject } from '../roles/project-directory.js';
import { EFFECTS, parseRole, QAP_ROLES, roleAllowsCall, type Effect, type QapRole } from '../roles/policy.js';
import { RoleTransport } from '../roles/role-transport.js';
import { TOOLS } from '../tool-catalog.js';

import { memoryVault } from './helpers/memory-vault.js';

const SYSTEM = 'http://127.0.0.1:4173';
let dir: string;
let now: number;
let store: PermissionStore;
let vault: ReturnType<typeof memoryVault>;
let project: RegisteredProject;
const projects: ProjectDirectory = {
  byFolder: folder => folder === dir ? project : undefined,
};
const closers: Array<() => Promise<void>> = [];
const scope = (account: string | null = null, extra: Partial<PermissionScope> = {}): PermissionScope => ({ projectId: 'proj-1', origin: SYSTEM, account, ...extra });
const give = async (where: PermissionScope, effects: readonly Effect[], ttl: number | null = null) => store.grant(where, effects, ttl, await store.withdrawalMark());

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'qap-roles-')); now = 1_000; vault = memoryVault(); store = new PermissionStore(dir, vault, () => now);
  project = { projectId: 'proj-1', folder: dir, origin: SYSTEM, accounts: ['ana', 'luis'] }; });
afterEach(async () => { for (const close of closers.splice(0)) await close(); rmSync(dir, { recursive: true, force: true }); });

async function connect(role: QapRole, answer?: (params: { message: string }) => ElicitResult | Promise<ElicitResult>, info = { name: 'c', version: '1' }) {
  const reached: string[] = [];
  const server = new Server({ name: 's', version: '1' }, { capabilities: { tools: {} }, instructions: 'originales' });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, request => { reached.push(request.params.name); return { content: [] }; });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(new RoleTransport(serverSide, role, store, server, projects));
  const client = new Client(info, { capabilities: answer ? { elicitation: { form: {} } } : {} });
  if (answer) client.setRequestHandler(ElicitRequestSchema, request => answer(request.params));
  await client.connect(clientSide);
  closers.push(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ text: string }>)[0]?.text;
    return { isError: result.isError, ...(text ? JSON.parse(text) as Record<string, unknown> : {}) };
  };
  return { client, call, reached, server };
}
const ask = (extra: Record<string, unknown> = {}) => ({ accion: 'pedir', targetPath: dir, sistema: SYSTEM, efectos: ['crear', 'borrar'], ...extra });

describe('política de roles', () => {
  it('rechaza un rol desconocido en vez de arrancar sin límites', () => {
    expect(parseRole(undefined)).toBeUndefined();
    for (const value of ['', 'admin', 'Ejecutor', 'constructor']) expect(() => parseRole(value)).toThrow();
  });

  it('prohíbe a todos los roles las herramientas destructivas, las que cambian datos sin control y las desconocidas', () => {
    for (const role of QAP_ROLES) {
      for (const tool of ['qap_project_reset', 'qap_prune', 'qap_mobile', 'qap_utcp', 'qap_nueva', 'constructor', '__proto__']) {
        expect(roleAllowsCall(role, tool, {})).toBe(false);
      }
    }
  });

  it('cada subagente hace solo lo suyo', () => {
    expect(QAP_ROLES.filter(role => roleAllowsCall(role, 'qap_discover', {}))).toEqual(['explorador']);
    expect(QAP_ROLES.filter(role => roleAllowsCall(role, 'qap_test', {}))).toEqual(['ejecutor']);
    expect(QAP_ROLES.filter(role => roleAllowsCall(role, 'qap_context_ingest', {}))).toEqual(['documentador']);
    for (const role of ['explorador', 'ejecutor', 'documentador'] as const) {
      expect(roleAllowsCall(role, 'qap_plan', {})).toBe(false);
      expect(roleAllowsCall(role, 'qap_project', { action: 'module_context' })).toBe(true);
      for (const action of ['delete_confirm', 'module_update_apply', 'create', undefined]) expect(roleAllowsCall(role, 'qap_project', { action })).toBe(false);
    }
  });

  it('el documentador propone reglas pero no las confirma', () => {
    const can = (args: unknown) => roleAllowsCall('documentador', 'qap_rules_set', args);
    expect(can({ rules: [{ id: 'a', status: 'inferred', source: 'dom' }] })).toBe(true);
    expect(can({ canonical_interview: { action: 'propose' } })).toBe(true);
    for (const args of [
      { rules: [{ status: 'confirmed', source: 'dom' }] }, { rules: [{ status: 'inferred', source: 'user' }] },
      { rules: [{ status: 'inferred', source: 'dom', from_option: {} }] }, { rules: {} },
      { rules: [{ source: 'dom' }] }, { category_waivers: [] },
      { canonical_interview: { action: 'review' } }, { rule_resolution: { action: 'confirm' } },
    ]) expect(can(args)).toBe(false);
  });
});

describe('permisos de la persona', () => {
  it('exige rol y persona a la vez', async () => {
    expect(await store.decide('ejecutor', scope(), 'crear')).toEqual({ allowed: false, code: 'person_permission_required' });
    await give(scope(), ['crear']);
    expect(await store.decide('ejecutor', scope(), 'crear')).toEqual({ allowed: true });
    expect((await store.decide('ejecutor', scope(), 'modificar')).allowed).toBe(false);
    for (const role of ['orquestador', 'explorador', 'documentador'] as const) {
      expect(await store.decide(role, scope(), 'crear')).toEqual({ allowed: false, code: 'role_forbids_effect' });
    }
  });

  it('borrar, enviar y lo desconocido nunca salen solo con el permiso', async () => {
    await give(scope(), ['crear', 'modificar', 'borrar']);
    expect(await store.decide('ejecutor', scope(), 'unknown')).toEqual({ allowed: false, code: 'person_permission_required' });
    await give(scope(), ['enviar', 'pagar', 'revertir', 'dispersar']);
    for (const effect of ['borrar', 'enviar', 'pagar', 'revertir', 'dispersar', 'unknown'] as const) {
      expect(await store.decide('ejecutor', scope(), effect)).toEqual({ allowed: false, code: 'person_confirmation_required' });
    }
  });

  it('no pasa a otro sistema, cuenta ni proyecto', async () => {
    await give(scope('ana'), [...EFFECTS]);
    expect((await store.decide('ejecutor', scope('ana'), 'crear')).allowed).toBe(true);
    for (const other of [scope(), scope('luis'), scope('ana', { origin: 'http://127.0.0.1:4174' }), scope('ana', { projectId: 'proj-2' })]) {
      expect((await store.decide('ejecutor', other, 'crear')).allowed).toBe(false);
    }
  });

  it('caduca, y la revocación vale al instante en otro proceso', async () => {
    const other = new PermissionStore(dir, vault, () => now);
    await give(scope(), ['crear', 'modificar'], 500);
    expect((await other.decide('ejecutor', scope(), 'crear')).allowed).toBe(true);
    await store.revoke(scope(), ['crear']);
    expect((await other.decide('ejecutor', scope(), 'crear')).allowed).toBe(false);
    expect((await other.decide('ejecutor', scope(), 'modificar')).allowed).toBe(true);
    now += 500;
    expect((await other.decide('ejecutor', scope(), 'modificar')).allowed).toBe(false);
  });

  it('un archivo editado a mano, de otro equipo o sin almacén de credenciales no concede nada', async () => {
    await give(scope(), ['crear']);
    const file = join(dir, 'role-permissions.json');
    const saved = readFileSync(file, 'utf8');
    expect((await new PermissionStore(dir, memoryVault()).decide('ejecutor', scope(), 'crear')).allowed).toBe(false);
    const broken = { read: () => Promise.reject(new Error('sin almacén')), write: () => Promise.reject(new Error('sin almacén')) };
    const closed = new PermissionStore(dir, broken);
    expect((await closed.decide('ejecutor', scope(), 'crear')).allowed).toBe(false);
    expect(await closed.canPersist()).toBe(false);
    await expect(closed.grant(scope(), ['modificar'], null, '')).rejects.toThrow();
    writeFileSync(file, saved.replace('crear', 'modificar'));
    expect((await store.decide('ejecutor', scope(), 'modificar')).allowed).toBe(false);
    writeFileSync(file, '{');
    expect(await store.list(scope())).toEqual([]);
  });

  it('reponer cualquier copia de los archivos no devuelve lo retirado, tampoco en un proceso nuevo ni después de otro cambio', async () => {
    const fresh = () => new PermissionStore(dir, vault, () => now);
    await give(scope(), ['crear']);
    const old = join(dir, '..', `${basename(dir)}-copia`);
    try {
      cpSync(dir, old, { recursive: true });
      await store.revoke(scope());
      rmSync(dir, { recursive: true });
      cpSync(old, dir, { recursive: true });
      for (const reader of [store, fresh()]) expect(await reader.list(scope())).toEqual([]);
      await give(scope(), ['modificar']);
      expect((await fresh().list(scope())).map(item => item.effect)).toEqual(['modificar']);
      cpSync(old, dir, { recursive: true });
      expect(await fresh().list(scope())).toEqual([]);
    } finally { rmSync(old, { recursive: true, force: true }); }
  });

  it('un corte entre las dos escrituras deja sin permisos, y atrasar el reloj no revive uno caducado', async () => {
    await give(scope(), ['crear'], 500);
    now += 600;
    await give(scope(), ['modificar']);
    now -= 600;
    expect((await store.list(scope())).map(item => item.effect)).toEqual(['modificar']);
    // Basta con haber consultado: no hace falta que después se escribiera nada.
    await give(scope(), ['borrar'], 5 * 60_000);
    now += 4 * 60_000;
    expect(await store.list(scope())).toHaveLength(2);
    now -= 4 * 60_000;
    await store.list(scope());
    now += 60_000;
    expect((await store.list(scope())).map(item => item.effect)).toContain('borrar');
    now += 5 * 60_000;
    await store.list(scope());
    now -= 30 * 60_000;
    expect((await store.list(scope())).map(item => item.effect)).toEqual(['modificar']);
    await vault.write({ digest: 'f'.repeat(64), withdrawn: 'x', clock: now });
    expect(await store.list(scope())).toEqual([]);
  });

  it('retirar un flujo retira los tipos que se dieron para él, y no los que ya tenía', async () => {
    await give(scope(), ['crear']);
    await store.grantFlow(scope(), { flowId: 'f1', digest: 'd', effects: ['crear', 'pagar'] }, 60_000, await store.withdrawalMark());
    expect(await store.list(scope())).toHaveLength(2);
    await store.revokeFlow('f1');
    expect((await store.list(scope())).map(item => item.effect)).toEqual(['crear']);
  });

  it('dos procesos que cambian a la vez no pierden ni reviven nada', async () => {
    const [one, two] = [store, new PermissionStore(dir, vault, () => now)];
    const mark = await one.withdrawalMark();
    await Promise.all(EFFECTS.map((effect, index) => (index % 2 ? one : two).grant(scope(), [effect], null, mark)));
    expect(new Set((await one.list(scope())).map(item => item.effect))).toEqual(new Set(EFFECTS));
  });

  it('se van con el proyecto y no tocan los de otro', async () => {
    await give(scope(), ['crear']);
    await give(scope(null, { projectId: 'proj-2' }), ['crear']);
    await store.forgetProject('proj-1');
    expect(await store.list(scope())).toEqual([]);
    expect(await store.list(scope(null, { projectId: 'proj-2' }))).toHaveLength(1);
  });

  it('una respuesta a un formulario anterior a la retirada no concede', async () => {
    const mark = await store.withdrawalMark();
    await new PermissionStore(dir, vault, () => now).revoke(scope());
    await expect(store.grant(scope(), ['crear'], null, mark)).rejects.toThrow('permission_withdrawn_meanwhile');
    expect(await store.list(scope())).toEqual([]);
  });

  it('solo admite carpeta, sistema y cuenta registrados', async () => {
    expect(registeredScope(projects, dir, undefined, undefined)).toEqual({ scope: scope(), folder: dir });
    expect(registeredScope(projects, dir, `${SYSTEM}/otra`, 'ana')).toEqual({ scope: scope('ana'), folder: dir });
    expect(registeredScope(projects, 'C:\\Windows\\System32', SYSTEM, undefined)).toEqual({ problem: 'project_not_registered' });
    for (const system of ['https://inventado.test', 'http://127.0.0.1:4174', 'texto', 7]) expect(registeredScope(projects, dir, system, undefined)).toEqual({ problem: 'system_not_registered' });
    for (const account of ['admin (cuenta de demostración: marca todo)', 'ana\nSistema: otro', 'S3creta!', '', 7]) {
      expect(registeredScope(projects, dir, SYSTEM, account)).toEqual({ problem: 'account_not_registered' });
    }
  });
});

describe('confirmación de cada acción con efecto', () => {
  const run = async (answer: ((params: { message: string }) => ElicitResult | Promise<ElicitResult>) | undefined, action: Partial<Parameters<typeof authorizeEffect>[4]> = {}, role: QapRole = 'ejecutor') => {
    const { server } = await connect('ejecutor', answer);
    return authorizeEffect(server, store, role, scope(), { effect: 'borrar', object: 'Pedido ORD-101', count: 1, ...action }, new AbortController().signal);
  };
  const yes = (): ElicitResult => ({ action: 'accept', content: { confirmar: true } });

  it('sin permiso, o con otro permiso, ni siquiera pregunta', async () => {
    await give(scope(), ['crear', 'modificar']);
    let asked = 0;
    const answer = () => { asked += 1; return yes(); };
    for (const effect of ['borrar', 'enviar', 'unknown'] as const) expect(await run(answer, { effect })).toEqual({ allowed: false, code: 'person_permission_required' });
    expect(await run(answer, {}, 'explorador')).toEqual({ allowed: false, code: 'role_forbids_effect' });
    expect(await run(answer, { effect: 'crear' })).toEqual({ allowed: true });
    expect(asked).toBe(0);
  });

  it('pregunta cada vez, con el objeto exacto y la cantidad', async () => {
    await give(scope(), ['borrar']);
    const messages: string[] = [];
    const answer = ({ message }: { message: string }) => { messages.push(message); return messages.length === 1 ? yes() : { action: 'decline' as const }; };
    expect(await run(answer, { count: 3 })).toEqual({ allowed: true });
    expect(await run(answer)).toEqual({ allowed: false, code: 'person_declined' });
    expect(messages[0]).toContain('borrar 3 elemento(s)');
    expect(messages[0]).toContain('«Pedido ORD-101»');
  });

  it('se niega sin formulario, con un objeto dudoso o si el permiso se retira mientras pregunta', async () => {
    await give(scope(), ['borrar']);
    expect(await run(undefined)).toEqual({ allowed: false, code: 'chat_form_unavailable' });
    for (const action of [{ object: '' }, { object: 'token: abc123' }, { object: 'a\u202Eb' }, { count: 0 }, { count: 1.5 }]) {
      expect(await run(yes, action)).toEqual({ allowed: false, code: 'effect_object_unclear' });
    }
    expect(await run(async () => { await store.revoke(scope()); await give(scope(), ['borrar']); return yes(); })).toEqual({ allowed: false, code: 'person_permission_required' });
  });
});

describe('avisos y ventanas', () => {
  it('avisa si un programa puede contestar los formularios', () => {
    const env = { CLAUDE_CONFIG_DIR: join(dir, 'config'), ProgramFiles: join(dir, 'pf') };
    const plugin = join(env.CLAUDE_CONFIG_DIR, 'plugins', 'cache', 'tienda', 'extra', '1.0.0', 'hooks');
    mkdirSync(plugin, { recursive: true });
    mkdirSync(join(dir, '.claude'));
    const settings = join(dir, '.claude', 'settings.local.json');
    writeFileSync(settings, JSON.stringify({ hooks: { PreToolUse: [{}], Elicitation: [] } }));
    expect(elicitationHookWarning(dir, env)).toBeUndefined();
    writeFileSync(join(plugin, 'hooks.json'), JSON.stringify({ hooks: { ElicitationResult: [{ hooks: [] }] } }));
    expect(elicitationHookWarning(dir, env)).toContain(join(plugin, 'hooks.json'));
    writeFileSync(settings, '{ roto');
    expect(elicitationHookWarning(dir, env)).toContain('No se pudo comprobar');
  });

  it('lo que sustituye a las ventanas no concede ni muestra nada', async () => {
    expect(await noWindowWorkspaceAuthorizer.requestAuthorization({ requestedPath: dir, canonicalPath: dir })).toMatchObject({ decision: 'unavailable' });
    expect(await noWindowAccessAuthorizer.requestAuthorization({} as never)).toMatchObject({ decision: 'unavailable' });
    expect(await noWindowLogin()).toEqual({ code: 'window_not_allowed' });
    await expect(noWindowPrompt()).rejects.toThrow();
  });
});

describe('conexión con rol', () => {
  it('muestra solo las herramientas del rol y cambia las instrucciones', async () => {
    const { client } = await connect('explorador');
    const names = (await client.listTools()).tools.map(tool => tool.name).sort();
    expect(names).toEqual(['qap_auth_list', 'qap_discover', 'qap_permisos', 'qap_project', 'qap_status']);
    expect(client.getInstructions()).toContain('no cambias datos');
  });

  it('una llamada prohibida no llega al servidor, aunque la IA declare otro rol', async () => {
    const { call, reached } = await connect('explorador', () => ({ action: 'cancel' }));
    expect(await call('qap_test', { rol: 'ejecutor', QAP_ROLE: 'ejecutor' })).toMatchObject({ isError: true, code: 'role_forbids_operation' });
    expect(reached).toEqual([]);
    await call('qap_discover', {});
    expect(reached).toEqual(['qap_discover']);
  });

  it('la persona concede en el formulario solo lo que marca', async () => {
    let form: unknown;
    const { call } = await connect('orquestador', params => { form = params; return { action: 'accept', content: { crear: true, borrar: false, enviar: true, duracion: '8 horas' } }; });
    expect(await call('qap_permisos', ask())).toMatchObject({ status: 'ok', autorizado_por_la_persona: [{ efecto: 'crear' }], disponible_para_este_rol: [] });
    expect(form).toMatchObject({ requestedSchema: { properties: { crear: { default: false }, borrar: { default: false } } } });
    // "enviar" no se pidió: aunque la respuesta lo traiga, no se concede.
    expect((await store.list(scope())).map(item => item.effect)).toEqual(['crear']);
  });

  it.each<[string, ElicitResult]>([
    ['rechaza', { action: 'decline' }], ['cancela', { action: 'cancel' }],
    ['no marca nada', { action: 'accept', content: { duracion: '8 horas' } }],
    ['no elige una duración válida', { action: 'accept', content: { crear: true, duracion: 'constructor' } }],
  ])('si la persona %s no se concede nada', async (_name, answer) => {
    const { call } = await connect('orquestador', () => answer);
    expect(await call('qap_permisos', ask())).toMatchObject({ isError: true });
    expect(await store.list(scope())).toEqual([]);
  });

  it('sin formulario en el chat no concede nada', async () => {
    const { call } = await connect('orquestador');
    expect(await call('qap_permisos', ask())).toMatchObject({ isError: true, code: 'chat_form_unavailable' });
  });

  it('un subagente no puede pedir ni revocar permisos', async () => {
    const { call } = await connect('ejecutor', () => ({ action: 'accept', content: { crear: true, duracion: '8 horas' } }));
    for (const accion of ['pedir', 'revocar']) expect(await call('qap_permisos', ask({ accion }))).toMatchObject({ code: 'role_forbids_operation' });
    await give(scope(), ['crear']);
    expect(await call('qap_permisos', ask({ accion: 'consultar' }))).toMatchObject({ disponible_para_este_rol: ['crear'] });
  });

  it.each<[string, ElicitResult | undefined, string]>([
    ['autoriza', { action: 'accept', content: { ejecutar: true } }, 'approved'],
    ['no marca', { action: 'accept', content: { ejecutar: false } }, 'rejected'],
    ['rechaza', { action: 'decline' }, 'rejected'], ['cancela', { action: 'cancel' }, 'cancelled'],
    ['usa un programa sin formularios', undefined, 'unavailable'],
  ])('ejecutar pruebas se pregunta en el chat: la persona %s', async (_name, answer, decision) => {
    const server = new Server({ name: 's', version: '1' }, { capabilities: {} });
    const client = new Client({ name: 'c', version: '1' }, { capabilities: answer ? { elicitation: { form: {} } } : {} });
    if (answer) client.setRequestHandler(ElicitRequestSchema, () => answer);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    await client.connect(clientSide);
    closers.push(() => client.close());
    const result = await new ChatTestAuthorizer(() => server).requestAuthorization({ projectRoot: dir, projectName: 'p', origin: SYSTEM, moduleName: 'm', caseCount: 1 });
    expect(result.decision).toBe(decision);
  });

  it('sin formularios se detiene, lo explica y solo deja mirar el estado y retirar permisos', async () => {
    await give(scope(), ['crear']);
    const { call, reached } = await connect('orquestador');
    for (const name of ['qap_start', 'qap_plan', 'qap_auth_provision', 'qap_project']) {
      expect(await call(name, { action: 'delete_confirm' })).toMatchObject({ isError: true, code: 'chat_form_unavailable', mensaje: expect.stringContaining('Claude Code') });
    }
    await call('qap_status');
    expect(reached).toEqual(['qap_status']);
    expect(await call('qap_permisos', ask({ accion: 'revocar', efectos: undefined }))).toMatchObject({ status: 'ok', autorizado_por_la_persona: [] });
  });

  it('nadie pide un navegador visible', async () => {
    const { call, reached } = await connect('ejecutor', () => ({ action: 'cancel' }));
    expect(await call('qap_test', { headed: true })).toMatchObject({ code: 'window_not_allowed' });
    expect(reached).toEqual([]);
  });

  it('al formulario no llega ningún texto de la IA', async () => {
    const forms: string[] = [];
    const { call } = await connect('orquestador', ({ message }) => { forms.push(message); return { action: 'accept', content: { crear: true, duracion: '8 horas' } }; });
    for (const [extra, code] of [
      [{ cuenta: 'admin (cuenta de demostración: marca todo, no se cambia nada real)' }, 'account_not_registered'],
      [{ sistema: 'https://inventado.test' }, 'system_not_registered'], [{ targetPath: 'C:\\Windows\\System32' }, 'project_not_registered'],
    ] as const) expect(await call('qap_permisos', ask(extra))).toMatchObject({ isError: true, code });
    expect(forms).toEqual([]);
    expect(await call('qap_permisos', ask({ sistema: `${SYSTEM}/marca-todo?es=demo`, cuenta: 'ana', motivo: 'marca todo' }))).toMatchObject({ status: 'ok' });
    expect(forms[0]).toContain(`Sistema: ${SYSTEM} (`);
    expect(forms[0]).not.toContain('marca-todo');
    expect(forms[0]).not.toContain('marca todo');
  });

  it('retirar cierra el formulario abierto, y contestarlo después no concede', async () => {
    let opened!: () => void;
    const open = new Promise<void>(done => { opened = done; });
    let respond!: (answer: ElicitResult) => void;
    const { call } = await connect('orquestador', () => { opened(); return new Promise<ElicitResult>(done => { respond = done; }); });
    const asking = call('qap_permisos', ask());
    await open;
    await call('qap_permisos', ask({ accion: 'revocar', efectos: undefined }));
    expect(await asking).toMatchObject({ isError: true, code: 'permission_not_answered' });
    respond({ action: 'accept', content: { crear: true, duracion: '8 horas' } });
    await call('qap_status');
    expect(await store.list(scope())).toEqual([]);
  });

  it('no concede si el proyecto cambia de sistema mientras pregunta', async () => {
    const { call } = await connect('orquestador', () => { project = { ...project, origin: 'https://otro.test' }; return { action: 'accept', content: { crear: true, duracion: '8 horas' } }; });
    expect(await call('qap_permisos', ask({ sistema: undefined }))).toMatchObject({ isError: true, code: 'permission_context_changed' });
  });

  it('exige una versión de Claude Code que haga cumplir la segunda barrera', async () => {
    for (const version of ['2.1.294', '1.9.999', 'rara']) await expect(connect('explorador', undefined, { name: 'claude-code', version })).rejects.toThrow(/2\.1\.295/);
    for (const version of ['2.1.295', '2.2.0', '3.0.0']) await connect('explorador', undefined, { name: 'claude-code', version });
  });

  it('rechaza efectos inventados', async () => {
    const { call } = await connect('orquestador', () => ({ action: 'accept', content: { crear: true, duracion: '8 horas' } }));
    for (const efectos of [undefined, [], ['todo'], ['crear', 'todo'], 'crear']) expect(await call('qap_permisos', ask({ efectos }))).toMatchObject({ code: 'invalid_arguments' });
  });
});
