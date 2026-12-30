import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { TCCase } from '@qap/shared';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { FIGURE_IN_DOUBT, PlaywrightRunner, RULE_IN_DOUBT, TEXT_TOO_LONG } from '../index.js';
import { readVisibleText } from '../actions/visible-text.js';

describe('solo cuenta el texto que se puede ver', () => {
  let browser: Browser, page: Page;
  beforeAll(async () => { browser = await chromium.launch(); page = await browser.newPage(); }, 60_000);
  afterAll(async () => { await browser?.close(); });
  const read = async (html: string) => { await page.setContent(`<div id="a">${html}</div>`); return (await readVisibleText(page.locator('#a'))).replace(/\s+/g, ' ').trim(); };

  it.each([
    '<i style="display:none">activo</i>', '<i style="visibility:hidden">activo</i>', '<div style="opacity:0"><b>activo</b></div>', '<i style="font-size:0">activo</i>',
    '<i style="position:absolute;left:-9999px">activo</i>', '<i style="position:absolute;width:1px;height:1px;overflow:hidden">activo</i>', '<i style="position:absolute;width:1px;height:1px;clip:rect(0 0 0 0);overflow:hidden">activo</i>',
    '<div style="height:0;overflow:hidden">activo</div>', '<details><summary>Ver</summary>activo</details>', '<script type="text/plain">activo</script>', '<template>activo</template>',
  ])('no lee %s', async hidden => { expect(await read('Saldo ' + hidden)).not.toContain('activo'); });

  it('junta lo que se lee junto y separa lo que se lee aparte', async () => {
    expect(await read('in<b>activo</b>')).toBe('inactivo');
    expect(await read('<div>Saldo</div><div>activo</div>')).toBe('Saldo activo');
    expect(await read('<span>Saldo</span><span style="margin-left:8px">activo</span>')).toBe('Saldo activo');
    expect(await read('<span>Saldo</span> <span>activo</span>')).toBe('Saldo activo');
    expect(await read('$<b>1,100</b><small>.00</small>')).toBe('$1,100.00');
    expect(await read('<b style="text-transform:uppercase">Crédito</b>')).toBe('Crédito');
    expect(await read('<div style="display:contents"><b>activo</b></div>')).toBe('activo');
    expect(await read('<div style="height:2000px"></div><p>activo</p>')).toBe('activo');
  });

  it('separa las líneas de la página, pero no la que solo se dobla por falta de sitio', async () => {
    const lines = async (html: string) => { await page.setContent('<div id="a">' + html + '</div>'); return (await readVisibleText(page.locator('#a'))).split('\n').map(line => line.replace(/\s+/g, ' ').trim()); };
    expect(await lines('<p>$100.00</p><p>-$20.00</p>')).toEqual(['$100.00', '-$20.00']);
    expect(await lines('$100.00<br>-$20.00')).toEqual(['$100.00', '-$20.00']);
    expect(await lines('<table><tr><td>Pago</td><td>$100.00</td></tr><tr><td>Cargo</td><td>-$20.00</td></tr></table>')).toEqual(['Pago $100.00', 'Cargo -$20.00']);
    expect(await lines('<div style="width:1px"><span>-</span> <span>$100.00</span></div>')).toEqual(['- $100.00']);
    expect(await lines('<p>Saldo\n   -\n$100.00</p>')).toEqual(['Saldo - $100.00']);
  });

  it('lee el signo que pone un estilo y deja fuera los adornos', async () => {
    const style = '<style>.n::before{content:"-"}.p::before{content:"("}.p::after{content:")"}.k::after{content:" mil"}.o::before{content:"\\2022"}</style>';
    expect(await read(style + 'Saldo <b class="n">$100.00</b>')).toBe('Saldo -$100.00');
    expect(await read(style + '<b class="p"><i>$100.00</i></b> total')).toBe('($100.00) total');
    expect(await read(style + '<b class="k">$100</b>')).toBe('$100 mil');
    expect(await read(style + '<b class="o">$100</b>')).toBe('$100');
  });

  it('en una ejecución, el caso nuevo falla y el guardado queda sin veredicto', async () => {
    const root = mkdtempSync(join(tmpdir(), 'qap-texto-'));
    const url = 'data:text/html,' + encodeURIComponent('<p id="a">inactivo</p>');
    const testCase = (whole_text?: true): TCCase => ({ _version: '1.0.0', id: '3f0c9c39-6a63-4c55-8d0e-5d1f3a6b7c81', name: 'Estado', steps: [{ type: 'navigate', url },
      { type: 'assert', selector: '#a', assertion_type: 'contains', expected: 'activo', ...(whole_text ? { whole_text } : {}) }] });
    const run = (item: TCCase) => new PlaywrightRunner({ projectRoot: root }).execute({ modules: ['m'], cases: [item.id] }, { headless: true, registerSignalHandlers: false, storageResolver: () => Promise.resolve(item) });
    try {
      expect((await run(testCase(true))).summary).toMatchObject({ passed: 0, failed: 1, not_run: 0 });
      const saved = await run(testCase());
      expect(saved.summary).toMatchObject({ passed: 0, failed: 0, not_run: 1 });
      expect(saved.cases[0].not_run_reason).toBe(RULE_IN_DOUBT);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);

  it.each([['<p id="a">Debe $100 mil a Ficticia</p>', FIGURE_IN_DOUBT], [`<p id="a">$100 Ficticia ${'x '.repeat(60_000)}</p>`, TEXT_TOO_LONG]])('una duda no es un fallo y su aviso no lleva el texto de la pantalla (%#)', async (html, reason) => {
    const root = mkdtempSync(join(tmpdir(), 'qap-duda-'));
    const item: TCCase = { _version: '1.0.0', id: '3f0c9c39-6a63-4c55-8d0e-5d1f3a6b7c82', name: 'Saldo', steps: [{ type: 'navigate', url: 'data:text/html,' + encodeURIComponent(html) },
      { type: 'assert', selector: '#a', assertion_type: 'contains', expected: '$100', whole_text: true }] };
    try {
      const result = await new PlaywrightRunner({ projectRoot: root }).execute({ modules: ['m'], cases: [item.id] }, { headless: true, registerSignalHandlers: false, storageResolver: () => Promise.resolve(item) });
      expect(result.summary).toMatchObject({ passed: 0, failed: 0, not_run: 1 });
      expect(result.cases[0].not_run_reason).toBe(reason);
      expect(JSON.stringify(result.cases[0]).replaceAll(encodeURIComponent(html), '')).not.toContain('Ficticia');
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
});
