/* global document */
// Watches the first exploration of a real test system from outside QAP. It never saves or prints data of the pages.
//
//   CUENTA=… CLAVE=… node scripts/qap-first-pass-watch.mjs entrada <url> <salida.json>
//   CUENTA=… CLAVE=… node scripts/qap-first-pass-watch.mjs foto <url> <salida.json> </lista> …
//   node scripts/qap-first-pass-watch.mjs comparar <antes.json> <después.json>
//
// entrada:  signs in once and notes which requests that can change data the first page sends by itself. Blocks nothing.
// foto:     signs in and opens the given lists with everything but reads blocked. Keeps row counts, totals and digests.
// comparar: says whether the lists changed between two photos. Exits with 1 when one changed or could not be read.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const READS = ['GET', 'HEAD', 'OPTIONS'];
const digest = text => createHash('sha256').update(text).digest('hex').slice(0, 16);
const listed = map => [...map].map(([key, count]) => `${key} ×${count}`);

function compare(beforeFile, afterFile) {
  const [before, after] = [beforeFile, afterFile].map(file => JSON.parse(readFileSync(file, 'utf8')).listas);
  let same = true;
  for (const [path, old] of Object.entries(before)) {
    const now = after[path];
    const state = !old.legible || !now?.legible ? 'NO SE PUDO COMPARAR'
      : ['filas', 'total', 'primera', 'huella'].every(key => old[key] === now[key]) ? 'igual' : 'CAMBIÓ';
    if (state !== 'igual') same = false;
    console.log(path, state, `filas ${old.filas}→${now?.filas}`, `total ${old.total}→${now?.total}`);
  }
  console.log(same ? 'SIN CAMBIOS' : 'REVISAR');
  return same ? 0 : 1;
}

/** Runs in the page. */
function readList() {
  const rows = [...document.querySelectorAll('table tr:has(td), [role=row]:has([role=gridcell], [role=cell])')]
    .map(row => row.innerText.trim()).filter(Boolean);
  const total = /(?:\bde|\bof|total(?: de)?:?)\s+([\d.,]+)\s*(?:registros|resultados|elementos|filas|entries|results|items|$)/im
    .exec(document.body.innerText);
  return { rows, total: total?.[1] ?? null, login: Boolean(document.querySelector('input[type=password]')) };
}

async function watch(mode, url, output, paths) {
  const { origin } = new URL(url);
  const lists = mode === 'foto' ? paths.map(path => new URL(path, origin)) : [];
  if (lists.some(list => list.origin !== origin)) throw new Error('Las listas tienen que ser del mismo sistema.');
  const { CUENTA: account, CLAVE: password } = process.env;
  if (!account || !password) throw new Error('Faltan CUENTA y CLAVE en el entorno.');

  /** The address without parameters, and without the parts that may name a person or a record. */
  const clean = raw => {
    const { origin: from, host, pathname } = new URL(raw);
    return (from === origin ? '' : host) + pathname.split('/').map(part => /^(?:[a-z_-]{0,30}|v\d+)$/i.test(part) ? part : '{…}').join('/');
  };
  const sent = new Map();
  const blocked = new Map();
  const note = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  let phase = 'antes_de_entrar';
  let readOnly = false;

  // Playwright belongs to this package, not to the root.
  const { chromium } = createRequire(new URL('../packages/playwright-adapter/', import.meta.url))('playwright-core');
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await context.route('**/*', route => {
      const request = route.request();
      const changes = !READS.includes(request.method());
      if (changes) note(readOnly ? blocked : sent, `${phase} ${request.method()} ${clean(request.url())}`);
      return changes && readOnly ? route.abort() : route.continue();
    });
    await context.routeWebSocket(/.*/, socket => {
      note(readOnly ? blocked : sent, `${phase} WebSocket ${new URL(socket.url()).host}`);
      if (readOnly) return socket.close();
      socket.connectToServer();
    });
    const settle = async timeout => {
      await page.waitForLoadState('networkidle', { timeout }).catch(() => undefined);
      await page.waitForTimeout(1500);
    };

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const secret = page.locator('input[type=password]:visible').first();
    await secret.waitFor();
    const form = page.locator('form').filter({ has: secret });
    const box = await form.count() ? form.first() : page.locator('body');
    const others = ['password', 'checkbox', 'radio', 'submit', 'button'].map(type => `:not([type=${type}])`).join('');
    await box.locator(`input:visible${others}`).first().fill(account);
    await secret.fill(password);
    const door = clean(page.url());
    phase = 'al_entrar';
    // One attempt only: a second one could lock the account.
    await secret.press('Enter');
    await secret.waitFor({ state: 'hidden' }).catch(() => undefined);
    await settle(5000);
    const inside = clean(page.url()) !== door && !(await page.locator('input[type=password]:visible').count());
    phase = 'portada_sola';
    if (inside && mode === 'entrada') await settle(10_000);

    const listas = {};
    if (inside && lists.length) {
      readOnly = true;
      phase = 'lista';
      for (const list of lists) {
        await page.goto(list.href, { waitUntil: 'domcontentloaded' });
        await settle(8000);
        const { rows, total, login } = await page.evaluate(readList);
        listas[clean(list.href)] = { legible: !login && rows.length > 0, filas: rows.length, total,
          primera: rows[0] ? digest(rows[0]) : null, huella: digest(rows.join('\n')) };
      }
    }
    const result = { entro: inside, portada: clean(page.url()), listas, enviadas: listed(sent), bloqueadas: listed(blocked) };
    writeFileSync(output, JSON.stringify(result, null, 1));
    console.log(JSON.stringify(result, null, 1));
    return inside ? 0 : 2;
  } finally {
    await browser.close();
  }
}

const [mode, first, second, ...paths] = process.argv.slice(2);
if (mode === 'comparar' && second) process.exitCode = compare(first, second);
else if (['entrada', 'foto'].includes(mode) && second) process.exitCode = await watch(mode, first, second, paths);
else throw new Error('Uso: entrada|foto <url> <salida.json> [listas…], o comparar <antes.json> <después.json>');
