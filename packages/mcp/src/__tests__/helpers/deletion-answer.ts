import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';

const YES: ElicitResult = { action: 'accept', content: { borrar: true } };

/** Hace de persona: contesta las preguntas de borrado del chat y rechaza cualquier otra. Llamar antes de conectar. */
export function answersDeletion(client: Client, answer: () => ElicitResult = () => YES): string[] {
  const questions: string[] = [];
  client.registerCapabilities({ elicitation: { form: {} } });
  client.setRequestHandler(ElicitRequestSchema, ({ params }) => {
    const { properties = {} } = (params as { requestedSchema?: { properties?: object } }).requestedSchema ?? {};
    if (!('borrar' in properties)) return { action: 'decline' };
    questions.push(params.message);
    return answer();
  });
  return questions;
}
