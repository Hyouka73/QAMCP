import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

import type { ICredentialProvider } from '@qap/auth';

/**
 * Lo que decide qué archivo de permisos vale. Vive en el almacén de credenciales del sistema operativo, fuera
 * de la carpeta de QAP: reponer archivos de una copia no lo cambia.
 */
export interface Anchor {
  /** Huella del único contenido válido. */
  readonly digest: string;
  /** Cambia con cada retirada: un formulario abierto antes ya no puede conceder. */
  readonly withdrawn: string;
  /** Última hora vista: atrasar el reloj no revive un permiso caducado. */
  readonly clock: number;
}

export interface AnchorVault {
  read(): Promise<Anchor | undefined>;
  write(anchor: Anchor): Promise<void>;
}

export function credentialAnchorVault(provider: ICredentialProvider, directory: string): AnchorVault {
  const place = process.platform === 'win32' ? resolve(directory).toLowerCase() : resolve(directory);
  const reference = { projectId: 'qap', applicationId: 'role-permissions', environment: createHash('sha256').update(place).digest('hex'),
    auth_profile_id: 'anchor', account: 'qap' };
  return {
    async read() {
      const stored = (await provider.get(reference))?.password;
      if (!stored) return undefined;
      const { digest, withdrawn, clock } = JSON.parse(stored) as Record<string, unknown>;
      if (typeof digest !== 'string' || typeof withdrawn !== 'string' || !Number.isFinite(clock)) throw new Error('permission_anchor_invalid');
      return { digest, withdrawn, clock: clock as number };
    },
    write: anchor => provider.set(reference, { password: JSON.stringify(anchor) }),
  };
}
