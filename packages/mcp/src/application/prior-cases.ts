import { isDeepStrictEqual } from 'node:util';

import { mayHaveChangedSomething, type ServiceTestCaseRecord, type TCCase } from '@qap/shared';

/**
 * A case that starts where another one ends. The steps of the earlier case are already approved and saved, so a new
 * conversation can walk them again without exploring. They prepare the test: they are not what it checks.
 */
type Step = Record<string, unknown>;

const APPROVED = new Set(['approved', 'pass', 'fail', 'not_run', 'technical_error', 'human_accepted']);
const MAX_STEPS = 100;
const isReusable = (item: ServiceTestCaseRecord): boolean => Boolean(item.confirmed_at) && APPROVED.has(item.conformity_status) && item.steps.length > 0;

/**
 * What the earlier case checked still has to be true, exactly as it was approved: otherwise the test would start from another
 * place. It is saved as a wait that carries the check, so nothing that looks for the checks of this case counts it.
 */
function asPreparation(step: Step, source: string): Step[] {
  const prior_case = typeof step.prior_case === 'string' ? step.prior_case : source;
  if (step.type === 'screenshot') return [];
  if (step.type !== 'assert') return [{ ...step, prior_case }];
  return [{ ...step, type: 'waitFor', assertion_type: step.assertion_type ?? 'visible', prior_case }];
}

function unmarked(step: unknown): unknown {
  if (!step || typeof step !== 'object' || !('prior_case' in step)) return step;
  return Object.fromEntries(Object.entries(step).filter(([key]) => key !== 'prior_case'));
}

/** The steps that may change the system, each with the page where it is taken. */
function changes(steps: readonly Step[]): Array<{ page: unknown; step: unknown }> {
  let page: unknown;
  return steps.flatMap(step => {
    if (step.type === 'navigate') page = step.url;
    return mayHaveChangedSomething([{ action: String(step.type) }]) ? [{ page, step: unmarked(step) }] : [];
  });
}

export function withPriorCases(command: Record<string, unknown>, cases: readonly ServiceTestCaseRecord[]) {
  if (!Array.isArray(command.proposals)) return { command };
  const blocked = (code: string, message: string) => ({ status: 'blocked' as const, code, message, casos_para_apoyarse: reusableCases(cases) });
  const proposals: unknown[] = [];
  for (const item of command.proposals as Array<Step | null>) {
    if (!item || typeof item !== 'object') { proposals.push(item); continue; }
    if (item.casos_previos === undefined) { proposals.push(Array.isArray(item.steps) ? { ...item, steps: (item.steps as unknown[]).map(unmarked) } : item); continue; }
    const { casos_previos: ids, ...proposal } = item;
    if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) return blocked('invalid_previous_cases', 'casos_previos es una lista de ids de casos aprobados.');
    const own = Array.isArray(proposal.steps) ? proposal.steps as Step[] : [];
    if (!own.length) return blocked('own_steps_required', 'El caso necesita sus propios pasos, además de los previos.');
    const steps: Step[] = [];
    for (const id of ids) {
      const earlier = cases.find(item => item.case_id === id);
      if (!earlier || !isReusable(earlier) || id === proposal.case_id) return blocked('previous_case_not_available', 'Uno de los casos previos no existe o no está aprobado en este proyecto.');
      const source = `${earlier.case_id}@${earlier.version}`;
      const added = earlier.steps.flatMap(step => asPreparation(step, source));
      // Only when everything walked so far is how this case begins. With anything in between, the screen is another one.
      const walked = steps.length <= added.length && steps.every((step, index) => isDeepStrictEqual(step, added[index]));
      // Walking a shared step again is harmless only when it reads: one that creates or sends would do it twice.
      if (!walked && changes(added).some(change => changes(steps).some(done => isDeepStrictEqual(done, change)))) {
        return blocked('previous_case_repeats_change', `El caso previo '${earlier.title}' repetiría un paso que puede enviar o cambiar datos y que otro caso previo ya dio. QAP no lo repite. Deja en casos_previos solo el caso que ya incluye ese paso, o propón un caso que recorra el flujo completo una sola vez.`);
      }
      steps.push(...walked ? added.slice(steps.length) : added);
    }
    // Only QAP says which steps are preparation. Otherwise a failure could be passed off as a block.
    steps.push(...own.map(step => unmarked(step) as Step));
    if (steps.length > MAX_STEPS) return blocked('too_many_steps', `Con los pasos previos, el caso pasa de ${MAX_STEPS} pasos.`);
    proposals.push({ ...proposal, steps });
  }
  return { command: { ...command, proposals } };
}

/** The saved steps came from a version that is no longer the approved one. */
export function priorCaseChanged(testCase: TCCase, cases: readonly ServiceTestCaseRecord[]): boolean {
  return [...new Set(testCase.steps.flatMap(step => step.prior_case ?? []))].some(source =>
    !cases.some(item => isReusable(item) && `${item.case_id}@${item.version}` === source));
}

/** What a new conversation needs to know before exploring or proposing: these flows are already saved. */
export function knownFlows(cases: readonly ServiceTestCaseRecord[]) {
  const known = reusableCases(cases);
  return known.length ? { casos_para_apoyarse: known,
    aviso_casos_previos: 'QAP ya sabe recorrer estos casos. Si lo pedido empieza donde uno termina, ponlo en casos_previos al proponer el caso: no lo explores ni lo pruebes otra vez.' } : {};
}

export const reusableCases = (cases: readonly ServiceTestCaseRecord[]) => cases.filter(isReusable).slice(-40)
  .map(item => ({ case_id: item.case_id, titulo: item.title, modulo: item.module_key }));
