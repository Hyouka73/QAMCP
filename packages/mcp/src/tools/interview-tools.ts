import { ProcessingLimitError, computeCoverage, generateNextInterviewBatch } from '@qap/engine';

import { processingLimitFailure } from '../processing-limits.js';

export interface ToolTextResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

/** Exceeding the processing limits is an answer of the tool, with its code; any other error is thrown. */
export function answerLimits(run: () => ToolTextResult): ToolTextResult {
  try { return run(); } catch (error) {
    if (!(error instanceof ProcessingLimitError)) throw error;
    return { isError: true, content: [{ type: 'text', text: JSON.stringify(processingLimitFailure(error)) }] };
  }
}

type InterviewBatchParams = Parameters<typeof generateNextInterviewBatch>;
type CoverageParams = Parameters<typeof computeCoverage>;

interface InterviewBatchToolArgs {
  context: InterviewBatchParams[0];
  hypotheses?: InterviewBatchParams[1];
  applicableCategories?: InterviewBatchParams[2];
  waivers?: InterviewBatchParams[3];
}

interface CoverageToolArgs {
  applicableCategories?: CoverageParams[0];
  rules?: CoverageParams[1];
  waivers?: CoverageParams[2];
  view?: CoverageParams[3];
}

function asJsonResult(value: unknown): ToolTextResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

export function handleInterviewTools(name: string, args: Record<string, unknown>): ToolTextResult {
  return answerLimits(() => runInterviewTool(name, args));
}

function runInterviewTool(name: string, args: Record<string, unknown>): ToolTextResult {
  if (name === 'generate_next_interview_batch') {
    const a = args as unknown as InterviewBatchToolArgs;
    return asJsonResult(
      generateNextInterviewBatch(
        a.context,
        a.hypotheses ?? [],
        a.applicableCategories ?? [],
        a.waivers ?? []
      )
    );
  }

  if (name === 'compute_coverage') {
    const a = args as unknown as CoverageToolArgs;
    return asJsonResult(
      computeCoverage(
        a.applicableCategories ?? [],
        a.rules ?? [],
        a.waivers ?? [],
        a.view ?? 'default'
      )
    );
  }

  throw new Error(`Herramienta de entrevista desconocida: ${name}`);
}