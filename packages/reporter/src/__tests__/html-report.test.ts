import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import type { IStorage } from '@qap/engine';
import type { ExecutionResult } from '@qap/shared';

import { generateHtmlReport } from '../generators/html-report.js';
import { generateMarkdownReport } from '../generators/markdown-report.js';

const storage = {} as IStorage;

function buildResult(overrides: Partial<ExecutionResult> = {}): ExecutionResult {
  return {
    _version: '1',
    execution_id: 'test-exec',
    module: 'checkout',
    env: 'staging',
    started_at: '2026-09-19T19:10:00Z',
    finished_at: '2026-09-19T19:10:18Z',
    result: 'passed',
    timed_out: false,
    summary: { total: 1, passed: 1, failed: 0, skipped: 0, not_run: 0 },
    cases: [
      {
        id: 'TC-001',
        title: 'Debe completar el checkout',
        result: 'passed',
        duration_ms: 500,
        steps: [
          { action: 'click', selector: '#pay', status: 'passed', duration_ms: 100 },
        ],
      },
    ],
    ...overrides,
  };
}

describe('generateHtmlReport (S5-003)', () => {
  it('separa los pasos previos y no llama fallida a una prueba bloqueada', async () => {
    const result = buildResult({ result: 'failed', summary: { total: 1, passed: 0, failed: 0, skipped: 0, not_run: 1 },
      cases: [{ id: 'TC-B', title: 'Ver el saldo', result: 'not_run', not_run_reason: 'Bloqueada: no se completó el paso previo 1.',
        steps: [{ action: 'navigate', status: 'failed', prior_case: 'TC-A@1' }] }] });
    const html = await generateHtmlReport(result, { storage });
    expect(html).toContain('[paso previo]');
    expect(html).toMatch(/Resultado global: <span[^>]*>Bloqueado</);
    const markdown = generateMarkdownReport(result);
    expect(markdown).toContain('Resultado global: **Bloqueado**');
    expect(markdown).toContain('Paso previo: **navigate**');
    const plain = await generateHtmlReport(buildResult(), { storage });
    expect(plain).not.toContain('[paso previo]');
    expect(plain).not.toContain('Bloqueado');
  });

  it('no presenta como bloqueada una prueba que se detuvo después de cambiar algo', async () => {
    const result = buildResult({ result: 'failed', summary: { total: 1, passed: 0, failed: 0, skipped: 0, not_run: 1 },
      cases: [{ id: 'TC-B', title: 'Ver el recibo', result: 'not_run',
        steps: [{ action: 'click', status: 'passed', prior_case: 'TC-A@1' }, { action: 'waitFor', status: 'failed', prior_case: 'TC-A@1' }] }] });
    const texts = [await generateHtmlReport(result, { storage }), generateMarkdownReport(result)];
    for (const text of texts) {
      expect(text).toContain('Se detuvo después de pasos que pueden cambiar datos');
      expect(text).not.toContain('Bloqueado');
    }
  });

  it('debe generar un HTML autocontenido con CSS y JS embebidos', async () => {
    const html = await generateHtmlReport(buildResult(), { storage });

    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('<style>');
    expect(html).toContain('<script>');
    expect(html).not.toContain('<link rel="stylesheet"');
  });

  it('debe embeber una screenshot como data URI base64', async () => {
    const root = mkdtempSync(join(tmpdir(), 'qap-op01-report-'));
    const storage = { getProjectRoot: () => root };
    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
    const screenshot = '.qa/reports/screenshots/shot.png';
    mkdirSync(join(root, '.qa/reports/screenshots'), { recursive: true });
    writeFileSync(join(root, screenshot), pngBytes);
    writeFileSync(join(root, 'private.png'), pngBytes);

    const result = buildResult({
      cases: [
        {
          id: 'TC-001',
          title: 'Con screenshot',
          result: 'passed',
          steps: [{ action: 'click', status: 'passed', screenshot }],
        },
      ],
    });

    try {
      const options = { storage: storage as IStorage };
      const html = await generateHtmlReport(result, options);
      expect(html).toContain('data:image/png;base64,' + pngBytes.toString('base64'));
      result.cases[0].steps![0].screenshot = join(root, 'private.png');
      expect(await generateHtmlReport(result, options)).not.toContain('data:image/png;base64,');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('no debe romper el reporte si una screenshot referenciada no existe', async () => {
    const result = buildResult({
      cases: [
        {
          id: 'TC-001',
          title: 'Sin screenshot real',
          result: 'passed',
          steps: [{ action: 'click', status: 'passed', screenshot: 'no-existe.png' }],
        },
      ],
    });

    const html = await generateHtmlReport(result, { storage });
    expect(html).toContain('Sin screenshot real');
    expect(html).not.toContain('data:image/png;base64,undefined');
  });

  it('debe incluir botones de filtro por estado', async () => {
    const html = await generateHtmlReport(buildResult(), { storage });

    expect(html).toContain('data-filter="all"');
    expect(html).toContain('data-filter="passed"');
    expect(html).toContain('data-filter="failed"');
  });

  it('debe mostrar el resumen de totales', async () => {
    const html = await generateHtmlReport(buildResult(), { storage });

    expect(html).toContain('Total: <strong>1</strong>');
    expect(html).toContain('Pasaron: <strong>1</strong>');
  });

  it('debe renderizar el desglose explícito paso a paso', async () => {
    const result = buildResult({
      cases: [
        {
          id: 'TC-STEP-TEST',
          title: 'Caso con múltiples pasos',
          result: 'passed',
          steps: [
            { action: 'navigate', selector: 'https://app.com/login', status: 'passed', duration_ms: 200 },
            { action: 'fill_input', selector: '#username', status: 'passed', duration_ms: 50, message: 'Usuario ingresado' },
          ],
        },
      ],
    });

    const html = await generateHtmlReport(result, { storage });

    expect(html).toContain('navigate');
    expect(html).toContain('https://app.com/login');
    expect(html).toContain('fill_input');
    expect(html).toContain('#username');
    expect(html).toContain('Usuario ingresado');
  });

  it('debe sanitizar correctamente las cadenas para evitar vulnerabilidades XSS', async () => {
    const result = buildResult({
      module: '<script>alert("xss-module")</script>',
      cases: [
        {
          id: 'TC-XSS',
          title: '<img src=x onerror=alert(1)>',
          result: 'failed',
          steps: [
            {
              action: 'click',
              selector: '<button id="xss">Click</button>',
              status: 'failed',
              message: 'Fallo con <script>bad()</script>',
            },
          ],
        },
      ],
    });

    const html = await generateHtmlReport(result, { storage });

    // Confirmamos que el HTML escapa las etiquetas peligrosas
    expect(html).not.toContain('<script>alert("xss-module")</script>');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss-module&quot;)&lt;/script&gt;');

    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');

    expect(html).not.toContain('<button id="xss">Click</button>');
    expect(html).toContain('&lt;button id=&quot;xss&quot;&gt;Click&lt;/button&gt;');

    expect(html).not.toContain('<script>bad()</script>');
    expect(html).toContain('&lt;script&gt;bad()&lt;/script&gt;');
  });
});