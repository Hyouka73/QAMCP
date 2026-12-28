import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { QapApplicationService } from '../application/application-service.js';
import { hasReviewedInventoryVisibility } from '../application/discovery-case-evidence.js';
import { loadHostComposition } from '../host-composition.js';
import { createMcpServer } from '../server.js';

import { authorizeRoot } from './fixtures/authorized-host.js';
import { toolText } from './helpers/tool-result.js';

type Data = Record<string, any>;

describe('Lo explorado a fondo en un módulo se recuerda y se puede probar', () => {
  const cleanup: Array<() => unknown> = [];
  let root: string, call: (name: string, args: Data) => Promise<{ isError: boolean; data: Data }>;
  let operator: QapApplicationService, projectId: string;
  const rule = (extra: Data = {}) => ({ id: 'estado', description: 'La pantalla de pedidos muestra el estado de cada pedido',
    category: 'dato', status: 'inferred', source: 'dom', ...extra });
  const save = (...rules: Data[]) => call('qap_rules_set', { module: 'pedidos', rules });
  const observed = async () => (await call('qap_rules_set', { module: 'pedidos', rule_resolution: { action: 'list' } })).data.observed_knowledge as Data[];

  beforeAll(async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'qap-observed-')));
    cleanup.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
    root = join(base, 'workspace');
    mkdirSync(root);
    const site = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html lang="es"><head><title>Pedidos</title></head><body><main><h1>Pedidos</h1><p>ORD-101 - En camino</p><button type="button">Nuevo pedido</button></main></body></html>');
    });
    await new Promise<void>(done => site.listen(0, '127.0.0.1', done));
    cleanup.push(() => { site.close(); site.closeAllConnections(); });
    const origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`;

    operator = new QapApplicationService({ hostRootDir: join(base, 'host', 'application'), projectOperationDirectory: join(base, 'host', 'workspaces') });
    cleanup.push(() => operator.close());
    authorizeRoot(operator, join(base, 'host', 'workspaces', 'authorized-roots.json'), root);
    const composition = await loadHostComposition({ VITEST: '1', NODE_ENV: 'test', QAP_MCP_HOST_DATA_DIR: join(base, 'host') });
    const server = createMcpServer({ ...composition.options, configuredWorkspaceRoot: root, multiProjectRuntime: false });
    const client = new Client({ name: 'observed-journey', version: '1' }, { capabilities: { elicitation: { form: {} } } });
    client.setRequestHandler(ElicitRequestSchema, () => ({ action: 'accept', content: { decision: 'confirm' } }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    cleanup.push(async () => { await client.close(); await server.close(); composition.close?.(); });
    call = async (name, args) => {
      const response = await client.callTool({ name, arguments: { targetPath: root, ...args } }, undefined, { timeout: 60_000 });
      return { isError: response.isError === true, data: JSON.parse(toolText(response)) as Data };
    };
    for (const [name, args] of [
      ['qap_start', { base_url: origin }],
      ['qap_context_set', { base_url: origin, objective: 'Comprobar que se ven los pedidos', roles: [{ name: 'visitante', source: 'user' }],
        critical_flows: [{ name: 'Consultar pedidos', source: 'user' }], source_of_truth: { type: 'none', declared: true, source: 'user' } }],
      ['qap_session_plan', { modules: [{ module: 'pedidos', path: '/pedidos', priority: 'high', flujos: ['Consultar pedidos'] }], auth: { required: false } }],
      ['qap_discover', { name: 'pedidos', path: '/pedidos' }],
    ] as const) {
      const { isError, data } = await call(name, args);
      expect(isError, `${name}: ${JSON.stringify(data)}`).toBe(false);
    }
    projectId = operator.findActiveProjectByRoot(root)!.project_id;
  }, 60_000);

  afterAll(async () => { for (const close of cleanup.reverse()) await close(); });

  it('guarda lo observado como pendiente de confirmar y no lo convierte en regla', async () => {
    const { isError, data } = await save(rule());
    expect(isError, JSON.stringify(data)).toBe(false);
    expect(data).toMatchObject({ status: 'success', estado: 'observado, por confirmar' });
    expect(await observed()).toMatchObject([{ texto: rule().description, origen: 'pantalla', estado: 'observado, por confirmar' }]);
    expect(operator.listServiceRequirements(projectId, 'pedidos')).toMatchObject([{ validation_status: 'inferred', source: 'observed_dom', acceptance_criteria: [] }]);
    expect(operator.listScopedBusinessRules(projectId)).toEqual([]);
    expect(operator.listRuleConfirmationDecisions(projectId)).toEqual([]);
  });

  it.each([
    ['confirmada', { status: 'confirmed' }], ['de la persona', { source: 'user' }],
    ['de una opción', { from_option: 'a' }], ['confirmada por la persona', { status: 'confirmed', source: 'user' }],
  ])('no acepta por esta vía una regla %s', async (_name, extra) => {
    const before = operator.listServiceRequirements(projectId, 'pedidos');
    expect((await save(rule(), rule({ id: 'otra', description: 'Los pedidos se pueden cancelar durante una hora', ...extra }))).isError).toBe(true);
    expect(operator.listServiceRequirements(projectId, 'pedidos')).toEqual(before);
  });

  it.each(['La contraseña de la cuenta de pruebas es Abc12345', 'El acceso usa token: abc123def456 en la cabecera', 'La clave del administrador: S3creta! para entrar'])(
    'no guarda un secreto: %s', async description => {
      const before = operator.listServiceRequirements(projectId, 'pedidos');
      const { data } = await save(rule({ id: 'secreto', description }));
      expect(data).toMatchObject({ status: 'blocked', code: 'sensitive_text_rejected' });
      expect(JSON.stringify(data)).not.toContain(description);
      expect(operator.listServiceRequirements(projectId, 'pedidos')).toEqual(before);
    });

  it('guarda una regla sobre contraseñas y tapa los datos personales', async () => {
    const { data } = await save(rule({ id: 'acceso', description: 'La contraseña es obligatoria y el aviso llega a ana@example.test' }));
    expect(data.reglas[0].texto).toBe('La contraseña es obligatoria y el aviso llega a [DATO PERSONAL]');
  });

  it('lo observado no sustituye lo que la persona ya revisó', async () => {
    await save(rule({ id: 'revisada' }));
    const record = operator.listServiceRequirements(projectId, 'pedidos').at(-1)!;
    const target = operator.listServiceRequirements(projectId, 'pedidos').find(item => item.description === rule().description && item !== record) ?? record;
    operator.upsertServiceRequirement({ projectId, moduleId: target.module_id, moduleKey: 'pedidos', requirementId: target.requirement_id,
      title: target.title, description: 'Texto revisado por la persona', category: target.category, source: 'user', validationStatus: 'confirmed', acceptanceCriteria: ['Se ve el estado'] });
    const results = await Promise.all([save(rule()), save(rule({ id: 'revisada' }))]);
    expect(results.map(item => item.data.code)).toContain('rule_already_reviewed');
    expect(operator.listServiceRequirements(projectId, 'pedidos').find(item => item.requirement_id === target.requirement_id))
      .toMatchObject({ validation_status: 'confirmed', description: 'Texto revisado por la persona' });
  });

  it('prepara y aprueba la comprobación de un control visto en la exploración del módulo', async () => {
    const plan = (case_workflow?: Data) => call('qap_plan', { module: 'pedidos', ...(case_workflow ? { case_workflow } : {}) });
    const revision = operator.listDiscoveryRevisions(projectId, 'pedidos')[0];
    const { data: proposed } = await plan({ action: 'propose_from_observations' });
    expect(proposed.discovery_revision_id).toBe(revision.revision_id);
    expect(proposed.suggested_oracle, JSON.stringify(proposed)).toMatchObject({ assert_type: 'visible', status: 'inferred' });
    const { case_id, expected_outcome, assert_selector } = proposed.suggested_oracle;

    expect((await plan({ action: 'decide_oracles', decisions: [{ case_id, expected_outcome, assert_selector, assert_type: 'visible' }] })).isError).toBe(false);

    const testCase = operator.listServiceCases(projectId, 'pedidos').find(item => item.case_id === case_id)!;
    expect(hasReviewedInventoryVisibility(operator, testCase)).toBe(true);
    // Un selector que la exploración no vio, u otra pantalla, siguen sin poder aprobarse.
    expect(hasReviewedInventoryVisibility(operator, { ...testCase, steps: testCase.steps.map(step => step.type === 'assert' ? { ...step, selector: '#inventado' } : step) })).toBe(false);
    expect(hasReviewedInventoryVisibility(operator, { ...testCase, observation: { ...testCase.observation, route: '/otra' } })).toBe(false);

    const { data: approved } = await plan({ action: 'approve_batch' });
    expect(approved, JSON.stringify(approved)).toMatchObject({ status: 'approved' });
    expect((await plan()).isError).toBe(false);
  }, 30_000);
});
