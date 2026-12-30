import type { IStorage } from '@qap/engine';
import type { ExecutionResult } from '@qap/shared';
import { describe, expect, it } from 'vitest';

import { generateFlowHtmlReport, generateFlowJsonReport } from '../generators/flow-report.js';
import { generateHtmlReport } from '../generators/html-report.js';
import { generateJsonReport } from '../generators/json-report.js';
import { generateJunitReport } from '../generators/junit-report.js';
import { generateMarkdownReport } from '../generators/markdown-report.js';
import { startViewerServer } from '../server/server.js';

/** Secreto ficticio, tal como llega desde un documento o la memoria del proyecto. */
const SECRET = 'Ficticio9x7';
const LEAKY = `Entrar con password: ${SECRET}`;

const execution: ExecutionResult = {
  _version: '1', execution_id: 'ejecucion', module: 'pedidos', env: 'local',
  started_at: '2026-12-28T10:00:00Z', finished_at: '2026-12-28T10:00:01Z', result: 'failed', timed_out: false,
  summary: { total: 1, passed: 0, failed: 1, skipped: 0, not_run: 0 },
  cases: [{ id: 'TC-1', title: LEAKY, result: 'failed', duration_ms: 1,
    steps: [{ action: 'goto', selector: `/pedidos?token=${SECRET}`, status: 'failed', duration_ms: 1 }] }],
};
const flow = {
  flowName: LEAKY, status: 'failed' as const, durationMs: 1, error: LEAKY,
  modules: [{ module: 'pedidos', status: 'failed' as const, durationMs: 1, error: LEAKY }],
  sharedVariables: { access_token: SECRET, total: 3 },
};

describe('los reportes y el visor no muestran secretos de documentos ni de la memoria', () => {
  it.each<[name: string, render: () => string | Promise<string>]>([
    ['JSON', () => generateJsonReport(execution)], ['JUnit', () => generateJunitReport(execution)],
    ['Markdown', () => generateMarkdownReport(execution)], ['HTML', () => generateHtmlReport(execution, { storage: {} as IStorage })],
    ['flujo en JSON', () => generateFlowJsonReport(flow)], ['flujo en HTML', () => generateFlowHtmlReport(flow)],
  ])('%s', async (_name, render) => {
    const report = await render();
    expect(report).not.toContain(SECRET);
    expect(report).toContain('REDACTED');
    expect(report).toContain('pedidos');
  });

  it('/api/graph', async () => {
    const storage = {
      getProjectRoot: () => process.cwd(), getProjectContext: async () => ({ _version: '1', project_name: 'Pedidos' }), listModules: async () => ['pedidos'],
      getModuleContext: async () => ({ _version: '1', objective: LEAKY, routes: [`/pedidos?token=${SECRET}`] }),
      getRepoMap: async () => null, listTestCases: async () => [], getModulePrereqs: async () => null, listFlows: async () => [], exists: async () => false, list: async () => [],
    } as unknown as IStorage;
    const viewer = await startViewerServer({ storage, accessToken: 'visor-de-prueba-con-token-largo-y-ficticio', port: 0, silent: true });
    try {
      const authorization = `Basic ${Buffer.from('qap:visor-de-prueba-con-token-largo-y-ficticio').toString('base64')}`;
      const graph = await (await fetch(`${viewer.url}/api/graph`, { headers: { authorization } })).text();
      expect(graph).not.toContain(SECRET);
      expect(JSON.parse(graph)).toMatchObject({ nodes: [{ id: 'pedidos', description: '[REDACTED]' }] });
    } finally {
      await viewer.close();
    }
  });
});
