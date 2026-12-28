import type { ICredentialProvider } from '@qap/auth';

import { OperationLog } from '../effects/operation-log.js';
import type { PermissionScope, PermissionStore } from '../roles/permission-store.js';

import { ProposedQueries, queriesProblem, QueryGate } from './query-gate.js';
import { queryKey } from './query-key.js';

export interface QueryExploration { readonly scope: PermissionScope; readonly production: boolean; readonly isSecret: (text: string) => boolean }
/** `undefined`: en esta exploración no sale ningún envío. */
export type OpenQueries = (exploration: QueryExploration) => Promise<QueryGate | undefined>;

/** Vive lo que el proceso del explorador: ahí están las huellas que la persona aún no aceptó. */
export function queryOpener(store: PermissionStore, provider: ICredentialProvider, env: NodeJS.ProcessEnv = process.env): OpenQueries {
  const proposed = new ProposedQueries();
  return async ({ scope, production, isSecret }) => {
    if (await queriesProblem(scope, production, store, env)) return undefined;
    // Sin almacén de credenciales no hay clave ni permisos que valgan.
    if (!await store.canPersist()) return undefined;
    const key = await queryKey(provider, store.location);
    const note = (detail: Readonly<Record<string, unknown>>) => {
      const log = new OperationLog(store.location);
      try { log.note(scope, 'consulta', detail); } finally { log.close(); }
    };
    return QueryGate.open({ store, scope, key, proposed, isSecret, note });
  };
}
