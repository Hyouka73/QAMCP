import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, expect, it, vi } from 'vitest';

import { requestChatConsent, requestInstalledBrowser, requestLoginRetry, requestVisibleBrowser } from '../chat-access.js';
import { PLAYWRIGHT_INSTALL_COMMAND } from '../handlers/state-runtime.js';
import { hideSecretsInOutput } from '../output-redaction.js';
import { askProjectDeletion, askPrune } from '../person-confirmation.js';
import { ChatTestAuthorizer } from '../roles/chat-test-authorizer.js';

afterEach(() => { vi.unstubAllGlobals(); });

const SYSTEM = 'https://qa.ejemplo.test:8443';
const ROOT = 'C:\\Users\\Persona\\Documents\\pruebas-qa';

/** Hace la pregunta con la misma salida que el servidor de verdad y devuelve lo que lee la persona. */
async function shown(ask: (server: Server, signal: AbortSignal) => Promise<unknown>): Promise<string> {
  const forms: string[] = [];
  const server = hideSecretsInOutput(new Server({ name: 's', version: '1' }, { capabilities: { tools: {} } }));
  const client = new Client({ name: 'c', version: '1' }, { capabilities: { elicitation: { form: {} } } });
  client.setRequestHandler(ElicitRequestSchema, ({ params }) => { forms.push(params.message); return { action: 'decline' }; });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  try { await ask(server, new AbortController().signal); } finally { await client.close(); }
  expect(forms).toHaveLength(1);
  return forms[0];
}

it.each<[string, (server: Server, signal: AbortSignal) => Promise<unknown>]>([
  ['Chrome', (server, signal) => requestInstalledBrowser(server, 'chrome', PLAYWRIGHT_INSTALL_COMMAND, signal)],
  ['Edge', (server, signal) => requestInstalledBrowser(server, 'msedge', PLAYWRIGHT_INSTALL_COMMAND, signal)],
  ['una ventana para entrar', (server, signal) => requestVisibleBrowser(server, 'para que inicies sesión', signal)],
  ['una ventana para ver la prueba', (server, signal) => requestVisibleBrowser(server, 'para ver la prueba', signal)],
])('la pregunta para abrir %s llega entera, con el riesgo de bloquear la cuenta', async (_name, ask) => {
  vi.stubGlobal('process', { ...process, platform: 'win32' });
  const message = await shown(ask);
  expect(message).toContain('bloquea tu cuenta unos minutos');
  expect(message).not.toContain('REDACTED');
});

it.each<[string, (server: Server, signal: AbortSignal) => Promise<unknown>]>([
  ['entrar en el sistema', (server, signal) => requestChatConsent(server, { root: ROOT, origin: SYSTEM, username: 'ana.prueba' }, signal)],
  ['entrar con una cuenta secreta', (server, signal) => requestChatConsent(server, { root: ROOT, origin: SYSTEM, username: 'x', hidden: true }, signal)],
  ['repetir una contraseña rechazada', (server, signal) => requestLoginRetry(server, { origin: SYSTEM, account: 'ana.prueba', result: 'rejected' }, signal)],
  ['repetir una contraseña dudosa', (server, signal) => requestLoginRetry(server, { origin: SYSTEM, account: 'ana.prueba', result: 'unconfirmed' }, signal)],
  ['borrar un proyecto', (server, signal) => askProjectDeletion(server)({ folder: ROOT, purgeFiles: true }, signal)],
  ['borrar archivos antiguos', (server, signal) => askPrune(server, ROOT, { candidateRunsCount: 3 }, signal)],
  ['ejecutar pruebas', (server, signal) => new ChatTestAuthorizer(() => server).requestAuthorization({ origin: SYSTEM, projectRoot: ROOT, profileLabel: 'ana' } as never, signal)],
])('la pregunta para %s llega entera', async (_name, ask) => {
  expect(await shown(ask)).not.toContain('REDACTED');
});
