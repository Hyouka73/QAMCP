import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach } from 'vitest';

import { QapApplicationService } from '../../application/application-service.js';
import type { ProjectKnowledgeBinding } from '../../handlers/state-services.js';
import { createMcpServer, type McpServerOptions } from '../../server.js';
import { WorkspaceBootstrap } from '../../workspace-bootstrap.js';

const persistent = new Set<string>();

/**
 * Synthetic HOST, never a bypass: the server only admits a root with a published
 * grant in the host authority store plus its registry entry. This publishes both
 * through the same API the local operator helper uses, in a disposable directory
 * outside the workspace, so every server gate still runs against real authority.
 */
export class AuthorizedTestHost {
  private readonly base: string | undefined;
  private closed = false;
  readonly directory: string;
  readonly registryPath: string;
  readonly service: QapApplicationService;
  readonly bootstrap: WorkspaceBootstrap;

  /** With a directory, the authority outlives close() so a test can restart the same host. */
  constructor(directory?: string) {
    if (directory === undefined) this.base = realpathSync(mkdtempSync(join(tmpdir(), 'qap-test-host-')));
    this.directory = directory ?? join(this.base!, 'workspaces');
    this.registryPath = join(this.directory, 'authorized-roots.json');
    mkdirSync(this.directory, { recursive: true });
    const application = directory === undefined ? join(this.base!, 'application') : `${directory}.application`;
    if (directory !== undefined) persistent.add(application);
    this.service = new QapApplicationService({ hostRootDir: application, projectOperationDirectory: this.directory });
    this.bootstrap = new WorkspaceBootstrap(this.directory, this.service);
  }

  authorize(root: string): void {
    authorizeRoot(this.service, this.registryPath, root);
  }

  /** Admits a host-supplied Knowledge binding with the exact grants that authorize it. */
  admit(binding: ProjectKnowledgeBinding, baseUrl?: string): ProjectKnowledgeBinding {
    const root = binding.projectRoot;
    this.authorize(root);
    const isRegistered = (candidate: string) => readRegistry(this.registryPath).includes(candidate);
    const reference = this.service.getRootAuthorizationReference(root, isRegistered);
    if (!reference) throw new Error('Synthetic host did not publish root authority');
    const project = this.service.findActiveProjectByRoot(root) ??
      this.service.createProject({ name: 'Synthetic', canonicalRoot: root, baseUrl }, { reference, isRegistered }).project;
    const access = this.service.authority.check(project.project_id, 'access', { root_path: root });
    if (!access.allowed || !access.grant) throw new Error('Synthetic host did not grant project access');
    return { ...binding, rootAuthorization: reference,
      projectAccess: { projectId: project.project_id, grantId: access.grant.grant_id } };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.bootstrap.close();
    this.service.close();
    if (this.base !== undefined) rmSync(this.base, { recursive: true, force: true });
  }
}

const readRegistry = (path: string): string[] =>
  existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as string[] : [];

/** Publishes grant + registry entry for a root. Idempotent for an already registered root. */
export function authorizeRoot(service: QapApplicationService, registryPath: string, root: string): void {
  const previous = readRegistry(registryPath);
  if (previous.includes(root) && service.getRootAuthorizationReference(root, () => true)) return;
  service.publishRootAuthorization(root, randomUUID(),
    () => writeFileSync(registryPath, JSON.stringify([...new Set([...previous, root])])),
    () => writeFileSync(registryPath, JSON.stringify(previous)));
}

let current: AuthorizedTestHost | undefined;
/** One host per test: reconnecting a server in the same test keeps the same authority. */
export function testHost(): AuthorizedTestHost {
  return current ??= new AuthorizedTestHost();
}
// Registered on import, hence runs after the hooks of the importing file closed its servers.
afterEach(() => {
  current?.close(); current = undefined;
  for (const directory of persistent) rmSync(directory, { recursive: true, force: true });
  persistent.clear();
});

/**
 * Composes a server on the synthetic host. Only roots explicitly listed by the test
 * (projectRoots / knowledgeBindings) receive authority; any other path stays blocked.
 * `managed` attaches the workspace bootstrap, as the standard host composition does, so
 * roots become registered projects (needed by document ids, discovery and profiles).
 */
export function createAuthorizedMcpServer(options: McpServerOptions & { baseUrl?: string; managed?: boolean } = {}) {
  const { baseUrl, managed = false, ...rest } = options;
  const host = testHost();
  for (const root of rest.projectRoots ?? []) host.authorize(root);
  return createMcpServer({
    ...rest,
    applicationService: host.service,
    ...(managed || rest.knowledgeBindings?.length ? {
      workspaceBootstrap: host.bootstrap, hostRegistryPath: host.registryPath,
      // Explicit bindings keep the closed inventory/SPA policy they declared before.
      provisionalInventory: rest.provisionalInventory ?? false,
      allowSpaReadOnly: rest.allowSpaReadOnly ?? false,
      knowledgeBindings: rest.knowledgeBindings?.map(binding => host.admit(binding, baseUrl)),
    } : {}),
  });
}
