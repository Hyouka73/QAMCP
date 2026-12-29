import type { ExecutedCase, ExecutionResult } from '../types/execution-result.type.js';

const ONLY_READS = new Set(['navigate', 'waitFor', 'assert', 'screenshot', 'capture']);

const stoppedInPriorStep = (testCase: Pick<ExecutedCase, 'result' | 'steps'>): boolean =>
  testCase.result === 'not_run' && Boolean(testCase.steps?.at(-1)?.prior_case);

/** Any step that is not a known read may have changed the system, also the one that failed. */
export const mayHaveChangedSomething = (steps: readonly { action: string }[] = []): boolean =>
  steps.some(step => !ONLY_READS.has(step.action));

/** The case stopped while preparing the test and only read: what it checks was never reached and nothing changed. */
export const blockedByPriorStep = (testCase: Pick<ExecutedCase, 'result' | 'steps'>): boolean =>
  stoppedInPriorStep(testCase) && !mayHaveChangedSomething(testCase.steps);

/** It stopped while preparing the test, after steps that may have changed the system. It must not be told as "nothing ran". */
export const stoppedAfterChanges = (testCase: Pick<ExecutedCase, 'result' | 'steps'>): boolean =>
  stoppedInPriorStep(testCase) && mayHaveChangedSomething(testCase.steps);

/** Nothing passed or failed: every case that ran stopped while preparing it. The stored result has no word for this. */
export const onlyBlocked = (result: Pick<ExecutionResult, 'cases' | 'summary'>): boolean =>
  result.summary.passed === 0 && result.summary.failed === 0 && result.cases.some(blockedByPriorStep) && !result.cases.some(stoppedAfterChanges);
