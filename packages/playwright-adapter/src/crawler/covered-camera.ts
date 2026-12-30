import type { Page, Response } from 'playwright-core';

import { heldData, PageData } from './page-data.js';
import { takeSnapshot } from './page-snapshot.js';
import { ScreenTexts } from './screen-words.js';

const MAX_SCRIPTS = 20_000_000;
const MAX_ANSWERS = 5_000_000;
const WAIT_MS = 5000;

/**
 * The covered image of an exploration, for a page that somebody else is driving. It learns by itself which texts are of the
 * system and which ones arrived as data. An answer that could not be read leaves in sight only the fixed words of a screen.
 */
export class CoveredCamera {
  readonly #data = new PageData();
  readonly #system = new ScreenTexts();
  readonly #reading = new Set<Promise<void>>();
  #left = { script: MAX_SCRIPTS, answer: MAX_ANSWERS };
  /** Something of the page that is open could not be read. */
  #unread = false;
  #document = 0;

  constructor(private readonly page: Page, private readonly origin: string, private readonly redact: (text: string) => string) {
    page.on('response', response => {
      const task = this.#read(response, this.#document);
      this.#reading.add(task);
      void task.finally(() => this.#reading.delete(task));
    });
    // What a worker receives is not announced here.
    page.on('worker', () => { this.#unread = true; });
  }

  async #read(response: Response, document: number): Promise<void> {
    let answer = false;
    try {
      const request = response.request();
      const resource = request.resourceType();
      const url = new URL(response.url());
      const script = resource === 'script' && response.status() === 200 && url.origin === this.origin && /\.(?:js|mjs)$/i.test(url.pathname);
      answer = !script && !request.isNavigationRequest() && !['script', 'stylesheet', 'image', 'font', 'media'].includes(resource) &&
        !(response.status() >= 300 && response.status() < 400);
      if (!script && !answer) return;
      const body = await response.body();
      const kind = script ? 'script' : 'answer';
      if ((this.#left[kind] -= body.length) < 0) { this.#unread ||= answer; return; }
      if (script) { this.#system.learn(body.toString()); return; }
      this.#data.unknown = false;
      this.#data.add(body.toString());
      if (this.#data.unknown && document === this.#document) this.#unread = true;
    } catch { if (answer && document === this.#document) this.#unread = true; }
  }

  /** The rows of the page and what the server left written in it, which never arrive as an answer. */
  async #learnHeld(): Promise<void> {
    try { for (const held of await this.page.evaluate(heldData)) this.#data.add(held); } catch { this.#unread = true; }
  }

  /** Another page is about to be opened. */
  opened(): void { this.#document++; this.#unread = false; }

  /** Last look at the page: it is left covered. Nothing is returned if something could not be covered. */
  async take(): Promise<Buffer | undefined> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<true>(done => { timer = setTimeout(() => { done(true); }, WAIT_MS); });
    // An answer that is still arriving may already be on the screen.
    if (await Promise.race([Promise.all([...this.#reading, this.#learnHeld()]).then(() => false), late])) this.#unread = true;
    clearTimeout(timer);
    this.#data.unknown = this.#unread;
    return (await takeSnapshot(this.page, this.#data, this.redact, WAIT_MS, this.#system)).image;
  }
}
