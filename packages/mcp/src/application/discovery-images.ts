import { existsSync, lstatSync, readdirSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

import { imageFolder, type DiscoveryDossierCanonical } from './discovery-dossier.js';
import { atomicWritePrivateFile, resolveContainedPath } from './safe-storage.js';

const IMAGES = '.qa/discovery/imagenes';
const IGNORED = ['discovery/', 'observaciones/', 'runtime/'];

/** What is explored describes a system of the person: it stays on this machine, also in projects created before this rule. */
export function keepDiscoveryOutOfGit(root: string): void {
  const file = resolveContainedPath(root, '.qa/.gitignore');
  const current = existsSync(file) ? readFileSync(file, 'utf8') : 'executions/\ncache/\n';
  // Last, so an earlier exception does not bring it back.
  if (current.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-IGNORED.length).join() === IGNORED.join()) return;
  atomicWritePrivateFile(file, Buffer.from(`${current}${current === '' || current.endsWith('\n') ? '' : '\n'}${IGNORED.join('\n')}\n`));
}

/** A section that has no safe image today does not keep the one of another day. */
export function saveDiscoveryImages(root: string, revision: Parameters<typeof imageFolder>[0], dossier: DiscoveryDossierCanonical, pictures: ReadonlyMap<string, Buffer>): void {
  const folder = `.qa/discovery/${imageFolder(revision)}`;
  for (const [name, image] of pictures) atomicWritePrivateFile(resolveContainedPath(root, `${folder}/${name}`), image);
  const path = resolveContainedPath(root, folder);
  if (!existsSync(path)) return;
  const used = new Set(dossier.views.map(view => view.snapshot?.image));
  for (const name of readdirSync(path)) if (/^[\w-]+\.png$/.test(name) && !used.has(name)) unlinkSync(join(path, name));
}

/** Only the images: the texts, the documents and the history are kept. */
export function discoveryImages(root: string): { count: number; bytes: number; remove: () => void } {
  const files: Array<{ path: string; bytes: number }> = [];
  const folders: string[] = [];
  const visit = (relative: string) => {
    // It refuses a link that leaves the project.
    const folder = resolveContainedPath(root, relative);
    if (!existsSync(folder)) return;
    folders.push(folder);
    for (const name of readdirSync(folder)) {
      const stat = lstatSync(join(folder, name));
      if (stat.isDirectory()) visit(`${relative}/${name}`);
      else if (/\.png$/.test(name)) files.push({ path: join(folder, name), bytes: stat.size });
    }
  };
  visit(IMAGES);
  return { count: files.length, bytes: files.reduce((total, file) => total + file.bytes, 0), remove: () => {
    for (const file of files) unlinkSync(file.path);
    for (const folder of folders.reverse()) if (!readdirSync(folder).length) rmdirSync(folder);
  } };
}
