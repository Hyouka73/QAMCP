import type { TCStep } from '@qap/shared';

const CHECKS: Partial<Record<NonNullable<TCStep['assertion_type']>, string>> = { visible: 'se vea', exists: 'exista', not_visible: 'no se vea', not_exists: 'no exista' };
/** They could draw a line of their own in the form, hide a part of it or close the quotes early. */
const DISGUISE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}«»]/u;
const KNOWN = new Set(['type', 'url', 'selector', 'assertion_type', 'expected', 'prior_case']);

/** What a step does, in words. A step that has anything these words do not say is shown as it is: a person approves what they read. */
function readable(step: Record<string, unknown>): string {
  const raw = JSON.stringify(step).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, char => [...Array(char.length).keys()].map(index => '\\u' + char.charCodeAt(index).toString(16).padStart(4, '0')).join(''));
  if (Object.entries(step).some(([key, value]) => !KNOWN.has(key) || typeof value !== 'string' || DISGUISE.test(value))) return raw;
  const { type, url, selector, expected, assertion_type: check = 'visible' } = step as Partial<TCStep>;
  const before = step.prior_case ? 'Paso previo: ' : '';
  if (type === 'navigate' && url && !selector && !expected && !step.assertion_type) return `${before}abrir ${url}`;
  if (type === 'screenshot' && !selector && !url && !expected && !step.assertion_type) return `${before}guardar una imagen de la pantalla`;
  if ((type !== 'assert' && type !== 'waitFor') || url || !selector) return raw;
  // A wait only looks at whether the element is in sight. It checks something else only when it comes from an earlier case.
  if (type === 'waitFor' && !(step.prior_case && step.assertion_type)) return step.assertion_type || expected ? raw : `${before}esperar a que se vea ${selector}`;
  if (check === 'contains' && expected) return `${before}comprobar que el texto de ${selector} contenga «${expected}»`;
  if (check === 'equals' && expected) return `${before}comprobar que el texto de ${selector} sea exactamente «${expected}»`;
  return CHECKS[check] && !expected ? `${before}comprobar que ${CHECKS[check]} ${selector}` : raw;
}

/** The same text, with every list of steps in words. */
export const withReadableSteps = (text: string): string => text.split('\n').map(line => {
  if (!line.startsWith('[{')) return line;
  try {
    const steps: unknown = JSON.parse(line);
    return Array.isArray(steps) && steps.every(step => typeof step === 'object' && step !== null)
      ? steps.map((step, index) => `  ${index + 1}. ${readable(step as Record<string, unknown>)}`).join('\n') : line;
  } catch { return line; }
}).join('\n');
