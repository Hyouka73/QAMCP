import { randomUUID } from 'node:crypto';

import type { ExecutedCase, ExecutedStep, ExecutionResult, ExecutionTimelineStep } from '@qap/shared';

import type { CaseReport, StepTrace } from './flow-runner.js';
import { clarified, mayHaveHappened, type Operation } from './operation-log.js';

/** Un caso tal como se cuenta en el informe. */
export interface RecordedCase { readonly report: CaseReport; readonly steps: readonly StepTrace[] }

const MOTIVES: Readonly<Record<string, string>> = {
  action_already_used: 'La acción ya se había usado: no se repite.',
  aclarada_por_la_persona: 'La persona miró el sistema y dijo qué pasó. QAP no lo comprobó.',
  amount_changed: 'El importe de la pantalla no era el autorizado.',
  answer_unclear: 'El sistema contestó, pero no dejó claro si la hizo.',
  browser_not_available: 'Falta el navegador reducido de Playwright.',
  browser_not_started: 'El navegador reducido no arrancó a tiempo.',
  button_disabled: 'El botón estaba desactivado.',
  cancelled: 'La prueba se canceló.',
  created_already_used: 'Con lo creado en esta prueba ya se hizo esta acción: no se repite.',
  created_has_payments: 'La ficha de lo creado no dice que esté sin pagos: no se le pagó.',
  created_id_invalid: 'Se creó, pero la respuesta del sistema no trae un identificador claro con la forma acordada: no se puede seguir con ello.',
  created_id_known: 'El sistema devolvió un identificador que ya constaba de antes: no se sigue con ello.',
  created_record_mismatch: 'La ficha de lo creado no se pudo abrir o no coincide: no se siguió.',
  created_reference_mismatch: 'Se creó, pero el sistema no devolvió la referencia de QAP: no se sabe si es lo mismo y no se sigue.',
  currency_unknown: 'La pantalla no dice qué moneda es, y la petición tampoco.',
  destination_changed: 'El destino de la pantalla no era el autorizado.',
  effect_kind_mismatch: 'El botón no hace la clase de acción autorizada.',
  element_not_found: 'No apareció un elemento de la pantalla.',
  expected_not_met: 'La pantalla no mostró lo esperado.',
  figure_in_doubt: 'La cifra aparece junto a algo que puede cambiarla. Escribe el texto completo o elige un elemento más preciso.',
  rule_in_doubt: 'Lo esperado no está a la vista como texto completo, pero la comparación con la que se aprobó este caso lo daba por bueno. Confirma la regla de este caso.',
  text_too_long: 'El elemento tiene demasiado texto para compararlo. Elige un elemento más preciso.',
  flow_not_authorized: 'El permiso se retiró o caducó antes de pulsar.',
  found_by_reference: 'Se encontró después en el sistema por su referencia.',
  found_different: 'Está en el sistema con su referencia, pero el importe o el destino de su fila no son los autorizados.',
  found_not_done: 'Está en el sistema con su referencia, pero su fila no dice con claridad que se hiciera.',
  interrumpida: 'La ejecución se cortó antes de saber si se hizo.',
  label_changed: 'El botón no decía lo autorizado.',
  no_answer: 'El sistema no contestó.',
  no_assertion: 'El caso no comprueba ningún resultado.',
  nothing_sent: 'Al pulsar no salió ninguna petición.',
  object_changed: 'El registro de la pantalla no era el autorizado.',
  only_reads_sent: 'No salió la petición esperada, pero sí otras, y alguna pudo hacerla.',
  operation_incierta: 'No se sabe si una operación se hizo.',
  operation_parcial: 'Una operación se hizo solo en parte.',
  over_limit: 'Pasaba de los topes que puso la persona.',
  page_not_available: 'La página no se pudo abrir.',
  person_permission_required: 'El permiso para esta clase de acción se retiró o caducó antes de pulsar.',
  previous_action_missing: 'Faltaba el resultado de una acción anterior.',
  recipients_changed: 'Los destinatarios de la pantalla no eran los autorizados.',
  repeated_meanwhile: 'Otra prueba hizo la misma acción después de que la persona aceptara esta. Hay que preguntar otra vez.',
  request_not_allowed: 'La aplicación intentó un cambio distinto del autorizado y se impidió.',
  result_already_visible: 'El mensaje de éxito ya estaba en pantalla antes de pulsar.',
  screen_changed: 'La pantalla cambió justo antes de pulsar.',
  search_not_proven: 'QAP no pudo comprobar que después sabría buscarla en los movimientos: no se pulsó.',
  stopped_by_doubt: 'Una operación anterior quedó en duda y la prueba paró.',
  system_refused: 'El sistema no aceptó la operación.',
  test_sign_missing: 'Ya no se ve el aviso de que es un sistema de pruebas.',
  undeclared_effect: 'Un botón podía cambiar datos y no estaba en la lista autorizada.',
};
export const explain = (motive: string) => MOTIVES[motive] ?? `No se pudo seguir (${motive}).`;

/** Estado de una operación con las palabras del informe. */
export function operationStatus(item: Operation, all: readonly Operation[]): string {
  const said = clarified(item);
  if (said && item.state !== 'confirmada') return `dudosa (${said === 'hecha' ? 'hecha' : 'no se hizo'}, según la persona)`;
  switch (item.state) {
    case 'confirmada': return all.some(other => other.reverts === item.operationId && other.state === 'confirmada') ? 'revertida' : 'hecha';
    case 'rechazada': return 'no autorizada';
    case 'fallida': return 'rechazada por el sistema';
    case 'parcial': return 'dudosa (hecha solo en parte)';
    default: return 'dudosa';
  }
}

/** Cuántas se hicieron, cuántas de ellas se revirtieron y cuántas quedaron en duda. */
export function countOperations(items: readonly Operation[], all: readonly Operation[]): Omit<NonNullable<ExecutionResult['operations']>, 'unverified_cases'> {
  const done = items.filter(item => item.state === 'confirmada');
  return { done: done.length, reversed: done.filter(item => operationStatus(item, all) === 'revertida').length,
    doubtful: items.filter(item => mayHaveHappened(item) && item.state !== 'confirmada').length, not_done: items.filter(item => !mayHaveHappened(item)).length };
}

const last = (item: Operation, key: string) => item.events.map(event => event.detail[key]).filter(value => typeof value === 'string').at(-1);

/** Lo que QAP no dejó salir durante la operación, con el campo que no coincidía. */
function stopped(item: Operation): string {
  const list = item.events.flatMap(event => (Array.isArray(event.detail.impedido) ? event.detail.impedido as string[] : []));
  return list.length ? ` Se impidió: ${list.join('; ')}.` : '';
}

/** De una dispersión, cuántos cobraron y quiénes no. */
function recipients(item: Operation): string {
  const list = item.events.map(event => event.detail.destinatarios).filter(value => Array.isArray(value)).at(-1) as Array<{ resultado: string; hecho: boolean }> | undefined;
  if (!list) return '';
  const missing = list.filter(row => !row.hecho).map(row => row.resultado);
  const done = list.filter(row => row.hecho).map(row => `«${row.resultado}»`);
  return ` ${list.length - missing.length} de ${list.length} destinatarios hechos.${missing.length ? ` Sin hacer: ${missing.slice(0, 20).join('; ')}${missing.length > 20 ? `; y ${missing.length - 20} más` : ''}.` : ''}${done.length ? ` Filas dadas por hechas: ${done.join('; ')}.` : ''}`;
}

function operationStep(item: Operation, all: readonly Operation[]): ExecutedStep {
  const status = operationStatus(item, all);
  const folio = last(item, 'folio');
  const created = last(item, 'creado');
  const source = all.find(other => other.operationId === (item.data.paga_lo_creado_en ?? item.data.envia_lo_creado_en));
  const born = source ? `, creado en la acción ${source.actionIndex + 1}` : '';
  const motive = item.events.at(-1)?.detail.motivo;
  const found = last(item, 'encontrado');
  const searches = item.events.filter(event => event.detail.busqueda !== undefined).length;
  const image = last(item, 'despues') ?? last(item, 'antes');
  const { destino, objeto, destinatarios } = item.data;
  const what = [item.label, item.amount ? `${item.amount} ${item.currency}` : '', destino ? `a ${destino}${born}` : '', objeto ? `sobre ${objeto}${born}` : '',
    destinatarios ? `${destinatarios} destinatarios` : ''].filter(Boolean).join(' · ');
  const [from, to] = [item.events[0].at, item.events[item.events.length - 1].at];
  return {
    step_index: item.stepIndex, action: item.effect, expected: what, observed: `${created ? `Creado ${created} · ` : ''}${folio ? `Folio ${folio}` : 'Sin folio'} · ${status}`,
    status: item.state === 'confirmada' ? 'passed' : item.state === 'fallida' ? 'failed' : status.split(' (')[0],
    started_at: from, finished_at: to, duration_ms: Math.max(0, Date.parse(to) - Date.parse(from)),
    message: `Operación ${status}. Referencia ${item.reference}.${recipients(item)}${typeof motive === 'string' ? ` ${explain(motive)}` : ''}${found ? ` Su fila dice: «${found}».` : ''}${searches ? ` Se buscó ${searches} ${searches === 1 ? 'vez' : 'veces'} sin aclararlo.` : ''}${stopped(item)}`,
    ...(image ? { screenshot: image } : { artifact_error: 'No se pudo guardar la imagen.' }),
  };
}

const traceStep = (step: StepTrace): ExecutedStep => ({
  step_index: step.index, action: step.action, status: step.ok ? 'passed' : 'failed', started_at: step.startedAt, finished_at: step.finishedAt,
  duration_ms: Math.max(0, Date.parse(step.finishedAt) - Date.parse(step.startedAt)),
  ...(step.selector ? { selector: step.selector } : {}), ...(step.expected !== undefined ? { expected: step.expected, observed: step.observed } : {}),
  ...(step.motive ? { message: explain(step.motive) } : {}),
});

/** Los casos de un flujo cortado o aclarado después: solo se sabe lo que dice el registro de operaciones. */
export function casesFromLog(operations: readonly Operation[], motive: string): RecordedCase[] {
  return [...new Set(operations.map(item => item.caseId))].map(caso => ({
    report: { caso, resultado: 'sin_comprobar', motivo: motive },
    steps: operations.filter(item => item.caseId === caso).map(item => ({ index: item.stepIndex, action: item.effect, ok: false, operationId: item.operationId, startedAt: '', finishedAt: '' })),
  }));
}

/** El mismo resultado de ejecución que guarda `qap_test`: un solo registro para todas las pruebas. */
export function executionOf(module: string, env: string, cases: readonly RecordedCase[], operations: readonly Operation[], titles: ReadonlyMap<string, string>): ExecutionResult {
  const attempt = `att_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const timelinePath = `.qa/runtime/runs/${attempt}/artifacts/timeline.json`;
  const counted: Operation[] = [];
  const unverified: string[] = [];
  const executed = cases.map(({ report, steps }): ExecutedCase => {
    const mine = operations.filter(item => steps.some(step => step.operationId === item.operationId));
    const result = report.resultado === 'pasa' ? 'passed' : report.resultado === 'falla' ? 'failed' : 'not_run';
    const acted = mine.some(mayHaveHappened);
    counted.push(...mine);
    if (acted && result === 'not_run') unverified.push(report.caso);
    const done = steps.map(step => {
      const operation = mine.find(item => item.operationId === step.operationId);
      return operation ? operationStep(operation, operations) : traceStep(step);
    });
    return {
      id: report.caso, title: titles.get(report.caso) ?? report.caso, result, attempt_id: attempt, timeline_path: timelinePath, steps: done,
      duration_ms: done.reduce((total, step) => total + (step.duration_ms ?? 0), 0),
      screenshots: [...new Set(mine.flatMap(item => [last(item, 'antes'), last(item, 'despues')]).filter(path => path !== undefined))] as string[],
      ...(result === 'failed' ? { failure_type: 'assertion_failed' } : {}),
      ...(result === 'not_run' ? { not_run_reason: `${acted ? 'Ejecutado sin comprobar' : 'Sin comprobar'}. ${explain(report.motivo ?? 'technical_error')}${acted ? ' Aun así hay operaciones que se hicieron o pudieron hacerse: mira sus pasos.' : ''}` } : {}),
    };
  });
  const count = (result: ExecutedCase['result']) => executed.filter(item => item.result === result).length;
  const [passed, failed] = [count('passed'), count('failed')];
  const timeline = executed.flatMap(item => (item.steps ?? []).map((step): ExecutionTimelineStep => ({
    ...step, step_index: step.step_index ?? 0, case_id: item.id, started_at: step.started_at ?? '', finished_at: step.finished_at ?? '', duration_ms: step.duration_ms ?? 0 })));
  const now = new Date().toISOString();
  return {
    _version: '1', execution_id: `flujo_${Date.now()}_${attempt.slice(4, 12)}`, attempt_id: attempt, module, env,
    started_at: timeline.map(step => step.started_at).sort()[0] ?? now, finished_at: now, timed_out: false,
    // Ni pasó ni falló: la ejecución no terminó. «error» no acredita nada sobre el sistema.
    result: passed === executed.length ? 'passed' : passed ? 'partial' : failed ? 'failed' : 'error',
    summary: { total: executed.length, passed, failed, skipped: 0, not_run: count('not_run') },
    artifacts: { timeline_path: timelinePath, screenshots: executed.flatMap(item => item.screenshots ?? []) }, timeline, cases: executed,
    operations: { ...countOperations(counted, operations), unverified_cases: unverified },
  };
}
