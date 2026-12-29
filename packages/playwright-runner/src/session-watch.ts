import { addressRisk, isActionAddress, isAuthPath, type TCStep } from '@qap/shared';
import type { Page } from 'playwright-core';

/** What a request says about itself just before it reaches the network. */
export interface OutgoingRequest { url: string; method: string; document: boolean; resource?: string; headers?: Record<string, string> }

/** They bring no data to the page, so a check does not depend on them. */
const NOT_DATA = new Set(['image', 'font', 'media', 'ping', 'cspviolationreport', 'preflight', 'manifest', 'texttrack']);
const CODE = /\.(?:m?js|css)$/i;

/** The same limits as an exploration: a GET whose address or headers ask for an action is not a read. */
export function asksForAction(request: OutgoingRequest): boolean {
  const resource = request.resource?.toLowerCase() ?? '';
  let url: URL;
  try { url = new URL(request.url); } catch { return true; }
  if ((resource === 'script' || resource === 'stylesheet') && CODE.test(url.pathname)) return false;
  if (Object.keys(request.headers ?? {}).some(name => /method|override/i.test(name) && !/^access-control-/i.test(name))) return true;
  let query = url.search;
  try { for (let i = 0; i < 4 && query.includes('%'); i++) query = decodeURIComponent(query); } catch { return true; }
  return Boolean(addressRisk(url.pathname)) || isActionAddress(url.href) || /[?&][^=&]*method[^=&]*=|\bmutation\b/i.test(query);
}

/** Checks that a page without its data also meets. */
export const provesAbsence = (step: TCStep): boolean => ['not_visible', 'not_exists'].includes(step.assertion_type ?? '') ||
  (step.assertion_type === 'count' && !step.expected_count);

/** What the page showed is not kept, because it may be about a person: only if it was what the case expected. */
export function withoutPageText(step: TCStep, observed: string | null | undefined, met: boolean): string | null {
  if (step.type !== 'assert' && !step.assertion_type) return met ? 'ready' : null;
  if (['contains', 'equals', 'attribute'].includes(step.assertion_type ?? '')) return met ? 'coincide' : 'no coincide';
  return observed ?? null;
}

/** Tells apart a system that fails, a session that ended and a request that QAP itself stopped. */
export class SessionWatch {
  #status = 0;
  #refusedData = false;
  #stopped = 0;

  constructor(private readonly page: Page, private readonly origin: string) {
    page.on('response', response => {
      try {
        const request = response.request();
        const status = response.status();
        if (request.isNavigationRequest()) { if (request.frame() === page.mainFrame()) this.#status = status; return; }
        if (!['xhr', 'fetch'].includes(request.resourceType())) return;
        const location = status >= 300 && status < 400 ? response.headers().location : undefined;
        if (status === 401 || (location !== undefined && isAuthPath(new URL(location, request.url()).pathname))) this.#refusedData = true;
      } catch { /* The page dropped it. */ }
    });
    page.on('requestfailed', request => {
      if (request.failure()?.errorText.startsWith('net::ERR_BLOCKED_BY_CLIENT') && !NOT_DATA.has(request.resourceType())) this.#stopped++;
    });
  }

  /** Given to the network filter, which asks once for each request. */
  readonly refuses = (request: OutgoingRequest): boolean => {
    if (request.document || !asksForAction(request)) return false;
    if (!NOT_DATA.has(request.resource?.toLowerCase() ?? '')) this.#stopped++;
    return true;
  };

  /** A permanent connection to the same system that was closed. */
  readonly closedSocket = (url: string): void => {
    try { if (new URL(url).host === new URL(this.origin).host) this.#stopped++; } catch { /* Not an address. */ }
  };

  opening(): void { this.#status = 0; this.#refusedData = false; this.#stopped = 0; }

  /** Pages draw themselves after loading, and an ended session often shows only then. */
  async settle(): Promise<void> { await this.page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined); }

  /** `checked`: a check did not hold, so data that the system refused matters too. */
  async ended(checked: boolean): Promise<boolean> {
    if (this.#status === 401 || (checked && this.#refusedData)) return true;
    try {
      return isAuthPath(this.page.url()) || await this.page.locator('input[type="password"]:visible').count() > 0;
    } catch { return false; }
  }

  get stopped(): boolean { return this.#stopped > 0; }
  get status(): number { return this.#status; }
}
