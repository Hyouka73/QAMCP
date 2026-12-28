import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Command } from 'commander';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as reporterModule from '@qap/reporter';
import { FileSystemStorage } from '@qap/knowledge';

import { registerCommands } from '../commands.js';
import { handleReport } from '../commands/report.js';

describe('CLI report & serve commands (S5-006)', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it('debe registrar el comando report con las opciones --serve, --port y --format', () => {
    const program = new Command();
    registerCommands(program);

    const reportCmd = program.commands.find((c) => c.name() === 'report');
    expect(reportCmd).toBeDefined();

    const options = reportCmd?.options.map((o) => o.long);
    expect(options).toContain('--serve');
    expect(options).toContain('--port');
    expect(options).toContain('--format');
  });

  it('debe registrar el comando serve como alias directo', () => {
    const program = new Command();
    registerCommands(program);

    const serveCmd = program.commands.find((c) => c.name() === 'serve');
    expect(serveCmd).toBeDefined();

    const options = serveCmd?.options.map((o) => o.long);
    expect(options).toContain('--port');
  });

  it('debe iniciar el servidor interactivo cuando se llama con serve: true', async () => {
    const mockClose = vi.fn().mockResolvedValue(undefined);
    const mockStartServer = vi.spyOn(reporterModule, 'startViewerServer').mockResolvedValue({
      server: {} as never,
      port: 9280,
      host: '127.0.0.1',
      url: 'http://127.0.0.1:9280',
      close: mockClose,
    });

    const reportPromise = handleReport(undefined, { serve: true, port: '9280' });

    // Esperar un tick para que se invoque startViewerServer
    await new Promise((r) => setTimeout(r, 10));

    expect(mockStartServer).toHaveBeenCalledWith(
      expect.objectContaining({
        port: 9280,
        host: '127.0.0.1',
      })
    );

    // Simular evento SIGINT para finalizar el servidor
    process.emit('SIGINT');

    await reportPromise;
    expect(mockClose).toHaveBeenCalled();
  });

  describe('con el nombre de un módulo', () => {
    let root: string;
    const execution = (id: string, finished: string, result: 'passed' | 'failed') => ({
      _version: '1', execution_id: id, module: 'pedidos', env: 'local', started_at: finished, finished_at: finished,
      result, timed_out: false, scope: 'structural',
      summary: { total: 1, passed: result === 'passed' ? 1 : 0, failed: result === 'failed' ? 1 : 0, skipped: 0, not_run: 0 },
      cases: [{ id: 'TC-001', title: 'Ver el botón', result }],
    });

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'qap-report-'));
      mkdirSync(join(root, '.qa', 'executions'), { recursive: true });
      mkdirSync(join(root, '.qa', 'modules', 'pedidos'), { recursive: true });
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it('genera el reporte de su última ejecución, con el alcance a la vista', async () => {
      for (const item of [execution('run-2', '2026-12-28T10:00:00.000Z', 'failed'), execution('run-1', '2026-12-28T09:00:00.000Z', 'passed')])
        writeFileSync(join(root, '.qa', 'executions', `${item.execution_id}.json`), JSON.stringify(item));
      await handleReport('pedidos', { cwd: root });
      const html = readFileSync(join(root, '.qa', 'executions', 'run-2.report.html'), 'utf8');
      expect(html).toContain('no es un veredicto funcional');
      expect(html).toContain('data-case-status="failed"');
      expect(existsSync(join(root, '.qa', 'executions', 'pedidos.report.html'))).toBe(false);
    });

    it('sin ejecuciones lo dice y no afirma que generó un reporte', async () => {
      await expect(handleReport('pedidos', { cwd: root })).rejects.toThrow('no tiene ejecuciones guardadas');
      await expect(handleReport('pedidos', { cwd: root, format: 'pdf' })).rejects.toThrow('Formato no admitido');
      expect(logSpy).not.toHaveBeenCalled();
    });
  });

  it('debe generar un reporte sintético [execution purged] cuando la ejecución no existe (AC-004)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(FileSystemStorage.prototype, 'getExecutionResult').mockResolvedValue(null);
    const writeSpy = vi.spyOn(FileSystemStorage.prototype, 'write').mockResolvedValue(undefined);
    vi.spyOn(reporterModule, 'generateHtmlReport').mockResolvedValue('<!DOCTYPE html><html></html>');

    await handleReport('inexistente', { format: 'html' });

    // Debe emitir warn (no error) con el marcador canónico
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[execution purged]'),
    );
    // Debe escribir el reporte con el comentario de purge
    expect(writeSpy).toHaveBeenCalledWith(
      '.qa/executions/inexistente.report.html',
      expect.stringContaining('<!-- [execution purged] execution_id: inexistente -->'),
    );
    warnSpy.mockRestore();
    writeSpy.mockRestore();
  });

  it('debe generar y persistir el reporte HTML si la ejecución existe', async () => {
    const mockExecutionResult = {
      _version: '1' as const,
      execution_id: 'exec-123',
      module: 'checkout',
      env: 'staging',
      started_at: '2026-09-19T19:10:00Z',
      finished_at: '2026-09-19T19:10:18Z',
      result: 'passed' as const,
      timed_out: false,
      summary: { total: 1, passed: 1, failed: 0, skipped: 0, not_run: 0 },
      cases: [],
    };

    vi.spyOn(FileSystemStorage.prototype, 'getExecutionResult').mockResolvedValue(mockExecutionResult);
    const writeSpy = vi.spyOn(FileSystemStorage.prototype, 'write').mockResolvedValue(undefined);
    const generateSpy = vi.spyOn(reporterModule, 'generateHtmlReport').mockResolvedValue('<!DOCTYPE html><html></html>');
    // Aislar el detector de regresión: manifest vacío → no hay baseline → sin errores de I/O
    vi.spyOn(FileSystemStorage.prototype, 'exists').mockResolvedValue(false);
    vi.spyOn(FileSystemStorage.prototype, 'writeJson').mockResolvedValue(undefined);

    await handleReport('exec-123', { format: 'html' });

    expect(generateSpy).toHaveBeenCalledWith(mockExecutionResult, expect.any(Object));
    expect(writeSpy).toHaveBeenCalledWith(
      '.qa/executions/exec-123.report.html',
      '<!DOCTYPE html><html></html>'
    );
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('Reporte HTML generado en .qa/executions/exec-123.report.html')
    );
  });
});
