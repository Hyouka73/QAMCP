import { spawn } from 'node:child_process';

import { chromium } from 'playwright-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { launchBrowser } from '../adapter.js';
import { launchIsolated, startDenyProxy } from '../crawler/browser.js';

// Windows counts each start of the installed Chrome with a new profile as a failed sign-in of the account.
describe('las pruebas usan el Chromium de Playwright', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each(['chrome', 'msedge'])('el navegador instalado %s no llega a abrirse', async channel => {
    // "is not found" is what Playwright answers where that browser is not installed.
    await expect(chromium.launch({ channel, headless: true })).rejects.toThrow(/doesn't exist|is not found/);
  });

  it('tampoco el Chromium completo de Playwright, que abre una ventana', async () => {
    await expect(chromium.launch({ headless: false })).rejects.toThrow(/doesn't exist/);
  });

  it('QAP abre el reducido', async () => {
    const proxy = await startDenyProxy(() => undefined);
    try {
      for (const open of [() => launchIsolated(proxy.url, undefined, 20_000), () => launchBrowser()]) await (await open()).close();
    } finally { await proxy.close(); }
  }, 60_000);

  it('solo pasa la prueba que lo pide, mientras lo pide', async () => {
    const missing = 'C:\\nada\\Google\\Chrome\\Application\\no-existe.exe';
    expect(() => spawn(missing, [])).toThrow(/doesn't exist/);
    vi.stubEnv('QAP_TEST_INSTALLED_BROWSER', '1');
    const error = await new Promise<NodeJS.ErrnoException>(resolve => { spawn(missing, []).once('error', resolve); });
    expect(error.code).toBe('ENOENT');
  });
});
