import type { TCStep } from '@qap/shared';

const CHECKS: Partial<Record<NonNullable<TCStep['assertion_type']>, string>> = { visible: 'se vea', exists: 'exista', not_visible: 'no se vea', not_exists: 'no exista' };
const KNOWN = new Set(['type', 'url', 'selector', 'assertion_type', 'expected', 'prior_case']);

/** What a step does, in words. A step that has anything these words do not say is shown as it is: a person approves what they read. */
function readable(step: Record<string, unknown>): string {
  const raw = JSON.stringify(step);
  if (Object.keys(step).some(key => !KNOWN.has(key))) return raw;
  const { type, url, selector, expected, assertion_type: check = 'visible' } = step as Partial<TCStep>;
  const before = step.prior_case ? 'Paso previo: ' : '';
  if (type === 'navigate' && url && !selector && !expected && !step.assertion_type) return `${before}abrir ${url}`;
  if (type === 'screenshot' && !selector && !url && !expected) return `${before}guardar una imagen de la pantalla`;
  if ((type !== 'assert' && type !== 'waitFor') || url || !selector) return raw;
  const verb = type === 'assert' ? 'comprobar que' : 'esperar a que';
  if (check === 'contains' && expected) return `${before}${verb} se lea «${expected}» en ${selector}`;
  if (check === 'equals' && expected) return `${before}${verb} diga exactamente «${expected}» en ${selector}`;
  return CHECKS[check] && !expected ? `${before}${verb} ${CHECKS[check]} ${selector}` : raw;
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
