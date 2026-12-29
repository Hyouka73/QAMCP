import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { expect } from 'vitest';

import { QapApplicationService } from '../../application/application-service.js';
import type { SyntheticFixture } from '../../handlers/test.handler.js';
import { toolText } from './tool-result.js';

type Data = Record<string, unknown>;

/** Public, script-free page on loopback: the only target that public qap_test evaluates functionally. */
export async function startPublicOrdersPage() {
  let order = 'ORD-101';
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="es"><head><title>Pedidos</title></head><body><main><h1>Pedidos</h1><p id="order">${order}</p></main></body></html>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No loopback port');
  return { origin: `http://127.0.0.1:${address.port}`, show: (value: string) => { order = value; },
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

export interface JourneyHost {
  readonly root: string;
  readonly applicationDir: string;
  readonly workspaceDir: string;
  /** A new server process or instance per call; `fixture` is the host's own pin, never a tool argument. */
  open(fixture?: SyntheticFixture): Promise<{ transport: Transport; close(): Promise<void> }>;
}

/**
 * One user conversation from onboarding to the evidence report. Every product step is an MCP tool call.
 * Outside MCP there are only host decisions: the `execute` grant, the reviewed case pin, and the person
 * answering the rule confirmation form.
 */
export async function runUserJourney(host: JourneyHost, page: Awaited<ReturnType<typeof startPublicOrdersPage>>) {
  const targetPath = host.root;
  const url = `${page.origin}/pedidos`;
  let forms = 0;
  const session = async <T>(fixture: SyntheticFixture | undefined,
    use: (call: (name: string, args: Data) => Promise<{ isError: boolean; data: Data }>) => Promise<T>): Promise<T> => {
    const { transport, close } = await host.open(fixture);
    const client = new Client({ name: 'qap-user-journey', version: '1' }, { capabilities: { elicitation: { form: {} } } });
    client.setRequestHandler(ElicitRequestSchema, () => { forms += 1; return { action: 'accept', content: { decision: 'confirm' } }; });
    try {
      await client.connect(transport);
      return await use(async (name, args) => {
        const response = await client.callTool({ name, arguments: { targetPath, ...args } }, undefined, { timeout: 60_000 });
        return { isError: response.isError === true, data: JSON.parse(toolText(response)) as Data };
      });
    } finally { await client.close(); await close(); }
  };
  const asOperator = <T>(use: (service: QapApplicationService, projectId: string) => T): T => {
    const service = new QapApplicationService({ hostRootDir: host.applicationDir, projectOperationDirectory: host.workspaceDir });
    try { return use(service, service.findActiveProjectByRoot(targetPath)!.project_id); } finally { service.close(); }
  };

  const caseId = randomUUID();
  await session(undefined, async call => {
    const ok = async (name: string, args: Data) => {
      const { isError, data } = await call(name, args);
      expect(isError, `${name}: ${JSON.stringify(data)}`).toBe(false);
      return data;
    };
    await ok('qap_start', { base_url: page.origin });
    await ok('qap_context_set', { base_url: page.origin, objective: 'Comprobar que el listado publica los pedidos vigentes',
      roles: [{ name: 'visitante', source: 'user' }], critical_flows: [{ name: 'Consultar pedidos', source: 'user' }],
      source_of_truth: { type: 'none', declared: true, source: 'user' } });
    await ok('qap_session_plan', { modules: [{ module: 'pedidos', path: '/pedidos', priority: 'high', flujos: ['Consultar pedidos'] }],
      auth: { required: false } });
    await ok('qap_discover', { name: 'pedidos', path: '/pedidos' });
    const steps = [{ type: 'navigate', url },
      { type: 'assert', selector: '#order', assertion_type: 'contains', expected: 'ORD-101' }];
    const rule = await ok('qap_rules_set', { module: 'pedidos', rule_resolution: { action: 'confirm', question_id: 'q-order',
      question_text: '¿El listado debe mostrar el pedido ORD-101?', rule_key: 'order_visible', title: 'Mostrar ORD-101',
      expected_outcome: 'ORD-101', environment: 'local', tenant_id: 'default', role: 'visitante', route_pathname: '/pedidos',
      assert_selector: '#order', assert_type: 'contains' } });
    expect(rule.status).toBe('confirmed');
    const proposed = await ok('qap_plan', { module: 'pedidos', case_workflow: { action: 'propose_from_observations',
      proposals: [{ case_id: caseId, title: 'Mostrar ORD-101', requirement_id: rule.requirement_id, steps }] } });
    expect(proposed.proposed_cases, JSON.stringify(proposed)).toHaveLength(1);
    expect(await ok('qap_plan', { module: 'pedidos', case_workflow: { action: 'approve_batch' } })).toMatchObject({ status: 'approved' });
    await ok('qap_plan', { module: 'pedidos' });
  });
  expect(forms).toBeGreaterThanOrEqual(1);

  const run = (fixture?: SyntheticFixture) => session(fixture, call => call('qap_test', { module: 'pedidos', environment: 'local' }));
  const attempts = () => asOperator((service, projectId) => service.listExecutionAttempts(projectId, 'pedidos'));
  expect((await run()).data).toMatchObject({ status: 'blocked', code: 'navigation_not_authorized', diagnostic_code: 'test_gui_unavailable' });
  const pin = asOperator((service, projectId): SyntheticFixture => {
    const environment = service.resumeProject(projectId).environment!;
    service.authority.grant({ project_id: projectId, capability: 'execute', granted_by: 'synthetic_host_operator',
      scope: { root_path: targetPath, origin: page.origin, env_id: environment.env_id } });
    return { projectId, url, confirmationDigest: service.listServiceCases(projectId, 'pedidos').find(c => c.case_id === caseId)!.confirmation_digest! };
  });
  // Without the host pin a content assertion is refused even with the execute grant: no verdict, no attempt.
  expect((await run()).data).toMatchObject({ code: 'structural_case_required', functional_verdict: 'blocked' });
  expect(attempts()).toHaveLength(0);

  const outcomes = [];
  for (const [shown, verdict] of [['ORD-101', 'pass'], ['ORD-404', 'fail']] as const) {
    page.show(shown);
    const executed = await run(pin);
    expect(executed.data, JSON.stringify(executed.data)).toMatchObject({ functional_verdict: verdict });
    const { attempt_id: attemptId, execution_id: executionId } = executed.data as { attempt_id: string; execution_id: string };
    // A different server, without the pin, publishes the report from what was persisted.
    const report = await session(undefined, call => call('qap_report', { module: 'pedidos', executionId, format: 'all' }));
    expect(report.isError, JSON.stringify(report.data)).toBe(false);
    expect(report.data.attempt_id).toBe(attemptId);
    const artifacts = report.data.artifacts as { timeline_path: string; video_path?: string | null };
    const timeline = JSON.parse(readFileSync(join(targetPath, artifacts.timeline_path), 'utf8')) as
      { run_id: string; steps: Array<{ action: string; expected?: string; observed?: string; status: string }> };
    expect(timeline.run_id).toBe(attemptId);
    expect(timeline.steps.at(-1)).toMatchObject({ action: 'assert', expected: 'ORD-101', observed: shown,
      status: verdict === 'pass' ? 'passed' : 'failed' });
    const files = report.data.reports as Record<string, string>;
    for (const format of ['html', 'markdown']) {
      expect(existsSync(files[format])).toBe(true);
      const text = readFileSync(files[format], 'utf8');
      expect(text).toContain(artifacts.timeline_path);
      expect(text).toContain('Mostrar ORD-101');
      if (verdict === 'fail') expect(text).toContain('ORD-404');
    }
    outcomes.push({ attemptId, executionId, verdict, artifacts });
  }
  expect(attempts().map(attempt => attempt.attempt_id).sort()).toEqual(outcomes.map(outcome => outcome.attemptId).sort());
  return outcomes;
}
