import { SchemaValidator, type ServiceTestCaseRecord, type TCCase } from '@qap/shared';
import { describe, expect, it } from 'vitest';

import { hasBusinessAssertion, materializeReviewedCase } from '../handlers/conversational-case-workflow.js';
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
  it('toma los pasos guardados como preparación y conserva lo que el otro caso comprobaba', () => {
    const steps = stepsOf(ask({ casos_previos: [A] }));
    expect(steps).toEqual([
      { type: 'navigate', url: 'http://127.0.0.1/creditos', prior_case: `${A}@2` },
      { type: 'waitFor', selector: 'h1', assertion_type: 'contains', expected: 'Créditos "activos"', prior_case: `${A}@2` },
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
    const second = earlier({ case_id: B, version: 1, steps: [...stepsOf(ask({ casos_previos: [A] })).slice(0, 2), { type: 'navigate', url: '/b' }] as never });
    expect(stepsOf(ask({ casos_previos: [A, B] }, [earlier(), second])).map(step => step.url).filter(Boolean))
      .toEqual(['http://127.0.0.1/creditos', '/b', 'http://127.0.0.1/creditos/7']);
  });

  it.each([
    [{ selector: '.error', assertion_type: 'not_visible' }], [{ selector: '.error', assertion_type: 'not_exists' }], [{ selector: '#saldo', assertion_type: 'equals', expected: '100' }],
    [{ selector: 'tbody tr', assertion_type: 'count', expected_count: 3 }], [{ selector: '#a', assertion_type: 'attribute', attribute_name: 'href', expected: '/x' }],
    [{ selector: 'a, b', assertion_type: 'contains', expected: 'x' }], [{ selector: 'h1' }], [{ selector: 'h1', timeout: 9000 }],
  ])('conserva entera la comprobación %j, sin que cuente como propia', check => {
    const steps = stepsOf(ask({ casos_previos: [A] }, [earlier({ steps: [{ type: 'assert', ...check }] as never })]));
    expect(steps).toEqual([{ assertion_type: 'visible', ...check, type: 'waitFor', prior_case: `${A}@2` }, ...own]);
    expect(hasBusinessAssertion(steps.slice(0, 1), String((check as { expected?: string }).expected ?? 'x'))).toBe(false);
    expect(new SchemaValidator().validateTcCase({ _version: '1', id: B, name: 'x', steps }).valid).toBe(true);
    expect(materializeReviewedCase({ ...earlier(), steps }, 'creditos').steps).toEqual(steps);
  });

  it('repite los pasos compartidos que solo leen si hay otros en medio, porque la pantalla ya es otra', () => {
    const C = '550e8400-e29b-41d4-a716-446655440003', mark = `${A}@2`;
    const start = [{ type: 'navigate', url: '/a' }, { type: 'waitFor', selector: '#abrir' }];
    const shared = start.map(step => ({ ...step, prior_case: mark }));
    const cases = [earlier({ steps: start }), earlier({ case_id: B, version: 1, steps: [...shared, { type: 'navigate', url: '/b' }] as never }),
      earlier({ case_id: C, version: 1, steps: [...shared, { type: 'click', selector: '#guardar' }] as never })];
    const walk = (...ids: string[]) => stepsOf(ask({ casos_previos: ids }, cases)).slice(0, -own.length).map(step => step.url ?? step.selector);
    expect(walk(A, C)).toEqual(['/a', '#abrir', '#guardar']);
    expect(walk(A, B, C)).toEqual(['/a', '#abrir', '/b', '/a', '#abrir', '#guardar']);
    expect(walk(B, A)).toEqual(['/a', '#abrir', '/b', '/a', '#abrir']);
    expect(walk(A, A)).toEqual(['/a', '#abrir']);
  });

  it.each([
    ['sin aprobar', earlier({ confirmed_at: null, conformity_status: 'proposed' })],
    ['rechazado', earlier({ conformity_status: 'rejected' })],
    ['de otro proyecto', earlier({ case_id: B })],
  ])('no se apoya en un caso %s', (_name, item) => {
    expect(ask({ casos_previos: [A] }, [item])).toMatchObject({ status: 'blocked', code: 'previous_case_not_available' });
  });

  it('no repite un paso compartido que puede crear o enviar algo: lo explica', () => {
    const C = '550e8400-e29b-41d4-a716-446655440003';
    const create = [{ type: 'navigate', url: '/alta' }, { type: 'click', selector: '#guardar' }];
    const first = earlier({ steps: create as never });
    const between = earlier({ case_id: B, version: 1, steps: [{ type: 'navigate', url: '/b' }, { type: 'click', selector: '#guardar' }] as never });
    const again = earlier({ case_id: C, version: 1, title: 'Alta y consulta', steps: [...create.map(step => ({ ...step, prior_case: `${A}@2` })), { type: 'navigate', url: '/c' }] as never });
    const cases = [first, between, again];
    expect(ask({ casos_previos: [A, B, C] }, cases)).toMatchObject({ status: 'blocked', code: 'previous_case_repeats_change', message: expect.stringContaining('Alta y consulta') });
    // The same step written by hand in another case creates it twice as well.
    expect(ask({ casos_previos: [A, C] }, [first, earlier({ case_id: C, version: 1, steps: [...create, { type: 'navigate', url: '/c' }] as never })])).toMatchObject({ code: 'previous_case_repeats_change' });
    // Walked once, or the same button in another page.
    expect(stepsOf(ask({ casos_previos: [A, C] }, cases)).filter(step => step.type === 'click')).toHaveLength(1);
    expect(stepsOf(ask({ casos_previos: [A, B] }, cases)).filter(step => step.type === 'click')).toHaveLength(2);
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
