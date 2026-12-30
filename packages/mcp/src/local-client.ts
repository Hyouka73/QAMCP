import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import { loadHostComposition } from './host-composition.js';
import { createMcpServer } from './server.js';

export async function callLocalQapTool(client: Client, name: string, args: Record<string, unknown>) {
  const response = await client.callTool({ name, arguments: args }, undefined, { timeout: 600_000 });
  const content = Array.isArray(response.content) ? response.content[0] : undefined;
  if (content?.type !== 'text') throw new Error('Respuesta de QAP no válida.');
  return { payload: JSON.parse(content.text), isError: Boolean(response.isError) };
}

export interface LocalQapClientOptions {
  /**
   * Absolute folder announced as this client's only MCP root (`roots/list`), as an IDE host does.
   * It selects the workspace and never authorizes it: the server still requires the persistent
   * grant, and rejects the call if the operator's QAP_MCP_WORKSPACE_ROOT names another folder.
   */
  readonly workspaceRoot?: string;
}

/** The CLI consumes the same tool dispatch, workspace admission and runner as Stdio. */
export async function withLocalQapClient<T>(
  run: (client: Client) => Promise<T>,
  { workspaceRoot }: LocalQapClientOptions = {},
): Promise<T> {
  if (workspaceRoot !== undefined && !isAbsolute(workspaceRoot)) throw new Error('workspaceRoot debe ser una ruta absoluta.');
  const composition = await loadHostComposition();
  const server = createMcpServer({ ...composition.options, operatorCli: true, visibleBrowserAccepted: true });
  const client = new Client({ name: 'qap-cli', version: '1.0.0' },
    workspaceRoot === undefined ? {} : { capabilities: { roots: {} } });
  if (workspaceRoot !== undefined) {
    const roots = [{ uri: pathToFileURL(workspaceRoot).href }];
    client.setRequestHandler(ListRootsRequestSchema, () => ({ roots }));
  }
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return await run(client);
  } finally {
    try { await client.close(); }
    finally { try { await server.close(); } finally { composition.close(); } }
  }
}
