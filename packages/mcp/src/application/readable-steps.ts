import type { TCStep } from '@qap/shared';

const CHECKS: Partial<Record<NonNullable<TCStep['assertion_type']>, string>> = { visible: 'se vea', exists: 'exista', not_visible: 'no se vea', not_exists: 'no exista' };
/** They could draw a line of their own in the form, hide a part of it or close the quotes early. */
const DISGUISE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}«»]/u;
const KNOWN = new Set(['type', 'url', 'selector', 'assertion_type', 'expected', 'prior_case', 'whole_text']);

/** What a step does, in words. A step that has anything these words do not say is shown as it is: a person approves what they read. */
export function readableStep(step: Record<string, unknown>): string {
  const raw = JSON.stringify(step).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, char => [...Array(char.length).keys()].map(index => '\\u' + char.charCodeAt(index).toString(16).padStart(4, '0')).join(''));
  if (Object.entries(step).some(([key, value]) => !KNOWN.has(key) || (key === 'whole_text' ? value !== true || !['contains', 'equals'].includes(String(step.assertion_type)) : typeof value !== 'string' || DISGUISE.test(value)))) return raw;
  const { type, url, selector, expected, assertion_type: check = 'visible' } = step as Partial<TCStep>;
  const before = step.prior_case ? 'Paso previo: ' : '';
  if (type === 'navigate' && url && !selector && !expected && !step.assertion_type) return `${before}abrir ${url}`;
  if (type === 'screenshot' && !selector && !url && !expected && !step.assertion_type) return `${before}guardar una imagen de la pantalla`;
  if ((type !== 'assert' && type !== 'waitFor') || url || !selector) return raw;
  // A wait only looks at whether the element is in sight. It checks something else only when it comes from an earlier case.
  if (type === 'waitFor' && !(step.prior_case && step.assertion_type)) return step.assertion_type || expected ? raw : `${before}esperar a que se vea ${selector}`;
  const seen = step.whole_text ? `comprobar que en ${selector} se lea` : '';
  if (check === 'contains' && expected && seen) return `${before}${seen} «${expected}», completo y a la vista`;
  if (check === 'equals' && expected && seen) return `${before}${seen} exactamente «${expected}», y nada más a la vista`;
  if (check === 'contains' && expected) return `${before}comprobar que el texto de ${selector} contenga «${expected}»`;
  if (check === 'equals' && expected) return `${before}comprobar que el texto de ${selector} sea exactamente «${expected}»`;
  return CHECKS[check] && !expected ? `${before}comprobar que ${CHECKS[check]} ${selector}` : raw;
}

/**
 * The text of a batch of cases, with the steps of each one in words. Only the last line of a case holds its steps: the lines before are its
 * title and its result, which anybody may have written. If the cases cannot be told apart for sure, nothing is put into words.
 */
export function withReadableSteps(text: string, context: string): string {
  try {
    const scope = JSON.parse(context) as { action?: unknown; cases?: { case_id: string; version: number }[] };
    if (scope.action !== 'approve_batch' || !scope.cases?.length) return text;
    const heads = scope.cases.map(item => `${item.case_id}@v${item.version}: `);
    const lines = text.split('\n');
    const starts = heads.map(head => lines.flatMap((line, index) => line.startsWith(head) ? [index] : []));
    if (starts.some((found, index) => found.length !== 1 || (index ? found[0] <= starts[index - 1][0] || lines[found[0] - 1] !== '' : found[0] !== 0))) return text;
    const ends = starts.map((_, index) => index + 1 < starts.length ? starts[index + 1][0] - 2 : lines.length - 1);
    for (const [index, end] of ends.entries()) {
      const steps: unknown = end > starts[index][0] ? JSON.parse(lines[end]) : undefined;
      if (!Array.isArray(steps) || !steps.every(step => typeof step === 'object' && step !== null)) return text;
      lines[end] = steps.map((step, position) => `  ${position + 1}. ${readableStep(step as Record<string, unknown>)}`).join('\n');
    }
    return lines.join('\n');
  } catch { return text; }
}
