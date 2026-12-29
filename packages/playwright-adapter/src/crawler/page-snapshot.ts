import type { Page } from 'playwright-core';

import { isPlainScreenText, ScreenTexts } from './screen-words.js';

export type ShownKind = 'encabezados' | 'columnas' | 'etiquetas' | 'botones' | 'pestanas' | 'campos';
export interface PageSnapshot {
  /** What the page says about itself. Each text says whether it was visible: a hidden one belongs to a window that nobody opened. */
  shown: Partial<Record<ShownKind, Array<{ text: string; hidden?: true }>>>;
  /** Texts of the screen that QAP did not recognize as its own. They are counted and never written down. */
  unknown?: number;
  /** The screen as it was left, with everything that is not one of those texts or the menu covered. */
  image?: Buffer;
}

const MAX_TEXTS = 60;
const MAX_DATA = 50_000;
/** Parts of an answer that describe the screen and not the records. */
const SCREEN_KEYS = /^(?:cols|columns|columnas|headers|encabezados)$/i;

/** Texts that reached the page as data. What the page shows of them is a record, wherever it puts it. */
export class PageData {
  private readonly texts = new Set<string>();
  private readonly phrases = new Set<string>();
  /** Too much to compare, or an answer of this section that QAP cannot read: only the fixed words of a screen are trusted. */
  unknown = false;

  add(body: string): void {
    if (!body.trim()) return;
    try { this.collect(JSON.parse(body)); } catch { this.unknown = true; }
  }

  collect(root: unknown): void {
    const pending = [root];
    while (pending.length) {
      const value = pending.pop();
      if (typeof value === 'string') {
        const text = value.replace(/\s+/g, ' ').trim().toLowerCase();
        if (text.length < 3 || text.length > 200) continue;
        if (this.texts.size >= MAX_DATA) { this.unknown = true; return; }
        this.texts.add(text);
        if (text.includes(' ')) this.phrases.add(text);
      } else if (Array.isArray(value)) for (const item of value) pending.push(item);
      else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) if (!SCREEN_KEYS.test(key)) pending.push(item);
    }
  }

  has(text: string): boolean {
    const lower = text.toLowerCase();
    if (this.unknown || this.texts.has(lower)) return true;
    // The name and the surname often travel apart.
    const words = lower.split(/[^\p{L}\d]+/u).filter(word => word.length > 2);
    if (words.length > 1 && words.every(word => this.texts.has(word))) return true;
    for (const phrase of this.phrases) if (lower.includes(phrase)) return true;
    return false;
  }
}

/**
 * Runs in the page. `read` lists the texts, `cover` hides everything that is not permitted and keeps hiding what appears later,
 * and `check` counts what is still in sight.
 */
function structure({ mode, permitted }: { mode: 'read' | 'cover' | 'check'; permitted: string[] }) {
  const MENU = 'nav,aside,[role="navigation"],[role="menu"],[role="menubar"],[role="tree"]';
  const menuBlock = (node: Element) => node.matches(MENU) || (/^(?:div|ul|ol|section|header)$/i.test(node.tagName) &&
    /(?:^|[-_\s])(?:menu|sidebar|sidenav|navbar|navigation|drawer)(?:$|[-_\s])/i.test((node.getAttribute('class') ?? '') + ' ' + node.id));
  const WINDOW = 'dialog,[role="dialog"],[role="tabpanel"],.modal,.tab-pane';
  const KINDS: Array<[string, string]> = [
    ['pestanas', '[role="tab"]'],
    ['botones', 'button,[role="button"],a.btn,input[type="submit"],input[type="button"]'],
    ['columnas', 'th,[role="columnheader"]'],
    ['etiquetas', 'label'],
    ['encabezados', 'h1,h2,h3,h4,h5,h6,[role="heading"],legend,caption'],
    ['menu', 'a,button,summary,li,[role="menuitem"],[role="treeitem"]'],
  ];
  const SESSION = /log-?out|sign-?out|salir|cerrar sesi|perfil|profile|mi cuenta|my account/i;
  const flat = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
  const shownText = (el: Element) => flat(el instanceof HTMLInputElement ? el.value : el.textContent);
  const up = (el: Element): Element | null => el.parentElement ?? (el.getRootNode() instanceof ShadowRoot ? (el.getRootNode() as ShadowRoot).host : null);

  /** Rows, the person who is signed in, and blocks that repeat: each one is usually a record. */
  const personal = (el: Element, kind: string): boolean => {
    if (el.closest('td,[role="gridcell"],[role="cell"],[contenteditable=""],[contenteditable="true"],textarea')) return true;
    if (kind === 'columnas') return el.getAttribute('scope') === 'row' || el.getAttribute('role') === 'rowheader' || Array.from(up(el)?.children ?? []).some(node => node.tagName === 'TD');
    for (let at: Element | null = el; at && at !== document.body && at !== document.documentElement; at = up(at)) {
      if (/(?:^|[-_\s])(?:user|usuario|profile|perfil|avatar|account)(?:$|[-_\s])/i.test((at.getAttribute('class') ?? '') + ' ' + at.id) &&
        !at.querySelector('main,[role="main"],table')) return true;
      if (kind !== 'encabezados' || at.matches(WINDOW)) continue;
      const twins = Array.from(up(at)?.children ?? []).filter(node => node.tagName === at.tagName && node.className === at.className &&
        !node.matches(WINDOW) && (node === el || node.querySelector(el.tagName) !== null));
      if (at !== el && twins.length > 1) return true;
    }
    return false;
  };
  const inMenu = (el: Element) => { for (let at: Element | null = el; at; at = up(at)) if (menuBlock(at)) return true; return false; };
  const kindOf = (el: Element): string | undefined => {
    const menu = inMenu(el);
    const kind = menu ? el.matches(KINDS[5][1]) ? 'menu' : undefined : KINDS.slice(0, 5).find(([, selector]) => el.matches(selector))?.[0];
    if (!kind || personal(el, kind)) return undefined;
    if (menu) {
      // The name of the person usually opens the menu that holds their profile and the way out.
      const href = el.getAttribute('href') ?? '';
      const box = el.closest('li,details,.dropdown') ?? up(el);
      if ((!href || href.startsWith('#') || /^javascript:/i.test(href)) && Array.from(box?.querySelectorAll('a,button') ?? [])
        .some(node => SESSION.test(flat(node.textContent) + ' ' + (node.getAttribute('href') ?? '')))) return undefined;
    }
    return kind;
  };
  const visible = (el: Element) => { const style = getComputedStyle(el); return el.getClientRects().length > 0 && style.visibility !== 'hidden' && style.opacity !== '0'; };
  const roots = (): Array<Document | ShadowRoot> => {
    const found: Array<Document | ShadowRoot> = [document];
    for (const root of found) for (const el of Array.from(root.querySelectorAll('*'))) if (el.shadowRoot) found.push(el.shadowRoot);
    return found;
  };
  // An item of the menu does not lend its name to the submenu that it contains, nor a label to the options of its field.
  const ownTexts = (el: Element, kind: string): Node[] => Array.from(el.childNodes).flatMap(function read(node: Node): Node[] {
    return node instanceof Element && node.matches('select,datalist,textarea,script,style,template' + (kind === 'menu' ? ',ul,ol,[role="menu"],[role="group"]' : '')) ? [] : node.nodeType === Node.TEXT_NODE ? [node] : Array.from(node.childNodes).flatMap(read);
  });
  const ownText = (el: Element, kind: string): string => el instanceof HTMLInputElement ? flat(el.value) : flat(ownTexts(el, kind).map(node => node.textContent + ' ').join(''));

  const texts: Array<{ kind: string; text: string; hidden: boolean }> = [];
  if (mode === 'read') {
    for (const root of roots()) {
      // What the page wrote in its rows is data as well, also when no answer brought it.
      for (const el of Array.from(root.querySelectorAll('td,[role="gridcell"],[role="cell"]')).slice(0, 5000)) texts.push({ kind: 'dato', text: shownText(el), hidden: false });
      for (const el of Array.from(root.querySelectorAll(KINDS.map(([, selector]) => selector).join(','))).slice(0, 4000)) {
        const kind = kindOf(el);
        if (kind) texts.push({ kind, text: ownText(el, kind), hidden: !visible(el) });
      }
      for (const el of Array.from(root.querySelectorAll('input[placeholder],textarea[placeholder]')).slice(0, 500)) {
        texts.push({ kind: 'campos', text: flat(el.getAttribute('placeholder')), hidden: !visible(el) });
      }
    }
    return texts;
  }

  const allowed = new Set(permitted);
  /** A text stays only if it is part of the name that was read and permitted. What the element also holds was never looked at. */
  const keeps = (node: Node): boolean => {
    for (let el: Element | null = node.parentElement ?? (node.getRootNode() as ShadowRoot).host ?? null; el; el = up(el)) {
      const kind = kindOf(el);
      if (kind) return ownTexts(el, kind).includes(node) && allowed.has(kind + ':' + ownText(el, kind));
    }
    return false;
  };
  let left = 20_000;
  // Always the same length: it does not tell how long a name or an amount is.
  const BLOCK = '██████';
  const small = (el: Element) => { const box = el.getBoundingClientRect(); return box.width <= 32 && box.height <= 32; };
  const painted = (el: Element) => ['::before', '::after'].some(part => /[\p{L}\d]{2,}/u.test(getComputedStyle(el, part).content.replace(/^(?:none|normal)$/, '')));
  const cover = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const parent = node.parentElement;
      const data = node.textContent ?? '';
      if (/[^\s█]/.test(data) && !(parent && /^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parent.tagName)) && !keeps(node)) node.textContent = BLOCK;
      return;
    }
    if (node instanceof Element) {
      if (node.getAttribute('placeholder') && !allowed.has('campos:' + flat(node.getAttribute('placeholder')))) node.setAttribute('placeholder', '');
      if (node instanceof HTMLInputElement && /^(?:submit|button|reset)$/.test(node.type) && kindOf(node) && allowed.has('botones:' + shownText(node))) node.setAttribute('data-qap-shown', '');
      // Text painted by the style sheet, and components whose content cannot be read.
      if (painted(node)) node.setAttribute('data-qap-covered', '');
      // A drawing may be a signature or a code to scan. Only small icons are shown.
      if (node.tagName.toLowerCase() === 'svg' && small(node)) node.setAttribute('data-qap-icon', '');
      if (node.shadowRoot) watch(node.shadowRoot);
    }
    for (const child of Array.from(node.childNodes)) cover(child);
  };
  const HIDDEN = 'img,picture,video,canvas,iframe,frame,object,embed,svg:not([data-qap-icon]),svg:not([data-qap-icon]) *,svg text,svg image,script,style,noscript,template';
  const FIELDS = 'input:not([data-qap-shown]),textarea,select,option,optgroup';
  // Stronger than any rule of the page, also one marked as important. The check finds what still wins.
  const STRONG = ':not(#qap#qap#qap#qap)';
  const strong = (list: string, after = '') => list.split(',').map(item => item.replace(/^(.*?)( \*)?$/, `$1${STRONG}$2`) + after).join(',');
  const css = `${strong(HIDDEN)}{visibility:hidden!important}
    ${strong('*')},${strong('*', '::before')},${strong('*', '::after')},${strong('*', '::backdrop')}{background-image:none!important;border-image:none!important;list-style-image:none!important}
    ${strong('*')}{content:normal!important}
    ${strong('[data-qap-covered]', '::before')},${strong('[data-qap-covered]', '::after')}{content:""!important}
    ${strong('*', '::marker')}{color:transparent!important}
    ${strong(FIELDS)}{color:transparent!important;-webkit-text-fill-color:transparent!important;-webkit-text-stroke:0!important;text-shadow:none!important}
    ${strong('*', '::placeholder')}{color:#777!important;-webkit-text-fill-color:#777!important}`;
  const watched = new Set<Node>();
  function watch(root: Document | ShadowRoot) {
    if (watched.has(root)) return;
    watched.add(root);
    // The policy of the system may forbid a style element, but not this.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    // It runs before the next paint, so a text that arrives late is never drawn.
    new MutationObserver((changes, observer) => {
      // A page that keeps writing its text back would never end. The check finds it afterwards.
      if ((left -= changes.length) < 0) { observer.disconnect(); return; }
      for (const { target } of changes) cover(target);
    })
      .observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['placeholder', 'value', 'class'] });
    cover(root);
  }
  if (mode === 'cover') { watch(document); return texts; }
  const seen = (el: Element) => getComputedStyle(el).visibility === 'visible' && el.getClientRects().length > 0;
  const clear = (color: string) => /^(?:rgba\(0, 0, 0, 0\)|transparent)$/.test(color);
  const picture = (style: CSSStyleDeclaration) => /url\(|image|cross-fade|paint\(/.test(style.backgroundImage + style.borderImageSource + style.listStyleImage + style.content);
  for (const root of roots()) {
    const inSight = Array.from(root.querySelectorAll(HIDDEN)).some(seen) || Array.from(root.querySelectorAll('svg')).some(el => seen(el) && !small(el)) ||
      Array.from(root.querySelectorAll(FIELDS)).some(el => { const style = getComputedStyle(el); return seen(el) && (!clear(style.webkitTextFillColor) || style.textShadow !== 'none' || parseFloat(style.webkitTextStrokeWidth) > 0); }) ||
      Array.from(root.querySelectorAll('*')).some(el => seen(el) && (painted(el) || [undefined, '::before', '::after'].some(part => picture(getComputedStyle(el, part))) ||
        (getComputedStyle(el).display === 'list-item' && !clear(getComputedStyle(el, '::marker').color))));
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let text = inSight;
    while (!text && walker.nextNode()) {
      const node = walker.currentNode;
      const parent = node.parentElement;
      text = /[^\s█]/.test(node.textContent ?? '') && !(parent && (/^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parent.tagName) || !seen(parent))) && !keeps(node);
    }
    if (text) { texts.push({ kind: 'a_la_vista', text: '', hidden: false }); break; }
  }
  return texts;
}

interface DomNode { shadowRoots?: Array<DomNode & { shadowRootType?: string }>; children?: DomNode[]; contentDocument?: DomNode }
/** A closed component draws content that nobody outside can read or cover. */
function hasClosedPart(root: DomNode): boolean {
  const pending = [root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    // The browser builds its own controls this way ("user-agent"); those are fields and they are covered as such.
    if (node.shadowRoots?.some(shadow => shadow.shadowRootType === 'closed')) return true;
    pending.push(...node.shadowRoots ?? [], ...node.children ?? []);
  }
  return false;
}

/** Last look at the page: it is left covered and is of no use afterwards. */
export async function takeSnapshot(page: Page, data: PageData, redact: (text: string) => string, timeout: number, system = new ScreenTexts()): Promise<PageSnapshot> {
  // The browser runs the source of the function, and some builds wrap names with this helper.
  await page.evaluate('globalThis.__name ??= value => value');
  const read = await page.evaluate(structure, { mode: 'read' as const, permitted: [] });
  data.collect(read.filter(({ kind }) => kind === 'dato').map(({ text }) => text));
  // Only what is known to be of the screen is shown. Anything else may be a record, wherever it is, also in the menu.
  const found = read.filter(({ kind, text }) => kind !== 'dato' && redact(text) === text && (isPlainScreenText(text) || (system.has(text) && !data.has(text))));
  const unknown = new Set(read.filter(item => !['dato', 'menu'].includes(item.kind) && item.text && !found.includes(item)).map(({ text }) => text)).size;
  const shown: PageSnapshot['shown'] = {};
  for (const { kind, text, hidden } of found) {
    if (kind === 'menu') continue;
    const list = shown[kind as ShownKind] ??= [];
    const known = list.find(item => item.text === text);
    if (known) { if (!hidden) delete known.hidden; } else if (list.length < MAX_TEXTS) list.push({ text, ...(hidden ? { hidden: true } : {}) });
  }
  const rest = unknown ? { unknown } : {};
  const permitted = [...new Set(found.map(({ kind, text }) => kind + ':' + text))];
  try {
    await page.evaluate(structure, { mode: 'cover' as const, permitted });
    const image = await page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide', timeout });
    // The image is kept only if nothing was left in sight.
    if ((await page.evaluate(structure, { mode: 'check' as const, permitted })).length) return { shown, ...rest };
    const session = await page.context().newCDPSession(page);
    const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
    await session.detach();
    return hasClosedPart(root) ? { shown, ...rest } : { shown, ...rest, image };
  } catch { return { shown, ...rest }; }
}
