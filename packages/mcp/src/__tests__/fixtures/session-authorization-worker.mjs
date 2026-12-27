// Servidor MCP real en su propio proceso, con las opciones del host por defecto. Solo se simula la respuesta del
// operador al diálogo (aprobar o rechazar); cada respuesta informa de cuántas veces se le preguntó.
import { join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const [, , moduleFile, host, app, projectId] = process.argv;
const { createMcpServer, QapApplicationService, WorkspaceBootstrap } = await import(pathToFileURL(moduleFile).href);
let approve = false;
let dialogs = 0;
const applicationService = new QapApplicationService({ hostRootDir: app, projectOperationDirectory: host });
const workspaceBootstrap = new WorkspaceBootstrap(host, applicationService);
const server = createMcpServer({
  projectRoots: [], multiProjectRuntime: true, clientWorkspaceRoots: true, silentBoundScope: true, allowSpaReadOnly: true,
  workspaceBootstrap, applicationService,
  hostRegistryPath: join(host, 'authorized-roots.json'),
  authorizationPersistencePath: join(host, 'qa-session-authorizations.enc'),
  sessionPersistenceKey: process.env.QAP_TEST_GRANTS_KEY,
  interactiveAccessAuthorizer: { requestAuthorization: request => {
    dialogs += 1;
    return Promise.resolve(approve ? { decision: 'approved', root: request.projectRoot, targetUrl: request.targetUrl } : { decision: 'rejected' });
  } },
});
const client = new Client({ name: 'session-authorization-worker', version: '1' }, { capabilities: {} });
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await server.connect(serverSide);
await client.connect(clientSide);
const selected = await client.callTool({ name: 'qap_project', arguments: { action: 'select', project_id: projectId } });
if (JSON.parse(selected.content[0].text).status !== 'success') throw new Error('Proyecto no seleccionado');
process.on('message', async message => {
  approve = message.approve === true;
  dialogs = 0;
  const response = await client.callTool({ name: 'qap_auth_add', arguments: message.arguments }, undefined, { timeout: 60_000 });
  const { status, code } = JSON.parse(response.content[0].text);
  process.send({ status, code, dialogs });
});
process.on('disconnect', () => process.exit(0));
process.send('ready');
