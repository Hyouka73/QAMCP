import { callLocalQapTool, withLocalQapClient } from '@qap/mcp';
import { lstatSync, realpathSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { input } from '@inquirer/prompts';
import type { ModuleSpec, Module, RepoMap } from '@qap/shared';
import { normalizeToPosix } from '@qap/shared';

export interface DiscoverOptions {
  phase?: string;
  amend?: boolean;
}

function getDiscoverCacheDir(): string {
  return join(process.cwd(), '.qa', 'cache', 'discover');
}

function checkCache(name: string): void {
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('Nombre de módulo inválido.');
  for (const item of [join(process.cwd(), '.qa'), join(process.cwd(), '.qa/cache'), getDiscoverCacheDir(),
    specPath(name), modulePath(name), repoMapPath(name)]) {
    try {
      const file = lstatSync(item);
      if (file.isSymbolicLink() || (file.isFile() && file.nlink !== 1)) throw new Error('Caché no autorizada.');
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}

function specPath(name: string): string {
  return join(getDiscoverCacheDir(), `${name}.spec.json`);
}

function modulePath(name: string): string {
  return join(getDiscoverCacheDir(), `${name}.module.json`);
}

function repoMapPath(name: string): string {
  return join(getDiscoverCacheDir(), `${name}.repo-map.json`);
}

function ensureCacheDir(): void {
  const dir = getDiscoverCacheDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

function saveSpec(spec: ModuleSpec): void {
  ensureCacheDir();
  writeFileSync(specPath(spec.name), JSON.stringify(spec, null, 2), 'utf-8');
}

function saveModule(discoveredModule: Module): void {
  ensureCacheDir();
  writeFileSync(modulePath(discoveredModule.name), JSON.stringify(discoveredModule, null, 2), 'utf-8');
}

async function loadModule(name: string): Promise<Module> {
  const targetPath = realpathSync(process.cwd());
  const { payload, isError } = await withLocalQapClient(client => callLocalQapTool(client, 'qap_project', {
    action: 'discovery_dossier', targetPath, module_key: name,
  }), { workspaceRoot: targetPath });
  if (isError || payload.status !== 'success' || !payload.read_only) {
    throw new Error(payload.code ?? 'discovery_dossier_unavailable');
  }
  const current = payload.selected_revision;
  if (current?.module_key !== name || !current.revision_id || !current.dossier?.target_pathname) {
    throw new Error(`No existe un modulo documentado para '${name}'. Usa qap_discover con autorización del servidor.`);
  }
  // Local annotations cannot change the source revision, route, cases or authority.
  const path = modulePath(name);
  const previous = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined;
  const sameRevision = previous?.context?.revision_id === current.revision_id;
  return { name, path: current.dossier.target_pathname, cases: [],
    description: sameRevision ? previous.description : current.module_title,
    tags: sameRevision ? previous.tags : [], context: { revision_id: current.revision_id } };
}

function saveRepoMap(repoMap: RepoMap): void {
  ensureCacheDir();
  writeFileSync(repoMapPath(repoMap.module), JSON.stringify(repoMap, null, 2), 'utf-8');
}

function loadRepoMap(name: string): RepoMap {
  const path = repoMapPath(name);
  if (!existsSync(path)) {
    throw new Error(
      `No existe un repo-map persistido para '${name}'. Ejecuta primero 'qap discover ${name} --phase repo-map'.`
    );
  }
  return JSON.parse(readFileSync(path, 'utf-8')) as RepoMap;
}

/**
 * Fase 'interview': recolecta interactivamente los datos minimos de un
 * modulo (nombre, ruta, tags) y persiste el ModuleSpec resultante en
 * .qa/cache/discover/<name>.spec.json, sin navegar la UI todavia.
 */
async function runInterviewPhase(nameArg?: string): Promise<void> {
  const name =
    nameArg ||
    (await input({
      message: 'Nombre del modulo a descubrir:',
      validate: (value) => (value.trim() !== '' ? true : 'El nombre no puede estar vacio.'),
    }));

  const path = await input({
    message: 'Ruta o URL del modulo a explorar:',
    validate: (value) => (value.trim() !== '' ? true : 'La ruta no puede estar vacia.'),
  });

  const tagsRaw = await input({
    message: 'Tags separados por coma (opcional):',
    default: '',
  });

  const spec: ModuleSpec = {
    name,
    path,
    tags: tagsRaw
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
  };

  checkCache(name);
  saveSpec(spec);
  console.log(`Especificacion de '${name}' persistida en .qa/cache/discover/${name}.spec.json`);
}

async function runAmendPhase(nameArg?: string): Promise<void> {
  if (!nameArg) {
    throw new Error("La fase 'amend' requiere el nombre del modulo: qap discover <name> --amend");
  }

  const currentModule = await loadModule(nameArg);

  const newDescription = await input({
     message: `Descripcion actual: "${currentModule.description ?? ''}". Nueva descripcion (Enter para mantener):`,
     default: currentModule.description ?? '',
  });

  const newTagsRaw = await input({
    message: `Tags actuales: "${(currentModule.tags ?? []).join(', ')}". Nuevos tags separados por coma (Enter para mantener):`,
    default: (currentModule.tags ?? []).join(', '),
  });

  const amendedModule: Module = {
    ...currentModule,
    description: newDescription,
    tags: newTagsRaw
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
  };

  saveModule(amendedModule);
  console.log(`Modulo '${nameArg}' corregido (amend) sin re-escaneo. Cambios persistidos en .qa/cache/discover/${nameArg}.module.json`);

}

/**
 * Fase 'repo-map': genera o recolecta las rutas de código fuente asociadas
 * al módulo, asegurando que se persistan en formato repo-map.json con rutas POSIX.
 */
async function runRepoMapPhase(nameArg?: string): Promise<void> {
  if (!nameArg) {
    throw new Error("La fase 'repo-map' requiere el nombre del modulo: qap discover <name> --phase repo-map");
  }

  // Asegura que el módulo fue descubierto previamente
  await loadModule(nameArg);

  let defaultFiles = '';
  if (existsSync(repoMapPath(nameArg))) {
    try {
      const existing = loadRepoMap(nameArg);
      defaultFiles = existing.files.join(', ');
    } catch {
      // Ignorar error si el archivo previo no es legible
    }
  }

  const filesRaw = await input({
    message: 'Rutas de archivos fuente del modulo separadas por coma:',
    default: defaultFiles,
  });

  const files = filesRaw
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean)
    .map(normalizeToPosix);

  const repoMap: RepoMap = {
    _version: '1',
    module: nameArg,
    files,
  };

  saveRepoMap(repoMap);
  console.log(`Repo-map de '${nameArg}' persistido con rutas POSIX en .qa/cache/discover/${nameArg}.repo-map.json`);
}

export async function handleDiscover(nameArg: string | undefined, options: DiscoverOptions): Promise<void> {
  if (nameArg) checkCache(nameArg);
  if (options.amend) {
    await runAmendPhase(nameArg);
    return;
  }
  const phase = options.phase ?? 'interview';

  switch (phase) {
    case 'interview':
      await runInterviewPhase(nameArg);
      return;
    case 'navigate':
      throw new Error('operation_disabled: Usa qap_discover para navegar con autorizacion del servidor.');
    case 'repo-map':
      await runRepoMapPhase(nameArg);
      return;
    default:
      throw new Error(`Fase de discover no reconocida: '${phase}'. Fases disponibles: interview, repo-map. Para navegar usa qap_discover.`);
  }
}