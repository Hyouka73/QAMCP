import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { COVERED_REASON, NOT_MEMORY, NOT_PROSE, withoutCredentials } from '../handlers/memory-guard.js';
import { loadHostComposition } from '../host-composition.js';
import { createMcpServer } from '../server.js';
import { TOOLS } from '../tool-catalog.js';

import { LocalProject, type Answer } from './helpers/local-project.js';
import { toolText } from './helpers/tool-result.js';

const SECRET = 'La contraseña es girasol';
type Schema = { type?: string | string[]; properties?: Record<string, Schema>; items?: Schema; oneOf?: Schema[]; anyOf?: Schema[]; enum?: unknown[]; const?: unknown };

/** Un ejemplo de cada sitio donde una herramienta admite texto, con el secreto dentro. */
function* placements(schema: Schema, value: unknown = SECRET, path: string[] = []): Generator<{ path: string[]; value: unknown }> {
  for (const option of schema.oneOf ?? schema.anyOf ?? []) yield* placements(option, value, path);
  for (const [name, child] of Object.entries(schema.properties ?? {})) {
    for (const inner of placements(child, value, [...path, name])) yield { path: inner.path, value: { [name]: inner.value } };
  }
  if (schema.items) for (const inner of placements(schema.items, value, [...path, '[]'])) yield { path: inner.path, value: [inner.value] };
  if (schema.properties || schema.items || schema.enum || schema.const !== undefined || ['boolean', 'number', 'integer', 'null'].includes(String(schema.type))) return;
  if ([schema.type].flat().includes('string') || schema.type === undefined) yield { path, value };
  // Un objeto sin forma declarada admite cualquier texto dentro.
  if (schema.type !== 'string') yield { path: [...path, '*'], value: { nota: { detalle: [value] } } };
}

describe('Todo texto pasa por el filtro antes de llegar a una herramienta', () => {
  const all = TOOLS.flatMap(tool => [...placements(tool.inputSchema as Schema)].map(item => ({ tool: tool.name, ...item })));
  const free = ({ tool, path }: (typeof all)[number]) => path.some(name => NOT_PROSE.has(name)) || Boolean(NOT_MEMORY[tool]?.includes(path[0]));

  it('en cada argumento de cada herramienta, también en los que se añadan', async () => {
    expect(all.length).toBeGreaterThan(150);
    const missed = [];
    for (const item of all.filter(entry => !free(entry))) {
      const result = await withoutCredentials(item.tool, item.value as Answer, undefined, undefined);
      if (!('refused' in result) && JSON.stringify(result.args).includes('girasol')) missed.push(`${item.tool}: ${item.path.join('.')}`);
    }
    expect(missed).toEqual([]);
  });

  it('lo que no se lee como una frase es una lista corta y conocida', () => {
    expect([...new Set(all.filter(free).map(item => (NOT_MEMORY[item.tool]?.includes(item.path[0]) ? `${item.tool}.${item.path[0]}` : item.path.find(name => NOT_PROSE.has(name))!)))].sort()).toEqual([
      'assert_selector', 'backup_id', 'candidate_id', 'canonical_root', 'confirmation_token', 'contract_id', 'conversation_id', 'cursor', 'delimiter', 'device_id', 'discovery_revision_id',
      'discrepancy_id', 'docPath', 'executionId', 'expected_sha256', 'form_selectors', 'grant_id', 'import_id', 'login_route', 'path', 'post_login_condition', 'project_id',
      'qap_mobile.events', 'qap_mobile.selector', 'qap_mobile.serialized_plan', 'qap_mobile.text', 'qap_start.password', 'qap_start.username', 'qap_utcp.args', 'qap_utcp.contract', 'qap_utcp.sensitive_args', 'qap_utcp.source',
      'reset_id', 'revision_id', 'route_pathname', 'ruta_hint', 'source_root', 'source_targetPath', 'targetPath', 'verification_route',
    ]);
  });

  it.each<[string, Answer]>([
    ['un paso que escribe la contraseña', { case_workflow: { proposals: [{ title: 'Entrar', steps: [{ type: 'fill', selector: '#password', value: 'girasol' }] }] } }],
    ['un campo que la nombra', { case_workflow: { proposals: [{ title: 'Entrar', datos: { clave: 'girasol' } }] } }],
    ['una frase puesta en un selector', { case_workflow: { proposals: [{ title: 'Entrar', steps: [{ type: 'click', selector: SECRET }] }] } }],
    ['una dirección con acceso', { base_url: 'https://ventas:girasol@ejemplo.test/' }],
    ['una dirección con la clave', { base_url: 'https://ejemplo.test/entrar?clave=girasol' }],
    ['un nombre de campo', { extra: { 'la contraseña es girasol': true } }],
  ])('rechaza %s', async (_name, args) => {
    expect(await withoutCredentials('qap_plan', args, undefined, undefined)).toMatchObject({ refused: { code: 'sensitive_text_rejected' } });
    expect(JSON.stringify(await withoutCredentials('qap_plan', args, undefined, undefined))).not.toContain('girasol');
  });

  it('tapa el motivo de una visita y deja visitar, pero no si el secreto está en lo que se usa', async () => {
    const visit = [{ path: '/pedidos', reason: `Lo pidió. ${SECRET}` }, { path: '/clientes', reason: 'Hacen falta' }];
    const result = await withoutCredentials('qap_discover', { name: 'inventario-provisional', visit }, undefined, undefined);
    expect(result).toMatchObject({ args: { visit: [{ path: '/pedidos', reason: COVERED_REASON }, visit[1]] }, notice: { omitido: { motivos: [0] } } });
    expect(JSON.stringify(result)).not.toContain('girasol');
    for (const args of [{ visit: [{ path: '/pedidos?clave=girasol', reason: 'Lo pidió' }] }, { visit: [{ path: `/pedidos ${SECRET}`, reason: 'Lo pidió' }] }, { visit: [{ path: '/pedidos', reason: SECRET, nota: SECRET }] }, { visit, description: SECRET }, { visit: [SECRET] }]) {
      const refused = await withoutCredentials('qap_discover', args, undefined, undefined);
      expect(refused, JSON.stringify(args)).toMatchObject({ refused: { code: 'sensitive_text_rejected' } });
      expect(JSON.stringify(refused)).not.toContain('girasol');
    }
  });

  it('deja trabajar con textos, rutas y selectores normales', async () => {
    for (const [name, args] of [
      ['qap_plan', { targetPath: 'C:\\Clientes 2025\\clave de acceso\\tienda#1', module: 'accesos', case_workflow: { proposals: [{ title: 'Contraseña incorrecta muestra un aviso', expected_outcome: 'Datos inválidos',
        steps: [{ type: 'navigate', url: 'http://127.0.0.1:4173/login?volver=/pedidos/1234' }, { type: 'fill', selector: 'input[name="password"]', value: 'incorrecta' },
          { type: 'fill', selector: '#clave', value: '{{clave}}' }, { type: 'assert', selector: 'main > p.error:nth-child(2)', expected: 'Datos inválidos' }] }] } }],
      ['qap_project', { action: 'delete_confirm', project_id: 'proj_1', confirmation_token: '8f14e45f-ceea-467f-a83c-0a1b2c3d4e5f', decision: 'confirm_delete' }],
      ['qap_context_set', { objective: 'Probar pagos, reversas y dispersión del crédito 20451', critical_flows: [{ name: 'Cambiar la contraseña', source: 'user' }, { name: 'Pagar 1,500.00 pesos', source: 'user' }] }],
      ['qap_auth_add', { username: 'ventas01', profile: 'cajero-2', form_selectors: { username: '#user', password: 'input[type="password"]', submit: 'button' } }],
      ['qap_session_plan', { modules: [{ module: 'sesiones', path: '/acceso/2024', flujos: ['Iniciar sesión con usuario y contraseña'] }] }],
    ] as const) expect(await withoutCredentials(name, args, undefined, undefined), name).toEqual({ args });
  });
});

describe('Las herramientas que escriben no guardan el secreto', { timeout: 60_000 }, () => {
  let project: LocalProject;
  const closers: Array<() => Promise<void>> = [];
  beforeEach(() => { project = new LocalProject(); });
  afterEach(async () => { for (const close of closers.splice(0)) await close(); project.dispose(); });

  it('ni en el objetivo, los flujos, el título de un caso, el nombre del proyecto o el README', async () => {
    writeFileSync(join(project.root, 'README.md'), `# Tienda\n\nVende flores. ${SECRET}. Se paga con tarjeta.\n`);
    const composition = await loadHostComposition();
    const server = createMcpServer(composition.options);
    const client = new Client({ name: 'memoria', version: '1' }, { capabilities: { roots: {} } });
    client.setRequestHandler(ListRootsRequestSchema, () => ({ roots: [{ uri: pathToFileURL(project.root).href }] }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    closers.push(async () => { await client.close(); await server.close(); composition.close(); });
    const call = async (name: string, args: Answer) => JSON.parse(toolText(await client.callTool({ name, arguments: { targetPath: project.root, ...args } }))) as Answer;

    expect((await call('qap_start', { base_url: 'http://127.0.0.1:9' })).code).not.toBe('sensitive_text_rejected');
    const flow = [{ name: SECRET, source: 'user' }];
    for (const [name, args] of [
      ['qap_context_set', { objective: SECRET }], ['qap_context_set', { objective: 'Probar pedidos', critical_flows: flow }], ['qap_context_set', { roles: [{ name: 'cajero', description: SECRET }] }],
      ['qap_session_plan', { modules: [{ module: 'pedidos', path: '/', flujos: [SECRET] }] }],
      ['qap_plan', { module: 'pedidos', case_workflow: { action: 'propose', proposals: [{ title: SECRET }] } }],
      ['qap_project', { action: 'create', name: SECRET }], ['qap_module_close', { module: 'pedidos', reason: SECRET }],
      ['qap_rules_set', { module: 'pedidos', category_waivers: [{ category: 'dato', reason: SECRET }] }],
    ] as const) {
      const answer = await call(name, args);
      expect(answer, name).toMatchObject({ code: 'sensitive_text_rejected', persistence: 'not_attempted' });
      expect(JSON.stringify(answer)).not.toContain('girasol');
    }
    const files = readdirSync(project.base, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile() && entry.name !== 'README.md');
    expect(files.length).toBeGreaterThan(3);
    expect(files.filter(entry => readFileSync(join(entry.parentPath, entry.name)).includes('girasol')).map(entry => entry.name)).toEqual([]);
    expect(project.withService(service => service.findActiveProjectByRoot(project.root) && service.listIngestedDocuments(service.findActiveProjectByRoot(project.root)!.project_id).length)).toBe(1);
  });
});
