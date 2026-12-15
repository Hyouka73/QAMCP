#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { catalog } from './catalog.js'
import { Memory } from './index.js'
import { Invalid } from './core.js'

const memory = new Memory()
const server = new Server({ name: 'qap-memory', version: '0.0.1' }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: catalog }))
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  try {
    const text = memory.call(req.params.name, req.params.arguments ?? {})
    return { content: [{ type: 'text', text }] }
  } catch (e) {
    const text =
      e instanceof Invalid
        ? e.message
        : 'Operación rechazada. Comprueba URL, formato y estado del almacén con qap-admin check.'
    return { isError: true, content: [{ type: 'text', text }] }
  }
})
server.onclose = () => memory.close()
await server.connect(new StdioServerTransport())
