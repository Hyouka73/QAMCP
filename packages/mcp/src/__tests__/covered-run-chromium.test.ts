import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CoveredCamera } from '@qap/playwright-adapter';
import { discardProvisionalExecution, PlaywrightRunner } from '@qap/playwright-runner';
import type { TCStep } from '@qap/shared';
import type { Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const PERSON = 'Rosalba Zepeda', AMOUNT = '81,723.50', SECRET = 'valor-de-la-sesion-81723';

/** What is still written in the page at the moment of the image. */
class SpyCamera extends CoveredCamera {
  static readonly seen: string[] = [];
  static readonly sizes: number[] = [];
  constructor(private readonly target: Page, origin: string) { super(target, origin, text => text); }
  override async take(): Promise<Buffer | undefined> {
    const image = await super.take();
    SpyCamera.seen.push(await this.target.evaluate<string>('document.body.innerText'));
    SpyCamera.sizes.push(image?.length ?? 0);
    return image;
  }
}

describe('imágenes de una ejecución con sesión', () => {
  let system: Server, base: string, root: string;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'qap-tapada-'));
    system = createServer((request, response) => {
      const url = request.url ?? '';
      const html = (body: string) => { response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body); };
      if (url === '/login') { html('<form><input type="password"></form>'); return; }
      if (url === '/app.js') { response.writeHead(200, { 'content-type': 'text/javascript' }).end(`
        document.querySelector('#rotulo').textContent = 'Folio Zafiro';
        fetch('/api/ficha').then(r => r.text()).then(t => { let v = t; try { v = JSON.parse(t).nombre; } catch {} dato.textContent = v; boton.textContent = v; });`); return; }
      if (url === '/api/ficha') { response.end(request.headers.referer?.endsWith('/texto') ? `Ficha ${PERSON}` : JSON.stringify({ nombre: PERSON })); return; }
      if (url === '/cerrado') { html(`<h1>Clientes</h1><x-dato></x-dato><script>document.querySelector('x-dato').attachShadow({ mode: 'closed' }).innerHTML = '${PERSON}';</script>`); return; }
      html(`<h1>Clientes</h1><h2 id="rotulo"></h2><p id="dato"></p><button id="boton"></button><table><tr><th>Saldo</th></tr><tr><td>${AMOUNT}</td></tr></table>
        <input value="${PERSON}"><script src="/app.js"></script>`);
    });
    await new Promise<void>(done => { system.listen(0, '127.0.0.1', done); });
    base = `http://127.0.0.1:${(system.address() as AddressInfo).port}`;
  });
  afterAll(async () => { await new Promise(done => { system.close(done); }); rmSync(root, { recursive: true, force: true }); });
  afterEach(() => { SpyCamera.seen.length = 0; SpyCamera.sizes.length = 0; });

  const open = (path: string): TCStep => ({ type: 'navigate', url: base + path });
  const check = (extra: Partial<TCStep> = {}): TCStep => ({ type: 'assert', selector: 'h1', assertion_type: 'contains', expected: 'Clientes', timeout: 1500, ...extra });
  const run = async (...cases: TCStep[][]) => {
    const onEnded = vi.fn();
    const ids = cases.map((_steps, index) => `caso-${index + 1}`);
    const prepared = await new PlaywrightRunner().prepare({ modules: ['clientes'], cases: ids }, {
      projectRoot: root, headless: true, registerSignalHandlers: false, attemptId: 'att_tapada', readOnlyOrigin: base, allowImplicitAuth: false,
      privateSession: { signal: { url: `${base}/entrada`, selector: 'body', notice: false, refused: false, marks: [createHash('sha256').update('t Clientes').digest('hex').slice(0, 16)] }, onEnded, camera: page => new SpyCamera(page, base) },
      storageState: { cookies: [{ name: 'sid', value: SECRET, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }], origins: [] },
      storageResolver: (_module, id) => Promise.resolve({ _version: '1', id, name: id, module: 'clientes', steps: cases[ids.indexOf(id)] } as never),
    });
    try {
      expect(JSON.stringify(prepared.result)).not.toMatch(new RegExp(`${PERSON}|${SECRET}`));
      const images = (prepared.result.artifacts?.screenshots ?? []).map(path => readFileSync(join(prepared.provisionalRoot, path)));
      for (const image of images) expect(image.subarray(1, 4).toString()).toBe('PNG');
      return { result: prepared.result, images: images.length, onEnded };
    } finally { discardProvisionalExecution(prepared); }
  };

  it('guarda una imagen por pantalla, con los datos tapados y los rótulos del sistema a la vista', async () => {
    const { result, images } = await run([open('/ficha'), check(), open('/otra'), check()], [open('/ficha'), check({ expected: 'Otra cosa' })]);
    expect(result.cases.map(item => item.result)).toEqual(['passed', 'failed']);
    expect(images).toBe(3);
    expect(result.cases[0].steps?.map(step => Boolean(step.screenshot))).toEqual([false, true, false, true]);
    expect(result.cases[1].steps?.at(-1)?.screenshot).toBeTruthy();
    expect(result.timeline?.filter(step => step.screenshot)).toHaveLength(3);
    for (const text of SpyCamera.seen) {
      expect(text).toContain('Clientes');
      expect(text).toContain('Folio Zafiro');
      expect(text).toContain('Saldo');
      expect(text).not.toMatch(/Rosalba|Zepeda|81,723/);
    }
  }, 60_000);

  it('una respuesta que no se puede leer como datos deja a la vista solo las palabras fijas de una pantalla', async () => {
    const { images } = await run([open('/texto'), check()]);
    expect(images).toBe(1);
    expect(SpyCamera.seen[0]).toContain('Clientes');
    expect(SpyCamera.seen[0]).not.toMatch(/Zafiro|Rosalba/);
  }, 60_000);

  it('si algo no se puede tapar no hay imagen, el paso lo dice y el veredicto no cambia', async () => {
    const { result, images } = await run([open('/cerrado'), check()]);
    expect(images).toBe(0);
    expect(result.cases[0]).toMatchObject({ result: 'passed' });
    expect(result.cases[0].steps?.at(-1)).toMatchObject({ artifact_error: expect.stringContaining('No se guardó la imagen') as string });
    expect(result.cases[0].steps?.at(-1)?.screenshot).toBeFalsy();
  }, 60_000);

  it('no hay imagen de la pantalla de acceso, ni una pantalla tapada influye en la siguiente', async () => {
    const ended = await run([open('/login'), check()]);
    expect(ended).toMatchObject({ images: 0 });
    expect(ended.onEnded).toHaveBeenCalledTimes(1);
    // Same address with a fragment: without leaving the page, the second case would read the covered one.
    const { result } = await run([open('/ficha#a'), check({ selector: 'td', expected: '81' })], [open('/ficha#a'), check({ selector: 'td', expected: '81' })]);
    expect(result.cases.map(item => item.result)).toEqual(['passed', 'passed']);
  }, 60_000);

  it('un paso que sigue en la misma pantalla no la pierde: la imagen es la del final', async () => {
    const { result, images } = await run([open('/ficha'), check(), open('/ficha#detalle'), check({ selector: 'td', expected: '81' })]);
    expect(result.cases[0].result).toBe('passed');
    expect(images).toBe(1);
    expect(result.cases[0].steps?.[1]?.artifact_error).toContain('misma pantalla');
  }, 60_000);
});
