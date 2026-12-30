import { CredentialError } from '@qap/auth';

import type { IDiscoveryAuthorizer } from '../discovery-authorizer.js';
import type { CaptureResult } from '../verified-handoff.js';
import type { IWorkspaceAuthorizer } from '../workspace-authorizer.js';

export const WINDOW_NOT_ALLOWED = 'window_not_allowed';
export const FORM_UNAVAILABLE_MESSAGE = 'Este programa no puede hacerte preguntas dentro del chat, así que QAP se detiene sin cambiar nada. ' +
  'Abre una conversación normal en Claude Code, actualizado, y repite la petición ahí.';
export const WINDOW_MESSAGE = 'Este paso necesitaría abrir una ventana y QAP trabaja solo en el chat, así que no lo ha hecho. ' +
  'Por ahora prueba con la parte del sistema que no pide iniciar sesión, o con una cuenta cuya contraseña ya esté guardada en QAP.';

/** Ocupan el sitio de las ventanas de Windows cuando QAP trabaja con roles: nunca muestran nada ni conceden nada. */
export const noWindowWorkspaceAuthorizer: IWorkspaceAuthorizer = {
  requestAuthorization: () => Promise.resolve({ decision: 'unavailable', code: 'workspace_gui_unavailable', reason: FORM_UNAVAILABLE_MESSAGE }),
};
export const noWindowAccessAuthorizer: IDiscoveryAuthorizer = {
  requestAuthorization: () => Promise.resolve({ decision: 'unavailable', code: 'discovery_gui_unavailable', reason: FORM_UNAVAILABLE_MESSAGE }),
  requestCredential: () => Promise.reject(new CredentialError('DIALOG_DESKTOP_UNAVAILABLE')),
};
export const noWindowLogin = (): Promise<CaptureResult> => Promise.resolve({ code: WINDOW_NOT_ALLOWED });
export const noWindowPrompt = (): Promise<undefined> => Promise.reject(new CredentialError('DIALOG_DESKTOP_UNAVAILABLE'));
