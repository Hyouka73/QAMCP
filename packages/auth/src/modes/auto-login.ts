import type { BrowserContext } from 'playwright-core';
import { isAuthPath, readTabStorage, type AuthProfile, type TabStorage } from '@qap/shared';

import { restrictChromiumPage } from '../scoped-browser.js';
import type { AuthCredentials } from '../types.js';

import { asksNewPassword, findSignInButton, hasLoginChallenge, NOTICE_WAIT_MS, singlePasswordSend, waitForClearForm } from './login-form.js';

const DEFAULT_TIMEOUT_MS = 15000;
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
  | 'login_button_unclear'
  | 'notice_over_form'
  | 'credentials_rejected'
  | 'password_change_required'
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
  options?: { origin: string; timeoutMs: number; onLanding?: (url: string) => void; onTabStorage?: (items: TabStorage) => void;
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
  const errorAlert = page.locator(LOGIN_ERROR_SELECTORS).filter({ visible: true }).first();
  try {
    if (!credentials.password) throw new InteractiveLoginRequired('credentials_rejected');
    // A password is sent once: the browser must not repeat it when the connection drops.
    const sends = singlePasswordSend(credentials.password, credentials.username ?? profile.username);
    await restrictChromiumPage(page, origin, false, undefined, undefined, true, sends.refuses);
    try {
      await page.goto(profile.login_route, { waitUntil: 'domcontentloaded', timeout });
    } catch {
      throw new InteractiveLoginRequired('login_navigation_failed', 'No se pudo cargar la ruta de login.');
    }
    if (new URL(page.url()).origin !== origin) throw new InteractiveLoginRequired('login_navigation_failed');
    const password = page.locator(profile.form_selectors?.password ?? PASSWORD_SELECTORS).filter({ visible: true }).first();
    const challenged = (filled = false) => hasLoginChallenge(page, password, filled, profile.challenge_selector);
    if (await challenged()) throw new InteractiveLoginRequired('challenge_detected');
    try {
      await password.waitFor({ state: 'visible', timeout: Math.min(timeout, 10_000) });
    } catch {
      if (await challenged()) throw new InteractiveLoginRequired('challenge_detected');
      throw new InteractiveLoginRequired('login_form_not_found', 'No se encontró el campo de contraseña visible.');
    }
    const form = page.locator('form').filter({ has: password }).first();
    const scope = await form.count() ? form : page;
    // The page can change where it sends the form at any moment, so this is asked again before each step.
    const staysHere = async () => {
      const receiver = await password.evaluate((element, base) => {
        const { type, form } = element as unknown as { type: string; form?: { getAttribute(name: string): string | null } };
        return type === 'password' ? new URL(form?.getAttribute('action') || base, base).origin : null;
      }, page.url());
      if (receiver !== origin) throw new InteractiveLoginRequired('login_navigation_failed');
    };
    await staysHere();
    if (await challenged()) throw new InteractiveLoginRequired('challenge_detected');

    const findButton = async (waitMs: number) => {
      for (const deadline = Date.now() + waitMs; ; await page.waitForTimeout(100)) {
        const own = profile.form_selectors?.submit;
        const chosen = own ? { button: page.locator(own).filter({ visible: true }).first(), name: own } : await findSignInButton(scope);
        if (chosen && chosen !== 'unclear' && (!own || await chosen.button.count())) return chosen;
        if (Date.now() < deadline) continue;
        if (await challenged()) throw new InteractiveLoginRequired('challenge_detected');
        if (chosen === 'unclear') throw new InteractiveLoginRequired('login_button_unclear', 'No está claro qué botón del formulario inicia la sesión.');
        throw new InteractiveLoginRequired('login_form_not_found', 'No se encontró el botón de envío del formulario.');
      }
    };
    const { button: submit, name: submitName } = await findButton(Math.min(timeout, 10_000));
    const username = credentials.username ?? profile.username;
    const userInput = (profile.form_selectors?.username
      ? page.locator(profile.form_selectors.username) : scope.locator(USERNAME_SELECTORS)).filter({ visible: true }).first();
    const noticeDeadline = Date.now() + Math.min(timeout, NOTICE_WAIT_MS);
    const uncovered = async () => {
      const targets = [...(username && await userInput.count() ? [userInput] : []), password, submit];
      const notice = await waitForClearForm(page, targets, noticeDeadline - Date.now());
      if (await challenged()) throw new InteractiveLoginRequired('challenge_detected');
      if (notice) throw new InteractiveLoginRequired('notice_over_form', notice.text);
    };
    // Nothing is written under a notice, and nothing closes it for the person.
    await uncovered();

    if (username) {
      try {
        await fillLoginInput(userInput, username, Math.min(timeout, 10_000));
      } catch {
        if (await challenged()) throw new InteractiveLoginRequired('challenge_detected');
        throw new InteractiveLoginRequired('login_form_not_found', 'No se encontró o no se pudo completar el campo de usuario.');
      }
    }
    await staysHere();
    await fillLoginInput(password, credentials.password, Math.min(timeout, 10_000));

    // Wait briefly if submit button is disabled while asynchronous form validation runs (e.g. Lendus CORE validtForm)
    const enableDeadline = Date.now() + Math.min(5_000, timeout);
    while (Date.now() < enableDeadline) {
      const disabled = await submit.isDisabled().catch(() => false);
      if (!disabled) break;
      await page.waitForTimeout(100);
    }
    if (await submit.isDisabled().catch(() => false)) {
      if (await challenged()) throw new InteractiveLoginRequired('challenge_detected');
      throw new InteractiveLoginRequired('submit_button_disabled', 'El botón de inicio de sesión permaneció deshabilitado tras completar el formulario.');
    }

    // The last look, with everything written: the page may have changed while it was being filled.
    await uncovered();
    if (await challenged(true)) throw new InteractiveLoginRequired('challenge_detected');
    if ((await findButton(0)).name !== submitName) throw new InteractiveLoginRequired('login_button_unclear', 'El botón de acceso cambió mientras se escribía.');
    const submitAction = await submit.getAttribute('formaction', { timeout });
    if (new URL(submitAction || page.url(), page.url()).origin !== origin) throw new InteractiveLoginRequired('login_navigation_failed');
    await staysHere();
    // Only the mouse is used: a click that would land on something else fails, but a key goes to whatever has the focus.
    await submit.click({ trial: true, timeout: Math.min(timeout, 2_000) }).catch(async () => {
      throw new InteractiveLoginRequired('notice_over_form', (await waitForClearForm(page, [submit], 0))?.text ?? '');
    });

    // A form that already had it before the password was sent says nothing afterwards.
    const hadNewPassword = await asksNewPassword(page);
    options?.onSubmit?.();
    sends.arm();
    let settled = false;
    const challengeAppears = async (): Promise<void> => {
      for (const deadline = Date.now() + timeout; !settled && Date.now() < deadline; await page.waitForTimeout(250)) {
        // The page is changing: a look that fails says nothing.
        if (await challenged().catch(() => false)) throw new InteractiveLoginRequired('challenge_detected');
      }
      if (!settled) throw new Error('timeout');
    };
    const answer = watchLoginAnswer(page, origin, credentials.password);
    const unknown = () => new InteractiveLoginRequired('login_outcome_unknown', 'El sistema no respondió si aceptó la contraseña.');
    /** The password is still on screen: it was refused, unless what is there is a form to change it. */
    const refused = async (detail: string) => !hadNewPassword && await asksNewPassword(page).catch(() => false)
      ? new InteractiveLoginRequired('password_change_required', 'El sistema pide cambiar la contraseña antes de dejar entrar.')
      : new InteractiveLoginRequired('credentials_rejected', detail);
    try {
      // The click ends when it is done: the answer of the system has its own time below.
      await submit.click({ timeout: Math.min(timeout, 10_000), noWaitAfter: true });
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
        challengeAppears(),
        errorAlert.waitFor({ state: 'visible', timeout }).then(async () => {
          // Give a brief grace window in case error container is transient before navigation
          await page.waitForTimeout(250);
          if (await challenged()) throw new InteractiveLoginRequired('challenge_detected');
          if (answer.trouble() || sends.repeated()) throw unknown();
          if (await password.isVisible().catch(() => false)) {
            throw await refused('El formulario mostró una alerta de error de autenticación.');
          }
        }),
      ]);
    } catch (err) {
      settled = true;
      if (err instanceof InteractiveLoginRequired) throw err;
      if (await challenged()) throw new InteractiveLoginRequired('challenge_detected');
      // Without an answer to the password, a form still on screen proves nothing about it.
      if (answer.trouble() || sends.repeated() || !answer.received()) throw unknown();
      if (await errorAlert.isVisible().catch(() => false) || await password.isVisible().catch(() => false)) {
        throw await refused('Las credenciales fueron rechazadas o el formulario permaneció en login.');
      }
      throw new InteractiveLoginRequired('post_login_verification_failed', 'No se alcanzó la condición post-login tras enviar el formulario.');
    }
    settled = true;
    if (await challenged()) throw new InteractiveLoginRequired('challenge_detected');
    // Many forms answer a wrong password from another address that shows the form again. That is not a landing.
    if (options?.onLanding && !profile.post_login_condition) {
      try { await password.waitFor({ state: 'hidden', timeout: Math.min(timeout, 3_000) }); }
      catch {
        if (answer.trouble() || sends.repeated() || !answer.received()) throw unknown();
        throw await refused('El sistema volvió a mostrar el formulario de acceso.');
      }
    }
    options?.onLanding?.(page.url());
    if (options?.onTabStorage) options.onTabStorage(await readTabStorage(page, [credentials.password]));
    return await browserContext.storageState();
  } finally {
    await page.close().catch(() => {});
  }
}
