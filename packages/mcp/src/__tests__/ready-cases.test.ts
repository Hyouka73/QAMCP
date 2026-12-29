import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ServiceTestCaseRecord } from '@qap/shared';
import { afterEach, describe, expect, it } from 'vitest';

import { readyCaseAction } from '../application/ready-cases.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })));
const item = (extra: Record<string, unknown> = {}) => ({ case_id: 'c1', title: 'Ver el detalle', module_key: 'creditos', conformity_status: 'approved', confirmed_at: '2026-12-29T10:00:00Z',
  oracle_status: 'confirmed_by_qa', risk_decision: 'not_required', expectation: { expected_outcome: 'Detalle' },
  steps: [{ type: 'assert', selector: 'h1', assertion_type: 'contains', expected: 'Detalle' }], ...extra }) as unknown as ServiceTestCaseRecord;

describe('lo que sigue cuando la regla ya está confirmada', () => {
  it('aprueba, arma el plan y ejecuta, en ese orden', () => {
    const root = mkdtempSync(join(tmpdir(), 'qap-listos-')); roots.push(root);
    expect(readyCaseAction(root, [item({ conformity_status: 'proposed', confirmed_at: null })])).toMatchObject({ tool: 'qap_plan', parametros: { case_workflow: { action: 'approve_batch', case_ids: ['c1'] } } });
    expect(readyCaseAction(root, [item()])).toMatchObject({ tool: 'qap_plan', parametros: { module: 'creditos' } });
    const tests = join(root, '.qa/modules/creditos/tests'); mkdirSync(tests, { recursive: true });
    const plan = join(tests, 'plan.json'); writeFileSync(plan, '{}');
    expect(readyCaseAction(root, [item()])).toMatchObject({ tool: 'qap_test', parametros: { module: 'creditos' } });
    // A case approved after the plan is not in it.
    utimesSync(plan, new Date('2026-12-29T09:00:00Z'), new Date('2026-12-29T09:00:00Z'));
    expect(readyCaseAction(root, [item()])).toMatchObject({ tool: 'qap_plan' });
  });

  it('ejecuta solo los casos aprobados, con el acceso del sistema', () => {
    const root = mkdtempSync(join(tmpdir(), 'qap-listos-')); roots.push(root);
    const tests = join(root, '.qa/modules/creditos/tests'); mkdirSync(tests, { recursive: true });
    writeFileSync(join(tests, 'plan.json'), '{}');
    const cases = [item(), item({ case_id: 'c2', conformity_status: 'proposed', confirmed_at: null }), item({ case_id: 'c3', module_key: 'otra' }),
      item({ case_id: 'c4', steps: [{ type: 'click', selector: 'button' }] }), item({ case_id: 'c5', conformity_status: 'pending_oracle' })];
    expect(readyCaseAction(root, cases, 'qa-1')?.parametros).toEqual({ targetPath: root, module: 'creditos', profile: 'qa-1', case_ids: ['c1'] });
    expect(readyCaseAction(root, cases)?.parametros).not.toHaveProperty('profile');
    expect(readyCaseAction(root, [cases[3]])).toBeUndefined();
  });

  it.each([['ya ejecutado', { conformity_status: 'pass' }], ['sin regla', { conformity_status: 'pending_oracle', oracle_status: 'missing_oracle' }],
    ['sin nada que comprobar', { conformity_status: 'proposed', steps: [{ type: 'navigate', url: '/' }] }]])('no insiste con un caso %s', (_name, extra) => {
    expect(readyCaseAction('/no-existe', [item(extra)])).toBeUndefined();
  });
});
