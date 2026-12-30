import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';

import { takeChatCredential } from '../chat-access.js';
import { withoutPassword } from '../secret-text.js';

import { expectPrivateRun } from './helpers/private-run.js';
import { acceptOnly } from './helpers/accept-only.js';
import { toolText } from './helpers/tool-result.js';

const serverPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../dist/server.js');
const USER = 'qa-operador';
const PASSWORD = 'Clave "rara" ñ Qz7291';

describe('datos de acceso escritos en el chat', () => {
  it('saca la cuenta y la contraseña de los argumentos', () => {
    const params = { arguments: { targetPath: '/w', username: USER, password: PASSWORD } };
    expect(takeChatCredential(params)).toEqual({ username: USER, password: PASSWORD });
    expect(params.arguments).toEqual({ targetPath: '/w' });
  });

  it.each([{ username: USER }, { password: PASSWORD }, { username: USER, password: '' }, { username: USER, password: 7 },
    { username: USER, password: 'x'.repeat(1025) }, { username: '', password: PASSWORD }])('rechaza un par incompleto y tampoco lo deja pasar: %#', args => {
    const params: { arguments: Record<string, unknown> } = { arguments: { ...args } };
    expect(takeChatCredential(params)).toBe('invalid');
    expect(params.arguments).toEqual({});
  });

  it('no toca una llamada sin datos de acceso', () => {
    expect(takeChatCredential({ arguments: { targetPath: '/w' } })).toBeUndefined();
    expect(takeChatCredential({})).toBeUndefined();
  });

  it('oculta la contraseña en cualquier forma sin romper nombres que la contienen', () => {
    expect(withoutPassword(JSON.stringify({ a: PASSWORD, b: 'x' + PASSWORD + 'y' }), PASSWORD)).not.toContain('Qz7291');
    expect(withoutPassword('/buscar?q=' + encodeURIComponent(PASSWORD), PASSWORD)).not.toContain('Qz7291');
    expect(withoutPassword('qap_test con test', 'test')).toBe('qap_test con [contraseña oculta]');
    expect(withoutPassword('$& a.b+c(1) fin', 'a.b+c(1)')).toBe('$& [contraseña oculta] fin');
  });
});

type Answer = 'accept' | 'refuse' | 'decline' | 'cancel';
interface Rig {
  workspace: string; url: string; posts: string[]; opened: string[]; forms: string[]; base: string;
  site: { user: string; password: string; cookie: string; answer: 'normal' | 'denied' | 'error' | 'cut' | 'odd' | 'change'; notice?: string }; answer: Answer;
  connect(options?: { forms?: boolean; env?: Record<string, string> }): Promise<void>;
  start(args?: Record<string, unknown>): Promise<Record<string, any>>;
  call(name: string, args?: Record<string, unknown>): Promise<Record<string, any>>;
  close(): Promise<void>;
}
let rig: Rig | undefined;
afterEach(async () => { await rig?.close(); rig = undefined; });

async function setup(): Promise<Rig> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'qap-chat-')));
  const workspace = join(base, 'carpeta-nueva');
  const host = join(base, 'host');
  mkdirSync(workspace);
  mkdirSync(join(host, 'synthetic-keychain'), { recursive: true });
  const posts: string[] = [];
  const opened: string[] = [];
  const state: Rig['site'] = { user: USER, password: PASSWORD, cookie: '', answer: 'normal' };
  const site = createServer((request, response) => {
    const html = { 'content-type': 'text/html; charset=utf-8' };
    const form = (error = '') => `<h1>Acceso</h1>${state.notice ?? ''}${error}<form method="post" action="/entrar/enviar"><input name="user"><input name="password" type="password"><button>Entrar</button></form>`;
    if (request.method === 'GET') opened.push(request.url ?? '');
    if (request.url === '/entrar') response.writeHead(200, html).end(form());
    else if (request.method === 'POST' && request.url === '/entrar/enviar') {
      const chunks: Buffer[] = [];
      request.on('data', chunk => chunks.push(chunk as Buffer));
      request.on('end', () => {
        const fields = new URLSearchParams(Buffer.concat(chunks).toString());
        posts.push(fields.get('user') ?? '');
        if (state.answer === 'cut') { request.socket.destroy(); return; }
        if (state.answer === 'error') { response.writeHead(500, html).end(form('<div role="alert">Error interno</div>')); return; }
        if (state.answer === 'change') { response.writeHead(200, html).end('<h1>Nueva contraseña</h1><div role="alert">Tu contraseña caducó</div><form method="post" action="/cambiar"><input name="password" type="password"><input name="otra" type="password"><button>Guardar</button></form>'); return; }
        if (state.answer === 'odd') { response.writeHead(200, html).end('<h1>Mantenimiento</h1>'); return; }
        if (state.answer === 'denied' && fields.get('password') !== state.password) { response.writeHead(401, html).end('<h1>Acceso denegado</h1>'); return; }
        if (fields.get('user') !== state.user || fields.get('password') !== state.password) {
          response.writeHead(200, html).end(form('<div role="alert">Cuenta o contraseña incorrecta</div>'));
          return;
        }
        state.cookie = 'session=valid-' + posts.length;
        response.writeHead(302, { location: '/panel', 'set-cookie': state.cookie + '; Path=/; HttpOnly' }).end();
      });
    } else if (state.cookie && request.headers.cookie === state.cookie) {
      response.writeHead(200, html).end(`<title>${state.password}</title><h1>Hola ${state.user} ${state.password.toUpperCase()}</h1><button aria-label="${state.password}">Ver</button>
        <a href="/pedidos">Pedidos</a><a href="/perfil/${encodeURIComponent(state.password)}">Perfil de ${state.password}</a>`);
    } else response.writeHead(302, { location: '/entrar' }).end();
  });
  await new Promise<void>(done => site.listen(0, '127.0.0.1', done));
  const url = 'http://127.0.0.1:' + (site.address() as { port: number }).port;
  let client: Client | undefined;
  const self: Rig = {
    workspace, url, posts, opened, forms: [], base, site: state, answer: 'accept',
    async connect({ forms = true, env = {} } = {}) {
      await client?.close();
      client = new Client({ name: 'chat-access-test', version: '1' }, { capabilities: forms ? { elicitation: { form: {} } } : {} });
      if (forms) {
        client.setRequestHandler(ElicitRequestSchema, request => {
          self.forms.push(request.params.message);
          if (self.answer === 'accept') return acceptOnly('entrar', 'reenviar', 'explorar', 'reglas', 'revisar')(request.params);
          return self.answer === 'refuse' ? { action: 'accept', content: { authorize: false } } : { action: self.answer };
        });
      }
      await client.connect(new StdioClientTransport({
        command: process.execPath, args: ['--import', new URL('./fixtures/test-keychain.mjs', import.meta.url).href, serverPath],
        cwd: workspace, stderr: 'ignore',
        env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test', QAP_DISABLE_INTERACTIVE_AUTH: '1', QAP_MCP_ENABLE_KEYCHAIN: '1', QAP_MCP_HOST_DATA_DIR: host,
          QAP_MCP_APP_SERVICE_DIR: join(host, 'application'), QAP_MCP_WORKSPACE_HOST_DIR: join(host, 'workspaces'),
          ...(process.env.PLAYWRIGHT_BROWSERS_PATH ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH } : {}), ...env },
      }));
    },
    start: args => self.call('qap_start', args),
    async call(name, args = {}) {
      const text = toolText(await client!.callTool({ name, arguments: { targetPath: workspace, ...args } }, undefined, { timeout: 120_000 }));
      expect(text).not.toContain('Qz7291');
      return JSON.parse(text) as Record<string, any>;
    },
    async close() {
      await client?.close();
      await new Promise<void>((done, reject) => site.close(error => error ? reject(error) : done()));
      rmSync(base, { recursive: true, force: true });
    },
  };
  await self.connect();
  return self;
}

/** Passwords still in the test double of the keychain. The key of the attempt digests is not one. */
const savedPasswords = (base: string) => readdirSync(join(base, 'host/synthetic-keychain'))
  .map(name => readFileSync(join(base, 'host/synthetic-keychain', name), 'utf8')).filter(value => !/^[a-f0-9]{64}$/.test(value));

/** Every file that QAP wrote, except the test double of the system keychain. */
function written(dir: string): string {
  return readdirSync(dir).filter(name => name !== 'synthetic-keychain').map(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? written(path) : readFileSync(path).toString('latin1') + readFileSync(path, 'utf8');
  }).join('\n');
}

describe('sin el navegador de QAP', () => {
  it('dice cómo instalarlo, pregunta por el instalado y no abre ninguno si la persona no lo acepta', async () => {
    rig = await setup();
    // A folder without browsers and an empty file in the place of Chrome: this test cannot open the real one.
    const chrome = join(rig.base, 'programas', 'Google', 'Chrome', 'Application');
    mkdirSync(chrome, { recursive: true });
    writeFileSync(join(chrome, 'chrome.exe'), '');
    const programs = join(rig.base, 'programas');
    const env = { PLAYWRIGHT_BROWSERS_PATH: join(rig.base, 'sin-navegadores'), LOCALAPPDATA: programs, PROGRAMFILES: programs, 'PROGRAMFILES(X86)': programs };
    const blocked = { status: 'blocked', code: 'browser_not_installed', mensaje: expect.stringContaining('install chromium'),
      siguiente_accion: { comando: expect.stringMatching(/^npx playwright-core@\d+\.\d+\.\d+\S* install chromium$/) } };
    rig.answer = 'refuse';
    await rig.connect({ env });
    expect(await rig.start({ base_url: rig.url, username: USER, password: PASSWORD })).toMatchObject(blocked);
    if (process.platform === 'win32') {
      expect(rig.forms).toHaveLength(1);
      for (const part of ['Google Chrome', 'install chromium', 'bloquea tu cuenta']) expect(rig.forms[0]).toContain(part);
    }
    // Without a way to ask, it only tells how to install it.
    await rig.connect({ env, forms: false });
    expect(await rig.start({ base_url: rig.url, username: USER, password: PASSWORD })).toMatchObject(blocked);
    expect(rig.opened).toEqual([]);
    expect(written(rig.base)).not.toContain('Qz7291');
  }, 60_000);

  it('no abre una ventana visible para una prueba sin el sí de la persona', async () => {
    rig = await setup();
    rig.answer = 'refuse';
    const refused = await rig.call('qap_test', { module: 'panel', environment: 'local', headed: true });
    expect(refused).toMatchObject({ status: 'blocked', code: 'visible_browser_not_authorized' });
    expect(rig.forms).toHaveLength(1);
    expect(rig.forms[0]).toContain('ventana del navegador');
    await rig.connect({ forms: false });
    expect(await rig.call('qap_test', { module: 'panel', environment: 'local', headed: true })).toMatchObject({ code: 'visible_browser_not_authorized' });
  }, 60_000);
});

describe('acceso por el chat en una carpeta nueva', () => {
  it('entra con una sola llamada y una sola pregunta, y no vuelve a pedir nada', async () => {
    rig = await setup();
    const first = await rig.start({ base_url: rig.url, username: USER, password: PASSWORD });
    expect(first, JSON.stringify(first)).toMatchObject({ autenticacion: { status: 'renewed', aviso: expect.stringContaining('historial') },
      discovery_inicial: { access: 'authenticated' } });
    expect(rig.forms).toHaveLength(1);
    for (const part of [rig.url, USER, rig.workspace]) expect(rig.forms[0]).toContain(part);
    expect(rig.forms[0]).not.toContain('Qz7291');
    expect(rig.posts).toEqual([USER]);

    // Another conversation, after a restart and with the session expired: no question and no password.
    rig.site.cookie = 'session=expired';
    await rig.connect();
    const later = await rig.start();
    expect(later, JSON.stringify(later.autenticacion)).toMatchObject({ autenticacion: { status: 'renewed' }, discovery_inicial: { access: 'authenticated' } });
    expect(later.autenticacion).not.toHaveProperty('aviso');
    expect(rig.forms).toHaveLength(1);
    expect(rig.posts).toEqual([USER, USER]);
    expect(written(rig.base)).not.toContain('Qz7291');
  }, 120_000);

  it('olvida una contraseña rechazada, no la reintenta y acepta la correcta sin otra pregunta', async () => {
    rig = await setup();
    const wrong = await rig.start({ base_url: rig.url, username: USER, password: 'equivocada-Qz7291' });
    expect(wrong, JSON.stringify(wrong.autenticacion)).toMatchObject({ autenticacion: { status: 'blocked', message: expect.stringContaining('rechazó') } });
    expect(wrong.autenticacion).not.toHaveProperty('aviso');
    expect(rig.posts).toHaveLength(1);
    await rig.connect();
    await rig.start();
    expect(rig.posts).toHaveLength(1);
    const right = await rig.start({ base_url: rig.url, username: USER, password: PASSWORD });
    expect(right).toMatchObject({ autenticacion: { status: 'renewed' } });
    expect(rig.posts).toHaveLength(2);
    expect(rig.forms).toHaveLength(1);
  }, 120_000);

  it.each([['refuse', 'rejected'], ['decline', 'rejected'], ['cancel', 'cancelled']] as const)(
    'no guarda nada ni entra si la persona responde %s', async (answer, code) => {
      rig = await setup();
      rig.answer = answer;
      expect(await rig.start({ base_url: rig.url, username: USER, password: PASSWORD })).toMatchObject({ status: 'blocked', code: 'chat_access_' + code });
      expect(rig.posts).toEqual([]);
      expect(readdirSync(rig.workspace)).toEqual([]);
      expect(savedPasswords(rig.base)).toEqual([]);
    }, 60_000);

  it('sin formularios en el chat se detiene, sin abrir ventanas ni guardar nada', async () => {
    rig = await setup();
    await rig.connect({ forms: false });
    expect(await rig.start({ base_url: rig.url, username: USER, password: PASSWORD })).toMatchObject({ code: 'chat_access_unavailable' });
    expect(rig.posts).toEqual([]);
    expect(savedPasswords(rig.base)).toEqual([]);
  }, 60_000);

  it('pide la dirección si falta y rechaza la contraseña en otras herramientas', async () => {
    rig = await setup();
    expect(await rig.start({ username: USER, password: PASSWORD })).toMatchObject({ code: 'chat_access_url_required' });
    expect(await rig.start({ base_url: rig.url, username: USER })).toMatchObject({ code: 'invalid_auth_arguments' });
    expect(rig.forms).toEqual([]);
  }, 60_000);

  it('si el sistema obliga a cambiar la contraseña, lo dice y no da la cuenta por rechazada', async () => {
    rig = await setup();
    rig.site.answer = 'change';
    const { autenticacion } = await rig.start({ base_url: rig.url, username: USER, password: PASSWORD });
    expect(autenticacion, JSON.stringify(autenticacion)).toMatchObject({ status: 'blocked', login_result: 'password_change_required', message: expect.stringContaining('No rechazó la cuenta') });
    // It is only sent again if the person says so.
    rig.answer = 'refuse';
    await rig.connect();
    await rig.start();
    rig.answer = 'accept';
    expect(rig.posts).toHaveLength(1);
    expect(rig.opened).not.toContain('/cambiar');
    rig.site.answer = 'normal';
    rig.site.password = 'Nueva-Rk5530';
    expect(await rig.start({ base_url: rig.url, username: USER, password: 'Nueva-Rk5530' })).toMatchObject({ autenticacion: { status: 'renewed' } });
  }, 120_000);

  it('un 401 sin formulario es un rechazo: borra la contraseña y no la vuelve a enviar', async () => {
    rig = await setup();
    rig.site.answer = 'denied';
    expect(await rig.start({ base_url: rig.url, username: USER, password: 'equivocada-Qz7291' })).toMatchObject({
      autenticacion: { status: 'blocked', message: expect.stringContaining('rechazó') } });
    for (let i = 0; i < 3; i++) { await rig.connect(); await rig.start(); }
    expect(rig.posts).toHaveLength(1);
    expect(savedPasswords(rig.base)).toEqual([]);
    expect(await rig.start({ base_url: rig.url, username: USER, password: PASSWORD })).toMatchObject({ autenticacion: { status: 'renewed' } });
  }, 180_000);

  it.each(['error', 'cut', 'odd'] as const)('si no se sabe si entró (%s), conserva la contraseña y no la repite sin que la persona lo pida', async answer => {
    rig = await setup();
    rig.site.answer = answer;
    const first = await rig.start({ base_url: rig.url, username: USER, password: PASSWORD });
    expect(first, JSON.stringify(first.autenticacion)).toMatchObject({ autenticacion: { status: 'blocked', message: expect.stringContaining('no supo si') } });
    expect(rig.posts).toHaveLength(1);
    // The person says no, or the chat cannot ask: nothing leaves, also when the assistant repeats the same data.
    rig.answer = 'refuse';
    await rig.connect();
    await rig.start();
    await rig.start({ base_url: rig.url, username: USER, password: PASSWORD });
    await rig.connect({ forms: false });
    await rig.start();
    expect(rig.posts).toHaveLength(1);
    // The system works again and the person accepts.
    rig.site.answer = 'normal';
    rig.answer = 'accept';
    await rig.connect();
    expect(await rig.start()).toMatchObject({ autenticacion: { status: 'renewed' } });
    expect(rig.posts).toHaveLength(2);
    expect(rig.forms.at(-1)).toContain('¿Vuelvo a enviar la contraseña?');
    // Once it worked, an expired session renews by itself again.
    const asked = rig.forms.length;
    rig.site.cookie = 'session=expired';
    expect(await rig.start()).toMatchObject({ autenticacion: { status: 'renewed' } });
    expect(rig.forms).toHaveLength(asked);
  }, 240_000);

  it('si la cuenta es igual a la contraseña, tampoco se guarda ni se muestra la cuenta', async () => {
    rig = await setup();
    const same = 'inventada-Qz7291';
    Object.assign(rig.site, { user: same, password: same });
    expect(await rig.start({ base_url: rig.url, username: same, password: same })).toMatchObject({
      autenticacion: { status: 'renewed' }, discovery_inicial: { access: 'authenticated' } });
    expect(rig.forms).toHaveLength(1);
    expect(rig.forms[0]).not.toContain('Qz7291');
    rig.site.cookie = 'session=expired';
    await rig.connect();
    expect(await rig.start()).toMatchObject({ autenticacion: { status: 'renewed' } });
    // The same account is recognized, and still found after its password changes.
    rig.site.password = PASSWORD;
    rig.site.cookie = 'session=expired';
    expect(await rig.start({ base_url: rig.url, username: same, password: PASSWORD })).toMatchObject({ autenticacion: { status: 'renewed' } });
    expect(rig.forms).toHaveLength(1);
    expect(rig.posts).toEqual([same, same, same]);
    const disk = written(rig.base);
    expect(disk).not.toContain('Qz7291');
    expect(disk.toLowerCase()).not.toContain('inventada');
  }, 180_000);

  it('una cuenta secreta rechazada se puede corregir sin dejar dos cuentas', async () => {
    rig = await setup();
    expect(await rig.start({ base_url: rig.url, username: 'inventada-Qz7291', password: 'inventada-Qz7291' })).toMatchObject({ autenticacion: { status: 'blocked' } });
    expect(await rig.start({ base_url: rig.url, username: USER, password: PASSWORD })).toMatchObject({ autenticacion: { status: 'renewed' } });
    expect(rig.forms).toHaveLength(2); // It may be another account, so the person is asked again.
    await rig.connect();
    expect(await rig.start()).toMatchObject({ autenticacion: { status: 'reused' } });
  }, 180_000);

  it('con sesión iniciada también anota primero y abre solo lo elegido', async () => {
    rig = await setup();
    const first = await rig.start({ base_url: rig.url, username: USER, password: PASSWORD });
    expect(first.onboarding_inventory, JSON.stringify(first.onboarding_inventory)).toMatchObject({ choice_pending: true, inspected_routes: 1,
      enlaces_anotados: [{ nombre: 'Pedidos', direccion: '/pedidos' }] });
    expect(first.siguiente_accion).toMatchObject({ tool: 'qap_discover', parametros: { profile: first.autenticacion.profile } });
    const { parametros } = first.siguiente_accion;
    expect(await rig.call('qap_discover', { ...parametros, path: rig.url + '/pedidos' })).toMatchObject({ code: 'address_not_noted' });
    // The address is used, so the saved password in it is refused before anything is opened or written.
    expect(await rig.call('qap_discover', { ...parametros, visit: [{ path: '/pedidos?con=' + PASSWORD, reason: 'Probar pedidos' }] }))
      .toMatchObject({ code: 'sensitive_text_rejected', campo: 'visit[].path' });
    expect(written(rig.base)).not.toContain('Qz7291');
    // A reason that carries it is covered and the section is visited. `call` checks that no answer repeats it.
    const chosen = await rig.call('qap_discover', { ...parametros, visit: [{ path: '/pedidos', reason: 'Probar pedidos con ' + PASSWORD }] });
    expect(chosen, JSON.stringify(chosen)).toMatchObject({ omitido: { motivos: [0] }, seleccion: [{ path: '/pedidos', estado: 'elegida' }], onboarding_inventory: { can_scope: true, inspected_routes: 2 } });
    expect(written(rig.workspace)).toContain('Elegida: Pedidos');
    expect(written(rig.base)).not.toContain('Qz7291');
  }, 180_000);

  it('recuerda todas las contraseñas rechazadas o dudosas y pregunta antes de repetir cualquiera', async () => {
    rig = await setup();
    const send = (password: string, username = USER) => rig!.start({ base_url: rig!.url, username, password });
    for (const password of ['primera-Qz7291', 'segunda-Qz7291']) expect(await send(password)).toMatchObject({ autenticacion: { status: 'blocked' } });
    rig.site.answer = 'error';
    for (const password of ['tercera-Qz7291', 'cuarta-Qz7291']) expect(await send(password)).toMatchObject({ autenticacion: { message: expect.stringContaining('no supo si') } });
    expect(rig.posts).toHaveLength(4);
    // The assistant alternates all of them, also after a restart, with other case in the account or without forms: nothing is sent.
    rig.site.answer = 'normal';
    rig.answer = 'refuse';
    await rig.connect();
    for (const password of ['primera-Qz7291', 'tercera-Qz7291', 'segunda-Qz7291', 'cuarta-Qz7291']) {
      expect(await send(password), password).toMatchObject({ autenticacion: { status: 'blocked' } });
    }
    await rig.connect({ forms: false });
    expect(await send('primera-Qz7291')).toMatchObject({ autenticacion: { code: 'login_rejected_before' } });
    expect(rig.posts).toHaveLength(4);
    // The right one enters without another question. Repeating an old one afterwards does not replace it.
    await rig.connect();
    rig.answer = 'accept';
    const asked = rig.forms.length;
    expect(await send(PASSWORD)).toMatchObject({ autenticacion: { status: 'renewed' } });
    expect(rig.forms).toHaveLength(asked);
    rig.answer = 'refuse';
    expect(await send('primera-Qz7291')).toMatchObject({ autenticacion: { code: 'login_rejected_before' } });
    expect(rig.forms.at(-1)).toContain('ya rechazó esta misma contraseña');
    rig.site.cookie = 'session=expired';
    expect(await rig.start()).toMatchObject({ autenticacion: { status: 'renewed' } });
    expect(rig.posts).toHaveLength(6);
    // One yes covers one attempt.
    rig.answer = 'accept';
    const before = rig.forms.length;
    expect(await send('primera-Qz7291')).toMatchObject({ autenticacion: { status: 'blocked' } });
    expect(rig.posts).toHaveLength(7);
    expect(rig.forms).toHaveLength(before + 1);
    expect(written(rig.base)).not.toContain('Qz7291');
  }, 240_000);

  it('sin nombrar el perfil tampoco abre lo no elegido, en ninguna fase', async () => {
    rig = await setup();
    const { url } = rig;
    const first = await rig.start({ base_url: url, username: USER, password: PASSWORD });
    const { profile } = first.autenticacion;
    // Noted but not chosen, never noted, and the same with other spellings and parameters.
    const refuse = async (name: string, phase: string, paths = ['/pedidos', '/secreta', '/PEDIDOS/', '/panel/../secreta', '/panel?x=1']) => {
      rig!.opened.length = 0;
      for (const path of paths) for (const extra of [{}, { profile }]) {
        const answer = await rig!.call('qap_discover', { name, path: url + path, ...extra });
        expect(answer, [phase, name, path, JSON.stringify(extra), JSON.stringify(answer)].join(' ')).toMatchObject({ status: 'blocked' });
      }
      expect(rig!.opened, phase + ' ' + name).toEqual([]);
    };
    await refuse('inventario-provisional', 'ONBOARDING');
    await refuse('pedidos', 'ONBOARDING');
    await rig.call('qap_discover', { name: 'inventario-provisional', path: url + '/panel', visit: [] });
    expect(await rig.call('qap_context_set', { objective: 'Probar la gestión de pedidos', roles: [{ name: 'operador' }], critical_flows: [{ name: 'Consultar pedidos' }],
      source_of_truth: { type: 'none', declared: true }, source: 'user' })).toMatchObject({ fase: 'SCOPING' });
    for (const name of ['inventario-provisional', 'pedidos', 'otro']) await refuse(name, 'SCOPING');
    expect(await rig.call('qap_session_plan', { modules: [{ module: 'pedidos', path: '/pedidos', priority: 'high' }],
      auth: { required: true, method: 'credentials', roles: [profile], profile } })).toMatchObject({ fase: 'WORKING' });
    // The plan opens its own address, and nothing else.
    for (const name of ['inventario-provisional', 'pedidos', 'otro']) await refuse(name, 'WORKING', ['/z', '/secreta']);
    rig.opened.length = 0;
    await rig.call('qap_discover', { name: 'pedidos', path: '/pedidos' });
    expect(new Set(rig.opened)).toEqual(new Set(['/pedidos']));
  }, 240_000);

  it('con un aviso encima se detiene, muestra su texto y no gasta el intento', async () => {
    rig = await setup();
    rig.site.notice = '<div style="position:fixed;inset:0;background:#fff">Ya hay una sesión abierta <input type="checkbox"> Cerrarla</div>';
    const stopped = await rig.start({ base_url: rig.url, username: USER, password: PASSWORD });
    expect(stopped.autenticacion, JSON.stringify(stopped)).toMatchObject({ status: 'blocked', login_result: 'notice_over_form', login_notice: 'Ya hay una sesión abierta Cerrarla' });
    expect(stopped.autenticacion.message).toContain('no envió la contraseña ni aceptó nada');
    expect(rig.posts).toEqual([]);
    // A greeting that leaves by itself is waited for, without another question.
    rig.site.notice = '<div id="n" style="position:fixed;inset:0;background:#fff">Felices fiestas</div><script>setTimeout(() => n.remove(), 2000)</script>';
    const asked = rig.forms.length;
    const entered = await rig.start({ base_url: rig.url, username: USER, password: PASSWORD });
    expect(entered.autenticacion, JSON.stringify(entered)).toMatchObject({ status: 'renewed' });
    expect(rig.posts).toEqual([USER]);
    expect(rig.forms).toHaveLength(asked);
  }, 240_000);

  it('arma el plan con la cuenta guardada y no conserva la contraseña que venía en la petición', async () => {
    rig = await setup();
    const { autenticacion } = await rig.start({ base_url: rig.url, username: USER, password: PASSWORD });
    await rig.call('qap_discover', { name: 'inventario-provisional', path: rig.url + '/panel', profile: autenticacion.profile, visit: [{ path: '/pedidos', reason: 'Lo pidió' }] });
    const plan = await rig.call('qap_session_plan', { desde_inventario: { peticion: 'Prueba los pedidos, entra con ' + USER + ' y ' + PASSWORD } });
    expect(plan, JSON.stringify(plan)).toMatchObject({ fase: 'WORKING', auth: { required: true, source: 'inferred', profile: autenticacion.profile } });
    expect((plan.plan as { path: string }[]).map(item => item.path)).toEqual(['/pedidos']);
    // The section is looked at again with the saved access: no question and no new sign-in.
    await rig.call('qap_plan', { module: 'pedidos', case_workflow: { action: 'propose_from_observations' } });
    const seen = await rig.call('qap_test', { module: 'pedidos', observar: true });
    expect(seen, JSON.stringify(seen)).toMatchObject({ code: 'observed_to_confirm', functional_verdict: 'indeterminate', casos: [{ direccion: '/pedidos', estado: 'sigue_igual' }] });
    expect(rig.posts).toEqual([USER]);
    expect(rig.forms).toHaveLength(1);
    expect(written(rig.base)).not.toContain('Qz7291');
  }, 240_000);

  it('ejecuta una prueba con la sesión guardada y, si caduca, la bloquea sin volver a enviar la contraseña', async () => {
    rig = await setup();
    const { autenticacion } = await rig.start({ base_url: rig.url, username: USER, password: PASSWORD });
    const profile = autenticacion.profile as string;
    await rig.call('qap_discover', { name: 'inventario-provisional', path: rig.url + '/panel', profile, visit: [{ path: '/pedidos', reason: 'Lo pidió' }] });
    await rig.call('qap_session_plan', { desde_inventario: { peticion: 'Prueba los pedidos' } });
    const proposed = await rig.call('qap_plan', { module: 'pedidos', case_workflow: { action: 'propose_from_observations', proposals: [{ title: 'Saluda',
      expected_outcome: 'Hola', oracle_source: 'user', steps: [{ type: 'navigate', url: rig.url + '/pedidos' }, { type: 'assert', selector: 'h1', assertion_type: 'contains', expected: 'Hola' }] }] } });
    const id = (proposed.pending_oracle_cases as { case_id: string }[])[0].case_id;
    await rig.call('qap_plan', { module: 'pedidos', case_workflow: { action: 'decide_oracles', decisions: [{ case_id: id, expected_outcome: 'Hola', assert_selector: 'h1', assert_type: 'contains' }] } });
    await rig.call('qap_plan', { module: 'pedidos', case_workflow: { action: 'approve_batch', case_ids: [id] } });
    await rig.call('qap_plan', { module: 'pedidos' });

    // The next step names the approved case and the access. Running it asks for one permission, which names both.
    const next = (await rig.call('qap_status')).siguiente_accion;
    expect(next, JSON.stringify(next)).toMatchObject({ tool: 'qap_test', parametros: { module: 'pedidos', profile, case_ids: [id] } });
    const test = () => rig!.call('qap_test', next.parametros);
    rig.answer = 'refuse';
    const before = rig.opened.length;
    expect(await test()).toMatchObject({ status: 'blocked', code: 'test_authorization_rejected' });
    expect(rig.opened).toHaveLength(before);
    rig.answer = 'accept';
    expect(rig.forms.at(-1)).toContain('Acceso: ' + profile);
    const passed = await test();
    expect(passed, JSON.stringify(passed)).toMatchObject({ status: 'success', result: 'passed' });
    expectPrivateRun(rig.workspace, passed);
    const asked = rig.forms.length;

    // Just after signing in, signing in again would not help.
    const executions = () => readdirSync(join(rig!.workspace, '.qa/executions')).length;
    const kept = executions();
    rig.site.cookie = 'session=other';
    expect(await test()).toMatchObject({ status: 'blocked', code: 'auth_session_not_kept', siguiente_accion: { tipo: 'decision' } });
    const profiles = join(rig.workspace, '.qa/project/auth/profiles.json');
    writeFileSync(profiles, readFileSync(profiles, 'utf8').replace(/("verified_at": ?")[^"]+/, '$12026-01-01T00:00:00.000Z'));
    for (let i = 0; i < 3; i++) expect(await test()).toMatchObject({ status: 'blocked', code: 'auth_session_expired', siguiente_accion: { tool: 'qap_start' } });
    expect(executions()).toBe(kept);
    // An ended session is not left on disk.
    expect(readdirSync(rig.base, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.session.json'))).toEqual([]);
    expect(rig.posts).toEqual([USER]);

    expect(await rig.start()).toMatchObject({ autenticacion: { status: 'renewed' } });
    expect(await test()).toMatchObject({ result: 'passed' });
    expect(rig.posts).toEqual([USER, USER]);
    expect(rig.forms).toHaveLength(asked);
    expect(written(rig.base)).not.toContain('Qz7291');
    // The session is encrypted, so it is not in clear anywhere.
    const holders = readdirSync(rig.base, { recursive: true, encoding: 'utf8' }).filter(name => {
      const path = join(rig!.base, name);
      return statSync(path).isFile() && /valid-\d/.test(readFileSync(path, 'latin1'));
    });
    expect(holders).toEqual([]);

    // An access that is not there is told before asking the person for anything.
    const questions = rig.forms.length, visits = rig.opened.length;
    expect(await rig.call('qap_test', { ...next.parametros, profile: 'otra-cuenta' })).toMatchObject({ status: 'blocked' });
    expect([rig.forms.length, rig.opened.length]).toEqual([questions, visits]);

    // A session given for another address is not used.
    writeFileSync(profiles, readFileSync(profiles, 'utf8').replace(/("login_origin": ?")[^"]+/, '$1http://127.0.0.1:9'));
    expect(await test()).toMatchObject({ status: 'blocked', code: 'structural_session_unavailable', downgraded_to_anonymous: false });
  }, 300_000);
});
