import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { QapApplicationService } from '../application/application-service.js';
import type { HumanReviewRequest } from '../handlers/canonical-interview-service.js';
import { runConversationalCaseWorkflow } from '../handlers/conversational-case-workflow.js';
import { projectDirectory } from '../roles/project-directory.js';

const OUTCOME = 'Pago aplicado';
const SITE = 'https://pruebas.ejemplo.test';
const steps = (at: string) => [
  { type: 'navigate', url: `${at}/pagar` },
  { type: 'effect', effect: 'pagar', selector: '#pagar', label: 'Registrar pago', amount: { selector: '#importe', value: '500.00', currency: 'MXN' }, destination: { selector: '#destino', value: 'CR-20451' },
    requests: [{ method: 'POST', path: '/api/pagos', amountField: 'importe', destinationField: 'destino' }], result: { selector: '#resultado', success: OUTCOME } },
  { type: 'assert', selector: '#resultado', assertion_type: 'contains', expected: OUTCOME },
];

/** Aprobar el caso no abre nada en el sistema: aquí no hay navegador ni servidor. */
describe('aprobar un caso que cambia datos en otro sistema', () => {
  let base: string, root: string, service: QapApplicationService, asked: HumanReviewRequest[];
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'qap-aprobar-'));
    root = join(base, 'proyecto');
    mkdirSync(root);
    service = new QapApplicationService({ hostRootDir: join(base, 'host') });
    asked = [];
    vi.stubEnv('QAP_EFECTOS_LOCAL', '1');
    vi.stubEnv('QAP_EFECTOS_EXTERNOS', '1');
  });
  afterEach(() => { vi.unstubAllEnvs(); service.close(); rmSync(base, { recursive: true, force: true, maxRetries: 5 }); });

  const review = (request: HumanReviewRequest) => {
    asked.push(request);
    const now = Date.now();
    return Promise.resolve({ requestDigest: request.requestDigest, approvalId: randomUUID(), decision: 'confirm' as const, presentedStatementDigest: request.statementDigest,
      reviewer: 'persona', decidedAt: new Date(now).toISOString(), expiresAt: new Date(now + 60_000).toISOString() });
  };
  async function approve(origin: string, { production = false, elsewhere = false, at = origin } = {}) {
    const { project } = service.createProject({ name: 'Banco', canonicalRoot: root, baseUrl: origin, envName: 'pruebas' });
    if (production) service.upsertEnvironment({ projectId: project.project_id, name: 'pruebas', baseUrl: origin, isProduction: true });
    if (elsewhere) {
      mkdirSync(join(base, 'otra'));
      const other = service.createProject({ name: 'Otro', canonicalRoot: join(base, 'otra'), baseUrl: 'https://otro.ejemplo.test', envName: 'real' }).project;
      service.upsertEnvironment({ projectId: other.project_id, name: 'real', baseUrl: `${origin}:8443/inicio`, isProduction: true });
      for (const folder of [root, join(base, 'otra')]) service.authority.grant({ project_id: service.findActiveProjectByRoot(folder)!.project_id, capability: 'access', granted_by: 'prueba', scope: { root_path: folder } });
      expect(projectDirectory(service).byFolder(root)).toMatchObject({ origin, production: true });
    }
    service.upsertModule({ projectId: project.project_id, key: 'pagos', routeHint: '/pagar' });
    const caseId = randomUUID();
    const tool = (command: Record<string, unknown>) => runConversationalCaseWorkflow(root, 'pagos', command, { applicationService: service, ruleReviewGateway: { review } });
    await tool({ action: 'propose_from_observations', proposals: [{ case_id: caseId, title: 'Pagar', steps: steps(at) }] });
    const decided = await tool({ action: 'decide_oracles', decisions: [{ case_id: caseId, expected_outcome: OUTCOME, assert_selector: '#resultado', assert_type: 'contains' }] });
    expect(decided, JSON.stringify(decided)).toMatchObject({ status: 'updated', missing_cases: [] });
    asked = [];
    const result = await tool({ action: 'approve_batch', case_ids: [caseId] });
    return { caseId, result, saved: service.listServiceCases(project.project_id, 'pagos').find(item => item.case_id === caseId)! };
  }

  it('con los dos interruptores lo aprueba la persona, y aún falta el permiso para hacerlo', async () => {
    const { caseId, result, saved } = await approve(SITE);
    expect(result, JSON.stringify(result)).toMatchObject({ status: 'approved', casos_que_cambian_datos: [caseId], siguiente_accion: { tool: 'qap_flujo', parametros: { accion: 'preparar', casos: [caseId] } } });
    expect(asked).toHaveLength(1);
    // Ve lo que se haría y dónde.
    for (const text of [SITE, '500.00', 'CR-20451', 'Registrar pago']) expect(asked[0].proposal.description).toContain(text);
    expect(saved.conformity_status).toBe('approved');
    // No queda entre las pruebas normales, que se ejecutan sin ese permiso.
    expect(existsSync(join(root, '.qa', 'modules', 'pagos', 'tests', `TC-${caseId}.yaml`))).toBe(false);
  });

  it.each<[string, () => void, string, { production?: boolean; elsewhere?: boolean; at?: string }, string]>([
    ['sin el interruptor de otros sistemas', () => vi.stubEnv('QAP_EFECTOS_EXTERNOS', undefined), SITE, {}, 'effects_not_available'],
    ['con ese interruptor mal escrito', () => vi.stubEnv('QAP_EFECTOS_EXTERNOS', 'true'), SITE, {}, 'effects_not_available'],
    ['solo con ese interruptor', () => vi.stubEnv('QAP_EFECTOS_LOCAL', undefined), SITE, {}, 'effects_not_available'],
    ['si está registrado como producción', () => undefined, SITE, { production: true }, 'effects_not_available'],
    ['si otro proyecto lo tiene registrado como producción', () => undefined, SITE, { elsewhere: true }, 'effects_not_available'],
    ['si su nombre dice producción', () => undefined, 'https://prod.ejemplo.test', {}, 'effects_not_available'],
    ['sin https', () => undefined, 'http://pruebas.ejemplo.test', {}, 'effects_not_available'],
    ['si la dirección es un número', () => undefined, 'https://10.0.0.7', {}, 'effects_not_available'],
    ['con los certificados sin comprobar', () => vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0'), SITE, {}, 'effects_not_available'],
    ['si el caso va a otro sistema', () => undefined, SITE, { at: 'https://otra.ejemplo.test' }, 'flow_step_invalid'],
  ])('no llega a preguntar %s', async (_name, set, origin, options, code) => {
    set();
    const { result, saved } = await approve(origin, options);
    expect(result).toMatchObject({ status: 'blocked', code });
    expect(asked).toEqual([]);
    expect(saved.conformity_status).not.toBe('approved');
  });
});
