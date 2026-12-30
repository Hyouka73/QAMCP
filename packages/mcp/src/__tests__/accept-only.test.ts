import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { expect, it } from 'vitest';

import { requestChatConsent, requestInstalledBrowser, requestVisibleBrowser } from '../chat-access.js';

import { acceptOnly } from './helpers/accept-only.js';

// Solo formularios: aquí no se abre ningún navegador.
it('quien contesta en las pruebas acepta lo que nombra y rechaza el navegador instalado y la ventana', async () => {
  const server = new Server({ name: 's', version: '1' }, { capabilities: {} });
  const client = new Client({ name: 'c', version: '1' }, { capabilities: { elicitation: { form: {} } } });
  let answer = acceptOnly('entrar', 'reenviar', 'explorar', 'consultas');
  client.setRequestHandler(ElicitRequestSchema, ({ params }) => answer(params));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const { signal } = new AbortController();
  const enter = () => requestChatConsent(server, { root: 'C:\\pruebas', origin: 'http://127.0.0.1:4100', username: 'ana' }, signal);
  expect(await enter()).toBe('approved');
  for (const browser of ['chrome', 'msedge'] as const) expect(await requestInstalledBrowser(server, browser, 'instalar', signal)).toBe('rejected');
  expect(await requestVisibleBrowser(server, 'para entrar', signal)).toBe('rejected');
  answer = acceptOnly();
  expect(await enter()).toBe('rejected');
  await client.close();
});
