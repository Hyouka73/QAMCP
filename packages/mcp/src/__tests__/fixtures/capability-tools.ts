import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import type { CapabilityOptions } from '../../capability-runtime.js';
import type { McpServerOptions } from '../../server.js';

import { createAuthorizedMcpServer } from './authorized-host.js';

export interface Reply {
  readonly isError: boolean;
  readonly text: string;
  /** Cuerpo JSON de la respuesta. */
  readonly body: Record<string, any>;
}

export function reply(result: CallToolResult): Reply {
  const [content] = result.content;
  if (content?.type !== 'text') throw new Error('La herramienta no respondió con texto.');
  return { isError: result.isError === true, text: content.text, body: JSON.parse(content.text) as Record<string, any> };
}

type Arguments = Record<string, unknown>;
export interface Session {
  readonly server: ReturnType<typeof createAuthorizedMcpServer>;
  call(tool: string, args: Arguments, options?: { signal?: AbortSignal }): Promise<Reply>;
}

const cleanups: Array<() => Promise<void> | void> = [];

/** Lo último abierto se cierra primero. Llamar desde el `afterEach` de cada archivo. */
export async function closeAll(): Promise<void> {
  const failures: unknown[] = [];
  for (const cleanup of cleanups.splice(0).reverse()) {
    try { await cleanup(); } catch (error) { failures.push(error); }
  }
  if (failures.length > 0) throw new AggregateError(failures, failures.map(String).join('; '));
}

export function onClose(cleanup: () => Promise<void> | void): void {
  cleanups.push(cleanup);
}

/** Carpeta propia, con la ruta real que exige el servidor. */
export function temporaryDirectory(): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'qap-capability-')));
  onClose(() => rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }));
  return directory;
}

/** Servidor real con cliente enlazado en memoria. */
export async function connect(
  projectRoots: readonly string[], capabilities?: CapabilityOptions, managed = false, host: Pick<McpServerOptions, 'projectResetAuthorizer'> = {},
): Promise<Session> {
  const server = createAuthorizedMcpServer({ projectRoots, managed, ...host, ...(capabilities ? { capabilities } : {}) });
  const client = new Client({ name: 'capability-tools-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  onClose(async () => {
    await client.close();
    await server.close();
  });
  return {
    server,
    call: async (tool, args, options) => reply(await client.callTool({ name: tool, arguments: args }, undefined, options) as CallToolResult),
  };
}

/** Sondeo acotado de un hecho externo (otro proceso, un archivo). */
export async function until(condition: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 1_500; attempt += 1) {
    if (condition()) return;
    await delay(10);
  }
  throw new Error(`No llegó a cumplirse: ${what}`);
}

export function isAlive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function gate(): { readonly opened: Promise<void>; open(): void } {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { opened, open: () => open() };
}

/** Eventos de la bitácora del workspace y su texto completo, para comprobar que no filtra nada. */
export function eventLog(workspace: string): { readonly text: string; readonly events: Array<Record<string, any>> } {
  const path = join(workspace, '.qa', 'logs', 'qap-events.jsonl');
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  return { text, events: text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, any>) };
}
