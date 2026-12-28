import { resolve } from 'node:path';

import type { ExecutionResult } from '@qap/shared';
import type { IStorage } from '@qap/engine';
import { FileSystemStorage } from '@qap/knowledge';
import {
  startViewerServer,
  generateHtmlReport,
  generateJsonReport,
  generateMarkdownReport,
  generateJunitReport,
  detectRegressions,
  updateManifestIfCompleted,
} from '@qap/reporter';

import { DataError } from '../errors.js';

export interface ReportOptions {
  serve?: boolean;
  port?: string | number;
  format?: string;
  cwd?: string;
}

/**
 * Compara la ejecución actual contra la última ejecución exitosa registrada
 * en el manifest (S5-005), imprime el resumen en consola, y actualiza el
 * manifest si esta ejecución fue exitosa.
 */
async function printRegressionSummary(storage: IStorage, result: ExecutionResult): Promise<void> {
  const comparison = await detectRegressions(storage, result);

  if (comparison.baselineExecutionId) {
    if (comparison.newFailures.length === 0 && comparison.fixedFailures.length === 0) {
      console.log(
        `Sin cambios respecto a la última ejecución exitosa (${comparison.baselineExecutionId}).`
      );
    } else {
      if (comparison.newFailures.length > 0) {
        const ids = comparison.newFailures.map((c) => c.id).join(', ');
        console.log(
          `⚠ ${comparison.newFailures.length} falla(s) nueva(s) respecto a ${comparison.baselineExecutionId}: ${ids}`
        );
      }
      if (comparison.fixedFailures.length > 0) {
        const ids = comparison.fixedFailures.map((c) => c.id).join(', ');
        console.log(
          `✔ ${comparison.fixedFailures.length} falla(s) corregida(s) respecto a ${comparison.baselineExecutionId}: ${ids}`
        );
      }
    }
  }

  await updateManifestIfCompleted(storage, result);
}

/** Accepts an execution id or a module name; a module resolves to its latest stored execution. */
async function findExecution(storage: FileSystemStorage, target: string): Promise<ExecutionResult | null> {
  const direct = await storage.getExecutionResult(target);
  if (direct) return direct;
  let latest: ExecutionResult | null = null;
  const files = await storage.list('.qa/executions').catch(() => [] as string[]);
  for (const file of files) {
    const match = /^([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.json$/.exec(file);
    if (!match) continue;
    const candidate = await storage.getExecutionResult(match[1]).catch(() => null);
    if (candidate?.execution_id !== match[1] || candidate.module !== target) continue;
    if (!latest || Date.parse(candidate.finished_at) > Date.parse(latest.finished_at)) latest = candidate;
  }
  if (!latest && (await storage.listModules().catch(() => [] as string[])).includes(target)) {
    throw new DataError(`El módulo '${target}' no tiene ejecuciones guardadas. Ejecuta antes: qap run ${target}`);
  }
  return latest;
}

/**
 * Maneja el comando `qap report` y su modalidad interactiva `--serve` (S5-006).
 */
export async function handleReport(moduleArg?: string, options: ReportOptions = {}): Promise<void> {
  const rootDir = options.cwd ? resolve(options.cwd) : process.cwd();

  if (options.serve) {
    const parsedPort = options.port !== undefined ? Number(options.port) : 9280;
    const targetPort = Number.isNaN(parsedPort) ? 9280 : parsedPort;

    const storage = new FileSystemStorage({ rootDir });

    const serverInstance = await startViewerServer({
      storage,
      port: targetPort,
      host: '127.0.0.1',
    });

    // Mantener el proceso vivo hasta recibir señal de interrupción (Ctrl+C)
    await new Promise<void>((resolve) => {
      const shutdown = async (): Promise<void> => {
        console.log('\nDeteniendo servidor QAP Viewer...');
        try {
          await serverInstance.close();
        } catch {
          // Ignorar error al cerrar
        }
        resolve();
      };

      process.once('SIGINT', () => void shutdown());
      process.once('SIGTERM', () => void shutdown());
    });

    return;
  }

  // Generación de reporte HTML autocontenido (S5-003). Es el formato por defecto.
  if (moduleArg && (options.format === undefined || options.format === 'html')) {
    const storage = new FileSystemStorage({ rootDir });
    const result = await findExecution(storage, moduleArg);

    if (!result) {
      // AC-004: Tolerancia a referencias huérfanas (QAP-v2.1-plan L79).
      // La ejecución fue purgada por `qap prune`. En lugar de abortar,
      // se genera un reporte sintético marcado como [execution purged].
      const now = new Date().toISOString();
      const purgedResult: ExecutionResult = {
        _version: '1',
        execution_id: moduleArg,
        module: `[execution purged] ${moduleArg}`,
        env: 'unknown',
        started_at: now,
        finished_at: now,
        result: 'error',
        timed_out: false,
        summary: { total: 0, passed: 0, failed: 0, skipped: 0, not_run: 0 },
        cases: [],
      };
      const purgeHtml = await generateHtmlReport(purgedResult, { storage });
      const purgedOutputPath = `.qa/executions/${moduleArg}.report.html`;
      const purgeComment = `<!-- [execution purged] execution_id: ${moduleArg} -->\n`;
      await storage.write(purgedOutputPath, purgeComment + purgeHtml);
      console.warn(
        `⚠ La ejecución '${moduleArg}' fue purgada. Reporte marcado como [execution purged] en ${purgedOutputPath}`,
      );
      return;
    }

    const html = await generateHtmlReport(result, { storage });
    const outputPath = `.qa/executions/${result.execution_id}.report.html`;
    await storage.write(outputPath, html);
    console.log(`Reporte HTML generado en ${outputPath}`);

    await printRegressionSummary(storage, result);
    return;
  }

  // Generación de reportes alternativos: JSON, Markdown y JUnit XML (S5-004)
  if (moduleArg && (options.format === 'json' || options.format === 'markdown' || options.format === 'junit')) {
    const storage = new FileSystemStorage({ rootDir });
    const result = await findExecution(storage, moduleArg);

    if (!result) {
      // AC-004: Tolerancia a referencias huérfanas para formatos alternativos.
      const now = new Date().toISOString();
      const purgedResult: ExecutionResult = {
        _version: '1',
        execution_id: moduleArg,
        module: `[execution purged] ${moduleArg}`,
        env: 'unknown',
        started_at: now,
        finished_at: now,
        result: 'error',
        timed_out: false,
        summary: { total: 0, passed: 0, failed: 0, skipped: 0, not_run: 0 },
        cases: [],
      };

      const formatConfig: Record<string, { generate: (r: ExecutionResult) => string; ext: string }> = {
        json: { generate: generateJsonReport, ext: 'json' },
        markdown: { generate: generateMarkdownReport, ext: 'md' },
        junit: { generate: generateJunitReport, ext: 'xml' },
      };
      const { generate, ext } = formatConfig[options.format];
      const purgedOutputPath = `.qa/executions/${moduleArg}.report.${ext}`;
      const purgeContent = generate(purgedResult);
      await storage.write(purgedOutputPath, purgeContent);
      console.warn(
        `⚠ La ejecución '${moduleArg}' fue purgada. Reporte marcado como [execution purged] en ${purgedOutputPath}`,
      );
      return;
    }

    const formatConfig: Record<string, { generate: (r: ExecutionResult) => string; ext: string }> = {
      json: { generate: generateJsonReport, ext: 'json' },
      markdown: { generate: generateMarkdownReport, ext: 'md' },
      junit: { generate: generateJunitReport, ext: 'xml' },
    };

    const { generate, ext } = formatConfig[options.format];
    const content = generate(result);
    const outputPath = `.qa/executions/${result.execution_id}.report.${ext}`;
    await storage.write(outputPath, content);
    console.log(`Reporte ${options.format.toUpperCase()} generado en ${outputPath}`);

    await printRegressionSummary(storage, result);
    return;
  }

  if (moduleArg) {
    throw new DataError(`Formato no admitido: '${options.format}'. Usa html, json, markdown o junit.`);
  }
  console.log('Uso: qap report <modulo|ejecucion> [--format html|json|markdown|junit] o qap report --serve [--port <port>]');
}
