import fs from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import type { TCCase } from '@qap/shared';
import { expect, it } from 'vitest';

import { extractSecretsFromStorageState } from '../evidence-artifacts.js';
import { PlaywrightRunner } from '../index.js';

it('ejecuta un caso con la sesión que vive solo en la pestaña, y la trata como secreto', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qap-tab-session-'));
  const server = createServer((_, response) => response.writeHead(200, { 'content-type': 'text/html' })
    .end('<!doctype html><h1></h1><script>document.querySelector("h1").textContent = sessionStorage.getItem("token") ? "Panel" : "Acceso"</script>'));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const run = async (owner: string) => {
    const tc: TCCase = { _version: '1', id: 'TC-1', name: 'Panel', steps: [{ type: 'navigate', url: origin },
      { type: 'assert', assertion_type: 'contains', selector: 'h1', expected: 'Panel' }] as TCCase['steps'] };
    const storageState = { cookies: [], origins: [{ origin: owner, localStorage: [], sessionStorage: [{ name: 'token', value: 'ficha-abc-123' }] }] };
    expect(extractSecretsFromStorageState(storageState)).toEqual(['ficha-abc-123']);
    const result = await new PlaywrightRunner({ projectRoot: root }).execute({ modules: ['demo'], cases: ['TC-1'], environment: 'local' },
      { storageResolver: async () => tc, allowImplicitAuth: false, lock_owned_by_caller: true, storageState });
    return result.cases[0]?.result;
  };
  try {
    expect(await run(origin)).toBe('passed');
    // Another origin never receives it.
    expect(await run('http://otro.example.invalid')).toBe('failed');
  } finally { server.closeAllConnections(); server.close(); fs.rmSync(root, { recursive: true, force: true }); }
}, 60_000);
