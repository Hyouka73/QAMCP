import type { Page } from 'playwright-core';
import type { TCStep } from '@qap/shared';
import { describe, expect, it } from 'vitest';

import { executeAssert, FIGURE_IN_DOUBT, hasWholeText, NoVerdict, RuleInDoubt, TEXT_TOO_LONG } from '../actions/index.js';

describe('el texto esperado aparece completo', () => {
  it.each([
    ['Estado: activo', 'activo'], ['activo', 'activo'], ['(activo)', 'activo'], ['inactivo, activo', 'activo'], ['Crédito activo.', 'Crédito'],
    ['Año 2026', 'Año'], ['Peña Núñez', 'Núñez'], ['Peña Nu\u0301n\u0303ez', 'Núñez'], ['Saldo total: $1,100.00 MXN', '$1,100.00'], ['$1,100.00', '1,100.00'], ['$ 1,100.00', '1,100.00'],
    ['$1,100.00', '$1,100'], ['Debe $100, $200 y $300', '$100'], ['Total 100.', '100'], ['30-12-2026 $100.00', '$100.00'], ['CR-100', 'CR-100'], ['(CR-100)', 'CR-100'], ['CR-100 - Ana', 'CR-100'], ['Debe (en total) $100.00', '$100.00'],
    ['($1,100.00)', '($1,100.00)'], ['Saldo ($1,100.00)', '($1,100.00)'], ['100.00-', '100.00-'], ['–$100', '–$100'], ['-MXN 100', '-MXN 100'], ["$1'234,567.00", "$1'234,567.00"], ['$.50', '$.50'], ['Saldo -$ 100.00 MXN', '-$ 100.00 MXN'], ['-$100.00', '-$100.00'], ['Tasa 10%', '10%'], ['Guardar\u00a0 \n cambios', 'Guardar cambios'],
    ['Folio:123', 'Folio'], ['$1,100.00$', '$1,100.00'], ['*Obligatorio', '*Obligatorio'], ['con\u00ADtrato', 'contrato'], ['Pagado 1,100.00, falta 0.50', '1,100.00'],
  ])('«%s» contiene «%s»', (text, expected) => { expect(hasWholeText(text, expected)).toBe(true); });

  it.each([
    ['inactivo', 'activo'], ['activos', 'activo'], ['niño', 'ni'], ['mañana', 'ana'], ['pequeña', 'peque'], ['acción', 'acci'], ['accio\u0301n', 'accio'], ['compañía', 'a'], ['Créditos', 'Crédito'],
    ['$1,100.00', '100'], ['$1,100.00', '100.00'], ['$1,100.00', '$1'], ['$1,100.00', '1'], ['$1,100.50', '$1,100'], ['$11,100.00', '1,100.00'], ['$1,100.001', '$1,100.00'], ['$1,100.05', '$1,100.0'],
    ['100.50', '100'], ['2100', '100'], ['-100', '100'], ['-$1,100.00', '$1,100.00'], ['$-1,100.00', '1,100.00'], ['Saldo: \u2212$ 1,100.00', '1,100.00'], ['$1,100,000.00', '$1,100'], ['100.00.5', '100'],
    ['($1,100.00)', '$1,100'], ['($1,100.00)', '1,100.00'], ['( $ 1,100.00 )', '1,100.00'], ['(MXN 100)', '100'], ['-MXN 100', '100'], ['- MXN 100', 'MXN 100'], ['-US$100', '$100'], ['-US$100', 'US$100'], ['- $ 100', '100'], ['-   100', '100'], ['$ - 100', '100'], ['MXN-100', '100'],
    ['100.00-', '100.00'], ['100.00 -', '100.00'], ['$1,100.00-', '$1,100'], ['100.00 MXN-', '100.00'], ['100.00 MXN -', '100.00 MXN'], ['Saldo 100.00-', 'Saldo 100.00'], ...['–', '—', '‐', '‑', '−', '﹣', '－', '➖'].map(dash => [`${dash}$100`, '$100']),
    ["$1'234,567.00", '234,567'], ['$1’234,567.00', '234,567.00'], ["$1'234,567.00", '$1'], ['$.50', '50'], ['$ ,50', '50'], ['CR-100', '100'], ['CR-100-2', 'CR-100'], ['--100', '-100'], ['MXN-100-', '-100'],
    ['Activo', 'activo'], ['lo que sea', ''], ['lo que sea', ' '],
  ])('«%s» no contiene «%s»', (text, expected) => { expect(hasWholeText(text, expected)).toBe(false); });
});

/** `seen` is what a person can see and `all` what the element holds. */
const page = (seen: string, all = seen) => ({ locator: () => ({ waitFor: () => Promise.resolve(), evaluate: () => Promise.resolve(seen), textContent: () => Promise.resolve(all) }) }) as unknown as Page;
const check = (assertion_type: 'contains' | 'equals', expected: string, saved = false): TCStep => ({ type: 'assert', selector: '#a', assertion_type, expected, ...(saved ? {} : { whole_text: true }) });

describe('qué pasa con un caso nuevo y con uno guardado', () => {
  it.each(['contains', 'equals'] as const)('%s: los dos pasan si el texto está completo y a la vista', async type => {
    for (const saved of [true, false]) expect(await executeAssert(page('Crédito  activo'), check(type, 'Crédito activo', saved))).toEqual({ expected: 'Crédito activo', observed: 'Crédito activo' });
  });

  it.each([['contains', 'inactivo', 'inactivo'], ['contains', 'Saldo', 'Saldo activo'], ['equals', '', 'activo']] as const)('%s con «%s» a la vista: el nuevo falla y el guardado queda en duda', async (type, seen, all) => {
    await expect(executeAssert(page(seen, all), check(type, 'activo'))).rejects.toThrow('Assertion failed');
    await expect(executeAssert(page(seen, all), check(type, 'activo', true))).rejects.toBeInstanceOf(RuleInDoubt);
  });

  it('una cifra con algo dudoso al lado queda sin veredicto, y el aviso no copia la pantalla', async () => {
    for (const text of ['Debe $100 mil a Ana', 'US$100', '($100 mil)', 'Saldo - $100', '1 100 | $100 CR']) {
      const error = await executeAssert(page(text), check('contains', '$100')).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(NoVerdict);
      expect(error).not.toBeInstanceOf(RuleInDoubt);
      expect(error).toMatchObject({ message: FIGURE_IN_DOUBT });
      expect(Object.keys(error as object)).toEqual([]);
    }
  });

  it.each(['-$100', '($100)', '($100.00)', '(-) $100', '$100 (-)', '$100-', '$1,100', '$100.50', '$200', 'Sin saldo'])('«%s» es un fallo cuando se espera «$100»', async text => {
    await expect(executeAssert(page(text), check('contains', '$100'))).rejects.toThrow('Assertion failed');
  });

  it('si se pidió el texto exacto, lo que sobra es un fallo', async () => {
    await expect(executeAssert(page('$100 mil'), check('equals', '$100'))).rejects.toThrow('Assertion failed');
  });

  it('un texto demasiado largo nunca se aprueba, tampoco en un caso guardado', async () => {
    for (const type of ['contains', 'equals'] as const) for (const saved of [true, false]) for (const seen of ['activo ' + 'x'.repeat(100_000), null]) {
      await expect(executeAssert(page(seen as string, 'activo'), check(type, 'activo', saved))).rejects.toThrow(TEXT_TOO_LONG);
    }
  });

  it('el guardado que ya fallaba sigue fallando', async () => {
    for (const type of ['contains', 'equals'] as const) await expect(executeAssert(page('Vencido'), check(type, 'activo', true))).rejects.toThrow('Assertion failed');
  });
});
