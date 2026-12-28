import type { BrowserContext } from 'playwright-core';
import { isAuthPath, type AuthProfile } from '@qap/shared';

import { restrictChromiumPage } from '../scoped-browser.js';
import type { AuthCredentials } from '../types.js';

const DEFAULT_TIMEOUT_MS = 15000;
const CHALLENGE = [
  'input[autocomplete="one-time-code"]', 'input[name="otp"]', 'input[name="totp"]',
  'iframe[src*="captcha" i]', 'iframe[title*="captcha" i]', '[data-sitekey]',
].join(', ');
const LOGIN_ERROR_SELECTORS = [
  '#Error',
  '.alert-danger',
  '.alert-error',
  '[role="alert"]',
  '.invalid-feedback',
  '.error-message',
  '.login-error',
].join(', ');

export type AutoLoginFailureReason =
  | 'challenge_detected'
  | 'interactive_required'
  | 'login_navigation_failed'
  | 'login_form_not_found'
  | 'submit_button_disabled'
  | 'credentials_rejected'
  | 'login_outcome_unknown'
  | 'post_login_verification_failed';

export class InteractiveLoginRequired extends Error {
  constructor(
    public readonly reason: AutoLoginFailureReason = 'interactive_required',
    public readonly detail?: string
  ) {
    super(
      reason === 'challenge_detected'
        ? 'Challenge detected during authentication'
        : detail ?? `Interactive authentication required (${reason})`
    );
  }
}

export function authBrowserDiagnosticsEnabled(): boolean {
  return Boolean(process.env.DEBUG || process.env.PWDEBUG || process.env.PWDEBUGIMPL);
}

// Selectores estandar para inputs de login. Soportan tanto correos como
// identificadores de usuario no email (username, user, login, identificador, text).
const USERNAME_SELECTORS = [
  'input[name="username"]',
  'input[name="user"]',
  'input[name="login"]',
  'input[name="usuario"]',
  'input[name="identifier"]',
  'input[name="identificador"]',
  'input[name="email"]',
  'input[type="email"]',
  'input[autocomplete="username"]',
  'input[id*="user" i]',
  'input[id*="login" i]',
  'input[type="text"]',
].join(', ');

const PASSWORD_SELECTORS = [
  'input[name="password"]',
  'input[type="password"]',
  'input[autocomplete="current-password"]',
].join(', ');

const SUBMIT_SELECTORS = [
  'button[type="submit"], button:not([type])',
  'input[type="submit"]',
].join(', ');

/**
 * Espera a que se cumpla la post_login_condition del perfil.
 */
async function waitForPostLoginCondition(
  page: import('playwright-core').Page,
  profile: AuthProfile,
  timeoutMs: number
): Promise<void> {
  const condition = profile.post_login_condition;
  if (!condition) return;

  switch (condition.type) {
    case 'url_contains':
      await page.waitForURL((url) => url.toString().includes(condition.value), {
        timeout: timeoutMs,
      });
      return;
    case 'selector_present':
      await page.locator(condition.value).waitFor({ state: 'visible', timeout: timeoutMs });
      return;
    default:
      throw new Error(`Tipo de post_login_condition no soportado: ${String((condition as { type: string }).type)}`);
  }
}

/**
 * Completa un campo de formulario manejando atributos `readonly` (anti-autofill)
 * y disparando eventos `focus`, `input`, `change` y `blur` para habilitar botones
 * de envío reactivos en formularios como Lendus CORE.
 */
export async function fillLoginInput(
  locator: import('playwright-core').Locator,
  value: string,
  timeoutMs: number
): Promise<void> {
  await locator.waitFor({ state: 'visible', timeout: timeoutMs });
  await locator.focus({ timeout: timeoutMs }).catch(() => {});
  await locator
    .evaluate((el) => {
      if (el && typeof (el as { removeAttribute?: (name: string) => void }).removeAttribute === 'function') {
        (el as { removeAttribute: (name: string) => void }).removeAttribute('readonly');
      }
    })
    .catch(() => {});
  await locator.fill(value, { timeout: timeoutMs });
  await locator.dispatchEvent('input').catch(() => {});
  await locator.dispatchEvent('change').catch(() => {});
  await locator.blur({ timeout: timeoutMs }).catch(() => {});
}

/**
 * Follows what the system answers to the password. 401 and 403 are a refusal. An error of the server, a limit of attempts
 * or a cut connection say nothing about the password.
 */
function watchLoginAnswer(page: import('playwright-core').Page, origin: string, password: string) {
  const forms = [password, encodeURIComponent(password), new URLSearchParams({ p: password }).toString().slice(2), JSON.stringify(password).slice(1, -1)];
  let received = false;
  let trouble = false;
  let refuse: (error: InteractiveLoginRequired) => void = () => {};
  const failed = new Promise<never>((_resolve, reject) => { refuse = reject; });
  failed.catch(() => undefined);
  const sentTo = (request: import('playwright-core').Request) => {
    try { if (new URL(request.url()).origin !== origin) return undefined; } catch { return undefined; }
    const text = request.url() + '\n' + (request.postData() ?? '');
    const carries = forms.some(form => text.includes(form)) || (request.method() !== 'GET' && request.isNavigationRequest());
    return carries ? 'password' : request.method() !== 'GET' ? 'other' : undefined;
  };
  const unknown = () => refuse(new InteractiveLoginRequired('login_outcome_unknown', 'El sistema no respondió si aceptó la contraseña.'));
  page.on('response', response => {
    const kind = sentTo(response.request());
    if (!kind) return;
    const status = response.status();
    if (status >= 500 || [408, 423, 429].includes(status)) { trouble = true; if (kind === 'password') unknown(); }
    else {
      received = true;
      if (kind === 'password' && (status === 401 || status === 403)) {
        refuse(new InteractiveLoginRequired('credentials_rejected', 'El sistema rechazó la cuenta o la contraseña.'));
      }
    }
  });
  page.on('requestfailed', request => {
    const kind = sentTo(request);
    // A page that moves on cancels its own pending requests.
    if (!kind || request.failure()?.errorText === 'net::ERR_ABORTED') return;
    trouble = true;
    if (kind === 'password') unknown();
  });
  return { failed, received: () => received, trouble: () => trouble };
}

/**
 * Ejecuta un login automatico (sin intervencion del usuario) navegando
 * a profile.login_route, completando credenciales con selectores estandar,
 * y esperando la post_login_condition configurada.
 *
 * Devuelve el storageState (cookies + localStorage) de la sesion autenticada.
 */
export async function executeAutoLogin(
  profile: AuthProfile,
  credentials: AuthCredentials,
  browserContext: BrowserContext,
  options?: { origin: string; timeoutMs: number; onLanding?: (url: string) => void;
    /** Runs right before the password leaves. If it throws, nothing is sent. */
    onSubmit?: () => void },
): Promise<Awaited<ReturnType<BrowserContext['storageState']>>> {
  if (!profile.login_route) {
    throw new Error(`El perfil '${profile.id}' no define login_route`);
  }

  if (authBrowserDiagnosticsEnabled()) throw new InteractiveLoginRequired();
  const origin = options?.origin ?? new URL(profile.login_route).origin;
  const timeout = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (new URL(profile.login_route).origin !== origin) throw new InteractiveLoginRequired('login_navigation_failed');

  if (credentials.token) {
    if (!profile.token_exchange_route?.startsWith('/') || profile.token_exchange_route.startsWith('//')) {
      throw new InteractiveLoginRequired('login_navigation_failed');
    }
    const endpoint = new URL(profile.token_exchange_route, origin);
    if (endpoint.origin !== origin || endpoint.username || endpoint.password) {
      throw new InteractiveLoginRequired('login_navigation_failed');
    }
    const response = await browserContext.request.post(endpoint.href, {
      headers: { Authorization: 'Bearer ' + credentials.token }, maxRedirects: 0, timeout,
    });
    try {
      if (!response.ok()) {
        throw new InteractiveLoginRequired(
          response.status() === 401 || response.status() === 403 ? 'credentials_rejected' : 'login_navigation_failed'
        );
      }
      return await browserContext.storageState();
    } finally { await response.dispose(); }
  }

  const page = await browserContext.newPage();
  const challenge = page.locator(CHALLENGE + (profile.challenge_selector ? ', ' + profile.challenge_selector : ''))
    .filter({ visible: true }).first();
  const errorAlert = page.locator(LOGIN_ERROR_SELECTORS).filter({ visible: true }).first();
  try {
    if (!credentials.password) throw new InteractiveLoginRequired('credentials_rejected');
    // A password is sent once: the browser must not repeat it when the connection drops.
    await restrictChromiumPage(page, origin, false, undefined, undefined, true);
    try {
      await page.goto(profile.login_route, { waitUntil: 'domcontentloaded', timeout });
    } catch {
      throw new InteractiveLoginRequired('login_navigation_failed', 'No se pudo cargar la ruta de login.');
    }
    if (new URL(page.url()).origin !== origin) throw new InteractiveLoginRequired('login_navigation_failed');
    if (await challenge.isVisible()) throw new InteractiveLoginRequired('challenge_detected');

    const password = page.locator(profile.form_selectors?.password ?? PASSWORD_SELECTORS).filter({ visible: true }).first();
    try {
      await password.waitFor({ state: 'visible', timeout: Math.min(timeout, 10_000) });
    } catch {
      if (await challenge.isVisible()) throw new InteractiveLoginRequired('challenge_detected');
      throw new InteractiveLoginRequired('login_form_not_found', 'No se encontró el campo de contraseña visible.');
    }
    const form = page.locator('form').filter({ has: password }).first();
    const scope = await form.count() ? form : page;
    const formOrigin = await password.evaluate((element: { type: string; form?: { action: string } }, base) =>
      element.type === 'password' ? new URL(element.form?.action || base, base).origin : null, page.url());
    if (formOrigin !== origin) throw new InteractiveLoginRequired('login_navigation_failed');
    if (await challenge.isVisible()) throw new InteractiveLoginRequired('challenge_detected');

    const username = credentials.username ?? profile.username;
    if (username) {
      const userInput = (profile.form_selectors?.username
        ? page.locator(profile.form_selectors.username) : scope.locator(USERNAME_SELECTORS)).filter({ visible: true }).first();
      try {
        await fillLoginInput(userInput, username, Math.min(timeout, 10_000));
      } catch {
        if (await challenge.isVisible()) throw new InteractiveLoginRequired('challenge_detected');
        throw new InteractiveLoginRequired('login_form_not_found', 'No se encontró o no se pudo completar el campo de usuario.');
      }
    }
    const submit = (profile.form_selectors?.submit
      ? page.locator(profile.form_selectors.submit) : scope.locator(SUBMIT_SELECTORS)).filter({ visible: true }).first();
    try {
      await submit.waitFor({ state: 'visible', timeout: Math.min(timeout, 10_000) });
    } catch {
      if (await challenge.isVisible()) throw new InteractiveLoginRequired('challenge_detected');
      throw new InteractiveLoginRequired('login_form_not_found', 'No se encontró el botón de envío del formulario.');
    }
    const submitAction = await submit.getAttribute('formaction', { timeout });
    const submitOrigin = new URL(submitAction || page.url(), page.url()).origin;
    if (submitOrigin !== origin) throw new InteractiveLoginRequired('login_navigation_failed');
    if (await challenge.isVisible()) throw new InteractiveLoginRequired('challenge_detected');

    await fillLoginInput(password, credentials.password, Math.min(timeout, 10_000));

    // Wait briefly if submit button is disabled while asynchronous form validation runs (e.g. Lendus CORE validtForm)
    const enableDeadline = Date.now() + Math.min(5_000, timeout);
    while (Date.now() < enableDeadline) {
      const disabled = await submit.isDisabled().catch(() => false);
      if (!disabled) break;
      await page.waitForTimeout(100);
    }
    if (await submit.isDisabled().catch(() => false)) {
      if (await challenge.isVisible()) throw new InteractiveLoginRequired('challenge_detected');
      throw new InteractiveLoginRequired('submit_button_disabled', 'El botón de inicio de sesión permaneció deshabilitado tras completar el formulario.');
    }

    // A notice over the form, such as a seasonal greeting, takes the mouse but not the keyboard. Nothing is closed for the person.
    const covered = await submit.click({ trial: true, timeout: Math.min(timeout, 2_000) }).then(() => false, () => true);
    if (covered && await challenge.isVisible()) throw new InteractiveLoginRequired('challenge_detected');

    options?.onSubmit?.();
    const answer = watchLoginAnswer(page, origin, credentials.password);
    const unknown = () => new InteractiveLoginRequired('login_outcome_unknown', 'El sistema no respondió si aceptó la contraseña.');
    try {
      if (covered) await submit.press('Enter', { timeout: Math.min(timeout, 10_000) });
      else await submit.click({ timeout: Math.min(timeout, 10_000) });
      await Promise.race([
        answer.failed,
        ...(profile.post_login_condition ? [waitForPostLoginCondition(page, profile, timeout)] : []),
        ...(options?.onLanding ? [page.waitForURL(url => url.origin === origin &&
          !isAuthPath(url.pathname.split(';')[0]) &&
          url.pathname.split(';')[0] !== new URL(profile.login_route!).pathname.split(';')[0],
        { timeout, waitUntil: 'domcontentloaded' })] : []),
        // The scoped caller performs the definitive probe on a separate protected route.
        ...(options && (!options.onLanding || profile.post_login_condition)
          ? [password.waitFor({ state: 'hidden', timeout })] : []),
        challenge.waitFor({ state: 'visible', timeout }).then(() => { throw new InteractiveLoginRequired('challenge_detected'); }),
        errorAlert.waitFor({ state: 'visible', timeout }).then(async () => {
          // Give a brief grace window in case error container is transient before navigation
          await page.waitForTimeout(250);
          if (await challenge.isVisible()) throw new InteractiveLoginRequired('challenge_detected');
          if (answer.trouble()) throw unknown();
          if (await password.isVisible().catch(() => false)) {
            throw new InteractiveLoginRequired('credentials_rejected', 'El formulario mostró una alerta de error de autenticación.');
          }
        }),
      ]);
    } catch (err) {
      if (err instanceof InteractiveLoginRequired) throw err;
      if (await challenge.isVisible()) throw new InteractiveLoginRequired('challenge_detected');
      // Without an answer to the password, a form still on screen proves nothing about it.
      if (answer.trouble() || !answer.received()) throw unknown();
      if (await errorAlert.isVisible().catch(() => false) || await password.isVisible().catch(() => false)) {
        throw new InteractiveLoginRequired('credentials_rejected', 'Las credenciales fueron rechazadas o el formulario permaneció en login.');
      }
      throw new InteractiveLoginRequired('post_login_verification_failed', 'No se alcanzó la condición post-login tras enviar el formulario.');
    }
    if (await challenge.isVisible()) throw new InteractiveLoginRequired('challenge_detected');
    // Many forms answer a wrong password from another address that shows the form again. That is not a landing.
    if (options?.onLanding && !profile.post_login_condition) {
      try { await password.waitFor({ state: 'hidden', timeout: Math.min(timeout, 3_000) }); }
      catch {
        if (answer.trouble() || !answer.received()) throw unknown();
        throw new InteractiveLoginRequired('credentials_rejected', 'El sistema volvió a mostrar el formulario de acceso.');
      }
    }
    options?.onLanding?.(page.url());
    return await browserContext.storageState();
  } finally {
    await page.close().catch(() => {});
  }
}
