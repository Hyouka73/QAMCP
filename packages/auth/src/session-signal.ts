import { createHash } from 'node:crypto';

import type { Page } from 'playwright-core';

/** How the page where the sign-in landed looks from inside. It is kept with the session and never shown: names are only fingerprints. */
export interface SessionSignal {
  /** Address of the page, in the same system. */
  readonly url: string;
  readonly selector: string;
  readonly marks: readonly string[];
  /** It already looked like an ended session, or was refused some of its data, with the session just opened. */
  readonly notice: boolean;
  readonly refused: boolean;
}
export type SignalResult = { readonly status: 'open'; readonly signal: SessionSignal } | { readonly status: 'closed' | 'unknown' };

const LOCKED = 'input[type="password"]:visible, input[autocomplete="current-password"]:visible, input[autocomplete="one-time-code"]:visible, iframe[src*="captcha" i]:visible';
const NOTICE = /\b(?:sesi[oó]n|session|p[aá]gina|page)\b.{0,40}\b(?:expir(?:[oó]|ad[ao]|ed)|caduc(?:[oó]|ad[ao])|termin(?:[oó]|ad[ao])|finaliz(?:[oó]|ad[ao])|cerrad[ao]|vencid[ao]|venci[oó]|timed out|ended)(?![\p{L}])/iu;
/** What a page shows to move around in it. A number may be a record, which comes and goes. */
const NAMES = `(() => {
  const seen = element => { const box = element.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility === 'visible'; };
  const found = new Set();
  for (const link of document.querySelectorAll('a[href]')) { const url = new URL(link.href, location.href);
    if (url.origin === location.origin && seen(link)) found.add('a ' + url.pathname + (/^#[!/]/.test(url.hash) ? url.hash : '')); }
  for (const item of document.querySelectorAll('button, summary, h1, h2, [role=button], [role=menuitem], [role=tab], nav li')) if (seen(item)) found.add('t ' + item.textContent.trim().replace(/\\s+/g, ' ').slice(0, 80));
  const text = (document.body?.innerText ?? '').slice(0, 20000), names = [...found].filter(name => name.length > 3 && !/\\d/.test(name)).slice(0, 80);
  names.push('x ' + text.replace(/[\\d\\s]+/g, ' ').trim());
  return { names, text };
})()`;
const marksOf = (names: readonly string[]): string[] => names.map(name => createHash('sha256').update(name).digest('hex').slice(0, 16));

/** What anybody sees without a session, at these addresses or wherever they lead. It proves nothing about a session. */
export async function readPublicMarks(page: Page, urls: readonly string[]): Promise<ReadonlySet<string>> {
  const found = new Set<string>();
  for (const url of new Set(urls)) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => undefined);
    const seen = await page.evaluate<{ names: string[] }>(NAMES).catch(() => undefined);
    for (const mark of marksOf(seen?.names ?? [])) found.add(mark);
  }
  return found;
}

/** The names of the page inside, or its whole text if it has none of its own. */
export function ownSignal(signal: SessionSignal, open: ReadonlySet<string>): SessionSignal {
  const text = signal.marks.at(-1)!;
  const names = signal.marks.slice(0, -1).filter(mark => !open.has(mark));
  return { ...signal, marks: names.length || open.has(text) ? names : [text] };
}
const samePath = (left: string, right: string) => {
  const path = (value: string) => new URL(value).pathname.replace(/;jsessionid=[a-z\d._-]+(?=\/|$)/gi, '').replace(/\/+$/, '');
  return new URL(left).origin === new URL(right).origin && path(left) === path(right);
};

/** Half of what was there is enough: a page changes with its data. Nothing in common means that it is another page. */
const matches = (now: SessionSignal, saved: SessionSignal): boolean => {
  const present = new Set(now.marks);
  const common = saved.marks.filter(mark => present.has(mark)).length;
  return common * 2 >= saved.marks.length && (saved.notice || !now.notice) && (saved.refused || !now.refused);
};

/**
 * Opens that page again. With `saved`, it is open only if it is the page that was seen when the session was saved. A system that does
 * not answer proves nothing: the result is unknown.
 */
export async function readSessionSignal(page: Page, target: Pick<SessionSignal, 'url' | 'selector'>, saved?: SessionSignal, waitMs = 10_000): Promise<SignalResult> {
  // Nothing tells that page from one that anybody can see.
  if (saved && !saved.marks.length) return { status: 'unknown' };
  let refused = false;
  const listen = (response: { status(): number; request(): { resourceType(): string } }) => {
    try { if ([401, 403, 419, 440].includes(response.status()) && ['xhr', 'fetch'].includes(response.request().resourceType())) refused = true; } catch { /* Dropped by the page. */ }
  };
  try {
    // From an empty page: otherwise what the last screen still asks for would be taken for an answer of this one.
    await page.goto('about:blank');
    page.on('response', listen);
    const response = await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    if (!response || response.status() >= 500 || response.status() === 429) return { status: 'unknown' };
    if (!response.ok()) return { status: 'closed' };
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
    const marker = (target.selector === 'body' ? page.locator('body :visible') : page.locator(target.selector)).first();
    for (const deadline = Date.now() + waitMs; ; await page.waitForTimeout(250)) {
      const late = Date.now() >= deadline;
      // The page may be replacing itself at this moment.
      const looked = await (async () => {
        if (!samePath(page.url(), target.url) || await page.locator(LOCKED).count() || !await marker.isVisible()) return undefined;
        const { names, text } = await page.evaluate<{ names: string[]; text: string }>(NAMES);
        return { url: target.url, selector: target.selector, marks: marksOf(names), notice: NOTICE.test(text), refused };
      })().catch((error: unknown) => { if (late) throw error; return undefined; });
      if (looked && (!saved || matches(looked, saved))) return { status: 'open', signal: looked };
      if (late) return { status: 'closed' };
    }
  } catch { return { status: 'unknown' }; }
  finally { page.off('response', listen); }
}
