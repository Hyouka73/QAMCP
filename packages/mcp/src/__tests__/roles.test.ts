import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ElicitRequestSchema, ListToolsRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ChatTestAuthorizer } from '../roles/chat-test-authorizer.js';
import { PermissionStore, permissionScope } from '../roles/permission-store.js';
import { EFFECTS, parseRole, QAP_ROLES, roleAllowsCall, type QapRole } from '../roles/policy.js';
import { RoleTransport } from '../roles/role-transport.js';
import { TOOLS } from '../tool-catalog.js';

const KEY = 'ab'.repeat(32);
const SYSTEM = 'http://127.0.0.1:4173';
let dir: string;
let now: number;
let store: PermissionStore;
const closers: Array<() => Promise<void>> = [];

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'qap-roles-')); now = 1_000; store = new PermissionStore(dir, KEY, () => now); });
afterEach(async () => { for (const close of closers.splice(0)) await close(); rmSync(dir, { recursive: true, force: true }); });

async function connect(role: QapRole, answer?: (params: unknown) => ElicitResult) {
  const reached: string[] = [];
  const server = new Server({ name: 's', version: '1' }, { capabilities: { tools: {} }, instructions: 'originales' });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, request => { reached.push(request.params.name); return { content: [] }; });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(new RoleTransport(serverSide, role, store, server));
  const client = new Client({ name: 'c', version: '1' }, { capabilities: answer ? { elicitation: { form: {} } } : {} });
  if (answer) client.setRequestHandler(ElicitRequestSchema, request => answer(request.params));
  await client.connect(clientSide);
  closers.push(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ text: string }>)[0]?.text;
    return { isError: result.isError, ...(text ? JSON.parse(text) as Record<string, unknown> : {}) };
  };
  return { client, call, reached };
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
  const scope = (system = SYSTEM, account?: string) => permissionScope(dir, system, account)!;

  it('exige rol y persona a la vez', () => {
    expect(store.decide('ejecutor', scope(), 'crear')).toEqual({ allowed: false, code: 'person_permission_required' });
    store.grant(scope(), ['crear'], null);
    expect(store.decide('ejecutor', scope(), 'crear')).toEqual({ allowed: true });
    expect(store.decide('ejecutor', scope(), 'borrar').allowed).toBe(false);
    for (const role of ['orquestador', 'explorador', 'documentador'] as const) {
      expect(store.decide(role, scope(), 'crear')).toEqual({ allowed: false, code: 'role_forbids_effect' });
    }
  });

  it('una acción de efecto desconocido exige los cuatro permisos', () => {
    store.grant(scope(), ['crear', 'modificar', 'borrar'], null);
    expect(store.decide('ejecutor', scope(), 'unknown').allowed).toBe(false);
    store.grant(scope(), ['enviar'], null);
    expect(store.decide('ejecutor', scope(), 'unknown').allowed).toBe(true);
  });

  it('no pasa a otro sistema, cuenta ni carpeta', () => {
    store.grant(scope(SYSTEM, 'ana'), [...EFFECTS], null);
    expect(store.decide('ejecutor', scope(`${SYSTEM}/pedidos`, 'ana'), 'crear').allowed).toBe(true);
    for (const other of [scope(), scope(SYSTEM, 'luis'), scope('http://127.0.0.1:4174', 'ana'), scope('https://127.0.0.1:4173', 'ana'),
      permissionScope(join(dir, 'otra'), SYSTEM, 'ana')!]) expect(store.decide('ejecutor', other, 'crear').allowed).toBe(false);
  });

  it('caduca, y la revocación vale al instante en otro proceso', () => {
    const other = new PermissionStore(dir, KEY, () => now);
    store.grant(scope(), ['crear', 'enviar'], 500);
    expect(other.decide('ejecutor', scope(), 'crear').allowed).toBe(true);
    store.revoke(scope(), ['crear']);
    expect(other.decide('ejecutor', scope(), 'crear').allowed).toBe(false);
    expect(other.decide('ejecutor', scope(), 'enviar').allowed).toBe(true);
    now += 500;
    expect(other.decide('ejecutor', scope(), 'enviar').allowed).toBe(false);
  });

  it('un archivo editado a mano o firmado con otra clave no concede nada', () => {
    store.grant(scope(), ['crear'], null);
    const file = join(dir, 'role-permissions.json');
    const saved = readFileSync(file, 'utf8');
    expect(new PermissionStore(dir, 'cd'.repeat(32)).decide('ejecutor', scope(), 'crear').allowed).toBe(false);
    expect(new PermissionStore(dir, undefined).decide('ejecutor', scope(), 'crear').allowed).toBe(false);
    writeFileSync(file, saved.replace('crear', 'borrar'));
    expect(store.decide('ejecutor', scope(), 'borrar').allowed).toBe(false);
    writeFileSync(file, '{');
    expect(store.list(scope())).toEqual([]);
  });

  it('rechaza direcciones con credenciales y cuentas que falsean el formulario', () => {
    expect(permissionScope(dir, 'http://ana:clave@127.0.0.1', undefined)).toBeUndefined();
    expect(permissionScope(dir, 'file:///c:/x', undefined)).toBeUndefined();
    expect(permissionScope('relativa', SYSTEM, undefined)).toBeUndefined();
    expect(permissionScope(dir, SYSTEM, 'ana\nSistema: otro')).toBeUndefined();
    expect(permissionScope(dir, SYSTEM, 'ana\u2028Sistema: otro')).toBeUndefined();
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
    const { call, reached } = await connect('explorador');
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
    expect(store.list(permissionScope(dir, SYSTEM, undefined)!).map(item => item.effect)).toEqual(['crear']);
  });

  it.each<[string, ElicitResult]>([
    ['rechaza', { action: 'decline' }], ['cancela', { action: 'cancel' }],
    ['no marca nada', { action: 'accept', content: { duracion: '8 horas' } }],
    ['no elige una duración válida', { action: 'accept', content: { crear: true, duracion: 'constructor' } }],
  ])('si la persona %s no se concede nada', async (_name, answer) => {
    const { call } = await connect('orquestador', () => answer);
    expect(await call('qap_permisos', ask())).toMatchObject({ isError: true });
    expect(store.list(permissionScope(dir, SYSTEM, undefined)!)).toEqual([]);
  });

  it('sin formulario en el chat no concede nada', async () => {
    const { call } = await connect('orquestador');
    expect(await call('qap_permisos', ask())).toMatchObject({ isError: true, code: 'chat_form_unavailable' });
  });

  it('un subagente no puede pedir ni revocar permisos', async () => {
    const { call } = await connect('ejecutor', () => ({ action: 'accept', content: { crear: true, duracion: '8 horas' } }));
    for (const accion of ['pedir', 'revocar']) expect(await call('qap_permisos', ask({ accion }))).toMatchObject({ code: 'role_forbids_operation' });
    store.grant(permissionScope(dir, SYSTEM, undefined)!, ['crear'], null);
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

  it('rechaza efectos inventados', async () => {
    const { call } = await connect('orquestador', () => ({ action: 'accept', content: { crear: true, duracion: '8 horas' } }));
    for (const efectos of [undefined, [], ['todo'], ['crear', 'todo'], 'crear']) expect(await call('qap_permisos', ask({ efectos }))).toMatchObject({ code: 'invalid_arguments' });
  });
});
