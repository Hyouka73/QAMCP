import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { atomicWritePrivateFile } from './application/safe-storage.js';
import { withProjectOperation } from './project-reset.js';

const KEY = /^[0-9a-fA-F]{64}$/;
const GATE_WAIT_MS = 2000;

function readKey(keyFile: string): string | undefined {
  if (!existsSync(keyFile)) return undefined;
  const existing = readFileSync(keyFile, 'utf8').trim();
  return KEY.test(existing) ? existing : undefined;
}

/**
 * Clave que cifra las autorizaciones de sesión del host. Una ya guardada se usa tal cual. Si falta, se crea
 * con la puerta del host tomada y volviendo a mirar dentro: de varios primeros arranques simultáneos solo uno
 * la genera y los demás leen esa misma. Sin clave persistible devuelve `undefined`, nunca una que otro
 * proceso no pueda leer.
 */
export function resolveOrProvisionHostSessionKey(directory: string, env: NodeJS.ProcessEnv): string | undefined {
  if (KEY.test(env.QAP_SESSION_KEY ?? '')) {
    return env.QAP_SESSION_KEY;
  }
  if (env.QAP_DISABLE_SESSION_PERSISTENCE === '1' || env.NODE_ENV === 'test') {
    return undefined;
  }
  try {
    mkdirSync(directory, { recursive: true });
    const keyFile = resolve(directory, 'host-session.key');
    return readKey(keyFile) ?? withProjectOperation(directory, () => {
      const current = readKey(keyFile);
      if (current) return current;
      const generated = randomBytes(32).toString('hex');
      atomicWritePrivateFile(keyFile, generated + '\n');
      return generated;
    }, undefined, GATE_WAIT_MS);
  } catch {
    return undefined;
  }
}
