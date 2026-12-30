import type { Server } from '@modelcontextprotocol/sdk/server/index.js';

import { oneLine } from '../form-text.js';
import type { ITestAuthorizer, TestExecutionAuthorizationRequest, TestExecutionAuthorizationResult } from '../test-authorizer.js';

/** Con el límite por defecto del SDK la pregunta caducaría en un minuto. */
export const ANSWER_TIMEOUT_MS = 30 * 60_000;

/** Permiso para ejecutar pruebas, pedido en el chat. Si el programa no puede mostrarlo, no abre una ventana: no concede. */
export class ChatTestAuthorizer implements ITestAuthorizer {
  constructor(private readonly server: () => Server | undefined) {}

  async requestAuthorization(request: TestExecutionAuthorizationRequest, signal?: AbortSignal): Promise<TestExecutionAuthorizationResult> {
    const server = this.server();
    if (server?.getClientCapabilities()?.elicitation?.form === undefined) {
      return { decision: 'unavailable', code: 'test_gui_unavailable', reason: 'Este programa no puede mostrar la pregunta en el chat.' };
    }
    // Los nombres de cuenta registrados son cortos y sin espacios; otra cosa sería un mensaje disfrazado.
    if (request.profileLabel !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(request.profileLabel)) {
      return { decision: 'rejected', reason: 'La cuenta indicada no es válida.' };
    }
    try {
      const answer = await server.elicitInput({
        mode: 'form',
        message: `QAP pide permiso para ejecutar pruebas.\nSistema: ${request.origin}\n` +
          `Cuenta: ${request.profileLabel ?? 'sin iniciar sesión'}\nCarpeta: ${oneLine(request.projectRoot)}\n` +
          'Vale para todas las pruebas de esta carpeta en este sistema, también en otras conversaciones, hasta que lo retires. No permite cambiar datos.',
        requestedSchema: { type: 'object', properties: { ejecutar: { type: 'boolean', title: 'Autorizar la ejecución', default: false } }, required: ['ejecutar'] },
      }, { ...(signal ? { signal } : {}), timeout: ANSWER_TIMEOUT_MS });
      if (signal?.aborted || answer.action === 'cancel') return { decision: 'cancelled', code: 'test_authorization_cancelled' };
      if (answer.action !== 'accept' || answer.content?.ejecutar !== true) return { decision: 'rejected', reason: 'La persona no autorizó la ejecución.' };
      return { decision: 'approved', allowedOrigins: [request.origin], ...(request.profileLabel ? { authorizedProfiles: [request.profileLabel] } : {}) };
    } catch {
      return { decision: 'cancelled', code: 'test_authorization_expired', reason: 'La pregunta quedó sin contestar.' };
    }
  }
}
