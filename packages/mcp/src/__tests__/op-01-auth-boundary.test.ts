import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, it } from 'vitest';

import { QapApplicationService } from '../application/application-service.js';
import { createMcpServer } from '../server.js';
import { WorkspaceBootstrap } from '../workspace-bootstrap.js';

it('OP-01 rechaza credenciales antes de inicializar el workspace o registrar los argumentos', async () => {
  const root = mkdtempSync(join(tmpdir(), 'qap-op01-auth-'));
  const host = join(root, 'host');
  const service = new QapApplicationService({ hostRootDir: join(root, 'app'), projectOperationDirectory: host });
  const bootstrap = new WorkspaceBootstrap(host, service);
  const server = createMcpServer({
    configuredWorkspaceRoot: root, projectRoots: [root], silentBoundScope: true,
    workspaceBootstrap: bootstrap, applicationService: service,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'op-01-auth', version: '1' });
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const advertised = (await client.listTools()).tools;
    expect(advertised.find(item => item.name === 'qap_start')?.inputSchema.properties).not.toHaveProperty('credentials');
    expect(advertised.find(item => item.name === 'qap_auth_add')?.inputSchema.properties).not.toHaveProperty('password');
    expect(advertised.find(item => item.name === 'qap_discover')?.inputSchema.properties).not.toHaveProperty('credentials');
    const marker = 'OP01-FICTITIOUS-SECRET';
    const requests: Array<[string, Record<string, unknown>]> = [
      ['qap_start', { credentials: { username: 'fixture', password: marker } }],
      ['qap_auth_add', { profile: 'fixture', password: marker }],
      ['qap_auth_provision', { profile: 'fixture', env: 'local', token: marker }],
      ['qap_discover', { storageState: { cookies: [marker] } }],
      ['qap_session_plan', { auth: { required: true, api_key: marker } }],
    ];
    for (const [name, args] of requests) {
      const response = await client.callTool({ name, arguments: { targetPath: root, ...args } });
      expect(response.isError).toBe(true);
      expect(JSON.stringify(response)).toContain('invalid_auth_arguments');
      expect(JSON.stringify(response)).not.toContain(marker);
    }
    expect(service.findActiveProjectByRoot(root)).toBeNull();
    for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (file.isFile()) expect(readFileSync(join(file.parentPath, file.name)).includes(marker)).toBe(false);
    }
  } finally {
    await client.close();
    await server.close();
    bootstrap.close();
    service.close();
    rmSync(root, { recursive: true, force: true });
  }
});
