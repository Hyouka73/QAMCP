import { RULE_IN_DOUBT } from '@qap/playwright-runner';
import type { ExecutionResult } from '@qap/shared';

/** Cases that only pass with the comparison they were approved with. Nobody but the person can say whether that was the rule. */
export function rulesInDoubt(cases: ExecutionResult['cases'], module: string): Record<string, unknown> {
  const inDoubt = cases.filter(item => item.not_run_reason === RULE_IN_DOUBT);
  return inDoubt.length === 0 ? {} : {
    reglas_por_confirmar: inDoubt.map(item => ({ case_id: item.id, titulo: item.title })),
    siguiente_accion: { tipo: 'decision', tool: 'qap_plan', module,
      descripcion: 'Estos casos no tienen veredicto: lo esperado solo aparece como parte de otro texto, o no está a la vista. No los cuentes como aprobados ni como fallos del sistema. ' +
        'Pregunta a la persona qué debe leerse en esa pantalla y regístralo con case_workflow decide_oracles. No lo respondas tú. Después aprueba el caso y repítelo.' },
  };
}
