import type { MobileRunnerPort } from '../port.js';
import { fail, ok, type MobileErrorCode, type MobileResult } from '../result.js';

import { validateStep } from './plan.js';
import type { MobileStep } from './types.js';

export type MobileVerdict = 'PASS' | 'FAIL' | 'INDETERMINATE' | 'ERROR';

export type MobileStepResult =
  | { readonly stepId: string; readonly kind: string; readonly verdict: 'PASS'; /** Qué se observó o inyectó. */ readonly evidence: string }
  | {
      readonly stepId: string;
      readonly kind: string;
      readonly verdict: Exclude<MobileVerdict, 'PASS'>;
      readonly code: MobileErrorCode | 'not_executed';
      readonly reason: string;
    };

export type MobileRunReport =
  | { readonly verdict: 'PASS'; readonly steps: readonly MobileStepResult[] }
  | { readonly verdict: Exclude<MobileVerdict, 'PASS'>; readonly reason: string; readonly steps: readonly MobileStepResult[] };

/** La app se observó y no estaba como el plan exige. */
const FAIL_CODES: ReadonlySet<MobileErrorCode> = new Set<MobileErrorCode>([
  'wait_timeout',
  'not_found',
  'node_disabled',
  'node_no_bounds',
  'node_off_screen',
  'node_not_focused',
]);
/** No se pudo decidir: varios candidatos o interfaz no observable. */
const INDETERMINATE_CODES: ReadonlySet<MobileErrorCode> = new Set<MobileErrorCode>([
  'ambiguous_selector',
  'hierarchy_not_idle',
  'hierarchy_null_root',
]);

/**
 * Reproduce los pasos en orden y se detiene en el primero que no sea PASS: continuar
 * actuaría sobre una pantalla desconocida. PASS acredita la reproducción de los pasos,
 * no un requisito de negocio.
 */
export async function runSteps(port: MobileRunnerPort, steps: readonly MobileStep[]): Promise<MobileRunReport> {
  if (steps.length === 0) {
    return { verdict: 'INDETERMINATE', reason: 'El plan no contiene pasos: no hay nada que acreditar.', steps: [] };
  }
  const results: MobileStepResult[] = [];
  let stopped: Exclude<MobileStepResult, { verdict: 'PASS' }> | undefined;
  for (const [index, candidate] of steps.entries()) {
    const step = validateStep(candidate);
    const identity = step.ok
      ? { stepId: step.value.id, kind: step.value.kind }
      : { stepId: `invalid-${index}`, kind: 'invalid' };
    if (stopped) {
      results.push({
        ...identity,
        verdict: 'INDETERMINATE',
        code: 'not_executed',
        reason: `No ejecutado: la reproducción se detuvo en ${stopped.stepId}.`,
      });
      continue;
    }
    const outcome = step.ok ? await execute(port, step.value) : step;
    if (outcome.ok) {
      results.push({ ...identity, verdict: 'PASS', evidence: outcome.value });
      continue;
    }
    const { code, message } = outcome.error;
    stopped = { ...identity, verdict: verdictFor(code), code, reason: message };
    results.push(stopped);
  }
  return stopped
    ? { verdict: stopped.verdict, reason: `${stopped.stepId}: ${stopped.reason}`, steps: results }
    : { verdict: 'PASS', steps: results };
}

function verdictFor(code: MobileErrorCode): Exclude<MobileVerdict, 'PASS'> {
  if (FAIL_CODES.has(code)) return 'FAIL';
  return INDETERMINATE_CODES.has(code) ? 'INDETERMINATE' : 'ERROR';
}

async function execute(port: MobileRunnerPort, step: MobileStep): Promise<MobileResult<string>> {
  try {
    switch (step.kind) {
      case 'waitFor': {
        const found = await port.waitFor(step.selector, { timeoutMs: step.timeoutMs, intervalMs: step.intervalMs });
        return found.ok ? ok(`Nodo ${found.value.node.path} presente tras ${found.value.attempts} sondeo(s).`) : found;
      }
      case 'tap': {
        const tapped = await port.tap(step.target);
        if (!tapped.ok) return tapped;
        const { point, node } = tapped.value;
        return ok(`Tap inyectado en (${point.x}, ${point.y})${node ? ` sobre el nodo ${node.path}` : ''}.`);
      }
      case 'type': {
        if (step.focus) {
          const focused = await port.find(step.focus);
          if (!focused.ok) return focused;
          if (!focused.value.focused) return fail('node_not_focused', 'El campo esperado no tiene el foco.');
        }
        const typed = await port.type(step.text);
        // El texto puede ser sensible: la evidencia solo registra su longitud.
        return typed.ok ? ok(`Texto de ${step.text.length} caracteres inyectado.`) : typed;
      }
      case 'swipe': {
        const swiped = await port.swipe({ from: step.from, to: step.to, durationMs: step.durationMs });
        return swiped.ok
          ? ok(`Swipe inyectado de (${step.from.x}, ${step.from.y}) a (${step.to.x}, ${step.to.y}).`)
          : swiped;
      }
      case 'back': {
        const back = await port.back();
        return back.ok ? ok('Tecla BACK inyectada.') : back;
      }
    }
  } catch {
    return fail('unexpected_exception', 'La implementación del puerto lanzó una excepción.');
  }
}
