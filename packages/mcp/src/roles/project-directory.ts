import type { QapApplicationService } from '../application/application-service.js';
import { sanitizeDossierText } from '../application/discovery-dossier.js';

import type { PermissionScope } from './permission-store.js';

/** Un proyecto que la persona ya autorizó, tal como lo tiene registrado QAP. */
export interface RegisteredProject {
  readonly projectId: string;
  readonly folder: string;
  readonly origin: string;
  readonly accounts: readonly string[];
  /** QAP lo tiene registrado como producción, en este proyecto o en cualquier otro. */
  readonly production?: boolean;
}

export interface ProjectDirectory {
  byFolder(folder: string): RegisteredProject | undefined;
}

/** Una cuenta es un nombre corto, no una frase: así no cabe un mensaje disfrazado ni una clave conocida. */
const ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9_.@-]{0,63}$/;

export function projectDirectory(service: QapApplicationService): ProjectDirectory {
  return {
    byFolder(folder) {
      const project = service.findActiveProjectByRoot(folder);
      if (!project || !service.authority.check(project.project_id, 'access', { root_path: project.canonical_root }, undefined, Date.now(), false).allowed) return undefined;
      const { environment, profiles } = service.resumeProject(project.project_id, { readOnly: true });
      if (!environment?.base_url) return undefined;
      const url = new URL(environment.base_url);
      if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return undefined;
      return {
        projectId: project.project_id, folder: project.canonical_root, origin: url.origin, ...(environment.is_production || service.isProductionAddress(url.origin) ? { production: true } : {}),
        accounts: profiles.filter(profile => profile.env_id === environment.env_id && !profile.revoked_at &&
          ACCOUNT.test(profile.label) && sanitizeDossierText(profile.label) === profile.label).map(profile => profile.label),
      };
    },
  };
}

export type ScopeProblem = 'project_not_registered' | 'system_not_registered' | 'account_not_registered';

/** Lo que pide la IA solo sirve para elegir entre lo registrado; al permiso y al formulario llega el registro. */
export function registeredScope(directory: ProjectDirectory, folder: unknown, system: unknown, account: unknown):
  { readonly scope: PermissionScope; readonly folder: string; readonly production?: boolean } | { readonly problem: ScopeProblem } {
  let project: RegisteredProject | undefined;
  try { project = typeof folder === 'string' ? directory.byFolder(folder) : undefined; } catch { /* Una carpeta que no se puede leer no está registrada. */ }
  if (!project) return { problem: 'project_not_registered' };
  if (system !== undefined) {
    let origin: string | undefined;
    try { origin = typeof system === 'string' ? new URL(system).origin : undefined; } catch { /* No es una dirección. */ }
    if (origin !== project.origin) return { problem: 'system_not_registered' };
  }
  if (account !== undefined && account !== null && !project.accounts.some(item => item === account)) return { problem: 'account_not_registered' };
  return { scope: { projectId: project.projectId, origin: project.origin, account: typeof account === 'string' ? account : null }, folder: project.folder, ...(project.production ? { production: true } : {}) };
}
