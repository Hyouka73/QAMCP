import { createHash } from 'node:crypto';
import { open, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { fail, ok, type MobileResult } from '../result.js';

export type ArtifactKind = 'screenshot' | 'hierarchy';

export interface ArtifactInput {
  /** Nombre sin extensión elegido por el llamador. */
  readonly name: string;
  readonly kind: ArtifactKind;
  readonly data: Buffer;
}

export interface ArtifactRef {
  readonly kind: ArtifactKind;
  readonly fileName: string;
  readonly path: string;
  readonly mediaType: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

export interface ArtifactSink {
  write(input: ArtifactInput): Promise<MobileResult<ArtifactRef>>;
}

const FORMATS: Record<ArtifactKind, { readonly extension: string; readonly mediaType: string }> = {
  screenshot: { extension: '.png', mediaType: 'image/png' },
  hierarchy: { extension: '.xml', mediaType: 'application/xml' },
};
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;

export function validateArtifactName(name: unknown): MobileResult<string> {
  // Sin puntos ni separadores: no hay traversal, extensiones dobles ni flujos NTFS posibles.
  if (typeof name !== 'string' || !NAME_RE.test(name) || WINDOWS_RESERVED_RE.test(name)) {
    return fail('artifact_invalid_name', 'El nombre del artefacto solo admite letras, dígitos, guion y guion bajo (máx. 100).');
  }
  return ok(name);
}

/** Escribe en un directorio existente del llamador. Nunca sobrescribe evidencia previa. */
export function createDirectoryArtifactSink(directory: string): MobileResult<ArtifactSink> {
  if (typeof directory !== 'string' || directory.includes('\0') || !path.isAbsolute(directory)) {
    return fail('invalid_config', 'El directorio de artefactos debe ser una ruta absoluta.');
  }
  return ok({ write: (input) => writeArtifact(directory, input) });
}

async function writeArtifact(directory: string, input: ArtifactInput): Promise<MobileResult<ArtifactRef>> {
  const name = validateArtifactName(input.name);
  if (!name.ok) return name;
  const format = FORMATS[input.kind];
  const fileName = `${name.value}${format.extension}`;
  const target = path.join(directory, fileName);
  let created = false;
  try {
    if (!(await stat(directory)).isDirectory()) return fail('artifact_write_failed', 'El destino de artefactos no es un directorio.');
    // `wx` (O_EXCL) no sobrescribe ni sigue un enlace simbólico plantado en el destino.
    const handle = await open(target, 'wx');
    created = true;
    try {
      await handle.writeFile(input.data);
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : 'UNKNOWN';
    if (!created && code === 'EEXIST') return fail('artifact_exists', `Ya existe un artefacto llamado ${fileName}.`);
    if (created) await rm(target, { force: true }).catch(() => undefined);
    return fail('artifact_write_failed', 'No se pudo escribir el artefacto.', { cause: code });
  }
  return ok({
    kind: input.kind,
    fileName,
    path: target,
    mediaType: format.mediaType,
    sha256: createHash('sha256').update(input.data).digest('hex'),
    sizeBytes: input.data.length,
  });
}
