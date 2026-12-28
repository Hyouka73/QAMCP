import { addressKey, isActionAddress } from '@qap/shared';

import type { DiscoveryRevisionRecord } from './discovery-dossier.js';

interface NotedRoutes { listLatestDiscoveryRevisionsByScope(projectId: string): DiscoveryRevisionRecord[] }

export const ACTION_ADDRESS_MESSAGE = 'Sin visitar: su dirección o su nombre sugiere una acción';

/**
 * Addresses that any exploration of this environment noted as actions, in every role and module.
 * The configured start page stays out: a "Cancelar" link back to it does not make it an action.
 */
export function notedActionPathnames(service: NotedRoutes, projectId: string, envId: string | undefined, baseUrl: string): string[] {
  const start = addressKey(new URL(baseUrl).pathname);
  return [...new Set(service.listLatestDiscoveryRevisionsByScope(projectId)
    .filter(({ dossier }) => !envId || dossier.scope.environment_id === envId)
    .flatMap(({ dossier }) => dossier.routes)
    .flatMap(route => route.reason === 'ACTION_LINK_NOT_VISITED' && route.authorized_pathname ? [addressKey(route.authorized_pathname)] : [])
    .filter(key => key !== start))];
}

/** True when the address names an action or an exploration noted it as one, however it is spelled. */
export function refusesAddress(url: string, noted: readonly string[]): boolean {
  try { return isActionAddress(url) || noted.includes(addressKey(new URL(url).pathname)); }
  catch { return false; }
}
