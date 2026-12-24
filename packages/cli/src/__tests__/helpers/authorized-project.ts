import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { QapApplicationService } from '@qap/mcp';

/** Carpeta temporal en su forma canónica: el servidor rechaza rutas con enlaces. */
export function makeProject(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

/**
 * Publica la autorización de `root` como lo hace el operador con
 * `scripts/qap-authorize-workspace.mjs`, en el host aislado que crea `vitest-setup.mjs`.
 * No es un atajo: el servidor valida después la concesión y el registro reales.
 */
export function authorizeProject(root: string): void {
  const home = process.env.QAP_MCP_HOST_DATA_DIR;
  if (!home || !process.env.QAP_TEST_WORKER_HOME || !home.startsWith(process.env.QAP_TEST_WORKER_HOME)) {
    throw new Error('Se requiere el perfil aislado de pruebas.');
  }
  const directory = join(home, 'workspaces');
  const registry = join(directory, 'authorized-roots.json');
  mkdirSync(directory, { recursive: true });
  const service = new QapApplicationService({ hostRootDir: join(home, 'application'), projectOperationDirectory: directory });
  try {
    const previous = existsSync(registry) ? (JSON.parse(readFileSync(registry, 'utf8')) as string[]) : [];
    service.publishRootAuthorization(
      root,
      randomUUID(),
      () => writeFileSync(registry, JSON.stringify([...previous, root])),
      () => writeFileSync(registry, JSON.stringify(previous)),
    );
  } finally {
    service.close();
  }
}
