import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { extractDom } from '../crawler/dom.js';

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
afterAll(async () => { await browser.close(); });

describe('which links name the sections of a system', () => {
  it.each<[string, string, string | undefined]>([
    ['the main menu', '<nav><a id="x" href="/clientes/activos">A</a></nav>', 'seccion'],
    ['a side bar', '<aside class="main-sidebar"><ul><li><a id="x" href="/clientes/activos">A</a></li></ul></aside>', 'seccion'],
    ['a side bar with a menu inside', '<aside><nav><a id="x" href="/clientes/activos">A</a></nav></aside>', 'seccion'],
    ['a flat menu whose previous item says recientes', '<nav><a href="/reportes">Reportes recientes</a><a id="x" href="/clientes">A</a></nav>', 'seccion'],
    ['a path of navigation', '<nav aria-label="breadcrumb"><ol><li><a id="x" href="/clientes/anabel">A</a></li></ol></nav>', 'rastro'],
    ['a list with a title', '<nav><h4>Clientes recientes</h4><ul><li><a id="x" href="/clientes/anabel">A</a></li></ul></nav>', 'rastro'],
    ['a folded list', '<nav><ul><li><a href="#">Últimos vistos</a><ul><li><a id="x" href="/clientes/anabel">A</a></li></ul></li></ul></nav>', 'rastro'],
    ['a panel of the page', '<aside><a id="x" href="/clientes/anabel">A</a></aside>', undefined],
    ['the content', '<main><a id="x" href="/clientes/anabel">A</a></main>', undefined],
  ])('%s', async (_name, html, part) => {
    const page = await browser.newPage();
    await page.goto('about:blank');
    await page.setContent('<base href="http://127.0.0.1/">' + html);
    expect((await extractDom(page, 200)).links.find(link => link.text === 'A')?.part).toBe(part);
    await page.close();
  });
});
