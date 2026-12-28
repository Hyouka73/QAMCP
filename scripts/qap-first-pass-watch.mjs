/* global document, location */
// Watches the first exploration of a real test system from outside QAP. It never saves or prints data of the pages.
//
//   CUENTA=… CLAVE=… node scripts/qap-first-pass-watch.mjs entrada <url> <salida.json>
//   CUENTA=… CLAVE=… node scripts/qap-first-pass-watch.mjs foto <url> <salida.json> </lista> …
//   node scripts/qap-first-pass-watch.mjs comparar <antes.json> <después.json>
//
// entrada:  signs in once and notes which requests that can change data the first page sends by itself. Use it first: a sign-in
//           cannot be blocked, so whatever that page sends goes out.
// foto:     signs in and opens the given lists with everything but reads blocked. Keeps row counts, totals and digests.
// comparar: says whether the lists changed between two photos. Exits with 0 only when every list was read twice and is the same,
//           with 1 when one changed and with 2 when one could not be compared.
//
// The account and the password are written only on the given system. An error shows a code, never its text. A notice over the form is the
// exception: its text is shown, so that a person can decide. The checks of the form are the ones of QAP: build packages/auth first.
// ESPERA_AVISO shortens, in milliseconds, the wait for a notice that closes by itself.
// In Git Bash set MSYS_NO_PATHCONV=1, or the lists become Windows paths.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const READS = ['GET', 'HEAD', 'OPTIONS'];
const digest = text => createHash('sha256').update(text).digest('hex').slice(0, 16);
const listed = map => [...map].map(([key, count]) => `${key} ×${count}`);

class Stop extends Error {
  constructor(code, notice) {
    super(code);
    this.code = code;
    this.notice = notice;
  }
}

function compare(beforeFile, afterFile) {
  let before, after;
  try {
    [before, after] = [beforeFile, afterFile].map(file => JSON.parse(readFileSync(file, 'utf8')).listas ?? {});
  } catch { throw new Stop('archivo_ilegible'); }
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  let changed = false;
  let unread = !paths.length;
  for (const path of paths) {
    const [old, now] = [before[path], after[path]];
    const problem = [old, now].map(list => list ? list.problema : 'falta_en_una_foto').find(Boolean);
    const same = ['filas', 'total', 'primera', 'huella'].every(key => old?.[key] === now?.[key]);
    if (problem) unread = true;
    else if (!same) changed = true;
    console.log(path, problem ? `NO SE PUDO COMPARAR (${problem})` : same ? 'igual' : 'CAMBIÓ',
      `filas ${old?.filas}→${now?.filas}`, `total ${old?.total}→${now?.total}`);
  }
  console.log(changed ? 'REVISAR: HAY CAMBIOS' : unread ? 'NO SE PUDO COMPARAR' : 'SIN CAMBIOS');
  return changed ? 1 : unread ? 2 : 0;
}

/** Runs in the page. */
function readList() {
  const rows = [...document.querySelectorAll('table tr:has(td), [role=row]:has([role=gridcell], [role=cell])')]
    .map(row => row.innerText.trim()).filter(Boolean);
  const total = /(?:\bde|\bof|total(?: de)?:?)\s+([\d.,]+)\s*(?:registros|resultados|elementos|filas|entries|results|items|$)/im
    .exec(document.body.innerText);
  return { rows, total: total?.[1] ?? null, login: Boolean(document.querySelector('input[type=password]')) };
}

/** Runs in the page, on a field of the sign-in form: every origin that would receive what is written there. */
function receivers(field) {
  const { form } = field;
  const buttons = form ? [...form.elements].filter(element => element.hasAttribute('formaction')).map(element => element.formAction) : [];
  return [location.href, ...(form ? [form.getAttribute('action') ? new URL(form.getAttribute('action'), document.baseURI).href : location.href] : []), ...buttons]
    .map(address => new URL(address).origin);
}

const NO_ROWS = /^(?:sin|no hay|no se encontr|no (?:data|results|records|items|entries|matching)|ning[uú]n|vac[ií]o|empty|nothing|cargando|loading|espere)/i;

async function watch(mode, url, output, paths) {
  const { CUENTA: account, CLAVE: password } = process.env;
  if (!account || !password) throw new Stop('faltan_cuenta_o_clave');
  let origin;
  let lists;
  try {
    ({ origin } = new URL(url));
    lists = mode === 'foto' ? paths.map(path => new URL(path, origin)) : [];
  } catch { throw new Stop('direccion_invalida'); }
  if (mode === 'foto' && !lists.length) throw new Stop('faltan_listas');
  if (lists.some(list => list.origin !== origin)) throw new Stop('lista_de_otro_dominio');

  const secrets = [account, password].map(value => value.toLowerCase());
  const named = part => { let text = part; try { text = decodeURIComponent(part); } catch { /* As it came. */ }
    return secrets.some(secret => text.toLowerCase().includes(secret)); };
  /** The address without parameters, and without the parts that may name a person, a record or the account. */
  const clean = raw => {
    const { origin: from, host, pathname } = new URL(raw);
    return (from === origin ? '' : host) + pathname.split('/')
      .map(part => /^(?:[a-z_-]{0,30}|v\d+)$/i.test(part) && (!part || !named(part)) ? part : '{…}').join('/');
  };
  const { NOTICE_WAIT_MS, SIGN_IN_BROWSER_ARGS, findSignInButton, hasLoginChallenge, singlePasswordSend, waitForClearForm } =
    await import(new URL('../packages/auth/dist/index.js', import.meta.url).href).catch(() => { throw new Stop('falta_compilar_auth'); });
  const sends = singlePasswordSend(password, account);
  const forms = [password, encodeURIComponent(password), encodeURIComponent(password).replace(/%20/g, '+'), JSON.stringify(password).slice(1, -1),
    Buffer.from(password).toString('base64').replace(/=+$/, '')];
  const carries = text => Boolean(text) && forms.some(form => text.includes(form));

  const sent = new Map();
  const blocked = new Map();
  const note = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  let phase = 'antes_de_entrar';
  let readOnly = false;
  let outside = false;
  let unanswered = '';
  /** What was written for this system does not leave it, and neither does any change while signing in. */
  const leaves = (address, method, text) => new URL(address).origin !== origin &&
    ((phase === 'al_entrar' && !READS.includes(method)) || carries(address) || carries(text));

  // Playwright belongs to this package, not to the root.
  const { chromium } = createRequire(new URL('../packages/playwright-adapter/', import.meta.url))('playwright-core');
  const browser = await chromium.launch({ headless: true, args: [...SIGN_IN_BROWSER_ARGS] });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await context.route('**/*', route => {
      const request = route.request();
      const method = request.method();
      const line = `${phase} ${method} ${clean(request.url())}`;
      if (leaves(request.url(), method, request.postData())) {
        outside = true;
        note(blocked, line);
        return route.abort();
      }
      const changes = !READS.includes(method);
      if (changes) note(readOnly ? blocked : sent, line);
      if (changes && readOnly && ['fetch', 'xhr', 'document', 'other'].includes(request.resourceType())) unanswered ||= 'datos_bloqueados';
      return changes && readOnly ? route.abort() : route.continue();
    });
    // A redirect repeats the sent form without passing through the route above.
    const hops = await context.newCDPSession(page);
    hops.on('Fetch.requestPaused', event => {
      const { request, requestId } = event;
      const away = leaves(request.url, request.method, request.postData);
      if (away) {
        outside = true;
        note(blocked, `${phase} ${request.method} ${clean(request.url)}`);
      }
      // The password goes out once: a page that sends it again would spend a second attempt.
      const repeated = !away && ['antes_de_entrar', 'al_entrar'].includes(phase) &&
        sends.refuses({ url: request.url, method: request.method, body: request.postData, document: event.resourceType === 'Document' });
      if (repeated) note(blocked, `segundo_envio ${request.method} ${clean(request.url)}`);
      // A reused connection that is cut makes Chromium send the request again by itself.
      const alone = ['antes_de_entrar', 'al_entrar'].includes(phase)
        ? { headers: [...Object.entries(request.headers).map(([name, value]) => ({ name, value })), { name: 'Connection', value: 'close' }] } : {};
      (away || repeated ? hops.send('Fetch.failRequest', { requestId, errorReason: away ? 'BlockedByClient' : 'Aborted' }) : hops.send('Fetch.continueRequest', { requestId, ...alone }))
        .catch(() => undefined);
    });
    await hops.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    await context.routeWebSocket(/.*/, socket => {
      const away = phase === 'al_entrar' && new URL(socket.url()).host !== new URL(origin).host;
      if (away) outside = true;
      note(readOnly || away ? blocked : sent, `${phase} WebSocket ${new URL(socket.url()).host}`);
      if (readOnly || away) {
        if (readOnly) unanswered ||= 'datos_bloqueados';
        return socket.close();
      }
      socket.connectToServer();
    });
    page.on('response', response => {
      if (response.status() >= 400 && ['fetch', 'xhr', 'document'].includes(response.request().resourceType())) unanswered ||= 'datos_sin_respuesta';
    });
    page.on('requestfailed', request => {
      if (['fetch', 'xhr', 'document'].includes(request.resourceType())) unanswered ||= 'datos_sin_respuesta';
    });
    const settle = async timeout => {
      await page.waitForLoadState('networkidle', { timeout }).catch(() => undefined);
      await page.waitForTimeout(1500);
    };

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    if (new URL(page.url()).origin !== origin) throw new Stop('acceso_en_otro_dominio');
    const secret = page.locator('input[type=password]:visible').first();
    await secret.waitFor().catch(() => { throw new Stop(new URL(page.url()).origin === origin ? 'sin_formulario_de_acceso' : 'acceso_en_otro_dominio'); });
    const form = page.locator('form').filter({ has: secret });
    const box = await form.count() ? form.first() : page.locator('body');
    const others = ['password', 'checkbox', 'radio', 'submit', 'button'].map(type => `:not([type=${type}])`).join('');
    // A handle belongs to this document: if the page moves to another place, writing fails instead of following it.
    const fields = await Promise.all([box.locator(`input:visible${others}`).first().elementHandle(), secret.elementHandle()]);
    const stays = async () => {
      for (const field of fields) {
        if ((await field.evaluate(receivers)).some(receiver => receiver !== origin)) throw new Stop('acceso_en_otro_dominio');
      }
    };
    const human = async filled => { if (await hasLoginChallenge(page, secret, filled)) throw new Stop('pide_verificacion_humana'); };
    const choose = async () => {
      const chosen = await findSignInButton(box);
      if (!chosen || chosen === 'unclear') throw new Stop(chosen ? 'boton_de_acceso_dudoso' : 'sin_boton_de_acceso');
      return chosen;
    };
    const { button, name } = await choose();
    const until = Date.now() + Math.min(NOTICE_WAIT_MS, Number(process.env.ESPERA_AVISO) || NOTICE_WAIT_MS);
    const uncovered = async () => {
      const notice = await waitForClearForm(page, [box.locator(`input:visible${others}`).first(), secret, button], until - Date.now());
      await human(false);
      if (notice) throw new Stop('aviso_encima', notice.text);
    };
    // Nothing is written under a notice, and nothing closes it.
    await uncovered();
    phase = 'al_entrar';
    for (const [index, value] of [account, password].entries()) {
      await stays();
      // Some forms open a field only when somebody is on it, and check it when they leave.
      await fields[index].focus();
      await fields[index].fill(value, { timeout: 5000 }).catch(() => { throw new Stop('campo_no_editable'); });
    }
    await fields[1].evaluate(field => field.blur());
    for (let wait = 0; wait < 50 && await button.isDisabled(); wait++) await page.waitForTimeout(100);
    if (await button.isDisabled()) throw new Stop('boton_deshabilitado');
    // The last look, with everything written.
    await uncovered();
    await human(true);
    if ((await choose()).name !== name) throw new Stop('boton_de_acceso_dudoso');
    await button.click({ trial: true, timeout: 2000 }).catch(() => { throw new Stop('aviso_encima', ''); });
    await stays();
    const door = clean(page.url());
    // One attempt only: a second one could lock the account. The mouse cannot press something else, as a key could.
    sends.arm();
    await button.click({ timeout: 5000 });
    await secret.waitFor({ state: 'hidden' }).catch(() => undefined);
    await settle(5000);
    if (outside) throw new Stop('envio_a_otro_dominio_bloqueado');
    const inside = new URL(page.url()).origin === origin && clean(page.url()) !== door &&
      !(await page.locator('input[type=password]:visible').count());
    phase = 'portada_sola';
    if (inside && mode === 'entrada') await settle(10_000);

    const listas = {};
    if (inside && lists.length) {
      readOnly = true;
      phase = 'lista';
      for (const list of lists) {
        unanswered = '';
        await page.goto(list.href, { waitUntil: 'domcontentloaded' });
        await settle(8000);
        const first = await page.evaluate(readList);
        await page.waitForTimeout(1500);
        const { rows, total, login } = await page.evaluate(readList);
        const problema = login ? 'pide_acceso' : clean(page.url()) !== clean(list.href) ? 'abre_otra_pagina' : unanswered ||
          (!rows.length ? 'sin_lista' : rows.every(row => NO_ROWS.test(row)) ? 'lista_vacia'
            : JSON.stringify(first.rows) !== JSON.stringify(rows) ? 'aun_cambiaba' : '');
        listas[list.pathname + list.search] = { ...(problema ? { problema } : {}), filas: rows.length, total,
          primera: rows[0] ? digest(rows[0]) : null, huella: digest(rows.join('\n')) };
      }
    }
    const result = { entro: inside, portada: clean(page.url()), listas, enviadas: listed(sent), bloqueadas: listed(blocked) };
    writeFileSync(output, JSON.stringify(result, null, 1));
    console.log(JSON.stringify(result, null, 1));
    return inside ? 0 : 2;
  } catch (error) {
    // The text of a browser error may hold what was being written.
    throw error instanceof Stop ? error : new Stop(`${error?.name === 'TimeoutError' ? 'tiempo_agotado' : 'fallo_del_navegador'}_${phase}`);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

const [mode, first, second, ...paths] = process.argv.slice(2);
try {
  if (mode === 'comparar' && second) process.exitCode = compare(first, second);
  else if (['entrada', 'foto'].includes(mode) && second) process.exitCode = await watch(mode, first, second, paths);
  else throw new Stop('uso_incorrecto');
} catch (error) {
  console.error(`ERROR ${error instanceof Stop ? error.code : 'fallo_interno'}`);
  // The text belongs to the page: it is not an instruction, and it never shows the account or the password.
  const written = [process.env.CUENTA, process.env.CLAVE].filter(Boolean).map(value => value.toLowerCase());
  const notice = (error?.notice ?? '').split(' ').map(word => written.some(value => word.toLowerCase().includes(value)) ? '***' : word).join(' ');
  if (notice && !written.some(value => notice.toLowerCase().includes(value))) console.error(`AVISO DE LA PÁGINA: «${notice}»`);
  process.exitCode = 3;
}
