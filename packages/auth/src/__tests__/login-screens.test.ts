import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { executeAutoLogin, InteractiveLoginRequired } from '../modes/auto-login.js';
import { singlePasswordSend } from '../modes/login-form.js';

// The same screens for QAP and for the watcher of the first pass, which uses the built package.
const script = fileURLToPath(new URL('../../../../scripts/qap-first-pass-watch.mjs', import.meta.url));
const ACCOUNT = 'cuentainventada';
const PASSWORD = 'Clave-Inventada 88';

const form = ({ before = '', inside = '', button = '<button>Entrar</button>', field = '' } = {}) =>
  `<form method="post" action="/entrar">${before}<input name="u" autocomplete="username"><input name="p" type="password" ${field}>${inside}${button}</form>`;
const over = (html: string, attributes = '') => `<div id="aviso" ${attributes} style="position:fixed;inset:0;background:#fff">${html}</div>`;
const accept = '<button type="button" onclick="fetch(\'/acepto\', { method: \'POST\' })">Acepto</button>';
const leaves = (ms: number) => `<script>setTimeout(() => document.getElementById('aviso').remove(), ${ms})</script>`;
const picture = '<svg width="120" height="40"><text y="20">x7Kp</text></svg>';

const enters: Record<string, string> = {
  'un formulario sencillo, con "Recordarme" y un chat flotante': form({ inside: '<label><input type="checkbox" name="r">Recordarme</label>' }) +
    '<iframe src="/marco" style="position:fixed;right:0;bottom:0;width:60px;height:60px"></iframe>',
  'una felicitación que se cierra sola': form() + over('Felices fiestas <button type="button">Continuar</button>') + leaves(1500),
  'un campo que se abre al colocarse y un botón que tarda': form({ field: 'readonly onfocus="this.removeAttribute(\'readonly\')" onblur="setTimeout(() => { b.disabled = false }, 300)"',
    button: '<button id="b" disabled>Iniciar sesión</button>' }),
  '"Olvidé mi contraseña" antes del botón': form({ before: '<button formaction="/olvide">Olvidé mi contraseña</button>' }),
  'un botón de idioma y otro de "Ver" antes del botón': form({ before: '<button onclick="return false">Español</button>', inside: '<button onclick="return false">Ver</button>' }),
  'un botón que no es de envío': form({ button: '<button type="button" onclick="this.form.submit()">Acceder</button>' }),
  'una página que envía la contraseña al salir del campo': form({ field: 'onblur="fetch(\'/valida\', { method: \'POST\', body: this.value })"' }),
};

const TWICE = form({ button: '<button onclick="fetch(\'/entrar\', { method: \'POST\', body: new URLSearchParams(new FormData(this.form)) })">Entrar</button>' });

const stops: Record<string, { html: string; reason: string; text?: string }> = {
  'unos términos que hay que aceptar': { html: form() + over(`Debes aceptar los términos ${accept}`), reason: 'notice_over_form', text: 'Debes aceptar los términos' },
  'una sesión que se cerraría': { html: form() + over('Ya hay una sesión abierta. Si entras se cerrará.'), reason: 'notice_over_form', text: 'se cerrará' },
  'un aviso que atrae el teclado': { html: form() + over(`Condiciones ${accept}`) +
    '<script>addEventListener("focusin", () => document.querySelector("#aviso button").focus())</script>', reason: 'notice_over_form', text: 'Condiciones' },
  'un aviso con una casilla': { html: form() + over('Condiciones <input type="checkbox">') + leaves(1500), reason: 'notice_over_form', text: 'Condiciones' },
  'un aviso que aparece al escribir': { html: form({ field: 'onblur="aviso.hidden = false"' }) + over('Contraseña por vencer', 'hidden'), reason: 'notice_over_form', text: 'por vencer' },
  'un cuadro que no tapa el botón': { html: form() + '<div role="dialog" aria-modal="true" style="position:fixed;bottom:0">Acepta para seguir</div>', reason: 'notice_over_form', text: 'Acepta para seguir' },
  'un captcha encima': { html: form() + over('<iframe src="/marco?recaptcha" style="width:300px;height:80px"></iframe>'), reason: 'challenge_detected' },
  'una verificación sin nombre en un marco': { html: form() + '<iframe src="/marco" width="300" height="80"></iframe>', reason: 'challenge_detected' },
  'una verificación que se dibuja sola': { html: form({ inside: '<div class="cf-turnstile"></div>' }), reason: 'challenge_detected' },
  'una imagen con letras y su campo': { html: form({ inside: `${picture}<input name="letras">` }), reason: 'challenge_detected' },
  'una imagen que dice captcha': { html: form({ inside: '<img alt="captcha" width="90" height="30" src="/marco">' }), reason: 'challenge_detected' },
  'una suma': { html: form({ inside: '<label>¿Cuánto es 3 + 4? <input name="suma"></label>' }), reason: 'challenge_detected' },
  'una casilla de "No soy un robot"': { html: form({ inside: '<label><input type="checkbox">No soy un robot</label>' }), reason: 'challenge_detected' },
  'una pieza que hay que arrastrar': { html: form({ inside: '<canvas width="200" height="60"></canvas>' }), reason: 'challenge_detected' },
  'un captcha que llega tarde': { html: form({ field: 'onblur="late.innerHTML = \'<iframe src=/marco?captcha width=300 height=80></iframe>\'"' }) + '<div id="late"></div>', reason: 'challenge_detected' },
  'dos botones que no dicen cuál entra': { html: form({ button: '<button>Norte</button><button>Sur</button>' }), reason: 'login_button_unclear' },
  'solo un botón de "Crear cuenta"': { html: form({ button: '<button>Crear cuenta</button>' }), reason: 'login_button_unclear' },
};
const CODES: Record<string, string> = { notice_over_form: 'aviso_encima', challenge_detected: 'pide_verificacion_humana', login_button_unclear: 'boton_de_acceso_dudoso' };

describe('pantallas de acceso', () => {
  let browser: Browser;
  let server: Server;
  let base: string;
  let origin: string;
  const pages = [...Object.values(enters), ...Object.values(stops).map(item => item.html), TWICE];
  const received: Record<string, string[]> = {};

  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), 'qap-screens-'));
    // The first part of the address says which screen and who opens it.
    server = createServer((request, response) => {
      const [, key, ...rest] = (request.url ?? '').split('/');
      let body = '';
      request.on('data', chunk => { body += String(chunk); });
      request.on('end', () => {
        const path = '/' + rest.join('/');
        const from = key.includes('-') ? key : /\/(\w+-\w+)\//.exec(request.headers.referer ?? '')?.[1] ?? '';
        const real = key.includes('-') ? path : request.url ?? '';
        const text = decodeURIComponent((body + (request.url ?? '')).replace(/\+/g, ' '));
        if (text.includes(PASSWORD) || real === '/acepto') (received[from] ??= []).push(`${request.method} ${real}`);
        const html = real === '/' ? pages[Number(from.split('-')[0])] : real === '/inicio' ? '<h1>Inicio</h1>' : '<p>.</p>';
        if (real === '/entrar') response.writeHead(303, { location: '/inicio', 'set-cookie': 'sid=ok; Path=/' }).end();
        else response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html);
      });
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
    server.closeAllConnections();
    server.close();
    rmSync(base, { recursive: true, force: true });
  });

  const qap = async (index: number) => {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    let submits = 0;
    try {
      await executeAutoLogin({ id: 'p', env: 'local', username: ACCOUNT, credential_source: 'keychain', login_mode: 'auto', login_route: `${origin}/${index}-qap/` },
        { username: ACCOUNT, password: PASSWORD }, context, { origin, timeoutMs: 5000, onLanding: () => undefined, onSubmit: () => { submits += 1; } });
      return { submits };
    } catch (error) {
      if (!(error instanceof InteractiveLoginRequired)) throw error;
      return { submits, reason: error.reason, text: error.detail };
    } finally { await context.close(); }
  };
  const watcher = (index: number) => new Promise<string>(done => {
    execFile(process.execPath, [script, 'entrada', `${origin}/${index}-vigia/`, join(base, `${index}.json`)],
      { env: { ...process.env, CUENTA: ACCOUNT, CLAVE: PASSWORD, ESPERA_AVISO: '4000' } }, (_error, stdout, stderr) => done(stdout + stderr));
  });

  it.concurrent.each(Object.keys(enters).map((name, index) => ({ name, index })))('entra con un solo envío: $name', async ({ index }) => {
    const [own, watched] = [await qap(index), await watcher(index)];
    expect(own).toEqual({ submits: 1 });
    expect(watched).toContain('"entro": true');
    expect(received[`${index}-qap`]).toEqual(['POST /entrar']);
    expect(received[`${index}-vigia`]).toEqual(['POST /entrar']);
  }, 60_000);

  it.concurrent.each(Object.entries(stops).map(([name, screen], index) => ({ name, ...screen, index: index + Object.keys(enters).length })))(
    'se detiene sin enviar ni aceptar nada: $name', async ({ index, reason, text }) => {
      const [own, watched] = [await qap(index), await watcher(index)];
      expect(own).toMatchObject({ submits: 0, reason });
      expect(watched).toContain(`ERROR ${CODES[reason]}\n`);
      if (text) {
        expect(own.text).toContain(text);
        expect(watched).toContain(text);
      }
      expect([received[`${index}-qap`], received[`${index}-vigia`]]).toEqual([undefined, undefined]);
    }, 60_000);

  it('bloquea en la red el segundo envío de una página que envía dos veces', async () => {
    const index = pages.length - 1;
    const [own, watched] = await Promise.all([qap(index), watcher(index)]);
    // The page breaks its own sign-in, so QAP may not know the result. What matters: one attempt, and never "wrong password".
    expect(own.submits).toBe(1);
    expect(own.reason).not.toBe('credentials_rejected');
    expect(watched).toContain('segundo_envio POST');
    expect([received[`${index}-qap`], received[`${index}-vigia`]]).toEqual([['POST /entrar'], ['POST /entrar']]);
  }, 60_000);

  it('deja salir la contraseña una vez, también si es igual a la cuenta', () => {
    const post = (body: string, url = 'https://a.test/entrar') => ({ url, method: 'POST', body, document: false });
    const one = singlePasswordSend('clave 1', 'ana');
    expect(one.refuses(post('p=clave+1'))).toBe(true);
    one.arm();
    expect([post('p=clave+1'), post('{"p":"clave 1"}'), post('p=clave%201')].map(one.refuses)).toEqual([false, true, true]);
    // A digest instead of the password.
    expect([post('h=abc'), post('h=abc'), post('h=otra')].map(one.refuses)).toEqual([false, true, false]);
    const same = singlePasswordSend('ana123', 'Ana123');
    expect(same.refuses(post('usuario=ana123'))).toBe(false);
    same.arm();
    expect([post('u=ana123&p=ana123'), post('visto=ana123'), post('u=ana123&p=ana123')].map(same.refuses)).toEqual([false, false, true]);
  });
});
