import { statSync } from 'node:fs';
import { join } from 'node:path';

import type { LifecycleState, ServiceTestCaseRecord } from '@qap/shared';

import type { SiguienteAccion } from '../guidance.js';
import { hasBusinessAssertion } from '../handlers/conversational-case-workflow.js';

import type { QapApplicationService } from './application-service.js';

/** What `qap_test` can run today. A case that writes stays where it is, instead of being offered again and again. */
const RUNNABLE = new Set(['navigate', 'waitFor', 'assert', 'screenshot']);
const runnable = (item: ServiceTestCaseRecord): boolean => item.steps.every(step => RUNNABLE.has(String(step.type)));
const approved = (item: ServiceTestCaseRecord): boolean => item.conformity_status === 'approved' && Boolean(item.confirmed_at) && runnable(item);

const approvable = (item: ServiceTestCaseRecord): boolean => item.conformity_status === 'proposed' && item.oracle_status !== 'missing_oracle' &&
  item.risk_decision !== 'pending' && runnable(item) && hasBusinessAssertion(item.steps, item.expectation.expected_outcome);

/** The access a run uses. With several of them the person has to say which one, so none is chosen here. */
export function runProfile(snapshot: ReturnType<QapApplicationService['resumeProject']> | undefined, lifecycle: LifecycleState): string | undefined {
  const accesses = snapshot?.profiles.filter(item => item.env_id === snapshot.environment?.env_id && item.status !== 'revoked') ?? [];
  return lifecycle.session?.auth?.profile ?? (accesses.length === 1 ? accesses[0].label : undefined);
}

/** Names exactly the approved cases of a section and its access. Undefined if there is nothing to run. */
export function runAction(root: string, module: string, cases: readonly ServiceTestCaseRecord[], profile?: string): SiguienteAccion | undefined {
  const batch = cases.filter(item => item.module_key === module && approved(item)).slice(0, 500);
  return batch.length ? { tipo: 'trabajo', tool: 'qap_test', module, descripcion: `Ejecuta los casos aprobados de '${module}'. QAP pide el permiso en el chat.`,
    parametros: { targetPath: root, module, ...(profile ? { profile } : {}), case_ids: batch.map(item => item.case_id) } } : undefined;
}

/**
 * Cases whose rule the person already confirmed go first: they need no new rule to be approved, planned and run.
 * The run names exactly the approved cases, so that it never takes in another one of the same section.
 */
export function readyCaseAction(root: string, cases: readonly ServiceTestCaseRecord[], profile?: string): SiguienteAccion | undefined {
  const next = cases.find(approved) ?? cases.find(approvable);
  if (!next) return undefined;
  const module = next.module_key;
  if (next.conformity_status === 'proposed') {
    const together = cases.filter(item => item.module_key === module && approvable(item)).slice(0, 20);
    return { tipo: 'trabajo', tool: 'qap_plan', module, descripcion: `${together.length > 1 ? `Aprueba juntos los ${together.length} casos` : `Aprueba el caso '${next.title}'`} con su regla ya confirmada. QAP pide el visto bueno en el chat, una sola vez.`,
      parametros: { targetPath: root, module, case_workflow: { action: 'approve_batch', case_ids: together.map(item => item.case_id) } } };
  }
  const batch = cases.filter(item => item.module_key === module && approved(item)).slice(0, 500);
  let planned = 0;
  try { planned = statSync(join(root, '.qa/modules', module, 'tests/plan.json')).mtimeMs; } catch { /* Not planned yet. */ }
  // The file system may keep the time with less detail than the case.
  return batch.every(item => planned + 1000 >= Date.parse(item.confirmed_at ?? ''))
    ? runAction(root, module, cases, profile)
    : { tipo: 'trabajo', tool: 'qap_plan', module, descripcion: `Arma el plan de ejecución de '${module}' con sus casos aprobados.`, parametros: { targetPath: root, module } };
}
