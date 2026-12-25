import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { vi } from 'vitest';

import { QapApplicationService } from '../../application/application-service.js';
import { callLocalQapTool, withLocalQapClient } from '../../local-client.js';
import { authorizeRoot } from '../fixtures/authorized-host.js';

export type Answer = Record<string, any>;

/**
 * A project folder and its own disposable host, called through `withLocalQapClient`: every call composes a new server, as the
 * CLI does, so nothing but the disk and the published grant survives between two calls.
 */
export class LocalProject {
  readonly base = realpathSync(mkdtempSync(join(tmpdir(), 'qap-local-project-')));
  readonly root = join(this.base, 'proyecto');
  readonly hostDirectory = join(this.base, 'host', 'workspaces');
  private readonly registry = join(this.hostDirectory, 'authorized-roots.json');

  constructor({ authorized = true } = {}) {
    mkdirSync(join(this.root, '.qa'), { recursive: true });
    mkdirSync(this.hostDirectory, { recursive: true });
    vi.stubEnv('QAP_MCP_HOST_DATA_DIR', join(this.base, 'host'));
    vi.stubEnv('QAP_MCP_WORKSPACE_ROOT', undefined);
    if (authorized) this.withService(service => authorizeRoot(service, this.registry, this.root));
  }

  withService<T>(run: (service: QapApplicationService) => T): T {
    const service = new QapApplicationService({ hostRootDir: join(this.base, 'host', 'application'), projectOperationDirectory: this.hostDirectory });
    try { return run(service); } finally { service.close(); }
  }

  /** Registers the folder as a project; without `access`, its only grant is revoked right away. */
  register({ access }: { access: boolean }): void {
    this.withService(service => {
      const isRegistered = () => true;
      const reference = service.getRootAuthorizationReference(this.root, isRegistered)!;
      const { project_id } = service.createProject({ name: 'Sintético', canonicalRoot: this.root }, { reference, isRegistered }).project;
      if (!access) service.authority.revokeGrant(project_id, service.authority.check(project_id, 'access', { root_path: this.root }).grant!.grant_id);
    });
  }

  async call(name: 'qap_project' | 'qap_prune', args: Record<string, unknown>): Promise<Answer> {
    const { payload, isError } = await withLocalQapClient(client => callLocalQapTool(client, name, { targetPath: this.root, ...args }),
      { workspaceRoot: this.root });
    return { ...(payload as Answer), isError };
  }

  project(action: string, args: Record<string, unknown> = {}): Promise<Answer> {
    return this.call('qap_project', { action, ...args });
  }

  path(relativePath: string): string { return join(this.root, ...relativePath.split('/')); }

  write(relativePath: string, content: string | Buffer, ageDays = 0): void {
    const path = this.path(relativePath);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    if (ageDays > 0) {
      const when = new Date(Date.now() - ageDays * 86_400_000);
      utimesSync(path, when, when);
    }
  }

  read(relativePath: string): string { return readFileSync(this.path(relativePath), 'utf8'); }

  /** Every folder and the hash of every file, with modification times: a rewrite with the same content shows up too. */
  tree(from = '.qa'): Record<string, string> {
    const entries: Record<string, string> = {};
    for (const entry of readdirSync(this.path(from), { withFileTypes: true, recursive: true })) {
      const path = join(entry.parentPath, entry.name);
      const label = path.slice(this.root.length + 1).replaceAll('\\', '/');
      entries[label] = entry.isFile() ? `${statSync(path).mtimeMs}:${sha256(readFileSync(path))}` : 'directory';
    }
    return entries;
  }

  dispose(): void {
    vi.unstubAllEnvs();
    rmSync(this.base, { recursive: true, force: true });
  }
}

export const sha256 = (content: string | Buffer): string => createHash('sha256').update(content).digest('hex');
