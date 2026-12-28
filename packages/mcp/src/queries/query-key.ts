import { createHash, randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';

import type { ICredentialProvider } from '@qap/auth';

import { acquireProjectOperation } from '../project-reset.js';

/**
 * Clave con la que se hacen las huellas. Vive en el almacén de credenciales del sistema operativo, nunca junto a ellas:
 * quien copie el archivo de permisos no puede probar valores hasta dar con el bueno.
 */
export async function queryKey(provider: ICredentialProvider, directory: string): Promise<Uint8Array> {
  const place = process.platform === 'win32' ? resolve(directory).toLowerCase() : resolve(directory);
  const reference = { projectId: 'qap', applicationId: 'query-fingerprints', environment: createHash('sha256').update(place).digest('hex'), auth_profile_id: 'key', account: 'qap' };
  const release = acquireProjectOperation(join(directory, 'query-key-lock'), 2000);
  try {
    const stored = (await provider.get(reference))?.password;
    if (stored !== undefined) {
      if (!/^[a-f\d]{64}$/.test(stored)) throw new Error('query_key_invalid');
      return Buffer.from(stored, 'hex');
    }
    const key = randomBytes(32);
    await provider.set(reference, { password: key.toString('hex') });
    return key;
  } finally { release(); }
}
