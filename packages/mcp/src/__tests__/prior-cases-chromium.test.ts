import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PlaywrightRunner } from '@qap/playwright-runner';
import { SchemaValidator, type ServiceTestCaseRecord, type TCCase } from '@qap/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { withPriorCases } from '../application/prior-cases.js';
import { materializeReviewedCase } from '../handlers/conversational-case-workflow.js';

const A = '550e8400-e29b-41d4-a716-446655440001', B = '550e8400-e29b-41d4-a716-446655440002', C = '550e8400-e29b-41d4-a716-446655440003', FLOW = '550e8400-e29b-41d4-a716-446655440004';

/** From the approved cases to the browser, with the same functions that the server uses. */
describe('un flujo que empieza donde terminan otros casos', () => {
  let server: Server, base: string, root: string;
  const pressed: string[] = [];
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'qap-flujo-'));
    server = createServer((request, response) => {
      if (request.url?.startsWith('/pulsado')) pressed.push(request.url);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(request.url === '/otra'
        ? '<h1>Otra</h1><button id="seguir" onclick="fetch(\'/pulsado-en-otra\')">Seguir</button>'
        : '<h1>Créditos</h1><p id="saldo">1000</p><p class="error">No se pudo guardar</p><button id="seguir" onclick="fetch(\'/pulsado-en-creditos\')">Seguir</button><table><tbody><tr><td>Uno</td></tr></tbody></table>');
    });
    await new Promise<void>(done => { server.listen(0, '127.0.0.1', done); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise(done => { server.close(done); });
    rmSync(root, { recursive: true, force: true });
  });

  const approved = (case_id: string, steps: unknown[]) => ({ case_id, version: 1, title: 'Previo', module_key: 'creditos', confirmed_at: '2026-12-28T00:00:00Z',
    conformity_status: 'pass', expectation: {}, steps }) as unknown as ServiceTestCaseRecord;
  const run = async (earlier: ServiceTestCaseRecord[]) => {
    const made = withPriorCases({ action: 'generate', proposals: [{ title: 'Flujo', casos_previos: earlier.map(item => item.case_id),
      steps: [{ type: 'assert', selector: 'h1', assertion_type: 'contains', expected: 'Créditos' }] }] }, earlier) as { command: { proposals: Array<{ steps: unknown[] }> } };
    const flow: TCCase = materializeReviewedCase(approved(FLOW, made.command.proposals[0].steps), 'creditos');
    expect(new SchemaValidator().validateTcCase(flow).valid).toBe(true);
    return new PlaywrightRunner({ projectRoot: root }).execute({ modules: ['creditos'], cases: [FLOW] }, { headless: true, registerSignalHandlers: false, storageResolver: () => Promise.resolve(flow) });
  };

  it.each([
    ['que no se vea un error', { selector: '.error', assertion_type: 'not_visible' }],
    ['un saldo igual a 100', { selector: '#saldo', assertion_type: 'equals', expected: '100' }],
    ['tres filas', { selector: 'tbody tr', assertion_type: 'count', expected_count: 3 }],
  ])('queda bloqueado si el caso previo comprobaba %s y no se cumple', async (_name, check) => {
    const result = await run([approved(A, [{ type: 'navigate', url: base }, { type: 'assert', timeout: 400, ...check }])]);
    expect(result.summary).toMatchObject({ passed: 0, failed: 0, not_run: 1 });
    expect(result.cases[0].not_run_reason).toContain('paso previo 2');
  }, 60_000);

  it('pulsa en la pantalla que toca cuando dos casos previos comparten pasos y hay otro en medio', async () => {
    const shared = { type: 'navigate', url: base, prior_case: `${A}@1` };
    const result = await run([approved(A, [{ type: 'navigate', url: base }]), approved(B, [shared, { type: 'navigate', url: `${base}/otra` }]),
      approved(C, [shared, { type: 'click', selector: '#seguir' }, { type: 'assert', selector: '#saldo', assertion_type: 'equals', expected: '1000' }])]);
    expect(result.summary).toMatchObject({ passed: 1, failed: 0, not_run: 0 });
    expect(pressed).toEqual(['/pulsado-en-creditos']);
  }, 60_000);
});
