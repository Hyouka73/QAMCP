import type { IncomingHttpHeaders } from 'node:http';

/** What the explored system says about code that its pages generate while they open. */
export type PageCodePolicy = 'permite' | 'no_dice' | 'prohibe';

/** Only the explored system runs code, and nothing leaves it. Generated code can do no more than the code of the page. */
const ACTIVE_PAGE = `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self'; ` +
  `form-action 'none'; frame-src 'none'; base-uri 'none'`;

/** The policies of the system, one per item. The addresses that receive reports are left out: a report would leave QAP. */
function systemPolicies(headers: IncomingHttpHeaders): string[][] {
  return [headers['content-security-policy'] ?? []].flat().join(',').split(',')
    .map(policy => policy.split(';').map(directive => directive.replace(/[\t\n\f\r ]+/g, ' ').trim())
      .filter(directive => directive && !/^report-(?:uri|to)(?: |$)/i.test(directive))
      // What QAP cannot read counts as the strictest rule of its kind.
      .map(directive => /^[\x20-\x7e]+$/.test(directive) ? directive : `${/^[a-z-]+(?= )/i.exec(directive)?.[0] ?? 'default-src'} 'none'`))
    .filter(policy => policy.length);
}

/** A rule about code that QAP could not read was replaced by the strictest one, so the page did not start as its system intended. */
export const unreadablePolicy = (headers: IncomingHttpHeaders): boolean =>
  [headers['content-security-policy'] ?? []].flat().some(value => /[^\x20-\x7e\t\n\f\r]/.test(value)) && systemPolicies(headers).some(policy => policy.some(rule => /^(?:script|default)-src 'none'$/i.test(rule)));

/** Both policies side by side: the browser applies the strictest of the two, and QAP does not have to interpret the one of the system. */
export const activePagePolicy = (headers: IncomingHttpHeaders): string =>
  [ACTIVE_PAGE, ...systemPolicies(headers).map(policy => policy.join('; '))].join(', ');

/** For the report only. What the browser stops is decided by the browser. */
export function pageCodePolicy(headers: IncomingHttpHeaders): PageCodePolicy {
  const rules = systemPolicies(headers).map(policy => {
    // The first directive with a name wins.
    const find = (name: string) => policy.map(directive => directive.toLowerCase().split(/\s+/)).find(parts => parts[0] === name);
    return find('script-src') ?? find('default-src');
  }).filter(rule => rule !== undefined);
  return !rules.length ? 'no_dice' : rules.every(rule => rule.includes("'unsafe-eval'")) ? 'permite' : 'prohibe';
}
