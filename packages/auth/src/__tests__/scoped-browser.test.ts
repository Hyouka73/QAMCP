import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createSecureServer, type ServerHttp2Stream } from 'node:http2';
import type { AddressInfo } from 'node:net';

import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { executeAutoLogin } from '../modes/auto-login.js';
import { restrictChromiumPage, SIGN_IN_BROWSER_ARGS } from '../scoped-browser.js';

const PAGES: Record<string, string> = {
  lecturas: 'for (let i = 0; i < 40; i++) { const c = new AbortController(); fetch("/dato?n=" + i, { signal: c.signal }).catch(() => {}); setTimeout(() => c.abort(), i % 4); }',
  imagenes: 'const im = new Image(); document.body.append(im); for (let i = 0; i < 60; i++) setTimeout(() => im.src = "/grafica?n=" + i, i % 5);',
  marcos: 'for (let i = 0; i < 20; i++) { const f = document.createElement("iframe"); f.src = "/marco?n=" + i; document.body.append(f); setTimeout(() => f.remove(), i % 6); }',
};
let server: Server;
let browser: Browser;
let origin: string;
const received: string[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    received.push(`${request.method} ${request.url}`);
    const script = PAGES[(request.url ?? '').slice(1)];
    if (!script) { setTimeout(() => response.end('x'), 30); return; }
    response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><body><h1>Panel</h1><script>${script}</script></body>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ headless: true });
}, 60_000);
afterAll(async () => { await browser?.close(); server?.closeAllConnections(); server?.close(); });

const withPage = async (run: (page: Page) => Promise<void>) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    await restrictChromiumPage(page, origin, true);
    await run(page);
  } finally { await context.close().catch(() => undefined); }
};

it.each(Object.keys(PAGES))('sigue abierta una página que cancela sus propias peticiones: %s', async name => {
  await withPage(async page => {
    await page.goto(`${origin}/${name}`);
    await page.waitForTimeout(500);
    expect(await page.locator('h1').innerText()).toBe('Panel');
    // The filter still works afterwards: nothing but reads of this origin goes out.
    received.length = 0;
    const sent = await page.evaluate(async other => Promise.all([fetch('/cambio', { method: 'POST', body: 'x' }), fetch(other)]
      .map(request => request.then(() => 'salió', () => 'bloqueada'))), origin.replace('127.0.0.1', 'localhost') + '/fuera');
    expect(sent).toEqual(['bloqueada', 'bloqueada']);
    expect(received.filter(line => /cambio|fuera/.test(line))).toEqual([]);
  });
}, 30_000);

it('se cierra todo si el control de las peticiones falla por otro motivo', async () => {
  let paused: ((event: unknown) => void) | undefined;
  let closed = 0;
  let failure = 'Protocol error (Fetch.continueRequest): Invalid InterceptionId.';
  const browser = { newBrowserCDPSession: async () => ({ on: () => undefined, send: async () => undefined, detach: async () => undefined }) };
  const context = { browser: () => browser, once: () => undefined, addInitScript: async () => undefined, routeWebSocket: async () => undefined, route: async () => undefined, on: () => undefined, close: async () => { closed++; },
    newCDPSession: async () => ({ on: (_: string, listener: typeof paused) => { paused = listener; },
      send: async (command: string) => { if (command !== 'Fetch.enable') throw new Error(failure); } }) };
  await restrictChromiumPage({ context: () => context } as unknown as Page, 'http://127.0.0.1:1');
  const ask = async () => {
    paused!({ requestId: '1', request: { url: 'http://127.0.0.1:1/', method: 'GET' }, resourceType: 'Fetch' });
    await new Promise(resolve => setTimeout(resolve, 0));
  };
  await ask();
  expect(closed).toBe(0);
  failure = 'Protocol error (Fetch.continueRequest): Internal error';
  await ask();
  expect(closed).toBe(1);
});

it.each([
  ['cierra la conexión', (stream: ServerHttp2Stream) => stream.session?.destroy()],
  ['rechaza la petición', (stream: ServerHttp2Stream) => stream.close(7)],
  ['pide HTTP/1.1', (stream: ServerHttp2Stream) => stream.close(13)],
])('la contraseña sale una sola vez si un sistema con HTTP/2 %s', async (_, cut) => {
  const file = (name: string) => readFileSync(new URL(`../../../playwright-adapter/test/fixtures/recon-tls/${name}`, import.meta.url));
  const form = '<form method="post" action="/login"><input name="email"><input type="password" name="password"><button type="submit">Iniciar sesión</button></form>';
  let sends = 0;
  const secure = createSecureServer({ key: file('test-only.key'), cert: file('test-only.pem'), allowHTTP1: true });
  secure.on('session', session => session.on('error', () => undefined));
  secure.on('stream', (stream: ServerHttp2Stream, headers) => {
    stream.on('error', () => undefined);
    if (headers[':method'] !== 'POST') { stream.respond({ ':status': 200, 'content-type': 'text/html' }); stream.end(form); return; }
    sends++;
    stream.once('data', () => cut(stream));
  });
  secure.on('request', (request, response) => {
    if (request.httpVersionMajor === 2) return;
    if (request.method !== 'POST') { response.setHeader('content-type', 'text/html'); response.end(form); return; }
    sends++;
    request.once('data', () => request.socket.destroy());
  });
  await new Promise<void>(resolve => secure.listen(0, '127.0.0.1', resolve));
  const address = `https://127.0.0.1:${(secure.address() as AddressInfo).port}`;
  const own = await chromium.launch({ headless: true, args: [...SIGN_IN_BROWSER_ARGS] });
  try {
    const context = await own.newContext({ ignoreHTTPSErrors: true, serviceWorkers: 'block' });
    await expect(executeAutoLogin({ id: 'qa', role: 'qa', env: 'local', login_route: address + '/login', login_mode: 'auto', verified: false } as never,
      { username: 'qa', password: 'girasol-Tz4471' }, context, { origin: address, timeoutMs: 6000, onLanding: () => undefined }))
      .rejects.toMatchObject({ reason: 'login_outcome_unknown' });
    expect(sends).toBe(1);
  } finally { await own.close(); secure.close(); }
}, 40_000);
