import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ElicitRequestSchema, McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';

import { hideSecretsInOutput } from '../output-redaction.js';

/** Secreto ficticio. */
const LEAKY = 'Entrar con password: Ficticio9x7';
const open: Array<{ close(): Promise<void> }> = [];
afterEach(async () => { await Promise.all(open.splice(0).map(item => item.close())); });

/** Un servidor con una herramienta cualquiera, que no sabe nada de la redacción. */
async function connect(tool: (server: Server) => Promise<CallToolResult> | CallToolResult) {
  const server = hideSecretsInOutput(new Server({ name: 'salida', version: '1' }, { capabilities: { tools: {} } }));
  server.setRequestHandler(CallToolRequestSchema, () => tool(server));
  const client = new Client({ name: 'cliente', version: '1' }, { capabilities: { elicitation: { form: {} } } });
  const [here, there] = InMemoryTransport.createLinkedPair();
  await server.connect(there);
  await client.connect(here);
  open.push(client, server);
  return client;
}
const reply = (text: string, more: Partial<CallToolResult> = {}): CallToolResult => ({ content: [{ type: 'text', text }], ...more });

describe('la salida del servidor oculta secretos sin que la herramienta haga nada', () => {
  it('en una respuesta JSON, valor por valor y con el mismo formato', async () => {
    for (const indent of [undefined, 2]) {
      const client = await connect(() => reply(JSON.stringify({ title: LEAKY, total: 3, key: 'pedidos' }, null, indent)));
      expect(await client.callTool({ name: 'nueva' })).toEqual(reply(JSON.stringify({ title: '[REDACTED]', total: 3, key: 'pedidos' }, null, indent)));
    }
  });

  it('no cambia ni un carácter de una respuesta sin secretos', async () => {
    const text = '{ "total": 1.0,\n "nota": "La contraseña es obligatoria" }';
    expect(await (await connect(() => reply(text))).callTool({ name: 'nueva' })).toEqual(reply(text));
  });

  it('en texto corriente, en un error y en el contenido estructurado', async () => {
    const client = await connect(() => reply(`Fallo.\n${LEAKY}`, { isError: true, structuredContent: { detail: LEAKY } }));
    expect(await client.callTool({ name: 'nueva' })).toEqual(reply('Fallo.\n[REDACTED]', { isError: true, structuredContent: { detail: '[REDACTED]' } }));
    const failing = await connect(() => { throw new McpError(-32000, LEAKY); });
    const error = await failing.callTool({ name: 'nueva' }).catch((reason: unknown) => String(reason));
    expect(error).toContain('[REDACTED]');
    expect(error).not.toContain('Ficticio');
  });

  it('en el formulario que ve la persona, sin tocar lo que responde', async () => {
    const client = await connect(async (server) => {
      const answer = await server.elicitInput({ mode: 'form', message: `Revisa el caso.\n${LEAKY}`,
        requestedSchema: { type: 'object', properties: { decision: { type: 'string', title: LEAKY, enum: ['approve', 'reject'] } }, required: ['decision'] } });
      return reply(JSON.stringify(answer));
    });
    let shown = '';
    client.setRequestHandler(ElicitRequestSchema, (request) => {
      shown = JSON.stringify(request.params);
      return { action: 'accept', content: { decision: 'approve' } };
    });
    expect(await client.callTool({ name: 'nueva' })).toEqual(reply('{"action":"accept","content":{"decision":"approve"}}'));
    expect(shown).toContain('Revisa el caso.\\n[REDACTED]');
    expect(shown).not.toContain('Ficticio');
  });
});
