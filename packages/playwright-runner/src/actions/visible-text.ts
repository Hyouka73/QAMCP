/// <reference lib="dom" />
import type { Locator } from 'playwright-core';

/** A saved case that was approved when any piece of a text was enough. It does not fail and it is not good either: the person has to say. */
export const RULE_IN_DOUBT = 'Sin veredicto: lo esperado no está a la vista como texto completo, pero la comparación con la que se aprobó este caso lo daba por bueno. Confirma la regla de este caso.';
export class RuleInDoubt extends Error {
  constructor() { super(RULE_IN_DOUBT); }
}

const plain = (text: string) => text.normalize('NFC').replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
/** A letter with its accents, a digit or the line that joins them. `\b` would take «ñ» or «ó» for the end of a word. */
const WORD = /[\p{L}\p{M}\p{N}_]/u;

/** Any line that may be a sign, and what may stand between it and the figure: spaces and the currency, in any order. */
const DASH = '[\\p{Pd}\\u2212\\u207B\\u208B\\u02D7\\u2796]', MONEY = '(?:\\s|\\p{Sc}|\\p{L}{1,3}\\.?){0,5}', TICK = "['’‘´`ʼ′]";
const AMOUNT = /^(?:\p{L}{1,3}\.?\s?)?\p{Sc}?\s?\d/u;
const SIGNED = new RegExp(`^(?:${DASH}|\\()`, 'u');
const SIGN_BEFORE = new RegExp(`(?:${DASH}|\\p{Ps})${MONEY}$|${TICK}\\s?$|[.,]$`, 'u');
const ENDS_IN_FIGURE = /\d\s?(?:%|\p{Sc}|\p{L}{1,3})?$/u;
/** «CR-20451 - Ana» is a number of a record and then a name. Without spaces, it is another record. */
const RECORD = /[\p{L}\p{N}][-/:]\d+$/u;
const CENTS = '(?:\\.0+)?', SIGN_AFTER = new RegExp(`^${CENTS}[.,]?(?:${MONEY}${DASH}|${TICK})`, 'u'), JOINED_AFTER = new RegExp(`^${DASH}|^${TICK}`, 'u'), CLOSED_AFTER = new RegExp(`^${CENTS}${MONEY}\\p{Pe}`, 'u');

export const sameText = (text: string, expected: string): boolean => plain(text) === plain(expected);

/**
 * Whether the text is there with its words and its figures complete: «activo» is not in «inactivo», nor «100» in «1,100», «100.50» or «-100».
 * «$1,100» is in «$1,100.00»: cents in zero do not change the amount. A figure next to a parenthesis, a dash or an apostrophe may be a
 * negative or a piece of a longer one, so it is not good unless it was expected written that way: failing by mistake is better.
 */
export function hasWholeText(text: string, expected: string): boolean {
  const shown = plain(text), wanted = plain(expected);
  if (!wanted) return false;
  const first = String.fromCodePoint(wanted.codePointAt(0)!), last = [...wanted].at(-1)!;
  const amount = AMOUNT.test(wanted), signed = SIGNED.test(wanted), figure = ENDS_IN_FIGURE.test(wanted), record = RECORD.test(wanted);
  for (let at = shown.indexOf(wanted); at >= 0; at = shown.indexOf(wanted, at + 1)) {
    const before = shown.slice(0, at), after = shown.slice(at + wanted.length);
    const cutBefore = WORD.test(first) && WORD.test([...before].at(-1) ?? '');
    const cutAfter = WORD.test(last) && WORD.test([...after][0] ?? '');
    const near = before.slice(-24), next = after.slice(0, 24);
    const partOfFigure = (amount && (SIGN_BEFORE.test(near) || CLOSED_AFTER.test(next))) ||
      (signed && /\d/.test(wanted) && (/[\p{N}]$/u.test(near) || SIGN_BEFORE.test(near))) ||
      (figure && (record ? JOINED_AFTER : SIGN_AFTER).test(next)) || (/\d.*[^\p{L}\p{N}]$/u.test(wanted) && /^\d/.test(next)) ||
      (/\d$/.test(last) && (/^,\d/.test(after) || (/^\.\d/.test(after) && !(/^\.0+(?![\d.,]*\d)/.test(after) && !/\.\d*$/.test(wanted)))));
    if (!cutBefore && !cutAfter && !partOfFigure) return true;
  }
  return false;
}

/**
 * The text of an element that a person can see. It is written as in the code of the page, like the exploration reads it: a style may show it
 * in capitals. It does not notice a text of the same colour as what is behind it, nor one that another element covers.
 */
export const readVisibleText = (locator: Locator): Promise<string> => locator.evaluate(root => {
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
  let text = '';
  let last: DOMRect | undefined;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const data = node.nodeValue ?? '', parent = node.parentElement;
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
    text += (touches ? '' : ' ') + data;
    last = boxes[boxes.length - 1];
  }
  return text;
});
