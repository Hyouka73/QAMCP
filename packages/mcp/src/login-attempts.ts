import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { QapApplicationService } from './application/application-service.js';
import { atomicWritePrivateFile } from './application/safe-storage.js';

/** `rejected`: the system refused it. `unconfirmed`: it was sent and nobody knows what the system decided. */
export type AttemptResult = 'rejected' | 'unconfirmed';
interface Attempt { readonly mac: string; readonly result: AttemptResult; readonly at: string }

const KEY = /^[a-f0-9]{64}$/;
const KEY_REF = { projectId: 'qap-host', applicationId: 'qap-host', environment: 'host', auth_profile_id: 'login-attempts', account: 'mac-key' };
const MAX_PER_ACCOUNT = 200;

/**
 * Remembers every password of an account that was refused or left in doubt, so that none is sent twice without asking.
 * Only a keyed digest is written, in the private folder of the host. Its key lives with the passwords in the encrypted store:
 * without it, the digest cannot be used to guess one.
 */
export async function loginAttempts(service: QapApplicationService, origin: string, username: string, password: string) {
  const provider = service.credentialProvider;
  let key = (await provider.get(KEY_REF))?.password;
  if (!key) {
    await provider.set(KEY_REF, { password: randomBytes(32).toString('hex') });
    key = (await provider.get(KEY_REF))?.password; // Another process may have created it at the same time.
  }
  if (!key || !KEY.test(key)) throw new Error('login_attempt_key_invalid');
  const digest = (...parts: string[]) => createHmac('sha256', key).update(JSON.stringify(parts)).digest('hex');
  // Systems usually ignore the case of the account, so changing it is not another account.
  const name = username.trim().toLowerCase();
  const account = digest('account', origin, name);
  const mac = digest('password', origin, name, password);
  const file = join(service.artifacts.rootDir, 'login-attempts.json');
  const read = (): Record<string, Attempt[]> => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Record<string, Attempt[]> : {};
  const update = (result?: AttemptResult) => service.withProjectOperation(() => {
    const all = read();
    const rest = (all[account] ?? []).filter(item => item.mac !== mac);
    const next = result ? [...rest, { mac, result, at: new Date().toISOString() }].slice(-MAX_PER_ACCOUNT) : rest;
    const others = Object.entries(all).filter(([key]) => key !== account);
    atomicWritePrivateFile(file, JSON.stringify(Object.fromEntries(next.length ? [...others, [account, next]] : others)));
  });
  return {
    previous: (): AttemptResult | undefined => (read()[account] ?? []).find(item => item.mac === mac)?.result,
    record: (result: AttemptResult) => { update(result); },
    /** The system accepted this password. The others stay remembered. */
    accepted: () => { update(); },
  };
}
