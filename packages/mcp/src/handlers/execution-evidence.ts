import { lstatSync, readFileSync } from 'node:fs';

import { resolveContainedPath } from '../application/safe-storage.js';

import type { ExecutionResult } from '@qap/shared';

/**
 * Pure semantic checks beyond the JSON schema.
 * This does not attest that a browser ran: it only establishes the internal
 * consistency of an ExecutionResult that must already pass schema validation.
 */
export function isInternallyConsistentExecution(
  evidence: ExecutionResult,
  expected?: { module?: string; environment?: string }
): boolean {
  if (expected?.module !== undefined && evidence.module !== expected.module) return false;
  if (expected?.environment !== undefined && evidence.env !== expected.environment) return false;

  const counts = { passed: 0, failed: 0, skipped: 0, not_run: 0 };
  const identifiers = new Set<string>();
  for (const testCase of evidence.cases) {
    if (!testCase.id || identifiers.has(testCase.id)) return false;
    identifiers.add(testCase.id);
    counts[testCase.result]++;
  }
  const s = evidence.summary;
  if (
    s.total !== evidence.cases.length ||
    s.passed !== counts.passed ||
    s.failed !== counts.failed ||
    s.skipped !== counts.skipped ||
    s.not_run !== counts.not_run
  ) return false;

  if (evidence.operations && (evidence.operations.reversed > evidence.operations.done ||
    evidence.operations.unverified_cases.some(id => evidence.cases.find(item => item.id === id)?.result !== 'not_run'))) return false;

  switch (evidence.result) {
    case 'passed':
      return s.total > 0 && s.passed === s.total;
    case 'failed':
      return s.passed === 0;
    case 'partial':
      return s.passed > 0 && s.passed < s.total;
    case 'error':
      // Infrastructure errors may have recorded some cases before aborting.
      return true;
    default:
      return false;
  }
}

// Adapted from 41f6f43d effect-evaluator C06/C07/C04/C03. N1 covers only
// the approved text on a fresh GET, never persistence or a write.
export function evaluateFixtureEffect(
  fixture: { caseId: string; selector: string; expected: string; url: string },
  attemptId: string, evidence: ExecutionResult,
) {
  if (evidence.result === 'error' || evidence.timed_out) return 'error';
  const [test] = evidence.cases;
  const [nav, assertion] = evidence.timeline ?? [];
  if (evidence.attempt_id !== attemptId || evidence.cases.length !== 1 ||
      test?.id !== fixture.caseId || test.attempt_id !== attemptId || !fixture.expected.trim() ||
      evidence.artifacts?.timeline_path !== `.qa/runtime/runs/${attemptId}/artifacts/timeline.json` ||
      nav?.case_id !== test.id || nav.action !== 'navigate') return 'indeterminate';
  if (nav.status !== 'passed') return 'error';
  if (nav.observed !== fixture.url) return 'indeterminate';
  if (evidence.timeline?.length !== 2 || assertion?.case_id !== test.id || assertion.action !== 'assert' ||
      assertion.selector !== fixture.selector || assertion.expected !== fixture.expected ||
      assertion.observed == null || !['passed', 'failed'].includes(assertion.status) ||
      assertion.status !== test.result || evidence.result !== test.result) return 'indeterminate';
  const matches = assertion.observed.includes(fixture.expected);
  if (matches !== (assertion.status === 'passed')) return 'indeterminate';
  return assertion.status === 'passed' ? 'passed' : 'failed';
}

/** Reports can also verify an attempt-scoped timeline against the canonical result digest. */
export function hasPhysicalVerdictEvidence(root: string, attemptId: string, evidence: ExecutionResult): boolean {
  const executed = evidence.cases.filter(testCase => testCase.result === 'passed' || testCase.result === 'failed');
  if (!executed.length) return true;
  const trace = `.qa/runtime/runs/${attemptId}/artifacts/trace.zip`;
  if (evidence.attempt_id !== attemptId) return false;
  if (!evidence.artifacts?.trace_zip_path) {
    const path = `.qa/runtime/runs/${attemptId}/artifacts/timeline.json`;
    if (evidence.artifacts?.timeline_path !== path) return false;
    try {
      const file = resolveContainedPath(root, path);
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1) return false;
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      return saved.run_id === attemptId && saved.module === evidence.module &&
        JSON.stringify(saved.steps) === JSON.stringify(evidence.timeline) &&
        executed.every(tc => saved.steps.some((step: NonNullable<ExecutionResult['timeline']>[number]) =>
          step.case_id === tc.id && step.action === 'assert' && step.status === tc.result &&
          step.expected != null && step.observed != null));
    } catch { return false; }
  }
  if (evidence.artifacts.trace_zip_path !== trace) return false;
  try {
    const file = lstatSync(resolveContainedPath(root, trace));
    if (!file.isFile() || file.size === 0) return false;
  } catch {
    return false;
  }
  return executed.every(testCase => evidence.timeline?.some(step =>
    step.case_id === testCase.id &&
    (testCase.result === 'passed'
      ? step.action === 'assert' && step.status === 'passed' && step.expected != null && step.observed != null
      : step.status === 'failed')));
}
