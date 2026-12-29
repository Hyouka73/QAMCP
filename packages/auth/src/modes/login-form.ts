/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { Locator, Page } from 'playwright-core';

// What a person checks before sending a password: nothing is over the form, nobody asks for a proof of being human,
// and the button is the one that signs in. QAP and scripts/qap-first-pass-watch.mjs share it.

/** A greeting that closes by itself has this time to leave. */
export const NOTICE_WAIT_MS = 20_000;

export interface LoginNotice {
  text: string;
  /** It holds a box, a field or a frame: it asks for something, so waiting is of no use. */
  asks: boolean;
}

/** Runs in the page, on a field or on the button: what lies over it. */
function noticeOver(target: Element): LoginNotice | null {
  const up = (node: Element): Element | null => node.parentElement ?? (node.getRootNode() as ShadowRoot).host ?? null;
  const within = (node: Element | null, ancestor: Element) => {
    for (let item = node; item; item = up(item)) if (item === ancestor) return true;
    return false;
  };
  const describe = (node: Element): LoginNotice => {
    const asking = 'input:not([type=hidden]), select, textarea, iframe, frame, object, embed, [contenteditable=true], [role=checkbox], [role=switch]';
    return { text: ((node as HTMLElement).innerText ?? node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 400),
      asks: node.matches(asking) || Boolean(node.querySelector(asking)) };
  };
  target.scrollIntoView({ block: 'center', behavior: 'instant' });
  const box = target.getBoundingClientRect();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  let hit = document.elementFromPoint(x, y);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  if (hit && !within(hit, target) && !within(target, hit) && hit.closest('label')?.control !== target) {
    let top = hit;
    for (let next = up(top); next && !within(target, next); next = up(top)) top = next;
    const cover = top.getBoundingClientRect();
    // An icon or a label drawn on a field is part of it.
    const drawn = target.matches('input') && !target.matches('[type=submit], [type=image]') &&
      cover.width <= box.width + 40 && cover.height <= box.height + 40;
    if (!drawn) return describe(top);
  }
  for (const modal of document.querySelectorAll('dialog[open], [aria-modal=true], [role=alertdialog]')) {
    const { width, height } = modal.getBoundingClientRect();
    if (width && height && modal.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !within(target, modal)) return describe(modal);
  }
  return null;
}

/** Waits until nothing is over the form. Returns the notice that stays, or that asks for something. It never closes one. */
export async function waitForClearForm(page: Page, targets: readonly Locator[], timeoutMs: number): Promise<LoginNotice | undefined> {
  for (const deadline = Date.now() + timeoutMs; ;) {
    let notice: LoginNotice | null = null;
    for (const target of targets) notice ??= await target.evaluate(noticeOver, undefined, { timeout: 5_000 });
    if (!notice) return undefined;
    if (notice.asks || Date.now() >= deadline) return notice;
    await page.waitForTimeout(200);
  }
}

const CHALLENGE_WORDS = ['captcha', 'turnstile', 'arkose', 'funcaptcha', 'geetest', 'challenge', 'datadome', 'perimeterx'];
const VISIBLE_CHALLENGES = [
  'input[autocomplete="one-time-code"]', 'input[name="otp"]', 'input[name="totp"]', '[data-sitekey]', '[data-captcha]',
  ...CHALLENGE_WORDS.flatMap(word => ['src', 'title', 'name', 'id'].map(name => `iframe[${name}*="${word}" i]`)),
  ...['img', 'canvas', 'input', 'div', 'svg'].flatMap(tag => ['id', 'class', 'name', 'src', 'alt', 'placeholder', 'aria-label']
    .map(name => `${tag}[${name}*="captcha" i]`)),
].join(', ');
// These draw themselves where a selector does not reach.
const HIDDEN_CHALLENGES = '.g-recaptcha, .h-captcha, .cf-turnstile, [name="cf-turnstile-response"]';

/** Runs in the page, on the password field: a proof of being human that does not say its name. */
function unnamedChallenge(password: Element, filled: boolean): boolean {
  let scope: Element | null = (password as HTMLInputElement).form;
  for (let node = password.parentElement; !scope && node; node = node.parentElement) {
    if (node.querySelector('button, input[type=submit], [role=button]')) scope = node;
  }
  scope ??= document.body;
  const shown = (element: Element, size: number) => {
    const box = element.getBoundingClientRect();
    return box.width >= size && box.height >= size && box.right > 0 && box.bottom + window.scrollY > 0 &&
      element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !element.closest('[aria-hidden=true]');
  };
  const floats = (element: Element) => {
    for (let node: Element | null = element; node; node = node.parentElement) if (getComputedStyle(node).position === 'fixed') return true;
    return false;
  };
  const text = (scope as HTMLElement).innerText + ' ' + [...scope.querySelectorAll('input, img')]
    .map(item => (item.getAttribute('placeholder') ?? '') + ' ' + (item.getAttribute('alt') ?? '')).join(' ');
  if (/no soy un robot|eres humano|not a robot|(?:are|you're) (?:you )?human|c[oó]digo de (?:seguridad|verificaci[oó]n|la imagen)|(?:security|verification) code|(?:letras|caracteres|n[uú]meros|texto) (?:de|que (?:ves|aparecen) en) la imagen|(?:characters|letters|text) (?:in|from) the image|cu[aá]nto es\b|resuelve (?:la|el)\b/i
    .test(text)) return true;
  if ([...scope.querySelectorAll('canvas')].some(item => shown(item, 30))) return true;
  // A chat button floats, and the Google button only offers another way in. Any other frame next to the form could be asking for something.
  if ([...document.querySelectorAll('iframe')].some(item => shown(item, 30) && (scope.contains(item) || !floats(item)) &&
    !/^https:\/\/accounts\.google\.com\/gsi\/button/.test(item.src))) return true;
  // A field that nobody told QAP how to fill: sending without it would waste an attempt.
  return filled && [...scope.querySelectorAll<HTMLInputElement>('input')].some(item =>
    ['text', 'tel', 'number', 'email', 'search'].includes(item.type) && !item.value && !item.disabled && !item.readOnly &&
    item.tabIndex >= 0 && shown(item, 8));
}

/** `filled` is for the last look, when the account and the password are already written. */
export async function hasLoginChallenge(page: Page, password: Locator, filled: boolean, extraSelector?: string): Promise<boolean> {
  return await page.locator(VISIBLE_CHALLENGES + (extraSelector ? ', ' + extraSelector : '')).filter({ visible: true }).count() > 0 ||
    await page.locator(HIDDEN_CHALLENGES).count() > 0 ||
    (await password.count() > 0 && await password.evaluate(unnamedChallenge, filled, { timeout: 2_000 }));
}

/** A form to choose another password, which some systems show after accepting the current one. */
export async function asksNewPassword(page: Page): Promise<boolean> {
  const fields = page.locator('input[type="password"]').filter({ visible: true });
  if (await fields.count() > 1) return true;
  return await page.locator('input[type="password"]:is([autocomplete="new-password"], [name*="new" i], [name*="nueva" i], [id*="nueva" i])').filter({ visible: true }).count() > 0;
}

const OTHER_BUTTON = /olvid|forgot|recuper|recover|restablec|reset|regist|crear|create|sign ?up|idioma|language|espa[nñ]ol|english|portugu|^\s*(?:ver|mostrar|show|es|en|pt)\b|google|facebook|microsoft|apple|github|\bsso\b|c[oó]digo|\bcode\b|invitad|guest|cancel|cerrar|close|ayuda|help/i;
const SIGN_IN_BUTTON = /inici(?:ar|a|o)(?: de)? sesi[oó]n|\b(?:entrar|entra|ingresar|ingresa|acceder|accede|acceso)\b|log ?in|log ?on|sign ?in/i;
const NEXT_BUTTON = /continuar|continue|siguiente|next|enviar|submit|aceptar|\bok\b/i;

/** The button that signs in. `undefined`: there is none yet. `'unclear'`: there are several and none says so. */
export async function findSignInButton(scope: Page | Locator): Promise<{ button: Locator; name: string } | 'unclear' | undefined> {
  const names = (list: Locator) => list.evaluateAll(items => items.map(item => ((item as HTMLElement).innerText?.trim() || item.getAttribute('value') ||
    item.getAttribute('aria-label') || item.getAttribute('title') || item.getAttribute('alt') || '').replace(/\s+/g, ' ').trim()));
  const choose = (list: Locator, labels: string[], onlyNamed: boolean) => {
    const own = labels.map((name, index) => ({ name, index })).filter(item => !OTHER_BUTTON.test(item.name));
    const sign = own.filter(item => SIGN_IN_BUTTON.test(item.name));
    const next = own.filter(item => NEXT_BUTTON.test(item.name));
    const best = sign.length ? sign : onlyNamed ? [] : next.length ? next : own;
    if (!best.length) return undefined;
    return best.every(item => item.name === best[0].name) && (best[0].name || best.length === 1)
      ? { button: list.nth(best[0].index), name: best[0].name } : 'unclear' as const;
  };
  const sending = scope.locator('button[type="submit"], button:not([type]), input[type="submit"], input[type="image"]').filter({ visible: true });
  const labels = await names(sending);
  const chosen = choose(sending, labels, false);
  if (chosen) return chosen;
  const others = scope.locator('button[type="button"], input[type="button"], [role="button"]').filter({ visible: true });
  return choose(others, await names(others), true) ?? (labels.length ? 'unclear' : undefined);
}

export interface SentRequest { url: string; method: string; body?: string; document: boolean }

/** Lets the password leave once, and only after `arm`. The caller asks `refuses` for every request before it reaches the network. */
export function singlePasswordSend(password: string, username?: string): {
  arm: () => void;
  refuses: (request: SentRequest) => boolean;
  /** A second attempt was stopped, so a form still on screen says nothing about the password. */
  repeated: () => boolean;
} {
  const forms = [...new Set([password, encodeURIComponent(password), new URLSearchParams({ p: password }).toString().slice(2),
    JSON.stringify(password).slice(1, -1), Buffer.from(password).toString('base64').replace(/=+$/, '')])];
  const sameAsAccount = username?.toLowerCase() === password.toLowerCase();
  const carries = (text: string) => forms.some(form => text.includes(form) &&
    // An account with its own name as password: the name alone is not the password.
    (!sameAsAccount || text.split(form).length > 2 || /pass|pwd|clave|contrase|secret/i.test(text)));
  let armed = false;
  let used = false;
  let repeated = false;
  const recent = new Map<string, number>();
  return {
    arm() { armed = true; },
    repeated: () => repeated,
    refuses({ url, method, body = '', document }) {
      if (carries(url + '\n' + body)) {
        if (!armed) return true;
        if (used) return repeated = true;
        used = true;
        return false;
      }
      if (!armed || ['GET', 'HEAD', 'OPTIONS'].includes(method)) return false;
      // The page may send a digest instead of the password: the same request again, at once or as a form, is a second attempt.
      const key = method + ' ' + url + '\n' + body;
      const before = recent.get(key);
      recent.set(key, Date.now());
      if (before === undefined || (!document && Date.now() - before >= 2_000)) return false;
      return repeated = true;
    },
  };
}
