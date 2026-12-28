import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { acceptInstalledBrowser, type TCCase } from '@qap/shared';
import { chromium } from 'playwright-core';
import { afterAll, afterEach, expect, it, vi } from 'vitest';

import { PlaywrightRunner } from '../index.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qap-own-browser-'));
afterEach(() => { vi.restoreAllMocks(); acceptInstalledBrowser(undefined); });
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const tc: TCCase = { _version: '1', id: 'TC-1', name: 'Browser', steps: [{ type: 'navigate', url: 'data:text/html,<h1>Hola</h1>' }] };

// The launch is replaced: no browser opens here.
it.each([[undefined, [undefined]], ['chrome', [undefined, 'chrome']]] as const)('si falta el navegador de Playwright y la persona aceptó %s, prueba %j', async (accepted, expected) => {
  acceptInstalledBrowser(accepted);
  const channels: unknown[] = [];
  vi.spyOn(chromium, 'launch').mockImplementation(async options => {
    channels.push(options?.channel);
    throw new Error("Executable doesn't exist");
  });
  const result = await new PlaywrightRunner({ projectRoot: root }).execute({ modules: ['demo'], cases: ['TC-1'], environment: 'local' },
    { storageResolver: async () => tc, allowImplicitAuth: false, lock_owned_by_caller: true, readOnlyOrigin: 'http://127.0.0.1:9' });
  expect(channels).toEqual(expected);
  expect(result.cases[0]).toMatchObject({ result: 'not_run', not_run_reason: expect.stringContaining('infraestructura') });
});
