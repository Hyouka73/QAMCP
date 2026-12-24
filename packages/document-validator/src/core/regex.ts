import { createContext, Script } from 'node:vm';

import { borrow, checkTime, expire, remainingMs, tick } from './budget.js';
import { DocumentError } from './errors.js';
import type { DocumentLimits } from './limits.js';

export interface RegexSpec {
  readonly pattern: string;
  readonly flags: string;
}

export interface RegexMatch {
  readonly index: number;
  readonly length: number;
}

const RUNNER = new Script(`(() => {
  const re = new RegExp(pattern, flags);
  return JSON.stringify(inputs.map((s) => { const m = re.exec(s); return m ? [m.index, m[0].length] : null; }));
})()`);
/** La entrada se copia como JSON (hasta seis caracteres por uno) y se vuelve a leer dentro del contexto. */
const COPIES_PER_CHARACTER = 8;
const BYTES_PER_INPUT = 128;
const INPUTS = new Script('inputs = JSON.parse(raw)');

export function assertRegex(spec: RegexSpec, limits: DocumentLimits): void {
  if (spec.pattern.length > limits.maxRegexPatternLength) {
    throw new DocumentError('REGEX_INVALID', `El patrón excede ${limits.maxRegexPatternLength} caracteres`);
  }
  if (!/^[imsu]*$/.test(spec.flags)) {
    throw new DocumentError('REGEX_INVALID', `Flags de regex no admitidos: "${spec.flags}" (permitidos: i, m, s, u)`);
  }
  try {
    new RegExp(spec.pattern, spec.flags);
  } catch (error) {
    throw new DocumentError('REGEX_INVALID', error instanceof Error ? error.message : 'Expresión regular inválida');
  }
}

/**
 * Evalúa el patrón sobre cada entrada con tope de tamaño y de tiempo. `vm` se usa solo porque su
 * `timeout` interrumpe el backtracking de V8; aquí no se ejecuta código del llamador, solo datos.
 */
export function matchRegex(
  spec: RegexSpec,
  inputs: readonly string[],
  limits: DocumentLimits,
): (RegexMatch | null)[] {
  assertRegex(spec, limits);
  let total = 0;
  for (const input of inputs) total += input.length;
  tick(inputs.length);
  if (total > limits.maxRegexInputLength) {
    throw new DocumentError(
      'LIMIT_REGEX_INPUT',
      `La entrada de la regex (${total} caracteres) excede el límite de ${limits.maxRegexInputLength}`,
    );
  }
  if (inputs.length === 0) return [];
  return borrow(total * COPIES_PER_CHARACTER + inputs.length * BYTES_PER_INPUT, () => evaluate(spec, inputs, limits));
}

function evaluate(spec: RegexSpec, inputs: readonly string[], limits: DocumentLimits): (RegexMatch | null)[] {
  checkTime();
  const context = createContext({ pattern: spec.pattern, flags: spec.flags, raw: JSON.stringify(inputs), inputs: [] });
  INPUTS.runInContext(context);
  let output: unknown;
  checkTime();
  // La única operación que admite un tope propio: el menor entre el de la regex y lo que queda de la llamada.
  const timeout = Math.max(1, Math.min(limits.regexTimeoutMs, Math.ceil(remainingMs())));
  try {
    output = RUNNER.runInContext(context, { timeout });
  } catch (error) {
    // El error nace en el contexto de `vm`: es de otro realm y `instanceof Error` no lo reconoce.
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
      if (timeout < limits.regexTimeoutMs) expire();
      throw new DocumentError('REGEX_TIMEOUT', `La regex excedió ${limits.regexTimeoutMs} ms (posible backtracking catastrófico)`);
    }
    throw new DocumentError('REGEX_INVALID', 'El motor no pudo evaluar la expresión regular sobre esta entrada');
  }
  const parsed = JSON.parse(String(output)) as ([number, number] | null)[];
  return parsed.map((match) => (match === null ? null : { index: match[0], length: match[1] }));
}
