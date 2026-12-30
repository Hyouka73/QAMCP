import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { explain } from '../effects/flow-record.js';
import { FlowRun, type FlowContext } from '../effects/flow-runner.js';

type Args = ConstructorParameters<typeof FlowRun>;
type Kind = 'contains' | 'equals';

/** Solo lo que usa una comprobación: abrir, leer los elementos y esperar, que aquí adelanta el reloj. `null` es un elemento que no cabe. */
function run(kind: Kind, expected: string, whole: boolean, ...screens: readonly (readonly (string | null)[])[]) {
  let looks = 0;
  const now = () => screens[Math.min(looks, screens.length - 1)];
  const page = {
    goto: () => Promise.resolve({ status: () => 200 }),
    waitForTimeout: (ms: number) => { looks += 1; vi.advanceTimersByTime(ms); return Promise.resolve(); },
    locator: () => ({
      all: () => Promise.resolve(now().map(text => ({ evaluate: () => Promise.resolve(text) }))),
      allInnerTexts: () => Promise.resolve(now().map(text => text ?? '')),
    }),
  };
  const steps = [{ type: 'navigate', url: 'http://localhost:4720/pago' }, { type: 'assert', selector: '#resultado', assertion_type: kind, expected, ...(whole ? { whole_text: true } : {}) }];
  const plan = { cases: [{ caseId: 'TC-1', title: 'Pago', steps }], actions: [], digest: '', openings: [] };
  const flow = new FlowRun(page as unknown as Args[0], {} as Args[1], { signal: new AbortController().signal } as FlowContext, plan as unknown as Args[3], 'flujo');
  return flow.runCase(0).then(report => ({ report, trace: JSON.stringify([...flow.traces.values()]) }));
}
const PASSES = { caso: 'TC-1', resultado: 'pasa' };
const FAILS = { resultado: 'falla', motivo: 'expected_not_met', paso: 2 };
const unsure = (motivo: string) => ({ resultado: 'sin_comprobar', motivo, paso: 2 });

describe('la comprobación de un flujo con acciones', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it.each<[string, Kind, string, string, object]>([
    ['completo', 'contains', 'Pago aplicado', 'Listo. Pago aplicado a la cuenta', PASSES], ['importe completo', 'contains', '$1,100', 'Pagado $1,100.00', PASSES], ['exacto', 'equals', 'Activo', ' Activo ', PASSES],
    ['trozo de palabra', 'contains', 'activo', 'inactivo', FAILS], ['trozo de importe', 'contains', '100', '$1,100', FAILS], ['otro texto', 'contains', 'Pago aplicado', 'Pago rechazado', FAILS], ['exacto con algo más', 'equals', '$100', '$100 mil', FAILS],
    ['negativo', 'contains', '$100', '-$100', FAILS], ['negativo contable', 'contains', '$100.00', '($100.00)', FAILS], ['negativo entre paréntesis', 'contains', '$100', '(-) $100', FAILS],
    ['duda', 'contains', '$100', 'Ficticia debe $100 mil', unsure('figure_in_doubt')], ['demasiado largo', 'contains', '$100', '$100 Ficticia' + ' x'.repeat(60_000), unsure('text_too_long')], ['exacto demasiado largo', 'equals', '$100', '$100 Ficticia' + ' x'.repeat(60_000), unsure('text_too_long')],
  ])('%s', async (_name, kind, expected, screen, wanted) => {
    const { report, trace } = await run(kind, expected, true, [screen]);
    expect(report).toMatchObject(wanted);
    if (report.resultado === 'sin_comprobar') {
      expect(trace).not.toContain('Ficticia');
      expect(explain(report.motivo!)).not.toMatch(/^No se pudo seguir/);
    }
  });

  it('un elemento que la página no llega a leer, o demasiados, tampoco se aprueban', async () => {
    expect((await run('contains', '$100', true, [null])).report).toMatchObject(unsure('text_too_long'));
    expect((await run('contains', '$100', true, Array<string>(501).fill('$100'))).report).toMatchObject(unsure('text_too_long'));
  });

  it('basta un elemento bueno, y espera a que aparezca', async () => {
    expect((await run('contains', '$100', true, ['-$100', '$100'])).report).toEqual(PASSES);
    expect((await run('contains', '$100', true, [], ['$100 mil'], ['$100'])).report).toEqual(PASSES);
    expect((await run('contains', '$100', true, ['$100 mil'], ['-$100'])).report).toMatchObject(FAILS);
    expect((await run('contains', '$100', true, [])).report).toMatchObject(FAILS);
  });

  it.each<[Kind, string, string, object]>([['contains', 'activo', 'inactivo', unsure('rule_in_doubt')], ['contains', '100', '-$1,100', unsure('rule_in_doubt')], ['contains', '$100', '$100 mil', unsure('rule_in_doubt')], ['contains', 'activo', 'Estado: activo', PASSES], ['equals', 'Activo', 'Activo', PASSES],
    ['contains', 'activo', 'vencido', FAILS], ['equals', 'activo', 'inactivo', FAILS]])('guardado sin la marca, %s «%s» en «%s»', async (kind, expected, screen, wanted) => {
    const { report } = await run(kind, expected, false, [screen]);
    expect(report).toMatchObject(wanted);
    if (report.motivo) expect(explain(report.motivo)).not.toMatch(/^No se pudo seguir/);
  });
});
