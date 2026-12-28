import type { Server } from '@modelcontextprotocol/sdk/server/index.js';

import { sanitizeDossierText } from '../application/discovery-dossier.js';
import { arrivesHidden } from '../effects/flow-plan.js';

import { ANSWER_TIMEOUT_MS } from './chat-test-authorizer.js';
import { CONFIRM_EACH, type PermissionScope, type PermissionStore } from './permission-store.js';
import type { Effect, QapRole } from './policy.js';

/** Lo que se va a hacer, leído por QAP en la pantalla justo antes. Nunca un texto que mande la IA. */
export interface EffectAction {
  readonly effect: Effect | 'unknown';
  readonly object: string;
  readonly count: number;
}

export type EffectDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly code: 'role_forbids_effect' | 'person_permission_required' | 'chat_form_unavailable' |
      'effect_object_unclear' | 'person_declined' };

const VERBS: Readonly<Record<string, string>> = { borrar: 'borrar', enviar: 'enviar', pagar: 'pagar', revertir: 'revertir', dispersar: 'dispersar', unknown: 'hacer algo que QAP no reconoce sobre' };

/**
 * La puerta para una acción con efecto suelta, fuera de un flujo aceptado (ese usa `PermissionStore.reserve`). Exige rol y permiso; y para las de `CONFIRM_EACH`,
 * también que la persona confirme esa vez. Una respuesta vale para una sola acción.
 */
export async function authorizeEffect(
  server: Server, store: PermissionStore, role: QapRole, scope: PermissionScope, action: EffectAction, signal: AbortSignal,
): Promise<EffectDecision> {
  const permitted = () => store.granted(role, scope, action.effect) as Promise<EffectDecision>;
  const mark = await store.withdrawalMark();
  const before = await permitted();
  if (!before.allowed || !CONFIRM_EACH.includes(action.effect)) return before;
  const object = sanitizeDossierText(action.object, 200);
  if (!object || object.includes('[REDACTED') || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(object) || !Number.isSafeInteger(action.count) || action.count < 1) {
    return { allowed: false, code: 'effect_object_unclear' };
  }
  if (server.getClientCapabilities()?.elicitation?.form === undefined) return { allowed: false, code: 'chat_form_unavailable' };
  const message = `QAP va a ${VERBS[action.effect]} ${action.count} elemento(s).\nElemento, tal como lo muestra el sistema: «${object}»\n` +
    `Sistema: ${scope.origin}\nCuenta: ${scope.account ?? 'sin iniciar sesión'}\nTu respuesta vale solo para esta vez.`;
  if (arrivesHidden(message)) return { allowed: false, code: 'effect_object_unclear' };
  try {
    const answer = await server.elicitInput({
      mode: 'form',
      message,
      requestedSchema: { type: 'object', properties: { confirmar: { type: 'boolean', title: 'Sí, hazlo', default: false } }, required: ['confirmar'] },
    }, { signal, timeout: ANSWER_TIMEOUT_MS });
    if (signal.aborted || answer.action !== 'accept' || answer.content?.confirmar !== true) return { allowed: false, code: 'person_declined' };
  } catch { return { allowed: false, code: 'person_declined' }; }
  return await store.withdrawalMark() === mark ? permitted() : { allowed: false, code: 'person_permission_required' };
}
