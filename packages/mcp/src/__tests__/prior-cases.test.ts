import { SchemaValidator, type ServiceTestCaseRecord, type TCCase } from '@qap/shared';
import { describe, expect, it } from 'vitest';

import { priorCaseChanged, reusableCases, withPriorCases } from '../application/prior-cases.js';

const A = '550e8400-e29b-41d4-a716-446655440001', B = '550e8400-e29b-41d4-a716-446655440002';
const earlier = (extra: Partial<ServiceTestCaseRecord> = {}) => ({ case_id: A, version: 2, title: 'Abrir el listado', module_key: 'creditos',
  confirmed_at: '2026-12-28T00:00:00Z', conformity_status: 'pass',
  steps: [{ type: 'navigate', url: 'http://127.0.0.1/creditos' }, { type: 'screenshot' },
    { type: 'assert', selector: 'h1', assertion_type: 'contains', expected: 'Créditos "activos"' }], ...extra }) as unknown as ServiceTestCaseRecord;
const own = [{ type: 'navigate', url: 'http://127.0.0.1/creditos/7' }, { type: 'assert', selector: '#saldo', assertion_type: 'contains', expected: 'Saldo' }];
const ask = (proposal: Record<string, unknown>, cases = [earlier()]) =>
  withPriorCases({ action: 'generate', proposals: [{ title: 'Ver el saldo', steps: own, ...proposal }] }, cases);
const stepsOf = (value: ReturnType<typeof ask>) => ((value as { command: { proposals: Array<{ steps: Array<Record<string, unknown>> }> } }).command.proposals[0].steps);

describe('casos que se apoyan en otro ya aprobado', () => {
  it('toma los pasos guardados como preparación y espera lo que el otro caso comprobaba', () => {
    const steps = stepsOf(ask({ casos_previos: [A] }));
    expect(steps).toEqual([
      { type: 'navigate', url: 'http://127.0.0.1/creditos', prior_case: `${A}@2` },
      { type: 'waitFor', selector: 'h1:has-text("Créditos \\"activos\\"")', prior_case: `${A}@2` },
      ...own,
    ]);
    expect(new SchemaValidator().validateTcCase({ _version: '1', id: B, name: 'Ver el saldo', steps }).valid).toBe(true);
  });

  it('no deja que quien propone marque sus pasos como previos', () => {
    const steps = stepsOf(ask({ casos_previos: [A], steps: own.map(step => ({ ...step, prior_case: `${A}@2` })) }));
    expect(steps.filter(step => step.prior_case)).toHaveLength(2);
    // Without casos_previos the mark is not accepted either.
    expect(stepsOf(ask({ steps: own.map(step => ({ ...step, prior_case: `${A}@2` })) })).some(step => step.prior_case)).toBe(false);
  });

  it('recorre una sola vez lo que comparten dos casos previos', () => {
    const second = earlier({ case_id: B, version: 1, steps: [{ type: 'navigate', url: '/a', prior_case: `${A}@2` }, { type: 'navigate', url: '/b' }] });
    expect(stepsOf(ask({ casos_previos: [A, B] }, [earlier(), second])).map(step => step.url).filter(Boolean))
      .toEqual(['http://127.0.0.1/creditos', '/b', 'http://127.0.0.1/creditos/7']);
  });

  it.each([
    ['sin aprobar', earlier({ confirmed_at: null, conformity_status: 'proposed' })],
    ['rechazado', earlier({ conformity_status: 'rejected' })],
    ['de otro proyecto', earlier({ case_id: B })],
  ])('no se apoya en un caso %s', (_name, item) => {
    expect(ask({ casos_previos: [A] }, [item])).toMatchObject({ status: 'blocked', code: 'previous_case_not_available' });
  });

  it('exige pasos propios', () => {
    expect(ask({ casos_previos: [A], steps: [] })).toMatchObject({ code: 'own_steps_required' });
  });

  it('avisa cuando el caso previo cambió después', () => {
    const testCase = { steps: stepsOf(ask({ casos_previos: [A] })) } as unknown as TCCase;
    expect(priorCaseChanged(testCase, [earlier()])).toBe(false);
    expect(priorCaseChanged(testCase, [earlier({ version: 3 })])).toBe(true);
    expect(priorCaseChanged(testCase, [])).toBe(true);
  });

  it('una conversación nueva ve en qué casos puede apoyarse', () => {
    expect(reusableCases([earlier(), earlier({ case_id: B, conformity_status: 'proposed' })])).toEqual([{ case_id: A, titulo: 'Abrir el listado', modulo: 'creditos' }]);
  });
});
