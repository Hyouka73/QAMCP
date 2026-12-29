import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { TCStep } from '@qap/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { discardProvisionalExecution } from '../provisional-execution.js';
import { PlaywrightRunner } from '../runner.js';
import { asksForAction } from '../session-watch.js';

const SECRET = 'valor-de-la-sesion-81723';
const PERSON = 'Rosalba Zepeda';

describe('una ejecución con la sesión guardada de una persona', () => {
  let system: Server, outside: Server, base: string, other: string, root: string;
  let alive = true, down = false;
  /** What this system answers, at the same address, once the session is over. */
  let ending: [number, string] | undefined;
  const seen: string[] = [], leaked: string[] = [];
  const listen = async (handler: (request: IncomingMessage, response: ServerResponse) => void) => {
    const server = createServer(handler);
    await new Promise<void>(done => { server.listen(0, '127.0.0.1', done); });
    return [server, `http://127.0.0.1:${(server.address() as AddressInfo).port}`] as const;
  };
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'qap-sesion-'));
    [outside, other] = await listen((request, response) => { leaked.push(JSON.stringify(request.headers)); response.end('ok'); });
    [system, base] = await listen((request, response) => {
      const url = request.url ?? '';
      seen.push(`${request.method} ${url}`);
      const html = (body: string, status = 200, headers = {}) => { response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body); };
      if (url === '/login') { html('<form><input type="password"></form>'); return; }
      if (url === '/rota') { html('<h1>Error</h1>', 500); return; }
      if (url === '/inicio' && down) { html('<h1>Error</h1>', 503); return; }
      if (url.startsWith('/dato/')) { response.writeHead(url.endsWith('bien') ? 200 : 403).end('1'); return; }
      if (ending && !alive) { html(ending[1], ending[0]); return; }
      if (!alive || !request.headers.cookie?.includes(SECRET)) {
        if (url.startsWith('/api')) response.writeHead(401).end(); else html('', 302, { location: '/login' });
        return;
      }
      if (url === '/medio') alive = false;
      if (url === '/api/saldo') { response.end(PERSON); return; }
      if (url === '/fuera') { html('', 302, { location: `${other}/llega` }); return; }
      const script = ['/datos', '/medio'].includes(url) ? "fetch('/api/saldo').then(r => r.text()).then(t => { saldo.textContent = t; })"
        : url === '/escribe' ? "fetch('/api/saldo', { method: 'POST' }).then(r => r.text()).then(t => { saldo.textContent = t; }).catch(() => {})"
          : url === '/accion' ? "fetch('/api/clientes/eliminar?id=1').catch(() => {})"
            : url === '/disfraz' ? "fetch('/api/saldo', { headers: { 'X-HTTP-Method-Override': 'DELETE' } }).catch(() => {})"
              : url === '/ajena' ? `fetch('${other}/roba', { mode: 'no-cors' }).catch(() => {}); new Image().src = '${other}/pixel'` : '';
      html(`<h1>Ficha de ${PERSON}</h1><p id="saldo"></p><script>${script}</script>`);
    });
  });
  afterAll(async () => {
    for (const server of [system, outside]) await new Promise(done => { server.close(done); });
    rmSync(root, { recursive: true, force: true });
  });
  afterEach(() => { alive = true; down = false; ending = undefined; seen.length = 0; vi.restoreAllMocks(); });

  const files = (dir: string): string => readdirSync(dir).map(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : `${name}\n${readFileSync(path, 'latin1')}\n${readFileSync(path, 'utf8')}`;
  }).join('\n');
  const signal = () => ({ url: `${base}/inicio`, selector: 'body', notices: [], refused: false,
    marks: [createHash('sha256').update(`t Ficha de ${PERSON}`).digest('hex').slice(0, 16)] });
  const run = async (...cases: TCStep[][]) => {
    const onEnded = vi.fn();
    const printed = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ids = cases.map((_steps, index) => `caso-${index + 1}`);
    const prepared = await new PlaywrightRunner().prepare({ modules: ['clientes'], cases: ids }, {
      projectRoot: root, headless: true, registerSignalHandlers: false, attemptId: 'att_sesion', readOnlyOrigin: base, privateSession: { signal: signal(), onEnded }, allowImplicitAuth: false,
      storageState: { cookies: [{ name: 'sid', value: SECRET, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }], origins: [] },
      storageResolver: (_module, id) => Promise.resolve({ _version: '1', id, name: id, module: 'clientes', steps: cases[ids.indexOf(id)] } as never),
    });
    try {
      const everything = files(prepared.provisionalRoot) + JSON.stringify(prepared.result) + JSON.stringify(printed.mock.calls);
      expect(everything).not.toContain(SECRET);
      expect(everything).not.toContain(PERSON);
      expect(everything).not.toMatch(/\.(?:png|webm|zip)\b/);
      return { result: prepared.result, onEnded };
    } finally { discardProvisionalExecution(prepared); }
  };
  const open = (path: string): TCStep => ({ type: 'navigate', url: base + path });
  const check = (extra: Partial<TCStep> = {}): TCStep => ({ type: 'assert', selector: 'h1', assertion_type: 'contains', expected: 'Ficha', timeout: 1500, ...extra });

  it('da un veredicto sin guardar el texto de la pantalla ni la sesión', async () => {
    const { result, onEnded } = await run([open('/datos'), check(), check({ selector: '#saldo', assertion_type: 'visible', expected: undefined })],
      [open('/datos'), check({ expected: 'Otra cosa' })], [open('/rota'), check()]);
    expect(result.cases.map(item => item.result)).toEqual(['passed', 'failed', 'failed']);
    expect(result.cases[1].steps?.at(-1)).toMatchObject({ expected: 'Otra cosa', observed: 'no coincide' });
    expect(result.cases[2].steps?.at(-1)?.message).toContain('500');
    expect(onEnded).not.toHaveBeenCalled();
  }, 60_000);

  it.each([['al abrir la pantalla', '/inicio'], ['a mitad de la prueba', '/medio']])('si la sesión termina %s, bloquea lo que falta y no sigue', async (_name, path) => {
    alive = path === '/medio';
    const { result, onEnded } = await run([open(path), check(), check({ selector: '#saldo', expected: 'cien' })], [open('/datos'), check()]);
    expect(result.summary).toMatchObject({ passed: 0, failed: 0, not_run: 2 });
    expect(result.cases[1].not_run_reason).toContain('caducó');
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(seen.filter(line => line.includes('/datos'))).toEqual([]);
    expect(seen.filter(line => !line.startsWith('GET'))).toEqual([]);
  }, 60_000);

  it.each<[string, number, string]>([
    ['una portada pública', 200, '<h1>Bienvenido</h1><a href="/planes">Planes</a>'],
    ['un acceso que pide primero el usuario', 200, '<form><input name="usuario"><button>Siguiente</button></form>'],
    ['un aviso de sesión terminada', 200, '<h1>Tu sesión expiró</h1>'],
    ['un aviso que deja el menú a la vista', 200, `<h1>Ficha de ${PERSON}</h1><p>Tu sesión ha caducado</p>`],
    ['el menú de siempre, que a los 4 s lleva al acceso', 200, `<h1>Ficha de ${PERSON}</h1><script>setTimeout(() => { location.href = '/login'; }, 4000)</script>`],
    ['el menú de siempre, que a los 1,5 s pide entrar en una ventana encima', 200, `<h1>Ficha de ${PERSON}</h1><script>setTimeout(() => { document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0;background:#fff"><button>Iniciar sesión</button></div>'); }, 1500)</script>`],
    ['403', 403, '<h1>Sin permiso</h1>'], ['419', 419, '<h1>Página vencida</h1>'],
  ])('con la sesión terminada y %s en la misma dirección, no aprueba ni falla', async (_name, status, body) => {
    ending = [status, body];
    alive = false;
    const absent = check({ selector: '.error', assertion_type: 'not_visible', expected: undefined });
    const { result, onEnded } = await run([open('/datos'), absent], [open('/datos'), check({ expected: 'cien' })]);
    expect(result.summary).toMatchObject({ passed: 0, failed: 0, not_run: 2 });
    expect(result.cases.map(item => item.not_run_reason)).toEqual([expect.stringContaining('caducó'), expect.stringContaining('caducó')]);
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(seen.filter(line => line === 'GET /datos')).toHaveLength(1);
  }, 60_000);

  it('un dato prohibido o una sesión de caja cerrada no son una sesión caducada', async () => {
    ending = [200, `<h1>Ficha de ${PERSON}</h1><p>Sesión de caja cerrada</p><script>for (const path of ['/bien', '/prohibido']) fetch('/dato' + path)</script>`];
    alive = false;
    const { result, onEnded } = await run([open('/datos'), check()]);
    expect(result.summary).toMatchObject({ passed: 1, not_run: 0 });
    expect(onEnded).not.toHaveBeenCalled();
  }, 60_000);

  it('si el sistema no responde al confirmar la sesión, bloquea sin darla por terminada', async () => {
    down = true;
    const { result, onEnded } = await run([open('/datos'), check()], [open('/datos'), check()]);
    expect(result.summary).toMatchObject({ passed: 0, failed: 0, not_run: 2 });
    expect(result.cases[0].not_run_reason).toContain('no pudo confirmar');
    expect(onEnded).not.toHaveBeenCalled();
  }, 60_000);

  it.each(['/escribe', '/accion', '/disfraz'])('una petición que QAP no permite (%s) no llega, y no convierte la prueba en un fallo ni en un acierto', async path => {
    const { result, onEnded } = await run([open(path), check(), check({ selector: '#saldo', expected: 'cien' })], [open(path), check({ selector: '.error', assertion_type: 'not_visible', expected: undefined })]);
    expect(result.summary).toMatchObject({ passed: 0, failed: 0, not_run: 2 });
    expect(result.cases[0].not_run_reason).toContain('QAP no permite');
    expect(seen.filter(line => line.includes('/api'))).toEqual([]);
    expect(onEnded).not.toHaveBeenCalled();
  }, 60_000);

  it('la sesión no sale de su dirección, tampoco con una redirección', async () => {
    const { result } = await run([open('/ajena'), check()], [open('/fuera'), check()]);
    expect(result.cases.map(item => item.result)).toEqual(['passed', 'not_run']);
    expect(leaked).toEqual([]);
  }, 60_000);

  it('sin sesión guardada no se ejecuta nada', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const prepared = await new PlaywrightRunner().prepare({ modules: ['clientes'], cases: ['uno'] }, { projectRoot: root, readOnlyOrigin: base, privateSession: { signal: signal(), onEnded: () => undefined },
      allowImplicitAuth: false, registerSignalHandlers: false, storageResolver: () => Promise.resolve({ _version: '1', id: 'uno', name: 'uno', module: 'clientes', steps: [open('/datos'), check()] } as never) });
    expect(prepared.result.summary).toMatchObject({ passed: 0, failed: 0, not_run: 1 });
    discardProvisionalExecution(prepared);
    expect(seen).toEqual([]);
  });

  it('distingue una lectura de una acción por su dirección', () => {
    const get = (path: string, resource = 'XHR') => asksForAction({ url: `https://x.test${path}`, method: 'GET', document: false, resource });
    expect([get('/api/creditos'), get('/js/eliminar.js', 'Script'), get('/api/creditos/eliminar'), get('/api/creditos?_method=DELETE'), get('/graphql?query=mutation%7Bx%7D')]).toEqual([false, false, true, true, true]);
  });
});
