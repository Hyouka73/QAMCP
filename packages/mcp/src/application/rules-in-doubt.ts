import { FIGURE_IN_DOUBT, RULE_IN_DOUBT, TEXT_TOO_LONG } from '@qap/playwright-runner';
import type { ExecutionResult } from '@qap/shared';

const NO_VERDICT: readonly unknown[] = [RULE_IN_DOUBT, FIGURE_IN_DOUBT, TEXT_TOO_LONG];

/** Cases that only pass with the comparison they were approved with, or whose figure is next to something that may change it. Nobody but the person can say what the rule is. */
export function rulesInDoubt(cases: ExecutionResult['cases'], module: string): Record<string, unknown> {
  const inDoubt = cases.filter(item => NO_VERDICT.includes(item.not_run_reason));
  return inDoubt.length === 0 ? {} : {
    reglas_por_confirmar: inDoubt.map(item => ({ case_id: item.id, titulo: item.title, motivo: item.not_run_reason })),
    siguiente_accion: { tipo: 'decision', tool: 'qap_plan', module,
      descripcion: 'Estos casos no tienen veredicto, por el motivo que lleva cada uno. No los cuentes como aprobados ni como fallos del sistema. ' +
        'Pregunta a la persona qué debe leerse en esa pantalla, con el texto completo o en un elemento más preciso, y regístralo con case_workflow decide_oracles. No lo respondas tú. Después aprueba el caso y repítelo.' },
  };
}
