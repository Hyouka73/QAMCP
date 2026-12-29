import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { judgeSession, readSessionSignal, sessionNotices, type SessionSignal } from '../session-signal.js';

const NAMES = ['t Panel', 'a /creditos', 't Salir'];
let now = 0;
beforeEach(() => { vi.spyOn(Date, 'now').mockImplementation(() => now); });
afterEach(() => { vi.restoreAllMocks(); });
/** A page without a browser: `at` says what it shows after some milliseconds, on a clock of its own. */
function fakePage(at: (ms: number) => { url?: string; locked?: boolean; names?: string[]; text?: string; over?: string }, answers: { ms: number; status: number }[] = []) {
  let hear: ((response: unknown) => void) | undefined;
  const pass = (ms: number) => {
    for (const { ms: when, status } of answers) if (when > now && when <= now + ms) hear?.({ status: () => status, request: () => ({ resourceType: () => 'fetch' }) });
    now += ms;
    return Promise.resolve();
  };
  const page = {
    goto: () => { now = 0; return Promise.resolve({ ok: () => true, status: () => 200 }); }, on: (_name: string, listener: typeof hear) => { hear = listener; }, off: () => undefined,
    url: () => at(now).url ?? 'http://x.test/panel', waitForLoadState: () => Promise.resolve(), waitForTimeout: pass,
    locator: () => ({ count: () => Promise.resolve(at(now).locked ? 1 : 0), first: () => ({ isVisible: () => Promise.resolve(true) }) }),
    evaluate: () => { const { names = NAMES, text = 'Panel', over = '' } = at(now); return Promise.resolve({ names: [...names, `x ${text}`], text, over }); },
  } as unknown as Page;
  return { page, elapsed: () => now };
}
const target = { url: 'http://x.test/panel', selector: 'body' };
const save = async (text = 'Panel'): Promise<SessionSignal> => {
  const seen = await readSessionSignal(fakePage(() => ({ text })).page, target);
  if (seen.status !== 'open') throw new Error('not open');
  return { ...seen.signal, marks: seen.signal.marks.slice(0, -1) };
};
const later = <T extends object>(ms: number, change: T) => (now: number): Partial<T> => now >= ms ? change : {};

it('una página que sigue igual está abierta, y se mira unos segundos antes de decirlo', async () => {
  const { page, elapsed } = fakePage(() => ({}));
  expect(await readSessionSignal(page, target, await save())).toMatchObject({ status: 'open' });
  expect(elapsed()).toBeGreaterThanOrEqual(6000);
  expect(elapsed()).toBeLessThan(7000);
});

it.each([1500, 4000])('conserva el menú y a los %i ms pide entrar: está cerrada', async ms => {
  const saved = await save();
  for (const change of [{ url: 'http://x.test/login' }, { locked: true }, { over: 'Tu cuenta\nIniciar sesión' }, { text: 'Panel. Vuelve a identificarte' }, { text: 'Panel. Inicia sesión de nuevo' }]) {
    expect(await readSessionSignal(fakePage(later(ms, change)).page, target, saved), JSON.stringify(change)).toEqual({ status: 'closed' });
  }
  expect(await readSessionSignal(fakePage(() => ({}), [{ ms, status: 401 }]).page, target, saved)).toEqual({ status: 'closed' });
});

it('un 403 en un solo dato no la cierra; si no dan ninguno, queda en duda', async () => {
  const saved = await save();
  expect(await readSessionSignal(fakePage(() => ({}), [{ ms: 200, status: 200 }, { ms: 400, status: 403 }]).page, target, saved)).toMatchObject({ status: 'open' });
  expect(await readSessionSignal(fakePage(() => ({}), [{ ms: 200, status: 403 }, { ms: 400, status: 403 }]).page, target, saved)).toEqual({ status: 'unknown' });
});

it('un cambio pasajero no la cierra', async () => {
  const { page } = fakePage(ms => ms > 1000 && ms < 2000 ? { names: [] } : {});
  expect(await readSessionSignal(page, target, await save())).toMatchObject({ status: 'open' });
});

it.each(['Tu sesión expiró', 'La sesión ha caducado', 'Su sesión ha terminado', 'Tu sesión fue cerrada', 'Session expired', 'Your session has ended', 'La página ha expirado', 'Vuelva a identificarse', 'Por favor, inicie sesión nuevamente',
  'Debes iniciar sesión', 'Inicia sesión para continuar', 'Please sign in', 'Log in again'])('entiende "%s" como el final de la sesión', text => {
  expect(sessionNotices(text).ended).not.toEqual([]);
});

it.each(['Sesión de caja cerrada', 'La sesión de caja caducó', 'Iniciar sesión de caja', 'Cerrar sesión', 'Tu sesión expira en 20 minutos', 'Página terminada', 'Vuelve a entrar al módulo', 'Sesiones cerradas: 4'])('no toma "%s" por un aviso de la sesión', text => {
  expect(sessionNotices(text, text)).toEqual({ ended: [], perhaps: [] });
});

it('un texto ambiguo deja la duda, y lo que ya decía al entrar no cuenta', async () => {
  for (const text of ['Sesión cerrada', 'Iniciar sesión']) {
    expect(sessionNotices(text)).toMatchObject({ ended: [], perhaps: [expect.any(String)] });
    const now = { marks: ['a'], ...sessionNotices(text), refused: false, denied: false };
    expect(judgeSession(now, { ...target, marks: ['a'], notices: [], refused: false })).toBe('unknown');
    expect(judgeSession(now, { ...target, marks: ['a'], notices: now.perhaps, refused: false })).toBe('open');
  }
  const saved = await save('Ayuda: si tu sesión expiró, avisa');
  expect(saved.notices).toHaveLength(1);
  expect(await readSessionSignal(fakePage(() => ({ text: 'Ayuda: si tu sesión expiró, avisa' })).page, target, saved)).toMatchObject({ status: 'open' });
  expect(await readSessionSignal(fakePage(() => ({ text: 'Vuelve a identificarte' })).page, target, saved)).toEqual({ status: 'closed' });
});
