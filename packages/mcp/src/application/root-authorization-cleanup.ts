import { existsSync, readFileSync } from 'node:fs';

import { decodeGrants, encodeGrants } from '../project-reset.js';
import { assertSafeHostPath, atomicWritePrivateFile, normalizePathKey } from './safe-storage.js';

export interface RootAuthorizationRegistries {
  /** Plain string[] of authorized roots. */
  readonly roots?: string;
  /** JSON arrays whose records carry `projectRoot` (Discovery, auth, test navigation). */
  readonly records: readonly (string | undefined)[];
  /** AES-GCM envelope with QA session grants. */
  readonly sessionGrants?: string;
  readonly sessionKey?: string;
}

/**
 * Removes every persisted authorization of one root from the host registries.
 *
 * These files cannot join the ApplicationService SQLite transaction, so the caller must run this
 * under the host coordinator and BEFORE marking the deletion epoch `completed`. Any registry that
 * cannot be read, decrypted or rewritten throws: the epoch then stays `pending`, which blocks
 * authorizing the root again, instead of letting an old grant come back. Safe to repeat.
 */
export function purgeRootAuthorizations(root: string, registries: RootAuthorizationRegistries): void {
  const target = normalizePathKey(root);
  const owns = (owner: unknown) => typeof owner === 'string' && normalizePathKey(owner) === target;
  const rootOf = (record: unknown): unknown =>
    record && typeof record === 'object' ? (record as { projectRoot?: unknown }).projectRoot : undefined;
  const rewrite = (path: string | undefined, decode: (raw: Buffer) => unknown,
    encode: (kept: unknown[]) => string, belongs: (record: unknown) => boolean) => {
    if (!path || !existsSync(path)) return;
    const records = decode(readFileSync(assertSafeHostPath(path)));
    if (!Array.isArray(records)) throw new Error('Invalid authorization registry');
    const kept = records.filter(record => !belongs(record));
    if (kept.length !== records.length) atomicWritePrivateFile(path, encode(kept));
  };
  const parse = (raw: Buffer): unknown => JSON.parse(raw.toString('utf8'));
  const print = (kept: unknown[]) => JSON.stringify(kept, null, 2);

  rewrite(registries.roots, raw => {
    const roots = parse(raw);
    if (!Array.isArray(roots) || roots.some(item => typeof item !== 'string')) throw new Error('Invalid root registry');
    return roots as unknown[];
  }, print, owns);
  for (const path of new Set(registries.records)) rewrite(path, parse, print, record => owns(rootOf(record)));
  rewrite(registries.sessionGrants, raw => decodeGrants(raw, registries.sessionKey),
    kept => JSON.stringify(encodeGrants(kept, registries.sessionKey!)), record => owns(rootOf(record)));
}
