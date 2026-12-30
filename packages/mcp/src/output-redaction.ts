import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { redactSensitiveTexts } from '@qap/shared';

import { seen } from './form-text.js';

interface Content { readonly type?: unknown; readonly text?: unknown }

/**
 * Último paso antes de responder: oculta los secretos en el resultado de cualquier herramienta y en los formularios que
 * ve la persona. Está en la salida del servidor para que una herramienta nueva no pueda quedar fuera.
 * No toca el catálogo de herramientas ni los prompts, que son textos fijos de QAP.
 */
export function hideSecretsInOutput(server: Server): Server {
  const connect = server.connect.bind(server);
  server.connect = async (transport) => {
    const send = transport.send.bind(transport);
    transport.send = (message, options) => send(redactMessage(message), options);
    await connect(transport);
  };
  return server;
}

/** Ninguna pregunta llega con caracteres que la persona no ve, la escriba quien la escriba. */
function shownInForm<T>(value: T): T {
  if (typeof value === 'string') return seen(value) as T;
  if (Array.isArray(value)) return value.map(shownInForm) as T;
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shownInForm(item)])) as T : value;
}

function redactMessage(message: JSONRPCMessage): JSONRPCMessage {
  if ('method' in message) {
    return message.method === 'elicitation/create' && message.params ? { ...message, params: shownInForm(redactSensitiveTexts(message.params)) } : message;
  }
  if ('error' in message) return { ...message, error: redactSensitiveTexts(message.error) };
  const { content, structuredContent } = message.result;
  if (!Array.isArray(content)) return message;
  return { ...message, result: { ...message.result,
    content: content.map((item: Content) => typeof item.text === 'string' ? { ...item, text: redactReply(item.text) } : item),
    ...(structuredContent === undefined ? {} : { structuredContent: redactSensitiveTexts(structuredContent) }),
  } };
}

/** Las respuestas son JSON en texto: se mira cada valor por separado y se conserva el formato. */
function redactReply(text: string): string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return redactSensitiveTexts(text);
  }
  const redacted = redactSensitiveTexts(value);
  const before = JSON.stringify(value);
  return JSON.stringify(redacted) === before ? text : JSON.stringify(redacted, null, text.length > before.length ? 2 : undefined);
}
