import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, expect, it, vi } from 'vitest';

import { requestInstalledBrowser, requestVisibleBrowser } from '../chat-access.js';
import { PLAYWRIGHT_INSTALL_COMMAND } from '../handlers/state-runtime.js';
import { hideSecretsInOutput } from '../output-redaction.js';

afterEach(() => { vi.unstubAllGlobals(); });

it.each<[string, (server: Server, signal: AbortSignal) => Promise<unknown>]>([
  ['Chrome', (server, signal) => requestInstalledBrowser(server, 'chrome', PLAYWRIGHT_INSTALL_COMMAND, signal)],
  ['Edge', (server, signal) => requestInstalledBrowser(server, 'msedge', PLAYWRIGHT_INSTALL_COMMAND, signal)],
  ['una ventana para entrar', (server, signal) => requestVisibleBrowser(server, 'para que inicies sesión', signal)],
  ['una ventana para ver la prueba', (server, signal) => requestVisibleBrowser(server, 'para ver la prueba', signal)],
])('la pregunta para abrir %s llega entera, con el riesgo de bloquear la cuenta', async (_name, ask) => {
  vi.stubGlobal('process', { ...process, platform: 'win32' });
  const forms: string[] = [];
  const server = hideSecretsInOutput(new Server({ name: 's', version: '1' }, { capabilities: { tools: {} } }));
  const client = new Client({ name: 'c', version: '1' }, { capabilities: { elicitation: { form: {} } } });
  client.setRequestHandler(ElicitRequestSchema, ({ params }) => { forms.push(params.message); return { action: 'accept', content: { authorize: true } }; });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  try {
    expect(await ask(server, new AbortController().signal)).toBe('approved');
    expect(forms[0]).toContain('bloquea tu cuenta unos minutos');
    expect(forms[0]).not.toContain('REDACTED');
  } finally { await client.close(); }
});
