import type { IncomingHttpHeaders } from 'node:http';

/** What the explored system says about code that its pages generate while they open. */
export type PageCodePolicy = 'permite' | 'no_dice' | 'prohibe';

/** Only the explored system runs code, and nothing leaves it. Generated code can do no more than the code of the page. */
const ACTIVE_PAGE = `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self'; ` +
  `form-action 'none'; frame-src 'none'; base-uri 'none'`;

/** The policies of the system, one per item. The addresses that receive reports are left out: a report would leave QAP. */
function systemPolicies(headers: IncomingHttpHeaders): string[][] {
  return [headers['content-security-policy'] ?? []].flat().join(',').split(',')
    // A browser ignores a directive with other characters, so leaving it out changes nothing.
    .map(policy => policy.split(';').map(directive => directive.trim())
      .filter(directive => /^[\x20-\x7e]+$/.test(directive) && !/^report-(?:uri|to)(?:\s|$)/i.test(directive)))
    .filter(policy => policy.length);
}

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
