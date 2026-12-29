import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { imageFolder, type DiscoveryDossierCanonical } from '../application/discovery-dossier.js';
import { discoveryImages, keepDiscoveryOutOfGit, saveDiscoveryImages } from '../application/discovery-images.js';

const revision = { module_key: 'inicio', scope_hash: 'a'.repeat(64) } as Parameters<typeof imageFolder>[0];
const dossier = (...images: Array<string | undefined>) => ({ views: images.map(image => ({ snapshot: { shown: {}, ...(image ? { image } : {}) } })) }) as unknown as DiscoveryDossierCanonical;
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'qap-imagenes-')); mkdirSync(join(root, '.qa')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe('imágenes de la exploración', () => {
  it.each([
    ['un proyecto anterior', 'cache/\nexecutions/\n'],
    ['un archivo sin salto final', 'cache/'],
    ['una excepción escrita después', 'discovery/\n!discovery/\n'],
  ])('deja lo explorado fuera de git en %s, una sola vez y sin quitar nada', (_name, before) => {
    const file = join(root, '.qa/.gitignore');
    writeFileSync(file, before);
    keepDiscoveryOutOfGit(root);
    const after = readFileSync(file, 'utf8');
    expect(after.startsWith(before)).toBe(true);
    expect(after.trimEnd().split('\n').slice(-3)).toEqual(['discovery/', 'observaciones/', 'runtime/']);
    keepDiscoveryOutOfGit(root);
    expect(readFileSync(file, 'utf8')).toBe(after);
  });

  it('lo crea si falta', () => {
    keepDiscoveryOutOfGit(root);
    expect(readFileSync(join(root, '.qa/.gitignore'), 'utf8')).toBe('executions/\ncache/\ndiscovery/\nobservaciones/\nruntime/\n');
  });

  it('borra la imagen anterior de una sección que hoy no tiene una segura', () => {
    const folder = join(root, '.qa/discovery', imageFolder(revision));
    saveDiscoveryImages(root, revision, dossier('a-1.png', 'b-2.png'), new Map([['a-1.png', Buffer.from('uno')], ['b-2.png', Buffer.from('dos')]]));
    expect(readdirSync(folder).sort()).toEqual(['a-1.png', 'b-2.png']);
    saveDiscoveryImages(root, revision, dossier('a-1.png', undefined), new Map([['a-1.png', Buffer.from('tres')]]));
    expect(readdirSync(folder)).toEqual(['a-1.png']);
    expect(readFileSync(join(folder, 'a-1.png'), 'utf8')).toBe('tres');
  });

  it('permite borrar solo las imágenes', () => {
    saveDiscoveryImages(root, revision, dossier('a-1.png'), new Map([['a-1.png', Buffer.from('uno')]]));
    writeFileSync(join(root, '.qa/discovery/index.md'), 'texto');
    const images = discoveryImages(root);
    expect(images).toMatchObject({ count: 1, bytes: 3 });
    images.remove();
    expect(existsSync(join(root, '.qa/discovery/imagenes'))).toBe(false);
    expect(readFileSync(join(root, '.qa/discovery/index.md'), 'utf8')).toBe('texto');
    expect(discoveryImages(root).count).toBe(0);
  });
});
