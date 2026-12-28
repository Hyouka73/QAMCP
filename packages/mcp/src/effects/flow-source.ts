import type { StorageState } from '@qap/auth';
import { FileSystemStorage } from '@qap/knowledge';
import { persistRuntimeEvidenceBundle } from '@qap/playwright-runner';
import { SchemaValidator } from '@qap/shared';

import type { QapApplicationService } from '../application/application-service.js';
import { hasPhysicalVerdictEvidence, isInternallyConsistentExecution } from '../handlers/execution-evidence.js';

import { executionOf, type RecordedCase } from './flow-record.js';
import type { FlowSource } from './flow-tool.js';
import type { Operation } from './operation-log.js';

/** Guarda la ejecución por el mismo camino que `qap_test`, para que `qap_report` la enseñe igual. Una por módulo. */
async function record(service: QapApplicationService, projectId: string, folder: string, cases: readonly RecordedCase[], operations: readonly Operation[]): Promise<string[]> {
  const known = new Map(cases.map(({ report }) => [report.caso, service.block3.getCase(projectId, report.caso)]));
  const modules = new Set([...known.values()].flatMap(item => item ? [item.module_key] : []));
  const environment = service.resumeProject(projectId, { readOnly: true }).environment;
  const titles = new Map([...known].map(([id, item]) => [id, item?.title ?? id]));
  const storage = new FileSystemStorage({ rootDir: folder });
  const saved: string[] = [];
  for (const module of modules) {
    const result = executionOf(module, environment?.name ?? 'local', cases.filter(({ report }) => known.get(report.caso)?.module_key === module), operations, titles);
    const { attempt_id: attemptId, execution_id: executionId, summary } = result;
    if (!attemptId || !new SchemaValidator().validateExecutionResult(result).valid || !isInternallyConsistentExecution(result)) throw new Error('invalid_execution_result');
    await service.withProjectOperation(async () => {
      service.createExecutionAttempt({ projectId, moduleKey: module, ...(environment ? { envId: environment.env_id } : {}), attemptId, executionId, cases: result.cases.map(item => {
        const source = known.get(item.id)!;
        return { case_id: item.id, version: source.version, requirement_id: source.requirement_id, requirement_revision: source.requirement_revision, title: source.title };
      }) });
      service.markAttemptRunning(attemptId);
      try {
        const bundle = persistRuntimeEvidenceBundle({
          projectRoot: folder, runId: attemptId, moduleKey: module, status: result.result, timestamp: result.started_at,
          durationMs: Math.max(0, Date.parse(result.finished_at) - Date.parse(result.started_at)), totalCases: summary.total, passed: summary.passed, failed: summary.failed,
          skipped: summary.skipped, videoRelativePath: null, traceRelativePath: null, timelineRelativePath: result.artifacts?.timeline_path ?? null,
          timeline: result.timeline ?? [], artifactErrors: [], insertOnly: true,
        });
        if (bundle.error || !hasPhysicalVerdictEvidence(folder, attemptId, result)) throw new Error('execution_evidence_missing');
        await storage.saveExecutionResult(executionId, result);
      } catch (error) {
        service.finalizeExecutionAttempt({ attemptId, technicalError: { code: 'execution_not_persisted', message: 'No se pudo guardar el resultado del flujo.' } });
        throw error;
      }
      service.finalizeExecutionAttempt({ attemptId, executionResult: result, rawExecutionPath: `.qa/executions/${executionId}.json` });
      await storage.appendHistory(module, { execution_id: executionId, timestamp: result.finished_at, result: result.result, summary, operations: result.operations }).catch(() => undefined);
    });
    saved.push(executionId);
  }
  return saved;
}

export function flowSource(service: QapApplicationService): FlowSource {
  return {
    caseById: (projectId, caseId) => service.block3.getCase(projectId, caseId),
    session(projectId, account) {
      const data = service.readProfileSession<StorageState>(projectId, account);
      return data?.profile.status === 'verified' && !data.revoked && !data.expired ? data.session ?? undefined : undefined;
    },
    record: (projectId, folder, cases, operations) => record(service, projectId, folder, cases, operations),
  };
}
