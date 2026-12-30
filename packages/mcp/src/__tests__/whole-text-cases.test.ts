import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { EphemeralCredentialProvider } from '@qap/auth';
import { RULE_IN_DOUBT } from '@qap/playwright-runner';
import { SchemaValidator } from '@qap/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { QapApplicationService } from '../application/application-service.js';
import { withPriorCases } from '../application/prior-cases.js';
import { readableStep } from '../application/readable-steps.js';
import { rulesInDoubt } from '../application/rules-in-doubt.js';
import { materializeReviewedCase } from '../handlers/conversational-case-workflow.js';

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
  const savedBefore = () => {
    const saved = propose([open, check('contains')]);
    const file = readdirSync(join(base, 'host'), { recursive: true }).map(String).find(name => name.endsWith('app-service.sqlite'))!;
    const db = new DatabaseSync(join(base, 'host', file));
    db.prepare('UPDATE service_test_cases SET steps_json = ? WHERE case_id = ?').run(JSON.stringify([open, check('contains')]), saved.case_id);
    db.close();
    return saved;
  };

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

  it('pide confirmar solo las reglas que quedaron en duda', () => {
    const run = (id: string, not_run_reason?: string) => ({ id, title: 'Caso ' + id, result: not_run_reason ? 'not_run' : 'passed', ...(not_run_reason ? { not_run_reason } : {}) }) as never;
    expect(rulesInDoubt([run('a'), run('b', 'Bloqueada: la sesión terminó.')], 'creditos')).toEqual({});
    const asked = rulesInDoubt([run('a'), run('b', RULE_IN_DOUBT)], 'creditos');
    expect(asked).toMatchObject({ reglas_por_confirmar: [{ case_id: 'b', titulo: 'Caso b' }], siguiente_accion: { tipo: 'decision', tool: 'qap_plan', module: 'creditos' } });
    expect(JSON.stringify(asked)).toContain('No lo respondas tú');
  });
});
