import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import { oneLine } from './form-text.js';
import { ANSWER_TIMEOUT_MS } from './roles/chat-test-authorizer.js';
import { FORM_UNAVAILABLE_MESSAGE } from './roles/no-windows.js';

type Confirm = (signal: AbortSignal) => Promise<CallToolResult | undefined>;
/** `undefined`: la persona ha dicho que sí. */
export type ConfirmProjectDeletion = (project: { readonly folder: string; readonly purgeFiles: boolean }, signal: AbortSignal) => ReturnType<Confirm>;

const refuse = (code: string, mensaje: string): CallToolResult =>
  ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ status: 'blocked', code, mensaje: `${mensaje} No se ha borrado nada.` }) }] });

/** Borrar lo decide la persona en el chat, con rol o sin él. Un argumento de la llamada nunca vale como respuesta. */
async function askDeletion(server: Server, prefix: string, message: string, title: string, signal: AbortSignal): ReturnType<Confirm> {
  if (server.getClientCapabilities()?.elicitation?.form === undefined) return refuse('chat_form_unavailable', FORM_UNAVAILABLE_MESSAGE);
  try {
    const answer = await server.elicitInput({
      mode: 'form', message,
      requestedSchema: { type: 'object', properties: { borrar: { type: 'boolean', title, default: false } }, required: ['borrar'] },
    }, { signal, timeout: ANSWER_TIMEOUT_MS });
    return !signal.aborted && answer.action === 'accept' && answer.content?.borrar === true
      ? undefined : refuse(`${prefix}_declined`, 'La persona no autorizó el borrado.');
  } catch { return refuse(`${prefix}_not_answered`, 'La pregunta se cerró sin respuesta.'); }
}

export const askProjectDeletion = (server: Server): ConfirmProjectDeletion => ({ folder, purgeFiles }, signal) => askDeletion(server, 'project_delete',
  `QAP va a borrar lo que sabe de este proyecto: su memoria, sus reglas, sus pruebas y sus permisos.\nCarpeta: ${oneLine(folder)}\n` +
  (purgeFiles ? 'También borrará la carpeta .qa, con las imágenes y los informes.' : 'La carpeta .qa con sus archivos se conserva.') +
  '\nTu sistema y tu código no se tocan. Si QAP cambió algo en un sistema que no está en este equipo, ese registro se conserva.', 'Sí, borrar este proyecto de QAP', signal);

/** `plan` es el resultado de la misma limpieza en modo auditoría: de ahí salen las cantidades que ve la persona. */
export function askPrune(server: Server, folder: string, plan: Readonly<Record<string, unknown>>, signal: AbortSignal): ReturnType<Confirm> {
  const count = (key: string) => Number(plan[key]) || 0;
  const items = [[count('candidateRunsCount'), 'ejecuciones'], [count('candidateArtifactsCount'), 'imágenes, vídeos o trazas'],
    [count('candidateExecutionsCount'), 'resultados guardados'], [count('candidateHashesCount'), 'copias de pantallas']] as const;
  if (!items.some(([amount]) => amount > 0)) return Promise.resolve(undefined);
  return askDeletion(server, 'prune', `QAP va a borrar archivos antiguos de pruebas.\nCarpeta: ${oneLine(folder)}\n` +
    `Se borrarán: ${items.filter(([amount]) => amount > 0).map(([amount, name]) => `${amount} ${name}`).join(', ')}.\n` +
    'Las reglas y los casos de prueba se conservan.', 'Sí, borrar estos archivos', signal);
}
