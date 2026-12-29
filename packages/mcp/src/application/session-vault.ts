import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import type { ICredentialProvider } from '@qap/auth';

const KEY = /^[a-f0-9]{64}$/;
const KEY_REF = { projectId: 'qap-host', applicationId: 'qap-host', environment: 'host', auth_profile_id: 'saved-sessions', account: 'session-key' };

interface Sealed { readonly v: 1; readonly iv: string; readonly tag: string; readonly data: string }

/** An open session is worth as much as its password, so its file is encrypted with a key that lives with the passwords. */
export class SessionVault {
  #key: Buffer | undefined;

  get ready(): boolean { return this.#key !== undefined; }

  /** The key is read once per process. It is only created when there is something to keep. */
  async open(provider: ICredentialProvider): Promise<void> {
    if (this.#key) return;
    let key = (await provider.get(KEY_REF))?.password;
    if (!key) {
      await provider.set(KEY_REF, { password: randomBytes(32).toString('hex') });
      key = (await provider.get(KEY_REF))?.password; // Another process may have created it at the same time.
    }
    if (!key || !KEY.test(key)) throw new Error('session_key_invalid');
    this.#key = Buffer.from(key, 'hex');
  }

  seal(owner: readonly string[], session: unknown): string {
    if (!this.#key) throw new Error('session_key_unavailable');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv).setAAD(Buffer.from(JSON.stringify(owner)));
    const data = Buffer.concat([cipher.update(JSON.stringify(session), 'utf8'), cipher.final()]);
    return JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') } satisfies Sealed);
  }

  /** Null for anything that this key did not write for this same owner. A file in clear is not accepted. */
  unseal(owner: readonly string[], file: unknown): unknown {
    const { v, iv, tag, data } = (file ?? {}) as Partial<Sealed>;
    if (!this.#key || v !== 1 || !iv || !tag || !data) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#key, Buffer.from(iv, 'base64'), { authTagLength: 16 })
        .setAAD(Buffer.from(JSON.stringify(owner))).setAuthTag(Buffer.from(tag, 'base64'));
      return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8')) as unknown;
    } catch { return null; }
  }
}
