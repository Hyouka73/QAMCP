import { createHash } from 'node:crypto';

import type { Page } from 'playwright-core';

/** How the page where the sign-in landed looks from inside. It is kept with the session and never shown: names are only fingerprints. */
export interface SessionSignal {
  /** Address of the page, in the same system. */
  readonly url: string;
  readonly selector: string;
  readonly marks: readonly string[];
  /** What it already said about sessions, and whether it was refused some of its data, with the session just opened. */
  readonly notices: readonly string[];
  readonly refused: boolean;
}
export type SignalResult = { readonly status: 'open'; readonly signal: SessionSignal } | { readonly status: 'closed' | 'unknown' };

const LOCKED = 'input[type="password"]:visible, input[autocomplete="current-password"]:visible, input[autocomplete="one-time-code"]:visible, iframe[src*="captcha" i]:visible';
const ENDS = '(?![\\p{L}])';
const SESSION = '(?<![\\p{L}])(?:sesi[oó]n|session)(?:\\s+(?:de\\s+usuario|ya|se|ha|has|fue|est[aá]|is|was))*\\s+';
const phrase = (...parts: string[]) => new RegExp(parts.map(part => `(?:${part})${ENDS}`).join('|'), 'giu');
/** "Sesión de caja cerrada" is about something else, so nothing may come between the session and what happened to it. */
const ENDED = phrase(
  `${SESSION}(?:expir[oó]|expirad[ao]|expired|caduc[oó]|caducad[ao]|timed\\s+out)`,
  `(?<![\\p{L}])(?:tu|su|your)\\s+${SESSION}(?:termin[oó]|terminad[ao]|finaliz[oó]|finalizad[ao]|cerr[oó]|cerrad[ao]|venci[oó]|vencid[ao]|ended|closed)`,
  '(?<![\\p{L}])(?:p[aá]gina|page)(?:\\s+(?:ya|ha|has))*\\s+(?:expir[oó]|expirad[ao]|expired|caduc[oó]|caducad[ao])',
  '(?<![\\p{L}])vuelv[ae]\\s+a\\s+(?:identificar(?:te|se)|autenticar(?:te|se)|iniciar\\s+(?:tu\\s+|su\\s+)?sesi[oó]n(?!\\s+de\\s))',
  '(?<![\\p{L}])inici(?:a|e|ar)\\s+(?:tu\\s+|su\\s+)?sesi[oó]n\\s+(?:de\\s+nuevo|nuevamente|otra\\s+vez|para\\s+continuar)',
  '(?<![\\p{L}])(?:debes?|necesitas?|tienes?\\s+que)\\s+(?:volver\\s+a\\s+)?(?:iniciar\\s+sesi[oó]n(?!\\s+de\\s)|identificar(?:te|se)|autenticar(?:te|se))',
  '(?<![\\p{L}])(?:(?:log|sign)\\s+in\\s+(?:again|to\\s+continue)|please\\s+(?:log|sign)\\s+in|re-?authenticate)');
const SIGN_IN = phrase('(?<![\\p{L}])inici(?:a|e|ar)\\s+(?:tu\\s+|su\\s+)?sesi[oó]n(?!\\s+de\\s)', '(?<![\\p{L}])(?:identif[ií](?:cate|quese)|autent[ií](?:cate|quese))', '(?<![\\p{L}])(?:log|sign)\\s+in');
/** It may be about the session of the person or about another one. */
const PERHAPS = phrase(`${SESSION}(?:termin[oó]|terminad[ao]|finaliz[oó]|finalizad[ao]|cerr[oó]|cerrad[ao]|venci[oó]|vencid[ao]|ended|closed)`);
/** What a page shows to move around in it. A number may be a record, which comes and goes. */
const NAMES = `(() => {
  const seen = element => { const box = element.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility === 'visible'; };
  const found = new Set();
  for (const link of document.querySelectorAll('a[href]')) { const url = new URL(link.href, location.href);
    if (url.origin === location.origin && seen(link)) found.add('a ' + url.pathname + (/^#[!/]/.test(url.hash) ? url.hash : '')); }
  for (const item of document.querySelectorAll('button, summary, h1, h2, [role=button], [role=menuitem], [role=tab], nav li')) if (seen(item)) found.add('t ' + item.textContent.trim().replace(/\\s+/g, ' ').slice(0, 80));
  const text = (document.body?.innerText ?? '').slice(0, 20000), names = [...found].filter(name => name.length > 3 && !/\\d/.test(name)).slice(0, 80);
  names.push('x ' + text.replace(/[\\d\\s]+/g, ' ').trim());
  // What is over the page: a declared dialog, or whatever floats in the middle of it.
  const over = [...document.querySelectorAll('dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]')].filter(seen);
  for (let item = document.elementFromPoint(innerWidth / 2, innerHeight / 2); item && item !== document.body; item = item.parentElement) if (getComputedStyle(item).position === 'fixed') over.push(item);
  return { names, text, over: over.map(item => item.innerText ?? '').join('\\n').slice(0, 5000) };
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

/** What a page says about sessions. `ended`: that this one is over. `perhaps`: something that needs more than words. */
export function sessionNotices(text: string, over = ''): { readonly ended: string[]; readonly perhaps: string[] } {
  const found = (source: string, ...patterns: RegExp[]) => marksOf([...new Set(patterns.flatMap(pattern => [...source.matchAll(pattern)].map(([words]) => words.toLowerCase().replace(/\s+/g, ' '))))]);
  return { ended: [...new Set([...found(text, ENDED), ...found(over, ENDED, SIGN_IN)])], perhaps: found(text, PERHAPS, SIGN_IN) };
}

interface Sight { readonly marks: readonly string[]; readonly ended: readonly string[]; readonly perhaps: readonly string[]; readonly refused: boolean; readonly denied: boolean }
/**
 * Half of what was there is enough: a page changes with its data. Nothing in common means that it is another page.
 * A doubt is not an ended session, but it is not an open one either.
 */
export function judgeSession(now: Sight, saved: SessionSignal): SignalResult['status'] {
  const present = new Set(now.marks), before = new Set(saved.notices);
  const isNew = (mark: string) => !before.has(mark);
  if (saved.marks.filter(mark => present.has(mark)).length * 2 < saved.marks.length) return 'closed';
  if (now.ended.some(isNew) || (now.refused && !saved.refused)) return 'closed';
  return now.perhaps.some(isNew) || (now.denied && !saved.refused) ? 'unknown' : 'open';
}

/**
 * Opens that page again. With `saved`, it is open only if it is the page that was seen when the session was saved. A system that does
 * not answer proves nothing: the result is unknown. It has to stay open for `steadyMs`: some pages keep their menu and ask to sign in
 * seconds later. One that takes longer than that is not noticed here.
 */
export async function readSessionSignal(page: Page, target: Pick<SessionSignal, 'url' | 'selector'>, saved?: SessionSignal, waitMs = 10_000, steadyMs = 6_000): Promise<SignalResult> {
  // Nothing tells that page from one that anybody can see.
  if (saved && !saved.marks.length) return { status: 'unknown' };
  let refused = false, forbidden = 0, given = 0;
  const listen = (response: { status(): number; request(): { resourceType(): string } }) => {
    try {
      if (!['xhr', 'fetch'].includes(response.request().resourceType())) return;
      const status = response.status();
      if ([401, 419, 440].includes(status)) refused = true;
      // A single datum may be forbidden to this access. All of them is something else.
      else if (status === 403) forbidden++;
      else if (status < 300) given++;
    } catch { /* Dropped by the page. */ }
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
    let since: number | undefined;
    for (const deadline = Date.now() + waitMs + (saved ? steadyMs : 0); ; await page.waitForTimeout(250)) {
      const late = Date.now() >= deadline;
      // The page may be replacing itself at this moment.
      const looked = await (async () => {
        if (!samePath(page.url(), target.url) || await page.locator(LOCKED).count() || !await marker.isVisible()) return undefined;
        const { names, text, over } = await page.evaluate<{ names: string[]; text: string; over: string }>(NAMES);
        return { marks: marksOf(names), ...sessionNotices(text, over), refused, denied: forbidden > 0 && !given };
      })().catch((error: unknown) => { if (late) throw error; return undefined; });
      const status = !looked ? 'closed' : saved ? judgeSession(looked, saved) : 'open';
      if (status !== 'open') since = undefined; else since ??= Date.now();
      if (looked && since !== undefined && (!saved || Date.now() - since >= steadyMs)) {
        return { status: 'open', signal: { url: target.url, selector: target.selector, marks: looked.marks, notices: [...looked.ended, ...looked.perhaps], refused: looked.refused || looked.denied } };
      }
      // Open only at the last moment is not enough to say so.
      if (late) return { status: status === 'open' ? 'unknown' : status };
    }
  } catch { return { status: 'unknown' }; }
  finally { page.off('response', listen); }
}
