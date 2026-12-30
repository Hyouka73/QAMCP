import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { EphemeralCredentialProvider } from '@qap/auth';
import { FIGURE_IN_DOUBT, RULE_IN_DOUBT, TEXT_TOO_LONG } from '@qap/playwright-runner';
import { SchemaValidator } from '@qap/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { QapApplicationService } from '../application/application-service.js';
import { withPriorCases } from '../application/prior-cases.js';
import { readableStep } from '../application/readable-steps.js';
import { rulesInDoubt } from '../application/rules-in-doubt.js';
import { stableStringify } from '../application/lineaged-case.js';
import { suggestedCheck } from '../application/suggested-check.js';
import { parseSteps } from '../effects/flow-plan.js';
import { projectCase } from '../handlers/campaign.js';
import { materializeReviewedCase, runConversationalCaseWorkflow } from '../handlers/conversational-case-workflow.js';

const open = { type: 'navigate', url: '/creditos' };
const check = (assertion_type: string, expected = '$1,100.00') => ({ type: 'assert', selector: '#saldo', assertion_type, expected });

describe('los casos nuevos exigen el texto completo y a la vista', () => {
  let base: string, service: QapApplicationService, projectId: string;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'qap-completo-'));
    mkdirSync(join(base, 'proyecto'));
    service = new QapApplicationService({ hostRootDir: join(base, 'host'), projectOperationDirectory: join(base, 'host'), credentialProvider: new EphemeralCredentialProvider() });
    projectId = service.createProject({ name: 'Caja', canonicalRoot: join(base, 'proyecto'), mode: 'investigate_and_test' }).project.project_id;
  });
  afterEach(() => { service.close(); rmSync(base, { recursive: true, force: true, maxRetries: 5 }); });
  const propose = (steps: Record<string, unknown>[], case_id = 'TC-1') => service.proposeModuleCases({ projectId, moduleKey: 'creditos', proposals: [{ case_id, title: 'Ver el saldo', expected_outcome: '$1,100.00', oracle_source: 'user',
    expectation_metadata: { decision_status: 'accredited' }, steps }] }).all_cases[0];
  /** As a version before this one left it. */
  const asBefore = (case_id: string) => {
    const file = readdirSync(join(base, 'host'), { recursive: true }).map(String).find(name => name.endsWith('app-service.sqlite'))!;
    const db = new DatabaseSync(join(base, 'host', file));
    db.prepare('UPDATE service_test_cases SET steps_json = ? WHERE case_id = ?').run(JSON.stringify([open, check('contains')]), case_id);
    db.close();
  };
  const savedBefore = () => { const saved = propose([open, check('contains')]); asBefore(saved.case_id); return saved; };

  it('al proponer y al confirmar la regla, y el caso sigue valiendo para el programa', () => {
    const saved = propose([open, check('contains'), check('equals'), check('visible')]);
    expect(saved.steps.map(step => step.whole_text)).toEqual([undefined, true, true, undefined]);
    expect(new SchemaValidator().validateTcCase({ ...materializeReviewedCase(saved, 'creditos'), id: '3f0c9c39-6a63-4c55-8d0e-5d1f3a6b7c81' }).valid).toBe(true);
    const [decided] = service.decideCaseOracles({ projectId, moduleKey: 'creditos', decisions: [{ case_id: saved.case_id, expected_outcome: 'Saldo al día' }] }).updated;
    expect(decided.steps.filter(step => step.type === 'assert')).toEqual([{ type: 'assert', selector: '#saldo', assertion_type: 'contains', expected: 'Saldo al día', whole_text: true }]);
  });

  it('proponer otra vez lo mismo no crea otra versión', () => {
    const { version } = propose([open, check('contains')]);
    expect(propose([open, check('contains')]).version).toBe(version);
    expect(propose([open, check('contains', 'Otro')]).version).toBe(version + 1);
  });

  it('un caso guardado de antes sigue como se aprobó, hasta que cambia o la persona confirma otra vez su regla', () => {
    const { case_id, version } = savedBefore();
    const again = propose([open, check('contains')]);
    expect([again.version, again.steps[1].whole_text]).toEqual([version, undefined]);
    const changed = propose([open, open, check('contains')]);
    expect([changed.version, changed.steps[2].whole_text]).toEqual([version + 1, true]);
    savedBefore();
    const [decided] = service.decideCaseOracles({ projectId, moduleKey: 'creditos', decisions: [{ case_id, expected_outcome: '$1,100.00' }] }).updated;
    expect(decided.steps.at(-1)).toMatchObject({ expected: '$1,100.00', whole_text: true });
  });

  it('confirmar otra vez una regla ya acreditada no se salta si el caso guardado sigue con la comparación de antes', async () => {
    const [{ module_id: moduleId }] = [propose([open, check('contains')], 'TC-0')];
    const { requirement_id } = service.block3.upsertRequirement({ projectId, moduleId, moduleKey: 'creditos', title: 'Saldo', description: '$1,100.00', source: 'user', validationStatus: 'confirmed', acceptanceCriteria: ['$1,100.00'], riskLevel: 'medium', riskDecision: 'not_required' });
    const [saved] = service.proposeModuleCases({ projectId, moduleKey: 'creditos', proposals: [{ case_id: 'TC-1', title: 'Ver el saldo', requirement_id, expected_outcome: '$1,100.00', steps: [open, check('contains')] }] }).proposed;
    service.approveCaseBatch({ projectId, moduleKey: 'creditos', caseIds: [saved.case_id], approvedBy: 'qa' });
    const again = () => runConversationalCaseWorkflow(join(base, 'proyecto'), 'creditos', { action: 'decide_oracles',
      decisions: [{ case_id: saved.case_id, expected_outcome: '$1,100.00', assert_selector: '#saldo', assert_type: 'contains' }] }, { applicationService: service });
    expect(await again()).toMatchObject({ status: 'unchanged' });
    asBefore(saved.case_id);
    expect(await again()).toMatchObject({ status: 'blocked', code: 'human_review_gateway_required' });
  });

  it('el caso de una campaña se guarda igual que se vuelve a proyectar', () => {
    for (const description of ['$1,100.00', 'Activo']) {
      const { requirement_id } = service.block3.upsertRequirement({ projectId, moduleId: propose([open, check('contains')], 'TC-0').module_id, moduleKey: 'creditos', title: description, description, source: 'user', validationStatus: 'confirmed', acceptanceCriteria: [description], riskLevel: 'medium', riskDecision: 'not_required' });
      const requirement = service.listServiceRequirements(projectId, 'creditos').find(row => row.requirement_id === requirement_id)!;
      const project = () => projectCase(requirement, { requirement: requirement_id, selector: '#saldo', pin: { url: 'http://localhost:4720/creditos' } } as unknown as Parameters<typeof projectCase>[1])!;
      service.proposeModuleCases({ projectId, moduleKey: 'creditos', proposals: [project()] });
      const saved = service.listServiceCases(projectId, 'creditos').find(row => row.case_id === project().case_id)!;
      expect(stableStringify(saved.steps)).toBe(stableStringify(project().steps));
      expect(saved.oracle_status).toBe('accredited');
      // The host signs what it reviewed before the case exists.
      expect(saved.confirmation_digest).toBe(createHash('sha256').update(JSON.stringify({ caseId: saved.case_id, moduleKey: 'creditos', version: 1, requirementId: requirement_id, requirementRevision: requirement.revision,
        steps: [{ type: 'navigate', url: 'http://localhost:4720/creditos' }, { type: 'assert', selector: '#saldo', assertion_type: description === 'Activo' ? 'equals' : 'contains', expected: description, whole_text: true }],
        expectation: { oracle_status: 'accredited', expected_outcome: description, source: 'user' } })).digest('hex'));
    }
  });

  it('un flujo con acciones conserva la marca y no la admite donde no se lee un texto', () => {
    const flow = (step: Record<string, unknown>) => parseSteps('TC-1', [step], 'http://localhost:4720', []);
    expect(flow({ ...check('contains'), whole_text: true })).toEqual([{ ...check('contains'), whole_text: true }]);
    expect(flow(check('contains'))).toEqual([check('contains')]);
    for (const step of [{ ...check('contains'), whole_text: false }, { type: 'assert', selector: '#saldo', assertion_type: 'visible', whole_text: true }]) expect(() => flow(step)).toThrow('flow_step_invalid');
  });

  it('un paso previo conserva la comparación con la que se aprobó', () => {
    const saved = propose([open, check('contains')]);
    service.approveCaseBatch({ projectId, moduleKey: 'creditos', caseIds: [saved.case_id], approvedBy: 'qa' });
    const cases = service.listServiceCases(projectId, 'creditos');
    const { command } = withPriorCases({ proposals: [{ title: 'B', casos_previos: [saved.case_id], steps: [open] }] }, cases) as { command: { proposals: { steps: Record<string, unknown>[] }[] } };
    expect(command.proposals[0].steps[1]).toMatchObject({ type: 'waitFor', assertion_type: 'contains', whole_text: true, prior_case: `${saved.case_id}@1` });
  });

  it('la persona lee qué comparación aprueba', () => {
    expect(readableStep({ ...check('contains'), whole_text: true })).toBe('comprobar que en #saldo se lea «$1,100.00», completo y a la vista');
    expect(readableStep({ ...check('equals'), whole_text: true })).toBe('comprobar que en #saldo se lea exactamente «$1,100.00», y nada más a la vista');
    expect(readableStep(check('contains'))).toBe('comprobar que el texto de #saldo contenga «$1,100.00»');
    for (const odd of [{ ...check('contains'), whole_text: false }, { ...check('contains'), whole_text: 'true' }, { type: 'assert', selector: '#a', whole_text: true }, { ...open, whole_text: true }]) expect(readableStep(odd)).toBe(JSON.stringify(odd));
  });

  it.each([['Activo', '#estado', 'equals'], ['no activo', '#estado', 'equals'], ['Pagada', 'td.estado', 'equals'], ['Al día', '.x', 'equals'], ['En proceso', '.x', 'equals'], ['Activo', 'body', 'contains'], ['Activo', undefined, 'contains'],
    ['Pago aplicado', '#estado', 'contains'], ['$1,100.00', '#saldo', 'contains']])('para «%s» en %s propone %s', (expected, selector, check) => { expect(suggestedCheck(expected, selector)).toBe(check); });

  it('pide confirmar solo las reglas que quedaron en duda', () => {
    const run = (id: string, not_run_reason?: string) => ({ id, title: 'Caso ' + id, result: not_run_reason ? 'not_run' : 'passed', ...(not_run_reason ? { not_run_reason } : {}) }) as never;
    expect(rulesInDoubt([run('a'), run('b', 'Bloqueada: la sesión terminó.')], 'creditos')).toEqual({});
    const asked = rulesInDoubt([run('a'), run('b', RULE_IN_DOUBT), run('c', FIGURE_IN_DOUBT), run('d', TEXT_TOO_LONG), run('e', 'Ejecución cancelada por AbortSignal')], 'creditos');
    expect(asked).toMatchObject({ reglas_por_confirmar: [{ case_id: 'b', titulo: 'Caso b', motivo: RULE_IN_DOUBT }, { case_id: 'c', motivo: FIGURE_IN_DOUBT }, { case_id: 'd', motivo: TEXT_TOO_LONG }], siguiente_accion: { tipo: 'decision', tool: 'qap_plan', module: 'creditos' } });
    expect(JSON.stringify(asked)).toContain('No lo respondas tú');
  });
});
