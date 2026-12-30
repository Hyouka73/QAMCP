import type { IStorage } from '@qap/engine';
import type { ExecutionResult } from '@qap/shared';
import { describe, expect, it } from 'vitest';

import { generateHtmlReport } from '../generators/html-report.js';
import { generateJunitReport } from '../generators/junit-report.js';
import { generateMarkdownReport, STRUCTURAL_SCOPE_NOTE } from '../generators/markdown-report.js';

const storage = {} as IStorage;
const run = (operations?: ExecutionResult['operations']): ExecutionResult => ({
  _version: '1', execution_id: 'x', module: 'pagos', env: 'local', started_at: '2026-12-28T00:00:00Z', finished_at: '2026-12-28T00:00:01Z', result: 'error', timed_out: false,
  summary: { total: 2, passed: 0, failed: 0, skipped: 0, not_run: 2 },
  cases: [{ id: 'pago', title: 'Pagar', result: 'not_run' }, { id: 'otro', title: 'Otro', result: 'not_run' }], ...(operations ? { operations } : {}),
});
const MOVED = { done: 2, reversed: 1, doubtful: 1, not_done: 0, unverified_cases: ['pago'] };

describe('informe de una prueba que cambia datos', () => {
  it('no cuenta como «no ejecutado» un caso que movió algo, y pone arriba el recuento', async () => {
    const html = await generateHtmlReport(run(MOVED), { storage });
    for (const text of ['Ejecutado sin comprobar: <strong>1</strong>', 'No ejecutados: <strong>1</strong>', 'Hechas: <strong>2</strong>',
      'revertidas después: <strong>1</strong>', 'Dudosas: <strong>1</strong>', 'data-filter="unverified"', 'data-case-status="unverified"']) expect(html).toContain(text);
    expect(html.indexOf('Hechas:')).toBeLessThan(html.indexOf('Total:'));

    const markdown = generateMarkdownReport(run(MOVED));
    expect(markdown).toContain('| 2 | 0 | 0 | 0 | 1 | 1 |');
    expect(markdown).toContain('Hechas: 2 · De ellas, revertidas después: 1 · Dudosas: 1');
    expect(markdown).toContain('### Pagar (pago) — Ejecutado sin comprobar');
    expect(markdown).toContain('### Otro (otro) — No ejecutado');

    const junit = generateJunitReport(run(MOVED));
    expect(junit).toContain('<property name="Hechas" value="2"/>');
    expect(junit).toContain('<property name="Casos ejecutados sin comprobar" value="1"/>');
  });

  it('avisa de las dos cosas si además solo se comprobó la estructura', async () => {
    const both: ExecutionResult = { ...run(MOVED), scope: 'structural', summary: { total: 3, passed: 1, failed: 0, skipped: 0, not_run: 2 },
      cases: [...run().cases, { id: 'vista', title: 'Ver', result: 'passed' }] };
    for (const text of [await generateHtmlReport(both, { storage }), generateMarkdownReport(both)]) {
      expect(text).toContain(STRUCTURAL_SCOPE_NOTE);
      expect(text).toContain('Ejecutado sin comprobar');
      expect(text).toContain('Hechas: ');
    }
    const junit = generateJunitReport(both);
    expect(junit).toContain('skipped="3"');
    expect(junit).toContain('<property name="Hechas" value="2"/>');
  });

  it('una prueba sin operaciones se ve como siempre', async () => {
    const html = await generateHtmlReport(run(), { storage });
    expect(html).toContain('No ejecutados: <strong>2</strong>');
    expect(html).not.toContain('data-filter="unverified"');
    expect(html).not.toContain('Operaciones');
    expect(generateMarkdownReport(run())).toContain('| Total | Pasaron | Fallaron | Omitidos | No ejecutados |');
    expect(generateJunitReport(run())).not.toContain('<properties>');
  });
});
