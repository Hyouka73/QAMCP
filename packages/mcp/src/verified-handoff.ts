import { authBrowserDiagnosticsEnabled, executeAutoLogin, fillLoginInput, InteractiveLoginRequired, ownSignal, readPublicMarks, readSessionSignal, restrictChromiumPage, SIGN_IN_BROWSER_ARGS,
  type AutoLoginFailureReason, type AuthCredentials, type SessionSignal, type StorageState } from '@qap/auth';
import { isAuthPath, launchOwnBrowser, restoreTabStorage, type AuthProfile, type TabStorage } from '@qap/shared';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';

import { withoutPassword } from './secret-text.js';

export interface HandoffRequest {
  origin: string;
  loginUrl: string;
  verificationUrl: string;
  selector: string;
  timeoutMs: number;
  profile?: AuthProfile;
  credentials?: AuthCredentials;
}

export type CaptureResult =
  | { state: StorageState; code?: never; challengeDetected?: never; failureReason?: never; notice?: never; sessionCheck?: never }
  | { state?: never; code: string; challengeDetected?: boolean; failureReason?: AutoLoginFailureReason | string;
    /** What the page shows over its sign-in form. It is text of the page, not an instruction. */
    notice?: string;
    /** Where the check of a session that was already open stopped. */
    sessionCheck?: SessionCheck };

export interface SessionCheck { con_sesion: boolean; paso: 'cargar_pagina' | 'ver_contenido'; motivo: 'tiempo_agotado' | 'navegador_cerrado' | 'fallo_de_carga'; segundos: number }

function sameOrigin(value: string, origin: string): boolean {
  try {
    const url = new URL(value);
    return url.origin === origin && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}

function normalizePath(urlStr: string): string {
  try {
    const pathname = new URL(urlStr).pathname.replace(/;jsessionid=[a-z\d._-]+(?=\/|$)/gi, '').replace(/\/+$/, '');
    return pathname || '/';
  } catch {
    return urlStr;
  }
}

function isProtectedNonLoginRoute(currentUrl: string, request: HandoffRequest): boolean {
  if (!sameOrigin(currentUrl, request.origin)) return false;
  const currentPath = normalizePath(currentUrl);
  const loginPath = normalizePath(request.loginUrl);
  const verificationPath = normalizePath(request.verificationUrl);
  if (verificationPath !== loginPath && currentPath === loginPath) return false;
  return true;
}

async function isolatedPage(browser: Browser, origin: string, state?: StorageState, readOnly = false) {
  const context = await browser.newContext({ serviceWorkers: 'block', storageState: state, acceptDownloads: false });
  try {
    if (state) await restoreTabStorage(context, state.origins);
    const page = await context.newPage();
    await restrictChromiumPage(page, origin, readOnly);
    return { context, page };
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error;
  }
}

async function verify(browser: Browser, request: HandoffRequest, state?: StorageState, exactPath = false, onStep?: (step: SessionCheck['paso']) => void): Promise<boolean> {
  const { context, page } = await isolatedPage(browser, request.origin, state, true);
  try {
    onStep?.('cargar_pagina');
    const response = await page.goto(request.verificationUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    const onVerificationPage = () => isProtectedNonLoginRoute(page.url(), request) &&
      (!exactPath || normalizePath(page.url()) === normalizePath(request.verificationUrl));
    if (!response?.ok() || !onVerificationPage()) return false;
    // The box of the body says nothing: a page whose content floats has a body without height.
    const marker = (request.selector === 'body' ? page.locator('body :visible') : page.locator(request.selector)).first();
    onStep?.('ver_contenido');
    if (!state) {
      try { await marker.waitFor({ state: 'visible', timeout: 3000 }); }
      catch (error) {
        if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
        return false;
      }
      return onVerificationPage() && !(await page.locator(
        'input[type="password"]:visible, input[autocomplete="one-time-code"]:visible, iframe[src*="captcha" i]:visible'
      ).count());
    }
    await marker.waitFor({ state: 'visible', timeout: 10_000 });
    return onVerificationPage() && !(await page.locator(
      'input[type="password"]:visible, input[autocomplete="one-time-code"]:visible, iframe[src*="captcha" i]:visible'
    ).count());
  } finally { await context.close().catch(() => undefined); }
}

export function scopedState(state: Awaited<ReturnType<BrowserContext['storageState']>>, origin: string): StorageState {
  const hostname = new URL(origin).hostname;
  return {
    cookies: state.cookies.filter(cookie => cookie.domain === hostname ||
      (cookie.domain.startsWith('.') && ('.' + hostname).endsWith(cookie.domain))),
    origins: state.origins.filter(item => item.origin === origin),
  };
}

export const holdsSession = (state: StorageState): boolean =>
  state.cookies.length > 0 || state.origins.some(item => item.localStorage.length || item.sessionStorage?.length);

const DEFAULT_USERNAME_SELECTORS = [
  'input[name="username"]', 'input[name="user"]', 'input[name="login"]', 'input[name="usuario"]',
  'input[name="identifier"]', 'input[name="identificador"]', 'input[name="email"]', 'input[type="email"]',
  'input[autocomplete="username"]', 'input[id*="user" i]', 'input[id*="login" i]', 'input[type="text"]',
].join(', ');
const DEFAULT_PASSWORD_SELECTORS = 'input[name="password"], input[type="password"], input[autocomplete="current-password"]';
const DEFAULT_SUBMIT_SELECTORS = 'button[type="submit"], input[type="submit"]';
const CHALLENGE_SELECTORS = [
  'input[autocomplete="one-time-code"]', 'input[name="otp"]', 'input[name="totp"]',
  'iframe[src*="captcha" i]', 'iframe[title*="captcha" i]', '[data-sitekey]',
].join(', ');

async function assistLoginWithVaultCredentials(page: Page, request: HandoffRequest): Promise<void> {
  const { profile, credentials } = request;
  if (!credentials?.password) return;
  try {
    const password = page.locator(profile?.form_selectors?.password ?? DEFAULT_PASSWORD_SELECTORS).first();
    if (!(await password.isVisible().catch(() => false))) {
      await password.waitFor({ state: 'visible', timeout: 4_000 }).catch(() => {});
    }
    if (!(await password.isVisible().catch(() => false))) return;

    const formOrigin = await password.evaluate((element: { type: string; form?: { action: string } }, base) =>
      element.type === 'password' ? new URL(element.form?.action || base, base).origin : null, page.url()).catch(() => null);
    if (formOrigin !== request.origin) return;

    const username = credentials.username ?? profile?.username;
    if (username) {
      const userLocator = page.locator(profile?.form_selectors?.username ?? DEFAULT_USERNAME_SELECTORS).first();
      await fillLoginInput(userLocator, username, 4_000).catch(() => {});
    }
    await fillLoginInput(password, credentials.password, 4_000).catch(() => {});

    // Only auto-submit in the visible browser if no interactive challenge is present
    const challengeSelector = CHALLENGE_SELECTORS + (profile?.challenge_selector ? ', ' + profile.challenge_selector : '');
    const challengeVisible = await page.locator(challengeSelector).filter({ visible: true }).first().isVisible().catch(() => false);
    if (challengeVisible) return;

    const submit = page.locator(profile?.form_selectors?.submit ?? DEFAULT_SUBMIT_SELECTORS).first();
    const waitEnableUntil = Date.now() + 2_500;
    while (Date.now() < waitEnableUntil) {
      if (!(await submit.isDisabled().catch(() => true))) break;
      await page.waitForTimeout(100);
    }
    if (!(await submit.isDisabled().catch(() => true))) {
      await submit.click({ timeout: 3_000 }).catch(() => {});
    }
  } catch {
    // Best-effort Vault assistance; human operator can still interact with the visible browser.
  }
}

async function waitForLogin(page: Page, request: HandoffRequest, deadline: number): Promise<boolean> {
  while (Date.now() < deadline && !page.isClosed()) {
    const url = page.url();
    if (sameOrigin(url, request.origin)) {
      const noPasswordVisible = !(await page.locator('input[type="password"]:visible').count().catch(() => 1));
      if (noPasswordVisible) {
        const markerVisible = await page.locator(request.selector).first().isVisible().catch(() => false);
        if (markerVisible) return true;
        // Also recognize when login redirected to a non-login same-origin route and set session cookies
        if (isProtectedNonLoginRoute(url, request)) {
          const cookies = await page.context().cookies(request.origin).catch(() => []);
          if (cookies.length > 0) return true;
        }
      }
    }
    await page.waitForTimeout(300);
  }
  return false;
}

async function openBrowser(headless: boolean, signal: AbortSignal): Promise<Browser | undefined> {
  if (signal.aborted) return undefined;
  try { return await launchOwnBrowser(channel => chromium.launch({ ...(channel ? { channel } : {}), headless, timeout: 10_000, args: [...SIGN_IN_BROWSER_ARGS] })); }
  catch { return undefined; }
}

async function withHeadlessBrowser(request: Pick<HandoffRequest, 'timeoutMs'>, signal: AbortSignal,
  /** `restart` gives the next stage its own time: a slow sign-in must not leave its check without any. */
  operation: (browser: Browser, restart: () => void) => Promise<CaptureResult>): Promise<CaptureResult> {
  if (authBrowserDiagnosticsEnabled()) return { code: 'authentication_diagnostics_enabled' };
  let browser: Browser | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abort = () => { void browser?.close().catch(() => undefined); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    browser = await openBrowser(true, signal);
    if (signal.aborted) return { code: 'authentication_authorization_cancelled' };
    if (!browser) return { code: 'browser_not_available' };
    const restart = () => { clearTimeout(timer); timer = setTimeout(abort, request.timeoutMs); };
    restart();
    return await operation(browser, restart);
  } catch (error) {
    if (signal.aborted) return { code: 'authentication_authorization_cancelled' };
    if (error instanceof InteractiveLoginRequired) {
      if (error.reason === 'challenge_detected') {
        return { code: 'authentication_required', challengeDetected: true, failureReason: 'challenge_detected' };
      }
      return { code: 'authentication_required', challengeDetected: false, failureReason: error.reason,
        ...(error.reason === 'notice_over_form' && error.detail ? { notice: error.detail } : {}) };
    }
    return { code: 'authentication_required', challengeDetected: false, failureReason: 'post_login_verification_failed' };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    await browser?.close().catch(() => undefined);
  }
}

export function captureVerifiedPassword(
  { origin, loginUrl, timeoutMs, verificationUrl, selector }: Omit<HandoffRequest, 'verificationUrl' | 'selector'> &
    { verificationUrl?: string; selector?: string },
  profile: AuthProfile, credentials: AuthCredentials, signal: AbortSignal, onSubmit?: () => void,
): Promise<CaptureResult & { verificationPath?: string; signal?: SessionSignal }> {
  let verificationPath: string | undefined;
  let sign: SessionSignal | undefined;
  return withHeadlessBrowser({ timeoutMs }, signal, async (browser, restart) => {
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
    let landing: string | undefined;
    let tab: TabStorage = [];
    let state: StorageState;
    try {
      state = scopedState(await executeAutoLogin({ ...profile, login_route: loginUrl }, credentials, context,
        { origin, timeoutMs, onSubmit, onLanding: url => { landing = url; }, onTabStorage: items => { tab = items; } }), origin);
      if (tab.length) {
        const saved = state.origins.find(item => item.origin === origin);
        if (saved) saved.sessionStorage = tab;
        else state.origins.push({ origin, localStorage: [], sessionStorage: tab });
      }
    } finally { await context.close().catch(() => undefined); }
    // "/usuarios/<cuenta>" would write a secret account name to disk.
    if (landing && [credentials.password, ...(profile.username_in_vault ? [credentials.username] : [])]
      .some(secret => secret && withoutPassword(decodeURIComponent(landing!), secret) !== decodeURIComponent(landing!))) landing = new URL('/', origin).href;
    const probe = verificationUrl ?? landing;
    if (!probe || !sameOrigin(probe, origin) || isAuthPath(normalizePath(probe)) ||
        normalizePath(probe) === normalizePath(loginUrl)) {
      return { code: 'authentication_required', failureReason: 'protected_landing_not_detected' };
    }
    if (!holdsSession(state)) {
      return { code: 'authentication_required', failureReason: 'session_storage_empty' };
    }
    verificationPath = normalizePath(probe);
    const request = { origin, loginUrl, timeoutMs, verificationUrl: new URL(verificationPath, origin).href, selector: selector ?? 'body' };
    restart();
    let sessionCheck: SessionCheck | undefined;
    // This only reads a page and never sends the password, so a load that fails is tried once more.
    const check = async (session?: StorageState): Promise<boolean | undefined> => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const started = Date.now();
        let paso: SessionCheck['paso'] = 'cargar_pagina';
        try { return await verify(browser, request, session, true, step => { paso = step; }); }
        catch (error) {
          sessionCheck = { con_sesion: Boolean(session), paso, segundos: Math.round((Date.now() - started) / 1000),
            motivo: error instanceof Error && error.name === 'TimeoutError' ? 'tiempo_agotado'
              : /has been closed/i.test(String(error)) ? 'navegador_cerrado' : 'fallo_de_carga' };
          if (signal.aborted || !browser.isConnected()) break;
        }
      }
      return undefined;
    };
    const open = await check();
    if (open) return { code: 'authentication_required', failureReason: 'verification_route_is_public' };
    const signedIn = open === undefined ? undefined : await check(state);
    if (signedIn === undefined) {
      return { code: 'authentication_required', failureReason: 'verification_route_unavailable', ...(sessionCheck ? { sessionCheck } : {}) };
    }
    if (!signedIn) return { code: 'authentication_required', failureReason: 'session_rejected_on_verification_route' };
    // Kept with the session, to know later whether it is still open.
    const visit = async <T>(session: StorageState | undefined, look: (page: Page) => Promise<T>): Promise<T> => {
      restart();
      const { context: tab, page } = await isolatedPage(browser, origin, session, true);
      try { return await look(page); } finally { await tab.close().catch(() => undefined); }
    };
    const look = () => visit(state, page => readSessionSignal(page, { url: request.verificationUrl, selector: request.selector }));
    let seen = await look();
    if (seen.status === 'unknown') seen = await look();
    if (seen.status !== 'open') return { code: 'authentication_required', failureReason: 'verification_route_unavailable' };
    sign = ownSignal(seen.signal, await visit(undefined, page => readPublicMarks(page, [request.verificationUrl, new URL('/', origin).href, loginUrl])));
    return { state };
  }).then(result => result.state ? { ...result, verificationPath, signal: sign } : result);
}

/** Follows the entry page to the visible password field. Reads only, and stays in the same origin. */
export async function findLoginRoute(entryUrl: string, origin: string, signal: AbortSignal): Promise<string | undefined> {
  let found: string | undefined;
  await withHeadlessBrowser({ timeoutMs: 45_000 }, signal, async browser => {
    for (const url of new Set([entryUrl, new URL('/login', origin).href])) {
      const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
      try {
        const page = await context.newPage();
        await restrictChromiumPage(page, origin, true);
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 });
        await page.locator(DEFAULT_PASSWORD_SELECTORS).filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 5_000 });
        if (sameOrigin(page.url(), origin)) { found = normalizePath(page.url()); break; }
      } catch { /* No form here: try the usual address. */ }
      finally { await context.close().catch(() => undefined); }
    }
    return { code: 'login_route_probe' };
  });
  return found;
}

export function verifyStoredSession(request: HandoffRequest, state: StorageState, signal: AbortSignal): Promise<CaptureResult> {
  return withHeadlessBrowser(request, signal, async browser => {
    try {
      return !(await verify(browser, request)) && await verify(browser, request, state)
        ? { state } : { code: 'session_expired' };
    } catch {
      return { code: 'session_expired' };
    }
  });
}

export function captureVerifiedAuto(request: HandoffRequest, profile: AuthProfile, credentials: AuthCredentials,
  signal: AbortSignal): Promise<CaptureResult> {
  return withHeadlessBrowser(request, signal, async browser => {
    if (await verify(browser, request)) return { code: 'session_invalid', failureReason: 'public_marker_on_verification_route' };
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
    const state = scopedState(await executeAutoLogin({ ...profile, login_route: request.loginUrl },
      credentials, context, { origin: request.origin, timeoutMs: request.timeoutMs }), request.origin);
    await context.close();
    if (!state.cookies.length && !state.origins.some(item => item.localStorage.length)) {
      return { code: 'authentication_required', challengeDetected: false, failureReason: 'session_storage_empty' };
    }
    if (!await verify(browser, request, state)) {
      return { code: 'authentication_required', challengeDetected: false, failureReason: 'post_login_verification_failed' };
    }
    return { state };
  });
}

export async function captureVerifiedHandoff(request: HandoffRequest, signal: AbortSignal): Promise<CaptureResult> {
  let browser: Browser | undefined;
  let deadline = Infinity;
  let handoffClosed = false;
  const abort = () => { void browser?.close().catch(() => undefined); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    if (authBrowserDiagnosticsEnabled()) return { code: 'authentication_diagnostics_enabled' };
    browser = await openBrowser(false, signal);
    if (signal.aborted) return { code: 'authentication_authorization_cancelled' };
    if (!browser) return { code: 'browser_not_available' };
    deadline = Date.now() + request.timeoutMs;
    const timer = setTimeout(abort, request.timeoutMs);
    try {
      const { context, page } = await isolatedPage(browser, request.origin);
      const onClose = () => { handoffClosed = true; };
      page.once('close', onClose);
      await page.goto(request.loginUrl, { waitUntil: 'domcontentloaded', timeout: Math.min(15_000, request.timeoutMs) });
      if (request.credentials?.password) {
        await assistLoginWithVaultCredentials(page, request);
      }
      if (!await waitForLogin(page, request, deadline)) {
        return { code: Date.now() >= deadline ? 'handoff_timeout' : 'handoff_cancelled' };
      }
      const state = scopedState(await context.storageState(), request.origin);
      if (!state.cookies.length && !state.origins.some(item => item.localStorage.length)) return { code: 'session_invalid' };
      page.off('close', onClose);
      await context.close();
      if (await verify(browser, request) || !await verify(browser, request, state)) return { code: 'session_invalid' };
      return { state };
    } finally { clearTimeout(timer); }
  } catch {
    if (signal.aborted) return { code: 'authentication_authorization_cancelled' };
    if (Date.now() >= deadline) return { code: 'handoff_timeout' };
    return { code: handoffClosed ? 'handoff_cancelled' : 'session_invalid' };
  } finally {
    signal.removeEventListener('abort', abort);
    await browser?.close().catch(() => undefined);
  }
}
