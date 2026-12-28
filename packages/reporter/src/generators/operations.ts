import type { ExecutedCase, ExecutionResult } from '@qap/shared';

/** Un caso que cambió datos y se quedó sin veredicto no es un caso «no ejecutado». */
export const UNVERIFIED_LABEL = 'Ejecutado sin comprobar';

export function isUnverified(result: ExecutionResult, item: ExecutedCase): boolean {
  return item.result === 'not_run' && (result.operations?.unverified_cases.includes(item.id) ?? false);
}

/** Lo que va arriba en cualquier informe de una prueba que cambia datos. Vacío en las demás. */
export function operationsSummary(result: ExecutionResult): { readonly unverified: number; readonly counts: ReadonlyArray<readonly [string, number]>; readonly warning: string | null } {
  const operations = result.operations;
  if (!operations) return { unverified: 0, counts: [], warning: null };
  const unverified = result.cases.filter(item => isUnverified(result, item)).length;
  const warnings = [
    ...(unverified ? [`${unverified === 1 ? 'Un caso cambió o pudo cambiar datos y quedó' : `${unverified} casos cambiaron o pudieron cambiar datos y quedaron`} sin comprobar.`] : []),
    ...(operations.doubtful ? [`No se sabe si ${operations.doubtful === 1 ? 'una operación se hizo' : `${operations.doubtful} operaciones se hicieron`} del todo: revísalo antes de repetir nada.`] : []),
  ];
  return {
    unverified, warning: warnings.length ? warnings.join(' ') : null,
    counts: [['Hechas', operations.done], ['De ellas, revertidas después', operations.reversed], ['Dudosas', operations.doubtful], ['No hechas', operations.not_done]],
  };
}
