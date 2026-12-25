import { createHash } from 'node:crypto';

import { encodeInputText } from '../adb/device-shell.js';
import { validateSwipe } from '../adb/runner.js';
import { fail, ok, type MobileResult } from '../result.js';
import { validateSelector } from '../selectors/selector.js';
import { isRecord, validatePoint, validateWaitOptions } from '../validation.js';

import type { MobilePlan, MobileStep } from './types.js';

/** JSON con claves ordenadas: mismo contenido, mismos bytes. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    const entries = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function hashSteps(steps: readonly MobileStep[]): string {
  return createHash('sha256').update(canonicalJson({ schemaVersion: 1, steps }), 'utf8').digest('hex');
}

export function createPlan(steps: readonly MobileStep[]): MobilePlan {
  return { schemaVersion: 1, steps, sha256: hashSteps(steps) };
}

export function serializePlan(plan: MobilePlan): string {
  return canonicalJson(plan);
}

/** Un plan real no pasa de seis niveles. */
const MAX_PLAN_DEPTH = 32;

/** Sin recursión: `JSON.parse` admite anidamientos que desbordarían la pila en `canonicalJson`. */
function isTooDeep(value: unknown): boolean {
  const pending = [{ value, depth: 1 }];
  for (let item = pending.pop(); item; item = pending.pop()) {
    const { value: current, depth } = item;
    if (typeof current !== 'object' || current === null) continue;
    if (depth > MAX_PLAN_DEPTH) return true;
    for (const child of Object.values(current)) pending.push({ value: child as unknown, depth: depth + 1 });
  }
  return false;
}

/** Lee un plan serializado, valida cada paso y comprueba su hash. */
export function parsePlan(json: string): MobileResult<MobilePlan> {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return fail('plan_invalid', 'El plan no es JSON válido.');
  }
  if (isTooDeep(value)) return fail('plan_invalid', `El plan supera ${MAX_PLAN_DEPTH} niveles de anidamiento.`);
  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.steps) || typeof value.sha256 !== 'string') {
    return fail('plan_invalid', 'El plan no cumple el formato {schemaVersion: 1, steps, sha256}.');
  }
  const steps: MobileStep[] = [];
  for (const [index, candidate] of (value.steps as unknown[]).entries()) {
    const step = validateStep(candidate);
    if (!step.ok) return fail('plan_invalid', `Paso ${index} inválido: ${step.error.message}`, { stepIndex: index });
    steps.push(step.value);
  }
  const plan = createPlan(steps);
  return plan.sha256 === value.sha256 ? ok(plan) : fail('plan_hash_mismatch', 'El contenido del plan no coincide con su sha256.');
}

/** Un paso puede venir de JSON: se valida completo antes de tocar el dispositivo. */
export function validateStep(value: unknown): MobileResult<MobileStep> {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    !Number.isSafeInteger(value.sourceEvent) ||
    !isRecord(value.stability) ||
    typeof value.stability.fragile !== 'boolean'
  ) {
    return fail('invalid_step', 'El paso exige id, sourceEvent y stability.');
  }
  const checked = validateAction(value);
  if (!checked.ok) return fail('invalid_step', checked.error.message, { cause: checked.error.code });
  const validated: unknown = value;
  return ok(validated as MobileStep);
}

function validateAction(value: Record<string, unknown>): MobileResult<unknown> {
  switch (value.kind) {
    case 'waitFor': {
      const selector = validateSelector(value.selector);
      return selector.ok ? validateWaitOptions(value) : selector;
    }
    case 'tap':
      return isRecord(value.target) && 'selector' in value.target
        ? validateSelector(value.target.selector)
        : validatePoint('target', value.target);
    case 'type': {
      const text = encodeInputText(value.text);
      return text.ok && value.focus !== undefined ? validateSelector(value.focus) : text;
    }
    case 'swipe':
      return validateSwipe(value);
    case 'back':
      return ok(undefined);
    default:
      return fail('invalid_step', 'Tipo de paso desconocido.');
  }
}
