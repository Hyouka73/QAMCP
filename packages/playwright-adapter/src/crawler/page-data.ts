import { isPlainScreenText, isScreenWord, plain, type ScreenTexts } from './screen-words.js';

const MAX_DATA = 50_000;
const MAX_WORDS = 200_000;
/** Parts of an answer that describe the screen and not the records. */
const SCREEN_KEYS = /^(?:cols|columns|columnas|headers|encabezados)$/i;

/** "Mar&iacute;a", "Mar&#237;a", "Mar\\u00eda" and "Mar%C3%ADa" are read as the page shows them. */
const decoded = (text: string) => {
  const at = (code: string, base: number) => { const point = parseInt(code, base); return point < 0x110000 ? String.fromCodePoint(point) : ' '; };
  return text.replace(/(?:%[\da-f]{2})+/gi, run => { try { return decodeURIComponent(run); } catch { return ' '; } })
    .replace(/\\u([\da-f]{4})|\\x([\da-f]{2})/gi, (_all, long?: string, short?: string) => at(long ?? short ?? '', 16))
    .replace(/&([a-z])(?:acute|grave|tilde|uml|circ|cedil);/gi, '$1').replace(/&#(?:x([\da-f]{1,5})|(\d{1,6}));/gi, (_all, hex?: string, code?: string) => at(hex ?? code ?? '', hex ? 16 : 10));
};
/** Without accents or marks that are not seen. "RosalbaInventada" gives its two words and the whole. */
const wordsOf = (text: string) => {
  const seen = decoded(text).normalize('NFKD').replace(/[\p{M}\p{Cf}]/gu, '');
  return [...new Set([seen, seen.replace(/(\p{Ll})(?=\p{Lu})/gu, '$1 ')].flatMap(item => plain(item).split(/[^\p{L}\d]+/u)))].filter(word => word.length > (/^\d/.test(word) ? 2 : 1));
};
/** A piece of page, data inside a call or a short answer can be read as text. One long word may be written in a code. */
const isReadable = (body: string) => !/\uFFFD|(?![\t\n\r])\p{Cc}/u.test(body) && (/[\s<({]/.test(body.trim()) || body.length < 16);

/** Texts that reached the page as data. What the page shows of them is a record, wherever it puts it. */
export class PageData {
  private readonly texts = new Set<string>();
  private readonly phrases = new Set<string>();
  private readonly words = new Set<string>();
  private readonly numbers = new Set<string>();
  /** An answer of this section that QAP cannot read: only the fixed words of a screen are trusted. */
  unknown = false;
  /** An answer of this section that is not even text. */
  private opaque = false;
  /** Too much to compare. Unlike `unknown`, the next section does not change it. */
  private full = false;

  /** Another section is opened: what was learned stays, and the answers of the last one no longer count as unread. */
  startSection(): void { this.unknown = false; this.opaque = false; }

  add(body: string): void {
    if (!body.trim()) return;
    try { this.collect(JSON.parse(body.replace(/^\uFEFF/, ''))); } catch {
      this.unknown = true;
      if (isReadable(body)) this.learn(body); else this.opaque = true;
    }
  }

  collect(root: unknown): void {
    const pending = [root];
    while (pending.length) {
      const value = pending.pop();
      if (typeof value === 'number') { this.numbers.add(String(value)); this.learn(String(value)); }
      else if (typeof value === 'string') {
        // Also inside a long text, such as a piece of page that travels as data.
        this.learn(value);
        if (/^\s*\d+\s*$/.test(value)) this.numbers.add(value.trim());
        // Data written as a text inside the data.
        if (/^\s*[[{]/.test(value)) try { pending.push(JSON.parse(value)); } catch { /* Its words are already known. */ }
        const text = value.replace(/\s+/g, ' ').trim().toLowerCase();
        // "Rosalba Inventada" may travel in an address as "rosalbainventada".
        if (text.includes(' ') && text.length <= 60) this.learn(plain(text).replace(/[^\p{L}\d]+/gu, ''));
        if (text.length < 3 || text.length > 200) continue;
        if (this.texts.size >= MAX_DATA) { this.full = true; return; }
        this.texts.add(text);
        if (text.includes(' ')) this.phrases.add(text);
      } else if (Array.isArray(value)) for (const item of value) pending.push(item);
      else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) {
        // A key with spaces is not the name of a field: {"Persona Inventada": 3}.
        if (/\s/.test(key.trim())) this.learn(key);
        if (!SCREEN_KEYS.test(key)) pending.push(item);
      }
    }
  }

  private learn(text: string): void {
    for (const word of wordsOf(decoded(text))) {
      if (this.words.size >= MAX_WORDS) { this.full = true; return; }
      this.words.add(word);
    }
  }

  has(text: string): boolean {
    const lower = text.toLowerCase();
    if (this.unknown || this.full || this.texts.has(lower)) return true;
    // The name and the surname often travel apart.
    const words = lower.split(/[^\p{L}\d]+/u).filter(word => word.length > 2);
    if (words.length > 1 && words.every(word => this.texts.has(word))) return true;
    for (const phrase of this.phrases) if (lower.includes(phrase)) return true;
    return false;
  }

  /**
   * Whether the name of a link or of a menu may come from a record. One word is enough: "P. Inventada" and "Ver a Persona" name
   * the same person. "Clientes" is kept also when a menu brought it, because no word of the fixed list names anybody.
   */
  mayName(text: string): boolean {
    if (isPlainScreenText(text)) return false;
    if (this.opaque || this.full) return true;
    const cut = /…|\.{3}/.test(text);
    return wordsOf(text).some(word => !isScreenWord(word) && (this.words.has(word) ||
      // "rinventada" is the usual name of an account, and "Rosal…" is a name without room.
      (word.length > 5 && this.words.has(word.slice(1))) || (cut && [...this.words].some(known => known.startsWith(word)))));
  }

  /** The same for each part of an address. "/clientes/17" also leads to a record when 17 came as data. */
  partMayName(part: string): boolean {
    return this.numbers.has(part) || this.mayName(part.replace(/[^\p{L}\p{M}\d%&#;\\]+/gu, ' ').trim());
  }

  /** What the system wrote in its code, such as "/clientes/", is its own: only what follows is compared. */
  coverAddress(pathname: string, system: ScreenTexts): string {
    const parts = pathname.split('/');
    let own = parts.length;
    for (; own > 1; own--) { const start = parts.slice(0, own).join('/'); if (system.has(start) || system.has(start + '/')) break; }
    return parts.map((part, at) => (at >= own && this.partMayName(part) ? '{…}' : part)).join('/');
  }
}

/** Runs in the page. What it holds as data without asking for it: its rows, and what the server left written for its code. */
export function heldData(): string[] {
  const held: string[] = [];
  for (const el of Array.from(document.querySelectorAll('td,[role="gridcell"],[role="cell"]')).slice(0, 5000)) held.push(JSON.stringify(el.textContent ?? ''));
  for (const el of Array.from(document.querySelectorAll('script:not([src])')).slice(0, 200)) {
    const text = (el.textContent ?? '').trim();
    if (/json/i.test(el.getAttribute('type') ?? '')) held.push(text);
    else for (const [, value] of text.matchAll(/=\s*([[{].*[\]}])\s*;?\s*$/gm)) held.push(value);
  }
  for (const el of Array.from(document.querySelectorAll('*')).slice(0, 20_000)) for (const { name, value } of Array.from(el.attributes)) {
    if (/^(?:data-|:|v-bind:)/.test(name) && /^\s*[[{]/.test(value)) held.push(value);
  }
  return held.filter(text => { try { JSON.parse(text); return true; } catch { return false; } });
}
