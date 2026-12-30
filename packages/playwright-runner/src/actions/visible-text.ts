/// <reference lib="dom" />
import type { Locator } from 'playwright-core';

import { figureIsWhole, hasFigureAtEdge, isAnotherFigure } from './figure-context.js';

/** The case is neither good nor a defect. The message is all that is told: it never copies what the screen shows. */
export class NoVerdict extends Error {}
/** A saved case that was approved when any piece of a text was enough. It does not fail and it is not good either: the person has to say. */
export const RULE_IN_DOUBT = 'Sin veredicto: lo esperado no está a la vista como texto completo, pero la comparación con la que se aprobó este caso lo daba por bueno. Confirma la regla de este caso.';
export class RuleInDoubt extends NoVerdict {
  constructor() { super(RULE_IN_DOUBT); }
}
export const FIGURE_IN_DOUBT = 'Sin veredicto: la cifra aparece junto a algo que puede cambiarla. Escribe el texto completo o elige un elemento más preciso.';
export const TEXT_TOO_LONG = 'Sin veredicto: el elemento tiene demasiado texto para compararlo. Elige un elemento más preciso.';
/** Characters. The comparison looks around each time that a figure appears, so a very long text would stop the run for seconds. */
export const MAX_TEXT = 100_000;

const lined = (text: string) => text.normalize('NFC').replace(/[\p{Cf}\uFE00-\uFE0F]/gu, '').replace(/\s+/g, gap => (gap.includes('\n') ? '\n' : ' ')).trim();
const plain = (text: string) => lined(text).replace(/\n/g, ' ');
/** What is looked at on each side of a figure. Where it is cut goes a mark that is not known to be harmless. */
const AROUND = 400, CUT = '\uFFFD';
/** A letter with its accents, a digit or the line that joins them. `\b` would take «ñ» or «ó» for the end of a word. */
const WORD = /[\p{L}\p{M}\p{N}_]/u;

export const sameText = (text: string, expected: string): boolean => plain(text) === plain(expected);

/**
 * Whether the text is there with its words and its figures complete: «activo» is not in «inactivo», nor «100» in «1,100», «100.50» or «-100».
 * «$1,100» is in «$1,100.00»: cents in zero do not change the amount. A figure next to something that may change it is a doubt.
 */
export function findWholeText(text: string, expected: string): 'yes' | 'no' | 'doubt' {
  if (text.length > MAX_TEXT) throw new NoVerdict(TEXT_TOO_LONG);
  // Both have the same length: the second one keeps where each line ends.
  const lines = lined(text), shown = lines.replace(/\n/g, ' '), wanted = plain(expected);
  if (!wanted) return 'no';
  let answer: 'no' | 'doubt' = 'no';
  const first = String.fromCodePoint(wanted.codePointAt(0)!), last = [...wanted].at(-1)!;
  for (let at = shown.indexOf(wanted); at >= 0; at = shown.indexOf(wanted, at + 1)) {
    const end = at + wanted.length;
    const before = (at > AROUND ? CUT : '') + lines.slice(Math.max(0, at - AROUND), at), after = lines.slice(end, end + AROUND) + (lines.length > end + AROUND ? CUT : '');
    const cutBefore = WORD.test(first) && WORD.test([...before.slice(-2)].at(-1) ?? ''), cutAfter = WORD.test(last) && WORD.test([...after.slice(0, 2)][0] ?? '');
    if (!cutBefore && !cutAfter && figureIsWhole(before, after, wanted)) return 'yes';
    // «inactivo» is another word, while the «K» of «100K» is next to a figure.
    const otherWord = (cutBefore && !/\p{N}/u.test(first)) || (cutAfter && !/\p{N}/u.test(last));
    if (!otherWord && hasFigureAtEdge(wanted) && !isAnotherFigure(before, after, wanted)) answer = 'doubt';
  }
  return answer;
}
export const hasWholeText = (text: string, expected: string): boolean => findWholeText(text, expected) === 'yes';

/**
 * The text of an element that a person can see. It is written as in the code of the page, like the exploration reads it: a style may show it
 * in capitals. It does not notice a text of the same colour as what is behind it, nor one that another element covers.
 */
export async function readVisibleText(locator: Locator): Promise<string> {
  const text = await locator.evaluate(visibleText, MAX_TEXT);
  if (text === null || text.length > MAX_TEXT) throw new NoVerdict(TEXT_TOO_LONG);
  return text;
}

/** It runs in the page. */
const visibleText = (root: Element, max: number): string | null => {
  const clear = new Map<Element, boolean>();
  /** Neither transparent nor kept in a box where nothing fits, which is how a text only for screen readers is hidden. */
  const shows = (element: Element | null): boolean => {
    if (!element) return true;
    const known = clear.get(element);
    if (known !== undefined) return known;
    const style = getComputedStyle(element), box = element.getBoundingClientRect();
    const closed = style.display !== 'contents' && style.display !== 'inline' && (style.overflowX !== 'visible' || style.overflowY !== 'visible' || style.clipPath !== 'none' || style.clip !== 'auto') &&
      (box.width <= 1 || box.height <= 1);
    const answer = style.opacity !== '0' && !closed && !/^inset\((?:50|100)%/.test(style.clipPath) && shows(element.parentElement ?? (element.getRootNode() as Partial<ShadowRoot>).host ?? null);
    clear.set(element, answer);
    return answer;
  };
  /** The box that holds the lines of a text. A line that ends for lack of room is not another line. */
  const blockOf = (element: Element): Element => {
    let at = element;
    while (at !== root && at.parentElement && /^(?:inline|contents)/.test(getComputedStyle(at).display)) at = at.parentElement;
    return at;
  };
  /** A style may write the sign of an amount, or its scale, before or after the text. Other ornaments are left out. */
  const styled = (element: Element, side: '::before' | '::after'): string => {
    const style = getComputedStyle(element, side), written = /^"((?:[^"\\]|\\.)*)"/.exec(style.content)?.[1] ?? '';
    return style.display !== 'none' && style.visibility === 'visible' && style.opacity !== '0' && /[\p{N}\p{Pd}\u2212()%]|^\s*(?:[kmb]|mil\p{L}*|cr|db|dr)\.?\s*$/iu.test(written) ? written : '';
  };
  const open: Element[] = [];
  const leave = (until: Element | null) => {
    while (open.length && !(until && open[open.length - 1].contains(until))) text += styled(open.pop()!, '::after');
  };
  let text = '';
  let last: DOMRect | undefined, block: Element | undefined, broken = false;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(), nodes = 0; node; node = walker.nextNode()) {
    if (++nodes > max || text.length > max) return null;
    if (node.nodeName === 'BR') broken = true;
    if (node.nodeType !== Node.TEXT_NODE) continue;
    const raw = node.nodeValue ?? '', parent = node.parentElement;
    const data = parent && /^(?:pre|break)/.test(getComputedStyle(parent).whiteSpace) ? raw : raw.replace(/\s+/g, ' ');
    if (!data.trim() || !parent || /^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE)$/.test(parent.tagName)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const boxes = [...range.getClientRects()].filter(box => box.width > 0 && box.height > 0);
    const style = getComputedStyle(parent);
    if (!boxes.length || style.visibility !== 'visible' || parseFloat(style.fontSize) === 0 || !shows(parent)) continue;
    // Out of the page on the side where nobody can scroll to it.
    if (boxes.every(box => box.right + scrollX <= 0 || box.bottom + scrollY <= 0)) continue;
    // Two pieces that touch are read as one word: «in» and «activo» are not «activo».
    const touches = last && boxes[0].top < last.bottom && boxes[0].bottom > last.top && Math.abs(boxes[0].left - last.right) <= 1;
    const own = blockOf(parent), below = last && boxes[0].top >= last.bottom - 1;
    leave(parent);
    text += touches ? '' : below && (broken || own !== block) ? '\n' : ' ';
    const inside: Element[] = [];
    for (let at: Element | null = parent; at && !open.includes(at); at = at === root ? null : at.parentElement) inside.unshift(at);
    for (const element of inside) text += styled(element, '::before');
    open.push(...inside);
    text += data;
    broken = false;
    block = own;
    last = boxes[boxes.length - 1];
  }
  leave(null);
  return text;
};
