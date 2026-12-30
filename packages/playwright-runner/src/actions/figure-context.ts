/**
 * Whether what surrounds a figure leaves it as it was expected. It does not look for what is wrong: only what is known to be harmless
 * is accepted, so a way of writing a negative, a piece or another scale that nobody thought of makes the check fail, and not pass.
 */
const DASH = '[\\p{Pd}\\u2212\\u207B\\u208B\\u02D7\\u2796]';
const words = (list: string) => new Set(list.split(' '));
const PESOS = '(?:\\$|MXN|MXP|MX|M\\.\\s?N\\.|MN|pesos?)';
const FOREIGN = words('usd us eur cad gbp jpy chf cny brl cop ars clp pen gtq uy uyu dólar dólares dolar dolares dlls dls dll euro euros libras yenes udi udis uma umas vsm');
const NEGATIVE = words('menos minus neg negativo negativa negativos negativas contra resta restar deb cred');
const SCALE = words('mil miles millar millares millón millones millon mill mills billón billones billon mdp mmdp mdd mmdd cientos centenas decenas centavo centavos cts ctvs ctv medio media thousand million millions billion hundred');
const RATIO = words('porciento puntos pts bps veces');
/** A short word may be a unit or a side of an account, such as «K», «M», «CR» or «DB». These are not. */
const SHORT = words('a al de el en es la le lo me mi no o si sí se su te tu un y ya u id');

const lower = (text: string) => text.toLocaleLowerCase('es');
const harmless = (word: string) => { const name = lower(word); return !(FOREIGN.has(name) || NEGATIVE.has(name) || SCALE.has(name)) && (name.length > 2 || SHORT.has(name)); };
/** «(en total)» explains; «(-)», «(CR)» or «(20.00)» change what is next to them. */
const explains = (inside: string) => { const found = inside.match(/\p{L}[\p{L}\p{M}]*/gu) ?? []; return found.length > 0 && found.every(harmless) && !new RegExp(DASH, 'u').test(inside); };
/** The words between this figure and the next one, on one side. */
const changesFurther = (text: string, take: (found: string[]) => string[]) => new RegExp(`\\(\\s*${DASH}\\s*\\)`, 'u').test(text) ||
  take(text.match(/\p{L}[\p{L}\p{M}]*/gu) ?? []).some(word => NEGATIVE.has(lower(word)) || /^mill?(?:es|ones|ón|on)$/u.test(lower(word)));

/** What is expected begins, or ends, in a figure: only signs, a currency or a unit are outside of it. */
const START = /^(?:[^\p{L}\p{N}]|(?<!\p{L})(?:\p{L}{1,3}|pesos?)(?!\p{L}))*\p{N}/iu;
const END = /\p{N}(?:[^\p{L}\p{N}]|(?<!\p{L})(?:\p{L}{1,3}|pesos?)(?!\p{L}))*$/iu;
/** «100 y medio», «100 pesos con 50 centavos», «100 con 50/100». */
const GOES_ON = new RegExp(`^\\s*(?:${PESOS}\\s*)*(?:con|y|punto|coma)\\s+(?:\\p{L}+\\s+){0,3}(?:\\d|medi[oa]|cuarto|terci|centavo|c[ -]?ts|ctv)`, 'iu');
/** «CR-20451», «30/12/2026» or «10:30»: not an amount, unless what goes before the line is a currency. */
const RECORD = new RegExp(`(?:^|[^\\p{L}\\p{M}\\d])(?!${PESOS}|usd?${DASH}|(?:eur|cad|gbp)${DASH})[\\p{L}\\p{M}\\d]+(?:${DASH}|[/:])[\\d/:-]*\\d$`, 'iu');
const DECIMALS = /\.\d+$/;
/** An amount with cents, a date, an hour or a long number does not go on after a space. */
const CLOSED_NUMBER = /(?:\d\.\d{2}|\d{4,}|\d{1,2}([/-])\d{1,2}\1\d{2,4}|(?<!\d)\d{1,2}:\d{2})$/u;

function cleanBefore(before: string, wanted: string): boolean {
  const digitFirst = /^\d/.test(wanted), glued = !/\s$/.test(before);
  let rest = before.trimEnd();
  if (/^\p{Sc}/u.test(wanted) && glued && /[\p{L}\p{Sc}]$/u.test(rest)) return false;
  if (changesFurther(rest.slice(-60).replace(/^.*\d/u, ''), found => found.slice(-4))) return false;
  for (let first = true; rest; first = false) {
    const currency = new RegExp(`(?<![\\p{L}\\p{M}])${PESOS}$|\\$$`, 'iu').exec(rest);
    if (currency) {
      const next = rest.slice(0, currency.index);
      // «US$».
      if (currency[0] === '$' && /\p{L}$/u.test(next) && !/(?<!\p{L})MXN?$/iu.test(next)) return false;
      if (/\p{N}$/u.test(next)) return false;
      rest = next.trimEnd();
      continue;
    }
    const tight = first && glued;
    const mark = tight ? /[:;#+=|«“"]$/u.exec(rest) : /[:;#+=|«“"•·*]$/u.exec(rest);
    if (mark) {
      const next = rest.slice(0, -1);
      // «5+100», «1:100» or «3 · 100».
      if (/\d$/.test(next) || (/[+=·*]/.test(mark[0]) && /\d\s$/.test(next))) return false;
      rest = next.trimEnd();
      continue;
    }
    if (/[\p{L}\p{M}]$/u.test(rest)) return !tight && harmless(/[\p{L}\p{M}]+$/u.exec(rest)![0]);
    if (/\p{L}[.,!?]$/u.test(rest)) return !tight && harmless(/([\p{L}\p{M}]+).$/u.exec(rest)?.[1] ?? '');
    if (/\p{L}[»”]$/u.test(rest)) return !tight && harmless(/([\p{L}\p{M}]+).$/u.exec(rest)![1]);
    const aside = /\(([^()]*)\)$/u.exec(rest);
    if (aside) return !tight && explains(aside[1]);
    if (/\d%?$/.test(rest)) return !tight && (!digitFirst || !first || rest.endsWith('%') || CLOSED_NUMBER.test(rest));
    if (/\d[.,]$/.test(rest)) return !tight && !digitFirst;
    return false;
  }
  return true;
}

function cleanAfter(after: string, wanted: string): boolean {
  const number = /[\d.,]*\d$/.exec(wanted)?.[0];
  // Cents in zero do not change the amount. «1.000» may be a thousand.
  let rest = number && !DECIMALS.test(number) ? after.replace(/^\.0{2}(?!\d)/, '') : after;
  const cents = rest !== after || (number !== undefined && DECIMALS.test(number));
  if (RECORD.test(wanted)) return !rest || /^(?:\s|[.,;:!?)\]»”"](?:\s|$))/u.test(rest);
  if (GOES_ON.test(rest) || changesFurther(rest.slice(0, 60).replace(/\d.*$/u, ''), found => found.slice(0, 4))) return false;
  let separated = false;
  for (;;) {
    const spaced = /^\s/.test(rest);
    rest = rest.trimStart();
    if (!rest) return true;
    const currency = new RegExp(`^(?:${PESOS})(?![\\p{L}\\p{M}\\d.,])`, 'iu').exec(rest);
    // «$100 $20»: that sign is of the next one.
    if (currency) { rest = rest.slice(currency[0].length); if (currency[0] === '$' && /^\s?\d/.test(rest)) return true; continue; }
    if (/^\$\s?\d/.test(rest)) return spaced;
    const mark = /^[.,;:!?»”"](?=\s|$)|^[|•]|^·(?!\s?\d)/u.exec(rest);
    if (mark) { rest = rest.slice(1); separated = true; continue; }
    if (separated && new RegExp(`^${DASH}\\s?(?:${PESOS}\\s?)*\\d`, 'iu').test(rest)) return true;
    const word = /^\p{L}[\p{L}\p{M}]*/u.exec(rest);
    if (word) return spaced && harmless(word[0]) && !RATIO.has(lower(word[0])) && !/^por\s+(?:cien|mil|\d)/iu.test(rest) && !/^\d/.test(rest.slice(word[0].length));
    const aside = /^\(([^()]*)\)/u.exec(rest);
    if (aside) return spaced && explains(aside[1]);
    if (/^\d/.test(rest)) return spaced && (cents || /^(?:\d{4,}|\d{1,2}[/:-]\d{1,2}(?:[/:-]\d+|(?=\s|$)(?<=:\d+)))/.test(rest)) && !/^\d+\s?\/\s?\d+(?!\s?[/\d])/.test(rest);
    // The end of a comment that began before what was expected.
    if (rest.startsWith(')') && !START.test(wanted)) { rest = rest.slice(1); continue; }
    return false;
  }
}

const SIGN_ALONE = new RegExp(`(?:${DASH}|\\p{Ps}|\\(\\s*(?:${DASH}|neg|cr)\\.?\\s*\\))(?:[\\s:]|${PESOS})*$`, 'iu');
const ONLY_A_SIGN = new RegExp(`^[\\s(]*(?:${DASH}|\\p{L}+\\.?|%)?[\\s)]*$`, 'iu');

/** A line that only has a mark, such as «½», «‰» or «€», belongs to the figure. An icon does not. */
const onlyMarks = (line: string) => !!line.trim() && !/[\p{L}\d]/u.test(line) && (!/^[\p{So}\s]+$/u.test(line) || new RegExp(DASH, 'u').test(line));

/** `before` and `after` keep the line breaks of the page: another line is another figure, unless it holds only what belongs to this one. */
export function figureIsWhole(before: string, after: string, wanted: string): boolean {
  // «(CR-100)» is a number of a record: a parenthesis does not make it negative.
  if (RECORD.test(wanted) && /(?:^|\s)\($/.test(before) && /^\)(?:\s|$)/.test(after)) return true;
  if (START.test(wanted)) {
    const lines = before.split('\n'), own = lines.pop()!, above = lines.pop();
    if (!cleanBefore(own, wanted)) return false;
    // The name of an amount is often written above it.
    if (above !== undefined && !/[\p{L}\p{N}]/u.test(own) && (SIGN_ALONE.test(above) || changesFurther(above.slice(-60).replace(/^.*\d/u, ''), found => found.slice(-4)))) return false;
    if (above !== undefined && !own.trim() && onlyMarks(above) && !cleanBefore(above + ' ', wanted)) return false;
    if (above !== undefined && !own.trim() && /\d[.,'’]\s*$/u.test(above)) return false;
    if (above !== undefined && !own.trim() && /^\s*\p{L}{1,4}\.?\s*\$?\s*$/u.test(above) && !cleanBefore(above + ' ', wanted)) return false;
  }
  if (END.test(wanted)) {
    const [own, below] = after.split('\n');
    if (!cleanAfter(own, wanted)) return false;
    if (below === undefined || own.replace(/^\.00/, '').trim()) return true;
    // «mil pesos» is of this figure and «MXN 50» of the next one.
    const word = /^\s*(\p{L}[\p{L}\p{M}]*\.?(?:\s+\p{L}[\p{L}\p{M}]*){0,3})(?![\p{L}\p{M}])(?!\.?[\s:$]*\d)/u.exec(below)?.[1];
    if (/^\s*[.,'’]\s?\d/u.test(below) || ((ONLY_A_SIGN.test(below) || onlyMarks(below)) && !cleanAfter(' ' + below, wanted)) || (word && !cleanAfter(' ' + word, wanted))) return false;
  }
  return true;
}

const COIN = `(?:(?<!\\p{L})${PESOS}[^\\S\\n]?)`;
const SIGN_BEFORE = new RegExp(`(?:^|[\\s:]|${COIN})${DASH}${COIN}*$`, 'iu'), SIGN_AFTER = new RegExp(`^${DASH}[^\\S\\n]*(?:$|\\n)`, 'u');
/** Between two figures, «(-)» may belong to either. */
const SIGN_IN_BRACKETS = `\\(${DASH}\\)`;
const SIGN_IN_BRACKETS_BEFORE = new RegExp(`(?<!\\d[^\\S\\n]?${COIN}?)${SIGN_IN_BRACKETS}[^\\S\\n]*${COIN}*$`, 'iu'), SIGN_IN_BRACKETS_AFTER = new RegExp(`^[^\\S\\n]*${COIN}*${SIGN_IN_BRACKETS}(?![^\\S\\n]*${COIN}*\\d)`, 'iu');
const OPENS = new RegExp(`${COIN}*\\([^\\S\\n]*${COIN}*$`, 'iu'), CLOSES = new RegExp(`^(?:\\.\\d{2})?[^\\S\\n]*${COIN}*\\)`, 'iu');
/** «($100.00)» is how accounting writes a negative. «Créditos (3)» counts something. */
function isAccounting(before: string, after: string, wanted: string): boolean {
  const opens = OPENS.exec(before)?.[0], closes = CLOSES.exec(after)?.[0];
  return opens !== undefined && closes !== undefined && new RegExp(`${COIN}|\\.\\d{2}(?!\\d)`, 'iu').test(`${opens} ${wanted}${closes}`);
}

/**
 * It is surely another figure: a piece of a longer one, as «100» in «1,100», or a negative written as such, as «-$100», «(-) $100» or «($100.00)». Anything else that
 * makes a figure not good is a doubt, which is not a defect of the system.
 */
export function isAnotherFigure(before: string, after: string, wanted: string): boolean {
  const next = after.replace(/^\.0{2}(?!\d)/, '');
  if ((/^\p{N}/u.test(wanted) && /\p{N}[.,'’]?$/u.test(before)) || (/\p{N}$/u.test(wanted) && /^[.,'’]?\p{N}/u.test(next)) || (/\p{N}[.,'’]$/u.test(wanted) && /^\p{N}/u.test(after))) return true;
  if (new RegExp(`^(?:${DASH}|\\p{Ps})|${DASH}$`, 'u').test(wanted)) return false;
  const near = before.slice(-24), then = next.slice(0, 24), starts = START.test(wanted), ends = END.test(wanted);
  return (starts && (SIGN_BEFORE.test(near) || SIGN_IN_BRACKETS_BEFORE.test(near))) || (ends && (SIGN_AFTER.test(then) || SIGN_IN_BRACKETS_AFTER.test(then))) ||
    (starts && ends && !RECORD.test(wanted) && isAccounting(near, after.slice(0, 24), wanted));
}
export const hasFigureAtEdge = (wanted: string): boolean => START.test(wanted) || END.test(wanted);
