import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { readSessionSignal, SIGN_IN_BROWSER_ARGS } from '@qap/auth';
import type { AuthProfile } from '@qap/shared';
import { chromium } from 'playwright-core';
import { afterEach, expect, it, vi } from 'vitest';

import { captureVerifiedPassword } from '../verified-handoff.js';

const PASSWORD = 'girasol-Tz4471';
let server: Server | undefined;
afterEach(() => { server?.closeAllConnections(); server?.close(); server = undefined; });

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A dashboard with a sign-in. `panel` answers the page inside; `visit` counts its loads with a session. */
async function system(options: { tab?: boolean; public?: string; panel: (response: ServerResponse, visit: number) => unknown }) {
  const log: string[] = [];
  let visits = 0;
  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    log.push(`${request.method} ${request.url}`);
    let body = '';
    request.setEncoding('utf8').on('data', (chunk: string) => { body += chunk; });
    await once(request, 'end');
    const html = (text: string) => response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html>' + text);
    if (request.url === '/login' && request.method === 'POST') {
      if (new URLSearchParams(body).get('password') !== PASSWORD) return response.writeHead(401).end();
      return response.writeHead(302, { location: '/panel', 'set-cookie': 'sid=ok; Path=/; HttpOnly' }).end();
    }
    if (request.url === '/entrar') return response.end(new URLSearchParams(body).get('password') === PASSWORD ? 'ficha-abc' : '');
    if (request.url === '/login') {
      return html(`<form method="post" action="/login" ${options.tab ? `onsubmit="event.preventDefault(); fetch('/entrar', { method: 'POST', body: new URLSearchParams(new FormData(this)) })
        .then(r => r.text()).then(t => { sessionStorage.setItem('token', t); sessionStorage.setItem('recordar', 'x' + this.password.value); location.href = '/panel'; })"` : ''}>
        <input name="email"><input type="password" name="password"><button type="submit">Iniciar sesión</button></form>${options.public ?? ''}`);
    }
    if (request.url !== '/panel') return response.writeHead(404).end();
    if (options.tab) return html('<script>if (!sessionStorage.getItem("token")) location.replace("/login")</script><h1>Panel</h1>');
    if (!/sid=ok/.test(request.headers.cookie ?? '')) return response.writeHead(302, { location: '/login' }).end();
    return options.panel(response, ++visits);
  };
  server = createServer((request, response) => { void answer(request, response); });
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const enter = (timeoutMs = 45_000) => captureVerifiedPassword({ origin, loginUrl: `${origin}/login`, timeoutMs },
    { id: 'qa', role: 'qa', env: 'local', login_route: '/login', login_mode: 'auto' } as unknown as AuthProfile,
    { username: 'qa', password: PASSWORD }, new AbortController().signal);
  return { origin, enter, log };
}
const page = (response: ServerResponse, content: string) => response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>' + content);
const FLOATING = '<style>body{margin:0}main{position:absolute;inset:0}</style><main><h1>Panel</h1></main>';
const sends = (log: string[]) => log.filter(line => line.startsWith('POST')).length;

it('confirma la sesión de un panel con contenido flotante y peticiones canceladas', async () => {
  const { enter, log } = await system({ panel: response => page(response, FLOATING +
    '<script>for (let i = 0; i < 40; i++) { const c = new AbortController(); fetch("/x" + i, { signal: c.signal }).catch(() => {}); setTimeout(() => c.abort(), i % 4); }</script>') });
  const launch = vi.spyOn(chromium, 'launch');
  expect(await enter()).toMatchObject({ verificationPath: '/panel', state: { cookies: [{ name: 'sid' }] } });
  // Over HTTP/2 the browser itself would send the password again after a cut.
  expect(launch.mock.calls.map(([options]) => options?.args)).toEqual([[...SIGN_IN_BROWSER_ARGS]]);
  expect(sends(log)).toBe(1);
}, 60_000);

it('guarda la sesión que vive solo en la pestaña, sin lo que contiene la contraseña', async () => {
  const { origin, enter } = await system({ tab: true, panel: () => undefined });
  const result = await enter();
  expect(result.state?.origins).toEqual([{ origin, localStorage: [], sessionStorage: [{ name: 'token', value: 'ficha-abc' }] }]);
  expect(JSON.stringify(result)).not.toContain(PASSWORD);
}, 60_000);

it('un acceso lento no deja sin tiempo a la comprobación', async () => {
  const { enter } = await system({ panel: async response => { await wait(4000); page(response, FLOATING); } });
  // The sign-in takes more than four seconds, and so does its check: together they exceed this limit.
  expect(await enter(7500)).toMatchObject({ verificationPath: '/panel' });
}, 60_000);

it('la señal guardada no cuenta lo que también ve quien no ha entrado', async () => {
  const shared = '<footer><a href="/ayuda">Ayuda</a><a href="/contacto">Contacto</a><a href="/precios">Precios</a></footer>';
  const inside = '<nav><a href="/creditos">Créditos</a></nav><h1>Panel de Rosalba</h1>' + shared;
  let open = true;
  const { enter } = await system({ public: shared, panel: response => page(response, open ? inside : shared) });
  const result = await enter();
  expect(result.signal).toMatchObject({ url: expect.stringMatching(/\/panel$/), notice: false, refused: false });
  expect(result.signal!.marks).toHaveLength(2);
  expect(JSON.stringify(result.signal)).not.toMatch(/Rosalba|creditos/);
  const browser = await chromium.launch();
  try {
    const ask = async () => readSessionSignal(await (await browser.newContext({ storageState: result.state })).newPage(), result.signal!, result.signal, 1000);
    expect(await ask()).toMatchObject({ status: 'open' });
    open = false;
    expect(await ask()).toEqual({ status: 'closed' });
  } finally { await browser.close(); }
}, 90_000);

it('una portada que tarda más de diez segundos no cuenta como acceso fallido', async () => {
  const { enter, log } = await system({ panel: async (response, visit) => { if (visit === 1) await wait(10_500); page(response, FLOATING); } });
  expect(await enter()).toMatchObject({ verificationPath: '/panel' });
  expect(sends(log)).toBe(1);
}, 90_000);

it('repite una carga que se corta, sin volver a enviar la contraseña', async () => {
  const { enter, log } = await system({ panel: (response, visit) => visit === 2 ? response.destroy() : page(response, FLOATING) });
  expect(await enter()).toMatchObject({ verificationPath: '/panel' });
  expect(sends(log)).toBe(1);
}, 60_000);

it('si no puede comprobarla, dice en qué paso se detuvo y no repite el acceso', async () => {
  const { enter, log } = await system({ panel: (response, visit) => page(response, visit === 1 ? FLOATING : '<style>body{visibility:hidden}</style><h1>Panel</h1>') });
  expect(await enter()).toMatchObject({ code: 'authentication_required', failureReason: 'verification_route_unavailable',
    sessionCheck: { con_sesion: true, paso: 'ver_contenido', motivo: 'tiempo_agotado' } });
  expect(sends(log)).toBe(1);
}, 60_000);
