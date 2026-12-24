import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, type FileHandle } from 'node:fs/promises';
import path from 'node:path';

import { errorCode, reject, succeed, type PortResult } from './result.js';

export type ConfinementCode = 'path_invalid' | 'path_outside_workspace' | 'path_not_found' | 'workspace_unavailable';

export type ConfinedReadCode = ConfinementCode | 'file_unreadable' | 'file_too_large';

export interface ConfinedPath {
  /** Ruta real, con los enlaces ya resueltos. */
  readonly realPath: string;
  /** Relativa a la raíz y con `/`: apta para evidencia, sin rutas del host. */
  readonly workspacePath: string;
}

/** Comprobación pura; no toca disco. */
export function isAbsoluteRoot(root: unknown): root is string {
  return typeof root === 'string' && !root.includes('\0') && path.isAbsolute(root);
}

/** Ruta de `target` relativa a `root`, o `null` si no está estrictamente dentro. Pura. */
export function relativeInside(root: string, target: string): string | null {
  const relative = path.relative(root, target);
  const escapes = relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  return escapes ? null : relative;
}

/**
 * Confina una ruta existente. La comprobación léxica va primero para no tocar siquiera una ruta
 * ajena (en Windows, resolver una ruta UNC ya abre red); `realpath` descarta después los enlaces.
 */
export async function confineExistingPath(root: string, requested: unknown): Promise<PortResult<ConfinedPath, ConfinementCode>> {
  if (typeof requested !== 'string' || requested.trim() === '' || requested.includes('\0')) {
    return reject('path_invalid', 'La ruta debe ser una cadena no vacía y sin NUL.');
  }
  const realRoot = await resolveRoot(root);
  if (!realRoot.ok) return realRoot;
  const relative = relativeInside(path.resolve(root), path.resolve(root, requested))
    ?? relativeInside(realRoot.value, path.resolve(realRoot.value, requested));
  if (relative === null) return outside();
  // `archivo:flujo` abriría un flujo alternativo de NTFS, no el documento.
  if (process.platform === 'win32' && relative.includes(':')) {
    return reject('path_invalid', 'La ruta no puede contener flujos alternativos.');
  }
  let real: string;
  try {
    real = await realpath(path.join(realRoot.value, relative));
  } catch (error) {
    return reject('path_not_found', 'No se pudo resolver la ruta dentro del workspace.', { cause: errorCode(error) });
  }
  const inside = relativeInside(realRoot.value, real);
  return inside === null ? outside() : succeed({ realPath: real, workspacePath: toPortable(inside) });
}

/** Vueltas de comprobación tras abrir. Cada una obliga a un atacante a acertar con dos cambios más. */
const IDENTITY_ROUNDS = 3;

/**
 * Lee entero un archivo ya confinado, hasta `maxBytes`. Entre confinar una ruta y abrirla se podría sustituir
 * un tramo por un enlace: por eso, con el archivo ya abierto, se vuelve a confinar la ruta y se exige que
 * designe ese mismo archivo (`dev` e `ino`), varias veces. Los bytes salen siempre del descriptor comprobado.
 *
 * Límites conocidos:
 * - Node no permite preguntar a un descriptor por su ruta real en Windows, así que resolver la ruta y leer su
 *   identidad son dos pasos. Otro proceso con escritura en el workspace que alterne el directorio y un enlace
 *   justo antes de cada paso (siete cambios seguidos, con precisión de milisegundos) puede hacer leer un
 *   archivo ajeno.
 * - Un enlace duro no se distingue del archivo: se lee aunque su otro nombre esté fuera del workspace.
 *   Rechazarlos rompería los árboles de pnpm.
 */
export async function readConfinedFile(root: string, realPath: string, maxBytes: number): Promise<PortResult<Buffer, ConfinedReadCode>> {
  let handle: FileHandle | undefined;
  try {
    // O_NOFOLLOW no sigue un enlace puesto en el último tramo; O_NONBLOCK no espera al otro extremo de una tubería
    // con nombre. Sin prueba: en Windows no existen (`undefined`, que aquí vale 0).
    handle = await open(realPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const opened = await handle.stat({ bigint: true });
    for (let round = 0; round < IDENTITY_ROUNDS; round += 1) {
      const confined = await confineExistingPath(root, realPath);
      if (!confined.ok) return confined;
      const current = await lstat(confined.value.realPath, { bigint: true });
      if (current.dev !== opened.dev || current.ino !== opened.ino) return unreadable('REPLACED');
    }
    if (!opened.isFile()) return unreadable('NOT_A_FILE');
    if (opened.size > BigInt(maxBytes)) {
      return reject('file_too_large', `El archivo mide ${opened.size} bytes; el límite es ${maxBytes}.`, { sizeBytes: Number(opened.size), maxBytes });
    }
    const size = Number(opened.size);
    const buffer = Buffer.allocUnsafeSlow(size + 1); // el byte de más delata que el archivo ha crecido
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return length === size ? succeed(buffer.subarray(0, size)) : unreadable('CHANGED');
  } catch (error) {
    return unreadable(errorCode(error));
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/**
 * Crea (si falta) un directorio bajo la raíz, segmento a segmento: `mkdir` recursivo crearía carpetas
 * fuera del workspace si un segmento intermedio fuera un enlace que escapa.
 */
export async function ensureConfinedDirectory(root: string, relative: string): Promise<PortResult<ConfinedPath, ConfinementCode>> {
  const realRoot = await resolveRoot(root);
  if (!realRoot.ok) return realRoot;
  let current = realRoot.value;
  for (const segment of relative.split(path.sep)) {
    const next = path.join(current, segment);
    try {
      await mkdir(next);
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') {
        return reject('path_not_found', 'No se pudo crear el directorio dentro del workspace.', { cause: errorCode(error) });
      }
    }
    try {
      current = await realpath(next);
    } catch (error) {
      return reject('path_not_found', 'No se pudo resolver el directorio dentro del workspace.', { cause: errorCode(error) });
    }
    if (relativeInside(realRoot.value, current) === null) return outside();
  }
  return succeed({ realPath: current, workspacePath: toPortable(path.relative(realRoot.value, current)) });
}

async function resolveRoot(root: string): Promise<PortResult<string, ConfinementCode>> {
  try {
    return succeed(await realpath(root));
  } catch (error) {
    return reject('workspace_unavailable', 'La raíz del workspace no se puede resolver.', { cause: errorCode(error) });
  }
}

function unreadable(cause: string): PortResult<never, ConfinedReadCode> {
  return reject('file_unreadable', 'No se pudo leer el archivo.', { cause });
}

function outside(): PortResult<never, ConfinementCode> {
  return reject('path_outside_workspace', 'La ruta queda fuera de la raíz del workspace.');
}

function toPortable(relative: string): string {
  return relative.split(path.sep).join('/');
}
