import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

export const VIEWER_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const VIEWER_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;

function inspect(path: string) {
  try {
    const stat = lstatSync(path, { bigint: true });
    if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1n))) {
      throw new Error('Untrusted viewer path');
    }
    return stat;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Reject links at each component, including .qa and the catalog directories. */
export function viewerPath(root: string, parts: readonly string[]): string | undefined {
  let path = root;
  for (const [index, segment] of parts.entries()) {
    if (segment !== '.qa' && (!VIEWER_FILE.test(segment) || segment.endsWith('.'))) {
      throw new Error('Invalid viewer path');
    }
    path = join(path, segment);
    const stat = inspect(path);
    if (!stat) return;
    if (index < parts.length - 1 && !stat.isDirectory()) return;
    if (realpathSync(path) !== path) throw new Error('Untrusted viewer path');
  }
  return path;
}

/** Route-specific directory guard for the existing definitions and graph readers. */
export function assertViewerTree(root: string, parts: readonly string[]): void {
  const first = viewerPath(root, parts);
  if (!first) return;
  const pending = [first];
  let remaining = 20_000;
  while (pending.length) {
    if (--remaining < 0) throw new Error('Viewer catalog too large');
    const path = pending.pop()!;
    const stat = inspect(path);
    if (stat?.isDirectory()) {
      for (const entry of readdirSync(path)) pending.push(join(path, entry));
    }
  }
}

/** Return an open, verified regular file handle. The caller owns its lifetime. */
export function openViewerFile(root: string, parts: readonly string[]): number | undefined {
  const path = viewerPath(root, parts);
  if (!path) return;
  const prior = inspect(path);
  if (!prior?.isFile()) return;
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== prior.dev || opened.ino !== prior.ino ||
        viewerPath(root, parts) !== path) throw new Error('Viewer file changed during admission');
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
