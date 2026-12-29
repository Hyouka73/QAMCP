import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { LockManager } from '@qap/knowledge';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type IMcpToolHandler } from '../dispatcher.js';
import { createAuthorizedMcpServer } from './fixtures/authorized-host.js';
import type { McpServerOptions } from '../server.js';

const connections: Array<{ client: Client; server: ReturnType<typeof createAuthorizedMcpServer> }> = [];
async function connect(options?: McpServerOptions): Promise<Client> {
  const server = createAuthorizedMcpServer(options);
  const client = new Client({ name: 'dispatcher-test', version: '1.0.0' });
  connections.push({ client, server });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

function synthetic(): IMcpToolHandler {
  return {
    definition: {
      name: 'test_synthetic', description: 'Injected only in tests',
      inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
    },
    execute: vi.fn((args: unknown, context): CallToolResult => ({
      content: [{ type: 'text', text: JSON.stringify({ args, hasSignal: context.signal instanceof AbortSignal }) }],
    })),
  };
}

afterEach(async () => {
  for (const { client, server } of connections.splice(0)) {
    await client.close();
    await server.close();
  }
});

describe('real MCP client/server via linked transports', () => {
  it('E01: close aborts and drains in-flight work before the host can remove its locked root', async () => {
    const root = mkdtempSync(join(tmpdir(), 'qap-close-drain-'));
    let entered!: () => void, cancelled!: () => void, finish!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const aborted = new Promise<void>(resolve => { cancelled = resolve; });
    const barrier = new Promise<void>(resolve => { finish = resolve; });
    const handler: IMcpToolHandler = { ...synthetic(), execute: async (_args, context) => {
      const release = await new LockManager({ rootDir: root }).acquireModuleLock('catalog');
      try {
        context.signal.addEventListener('abort', cancelled, { once: true });
        entered();
        await barrier;
        // Represents a runner's final persistence while it still owns the lock.
        writeFileSync(join(root, 'drained.txt'), 'complete');
        return { content: [{ type: 'text', text: 'drained' }] };
      } finally { await release(); }
    } };
    const client = await connect({ handlers: [handler] });
    const server = connections.at(-1)!.server;
    const invocation = client.callTool({ name: 'test_synthetic' }).then(() => undefined, () => undefined);
    try {
      await started;
      let closed = false;
      const closing = server.close().then(() => { closed = true; });
      expect(server.close()).toBe(server.close()); // Concurrent callers share ownership.
      await aborted;
      expect(closed).toBe(false);
      expect(existsSync(join(root, '.qa/cache/locks/catalog.lock'))).toBe(true);
      expect((await client.callTool({ name: 'test_synthetic' })).isError).toBe(true);
      finish(); await closing; await invocation;
      expect(readFileSync(join(root, 'drained.txt'), 'utf8')).toBe('complete');
      expect(existsSync(join(root, '.qa/cache/locks/catalog.lock'))).toBe(false);
    } finally {
      finish(); await server.close(); await invocation;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('lists and invokes an injected declarative tool exactly once', async () => {
    const handler = synthetic();
    const client = await connect({ handlers: [handler] });
    const catalog = await client.listTools();
    expect(catalog.tools).toHaveLength(23);
    expect(new Set(catalog.tools.map(tool => tool.name)).size).toBe(23);
    expect(catalog.tools.at(-1)).toEqual(handler.definition);
    const result = await client.callTool({ name: 'test_synthetic', arguments: { value: 'hello' } });
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ args: { value: 'hello' }, hasSignal: true }) }]);
    expect(handler.execute).toHaveBeenCalledTimes(1);
  });

  it('isolates registries and preserves unknown-tool legacy errors', async () => {
    const extended = await connect({ handlers: [synthetic()] });
    const production = await connect();
    expect((await extended.listTools()).tools).toHaveLength(23);
    expect((await production.listTools()).tools).toHaveLength(22);
    expect(await production.callTool({ name: 'test_synthetic' })).toEqual({
      isError: true, content: [{ type: 'text', text: 'Tool no reconocida: test_synthetic' }],
    });
  });

  it('rejects legacy collisions and duplicate injected names at startup', () => {
    const handler = synthetic();
    expect(() => createAuthorizedMcpServer({ handlers: [handler, handler] })).toThrow();
    handler.definition.name = 'qap_status';
    expect(() => createAuthorizedMcpServer({ handlers: [handler] })).toThrow();
  });

  it('preserves 16 definitions, order, prompts and legacy rules schema; adds explicit canonical interview operations', async () => {
    const baseline = JSON.parse(readFileSync(new URL('./fixtures/mcp-catalog-vnext010.json', import.meta.url), 'utf8'));
    const client = await connect();
    const tools = (await client.listTools()).tools;
    const oldTools = baseline.tools as Tool[];
    const changed = tools.find(tool => tool.name === 'qap_discover')!;
    expect(changed.description).not.toBe(oldTools.find(tool => tool.name === 'qap_discover')!.description);
    // qap_report was intentionally extended in VNEXT-014-D. Assert its
    // new contract first; strip only this known additive property when
    // comparing the remaining vNext-010 legacy surface with its frozen fixture.
    const report = tools.find(tool => tool.name === 'qap_report')!;
    expect(report.inputSchema.properties?.module).toMatchObject({ type: 'string' });
    expect(report.inputSchema.required ?? []).not.toContain('module');
    const rules = tools.find(tool => tool.name === 'qap_rules_set')!;
    expect(rules.inputSchema.properties?.canonical_interview).toMatchObject({ type: 'object', additionalProperties: false,
      properties: { action: { enum: ['next', 'propose', 'correct', 'review', 'defer', 'resume'] } }, required: ['action'] });
    const ingest = tools.find(t => t.name === 'qap_context_ingest')!.inputSchema;
    expect(ingest.properties?.doc_version).toMatchObject({ type: 'string' });
    expect(ingest.properties?.scope).toMatchObject({
      type: 'object',
      properties: {
        environment: { type: 'string' },
        tenant_id: { type: 'string' },
        role: { type: 'string' },
        module_key: { type: 'string' },
        route_pathname: { type: 'string' },
      },
    });
    expect(ingest.properties?.business_rules).toMatchObject({
      type: 'array',
      items: { type: 'object', required: ['expected_outcome'] },
    });
    const discover = tools.find(t => t.name === 'qap_discover')!.inputSchema;
    expect(discover.properties?.allow_spa).toMatchObject({ type: 'boolean' });
    expect(discover.properties?.tenant_id).toMatchObject({ type: 'string' });
    expect(discover.properties?.environment).toMatchObject({ type: 'string' });
    expect(discover.properties?.visit).toMatchObject({ type: 'array', items: { required: ['path', 'reason'] } });
    expect(tools.find(t => t.name === 'qap_prune')!.inputSchema.properties?.onlyDiscoveryImages).toMatchObject({ type: 'boolean', default: false });
    const plan = tools.find(t => t.name === 'qap_plan')!.inputSchema;
    expect(plan.properties?.case_workflow).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          enum: expect.arrayContaining(['generate', 'review', 'propose_from_observations', 'decide_oracles', 'approve_batch', 'accept_case_gap']),
        },
      },
    });
    expect(plan.properties?.discovery_revision_id).toMatchObject({ type: 'string' });
    expect(plan.properties?.tenant_id).toMatchObject({ type: 'string' });
    expect(plan.properties?.profile).toMatchObject({ type: 'string' });
    const auth = tools.find(t => t.name === 'qap_auth_add')!.inputSchema;
    expect(auth).toMatchObject({ additionalProperties: false, required: ['profile'] });
    expect(auth.properties?.post_login_condition).toMatchObject({
      type: 'object', required: ['type','value'], properties: { type: { enum: ['selector_present'] } } });
    expect(auth.properties?.method).toMatchObject({ enum: ['auto', 'reuse', 'handoff'] });
    for (const key of ['password', 'secret', 'token', 'cookies', 'storageState', 'user_confirmed']) {
      expect(auth.properties).not.toHaveProperty(key);
    }
    const provision = tools.find(t => t.name === 'qap_auth_provision')!.inputSchema;
    expect(provision).toMatchObject({ additionalProperties: false, required: ['targetPath', 'env', 'profile'] });
    expect(Object.keys(provision.properties!).sort()).toEqual(['env', 'profile', 'targetPath']);
    expect(tools.find(t => t.name === 'qap_project_reset')!.inputSchema).toMatchObject({
      additionalProperties: false, required: ['targetPath', 'phase'], properties: { phase: { enum: ['preview', 'confirm'] } },
    });
    // G0-01: qap_server and qap_validate stay in the catalog but are disabled, so they are never offered to clients.
    expect(tools).toHaveLength(22);
    expect(new Set(tools.map(t => t.name)).size).toBe(22);
    expect(tools.map(t => t.name)).toEqual([
      'qap_status', 'qap_init', 'qap_project', 'qap_auth_add', 'qap_auth_provision', 'qap_auth_list',
      'qap_context_set', 'qap_context_ingest', 'qap_session_plan', 'qap_discover', 'qap_plan',
      'qap_test', 'qap_report', 'qap_prune', 'qap_rules_set',
      'qap_module_close', 'qap_session_close', 'qap_project_reset', 'qap_start',
      'qap_utcp', 'qap_mobile', 'qap_document_validate',
    ]);
    // Block 1 retired contradictory qap_clean in favor of qap_project.
    expect(tools.find(t => t.name === 'qap_clean')).toBeUndefined();
    const projectTool = tools.find(t => t.name === 'qap_project')!;
    expect(projectTool).toBeDefined();
    expect(projectTool.inputSchema.required).toEqual(['action']);
    // The frozen vNext-010 surface plus every later intentional change, spelled out exactly.
    type Properties = Record<string, Record<string, unknown>>;
    const evolved = structuredClone(oldTools.filter(tool => !['qap_server', 'qap_validate'].includes(tool.name)));
    const properties = (name: string) => evolved.find(tool => tool.name === name)!.inputSchema.properties as Properties;
    for (const tool of evolved) {
      // Tools compared through their frozen definition above keep the original text.
      if (['qap_clean', 'qap_auth_add', 'qap_auth_list'].includes(tool.name)) continue;
      const target = (tool.inputSchema.properties as Properties).targetPath;
      if (target) target.description = 'Ruta absoluta del workspace del proyecto objetivo. Requerida cuando el host no anuncia una única raíz o al iniciar/cambiar de proyecto explícitamente.';
    }
    const init = evolved.find(tool => tool.name === 'qap_init')!;
    init.description = init.description!.replace("ejecuta 'npx playwright install chromium' como paso de trabajo autónomo",
      'díselo a la persona e instálalo con el comando de preflight.comando_instalacion');
    properties('qap_context_set').source_of_truth.description =
      'Objeto con type y notes o ref igual al doc_id ya ingerido en este proyecto. Nunca envíes rutas. La declaración no acredita reglas.';
    const candidate = properties('qap_session_plan').desde_candidatos.items as { oneOf: Array<{ type: string; properties?: Properties }> };
    const planObject = candidate.oneOf.find(option => option.type === 'object') as { properties: Properties };
    planObject.properties.flujos = { type: 'array', items: { type: 'string' } };
    planObject.properties.priority = { type: 'string', enum: ['high', 'medium', 'low'] };
    // Discovery never accepts secrets or the legacy profile alias; restarting the inventory is explicit.
    delete properties('qap_discover').credentials;
    delete properties('qap_discover').profileId;
    properties('qap_discover').restart_inventory = { type: 'boolean',
      description: 'Inicia una nueva captura del inventario inicial en el mismo alcance cuando se solicita actualizarlo explícitamente.' };
    properties('qap_test').module.description = 'Módulo del plan vigente';
    properties('qap_test').headed.description =
      'Si es true, abre una ventana del navegador durante la ejecución. Úsalo solo si la persona pidió verla: QAP le pregunta antes, porque en Windows puede contar como un fallo de contraseña';
    // Cases without a business rule are looked at, never approved.
    properties('qap_test').observar = {
      type: 'boolean',
      description: 'Si es true, vuelve a mirar las secciones de los casos sin regla de negocio y las compara con lo ya explorado. Queda como observado, por confirmar: nunca cuenta como prueba aprobada. Va solo con module',
    };
    // One request is enough: the plan comes from what the person asked for and what was already explored.
    properties('qap_session_plan').desde_inventario = {
      type: 'object',
      additionalProperties: false,
      description: 'Arma el plan con lo que pidió la persona y lo ya explorado, sin preguntar. Lo que la persona no dijo queda por confirmar y se cuenta al final. No se combina con modules ni auth.',
      properties: {
        peticion: { type: 'string', minLength: 3, maxLength: 1000, description: 'Lo que pidió la persona, con sus palabras y sin cuentas ni contraseñas' },
        modulos: { type: 'array', maxItems: 50, items: { type: 'string', minLength: 1 }, description: 'Secciones de candidate_modules que pide. Sin esto, todas las exploradas' },
      },
      required: ['peticion'],
    };
    // qap_prune took over what `qap prune` did by itself; the new options are off unless requested.
    properties('qap_prune').olderThanDays.description =
      'Días de antigüedad máxima antes de podar corridas (por defecto: 30). 0 poda todas las corridas sin fijar. Las ejecuciones solo se podan por antigüedad si se indica';
    properties('qap_prune').dryRun.description =
      'Si es true, audita una copia de la base y devuelve los candidatos sin modificar corridas, artefactos, ejecuciones, historial ni base. Un servidor con el proyecto vinculado puede registrar la llamada en .qa/logs';
    Object.assign(properties('qap_prune'), {
      maxEntries: { type: 'integer', minimum: 0,
        description: 'Número máximo de corridas sin fijar que se conservan y, con includeExecutions, de ejecuciones. 0 o sin indicar: sin límite por cantidad' },
      maxBytes: { type: 'integer', minimum: 0,
        description: 'Cuota en bytes de .qa/runtime/runs. Solo elimina videos y trazas de corridas sin fijar, de la más antigua a la más reciente' },
      includeScreenshots: { type: 'boolean', default: false,
        description: 'Elimina también las capturas de pantalla (.png, .jpg) de las corridas sin fijar' },
      includeHashes: { type: 'boolean', default: false, description: 'Elimina los archivos de .qa/cache/hashes con más de 24 horas' },
      includeExecutions: { type: 'boolean', default: false,
        description: 'Aplica maxEntries y olderThanDays a .qa/executions y marca execution_exists: false en el historial de .qa/cache/history de las ejecuciones y corridas eliminadas' },
    });
    expect({ tools: tools.filter(tool => !['qap_start', 'qap_auth_provision', 'qap_project_reset', 'qap_utcp', 'qap_mobile', 'qap_document_validate'].includes(tool.name)).map(tool => {
      if (tool.name === 'qap_project') {
        return oldTools.find(t => t.name === 'qap_clean')!;
      }
      if (tool.name === 'qap_context_ingest') {
        const properties = { ...tool.inputSchema.properties };
        delete properties.doc_version;
        delete properties.scope;
        delete properties.business_rules;
        return { ...tool, inputSchema: { ...tool.inputSchema, properties } };
      }
      if (tool.name === 'qap_discover') {
        const prior = oldTools.find(t => t.name === tool.name)!;
        const properties: Record<string, unknown> = { ...tool.inputSchema.properties, profile: prior.inputSchema.properties?.profile };
        delete properties.allow_spa;
        delete properties.tenant_id;
        delete properties.visit;
        delete properties.environment;
        return { ...tool, description: prior.description, inputSchema: { ...tool.inputSchema, properties } };
      }
      if (tool.name === 'qap_plan' || tool.name === 'qap_auth_add' || tool.name === 'qap_auth_list') {
        const prior = oldTools.find(t => t.name === tool.name)!;
        if (tool.name === 'qap_auth_add' || tool.name === 'qap_auth_list') return prior;
        const properties = { ...tool.inputSchema.properties };
        delete properties.case_workflow;
        delete properties.discovery_revision_id;
        delete properties.tenant_id;
        delete properties.profile;
        return { ...tool, description: prior.description, inputSchema: { ...tool.inputSchema, properties } };
      }
      if (tool.name === 'qap_module_close') {
        const properties = { ...tool.inputSchema.properties }; delete properties.canonical_closure;
        return { ...tool, description: oldTools.find(t => t.name === tool.name)!.description,
          inputSchema: { ...tool.inputSchema, properties } };
      }
      if (tool.name === 'qap_session_plan') {
        const prior = oldTools.find(t => t.name === tool.name)!;
        const properties = { ...tool.inputSchema.properties };
        delete properties.reuse_modules;
        delete properties.tenant_id;
        return { ...tool, description: prior.description, inputSchema: { ...tool.inputSchema, properties } };
      }
      if (tool.name === 'qap_test') {
        const prior = oldTools.find(t => t.name === tool.name)!;
        const properties = { ...tool.inputSchema.properties };
        delete properties.case_ids;
        return { ...tool, description: prior.description, inputSchema: { ...tool.inputSchema, properties } };
      }
      if (tool.name === 'qap_prune') {
        const properties = { ...tool.inputSchema.properties };
        delete properties.onlyDiscoveryImages;
        return { ...tool, inputSchema: { ...tool.inputSchema, properties } };
      }
      if (tool.name === 'qap_report') {
        const properties = { ...tool.inputSchema.properties };
        delete properties.module;
        delete properties.recover_pending;
        return { ...tool, inputSchema: { ...tool.inputSchema, properties } };
      }
      if (tool.name !== 'qap_rules_set') return tool;
      const properties = { ...tool.inputSchema.properties };
      delete properties.canonical_interview;
      delete properties.rule_resolution;
      return { ...tool, description: oldTools.find(t => t.name === tool.name)!.description,
        inputSchema: { ...tool.inputSchema, properties } };
    }), prompts: (await client.listPrompts()).prompts }).toEqual({ ...baseline,
      tools: evolved });

    expect(await client.getPrompt({ name: 'qap_start' })).toEqual({
      description: 'Onboarding paso a paso para QAP',
      messages: [{ role: 'user', content: { type: 'text', text: expect.stringContaining('Invoca qap_start') } }],
    });
  });

  it('runs informative legacy status on an empty disposable fixture', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'qap-dispatcher-'));
    try {
      const client = await connect({ projectRoots: [directory] });
      const result = await client.callTool({ name: 'qap_status', arguments: { targetPath: directory } });
      expect(result.isError).toBeFalsy();
      expect(result.content).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'text', text: expect.stringContaining('"initialized": false') })]));
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('sanitizes declarative exceptions through the real SDK', async () => {
    const handler = { ...synthetic(), execute: () => { throw new Error('PRIVATE_CANARY'); } };
    const client = await connect({ handlers: [handler] });
    const result = await client.callTool({ name: 'test_synthetic' });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain('PRIVATE_CANARY');
  });

  it('demonstrates that low-level SDK does not validate inputSchema', async () => {
    const handler = synthetic();
    const client = await connect({ handlers: [handler] });
    // request() avoids client-side helpers: this is a valid MCP envelope but violates inputSchema.
    const result = await client.request({ method: 'tools/call', params: { name: 'test_synthetic', arguments: { value: 42 } } }, CallToolResultSchema);
    expect(result.isError).toBeFalsy();
    expect(handler.execute).toHaveBeenCalledTimes(1);
  });

  it('applies a handler validator through MCP before execution', async () => {
    const handler = { ...synthetic(), validateArguments: () => false };
    const client = await connect({ handlers: [handler] });
    expect((await client.callTool({ name: 'test_synthetic', arguments: { value: 42 } })).isError).toBe(true);
    expect(handler.execute).not.toHaveBeenCalled();
  });
});
