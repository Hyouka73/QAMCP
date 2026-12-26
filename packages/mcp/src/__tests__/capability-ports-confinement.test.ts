import { appendFileSync, linkSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createCapabilityPorts, type DocumentValidationInput } from '../ports/index.js';
import { confineExistingPath, ensureConfinedDirectory, isAbsoluteRoot, readConfinedFile, relativeInside } from '../ports/workspace-confinement.js';

type Step = 'open' | 'realpath' | 'lstat' | 'mkdir';

/** Intercala cambios y fallos en las operaciones de disco, sin tocar el código de producción. */
const disk = vi.hoisted(() => {
  const state: {
    before: ((step: 'open' | 'realpath' | 'lstat' | 'mkdir', path: string) => void) | null;
    opened: ((handle: import('node:fs/promises').FileHandle) => void) | null;
    /** Toda ruta que se haya pasado a cualquier función de `node:fs/promises`. */
    touched: string[];
  } = { before: null, opened: null, touched: [] };
  return state;
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const spied = Object.fromEntries(Object.entries(actual).map(([name, value]) => [name, typeof value !== 'function' ? value : async (...args: unknown[]) => {
    disk.touched.push(String(args[0]));
    if (name === 'open' || name === 'realpath' || name === 'lstat' || name === 'mkdir') disk.before?.(name, String(args[0]));
    const result: unknown = await Reflect.apply(value, actual, args);
    if (name === 'open') disk.opened?.(result as FileHandle);
    return result;
  }]));
  return spied;
});

let base: string;
let workspace: string;
let isOutside: boolean;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'qap-ports-confinement-'));
  workspace = join(base, 'workspace');
  isOutside = false;
  mkdirSync(join(workspace, 'sub'), { recursive: true });
  mkdirSync(join(base, 'ajeno'));
  writeFileSync(join(workspace, 'sub', 'x.csv'), 'dentro');
  writeFileSync(join(base, 'ajeno', 'x.csv'), 'secreto');
  symlinkSync(join(base, 'ajeno'), join(workspace, 'enlace'), 'junction');
});
afterEach(() => {
  disk.before = null;
  disk.opened = null;
  rmdirOrUnlinkJunction(join(workspace, isOutside ? 'sub' : 'enlace'));
  rmSync(base, { recursive: true, force: true });
});

/**
 * La ruta real del workspace. No siempre es `workspace`: el directorio temporal puede venir con un
 * nombre corto de Windows (RUNNER~1) o a través de un enlace, y `realPath` es siempre la ruta resuelta.
 */
function realWorkspace(): string {
  return realpathSync.native(workspace);
}

function rmdirOrUnlinkJunction(path: string): void {
  if (process.platform === 'win32') rmdirSync(path);
  else rmSync(path);
}

/** Pone en `sub` la unión hacia fuera, o devuelve el directorio real. */
function pointOutside(outside: boolean): void {
  if (outside === isOutside) return;
  renameSync(join(workspace, 'sub'), join(workspace, outside ? 'real' : 'enlace'));
  renameSync(join(workspace, outside ? 'enlace' : 'real'), join(workspace, 'sub'));
  isOutside = outside;
}

/** Lee `sub/x.csv`, ya confinado, con `sub` apuntando fuera o dentro según diga `isOutsideAt` antes de cada operación. */
async function readWhile(isOutsideAt: (step: Step, occurrence: number) => boolean): Promise<string> {
  const confined = await confineExistingPath(workspace, 'sub/x.csv');
  if (!confined.ok) throw new Error(confined.failure.code);
  const seen = { open: 0, realpath: 0, lstat: 0, mkdir: 0 };
  disk.before = (step) => {
    seen[step] += 1;
    pointOutside(isOutsideAt(step, seen[step]));
  };
  const read = await readConfinedFile(workspace, confined.value.realPath, 100);
  disk.before = null;
  if (read.ok) return read.value.toString();
  const cause = 'details' in read.failure ? read.failure.details?.cause : undefined;
  return `${read.failure.code}${cause === undefined ? '' : `:${cause}`}`;
}

function failure(code: string): Error {
  return Object.assign(new Error(code), { code });
}

describe('rutas', () => {
  const windows = process.platform === 'win32';

  it('relativeInside: solo lo que está estrictamente dentro', () => {
    const root = windows ? 'C:\\a\\raiz' : '/a/raiz';
    const at = (...segments: string[]): string => join(root, ...segments);
    expect(relativeInside(root, at('x', 'y'))).toBe(join('x', 'y'));
    expect(relativeInside(root, at('..x'))).toBe('..x');
    expect(relativeInside(root, at('..x', 'y'))).toBe(join('..x', 'y'));
    // La raíz, su padre, un hermano, un prefijo parecido y, en Windows, otra unidad o un recurso de red.
    for (const target of [root, at('..'), at('..', 'otro'), `${root}-ajeno`, ...(windows ? ['D:\\x', '\\\\servidor\\recurso\\x'] : ['/'])]) {
      expect(relativeInside(root, target), target).toBeNull();
    }
  });

  it('isAbsoluteRoot: una cadena absoluta y sin NUL', () => {
    expect(isAbsoluteRoot(workspace)).toBe(true);
    for (const root of [undefined, null, 5, '', 'relativa', `${workspace}\0`]) expect(isAbsoluteRoot(root)).toBe(false);
  });

  it('una ruta vacía, con NUL o que no es texto es inválida, no ajena', async () => {
    for (const path of ['', '   ', 'a\0b', undefined, 5, ['sub/x.csv']]) {
      expect(await confineExistingPath(workspace, path), String(path)).toMatchObject({ ok: false, failure: { code: 'path_invalid' } });
    }
  });

  it('lo que se descarta por su texto no llega al disco ni a la red', async () => {
    const foreign = windows
      ? ['\\\\127.0.0.1\\no-existe\\x.csv', '//127.0.0.1/no-existe/x.csv', 'C:\\Windows\\win.ini', 'C:\\Windows\\no-existe.ini', '\\\\.\\pipe\\x', '\\\\?\\C:\\Windows\\win.ini', '\\\\.\\NUL', 'Z:x.csv']
      : ['/etc/hostname', '/no-existe/x.csv', '/dev/null'];
    for (const path of [...foreign, '..', '../ajeno/x.csv', '../no-existe', join(base, 'ajeno', 'x.csv'), '.']) {
      disk.touched.length = 0;
      expect(await confineExistingPath(workspace, path), path).toEqual({
        ok: false, failure: { code: 'path_outside_workspace', message: 'La ruta queda fuera de la raíz del workspace.' },
      });
      expect(disk.touched, path).toEqual([workspace]); // solo se resuelve la raíz
    }
  });

  it('si la raíz es un enlace, admite rutas absolutas por el enlace y por su destino', async () => {
    symlinkSync(workspace, join(base, 'raiz'), 'junction');
    try {
      for (const path of ['sub/x.csv', join(base, 'raiz', 'sub', 'x.csv'), join(realWorkspace(), 'sub', 'x.csv')]) {
        expect(await confineExistingPath(join(base, 'raiz'), path), path)
          .toEqual({ ok: true, value: { realPath: join(realWorkspace(), 'sub', 'x.csv'), workspacePath: 'sub/x.csv' } });
      }
    } finally {
      rmdirOrUnlinkJunction(join(base, 'raiz'));
    }
  });
});

describe('directorio confinado', () => {
  it('lo crea por tramos, o usa el que haya', async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await ensureConfinedDirectory(workspace, join('nuevo', 'dentro')))
        .toEqual({ ok: true, value: { realPath: join(realWorkspace(), 'nuevo', 'dentro'), workspacePath: 'nuevo/dentro' } });
    }
  });

  it('un enlace que escapa se rechaza sin crear nada fuera', async () => {
    expect(await ensureConfinedDirectory(workspace, join('enlace', 'nuevo'))).toMatchObject({ ok: false, failure: { code: 'path_outside_workspace' } });
    expect(readdirSync(join(base, 'ajeno'))).toEqual(['x.csv']);
  });

  it('los fallos del disco son resultados', async () => {
    expect(await ensureConfinedDirectory(join(base, 'no-existe'), 'x')).toMatchObject({ ok: false, failure: { code: 'workspace_unavailable', details: { cause: 'ENOENT' } } });
    for (const [step, message] of [
      ['mkdir', 'No se pudo crear el directorio dentro del workspace.'], ['realpath', 'No se pudo resolver el directorio dentro del workspace.'],
    ] as const) {
      disk.before = (current, path) => {
        if (current === step && path !== workspace) throw failure('EACCES');
      };
      expect(await ensureConfinedDirectory(workspace, 'x'), step).toEqual({ ok: false, failure: { code: 'path_not_found', message, details: { cause: 'EACCES' } } });
    }
  });
});

describe('lectura confinada', () => {
  const file = (): string => join(workspace, 'sub', 'x.csv');

  it('un archivo que no se puede abrir, medir o leer es un resultado, no una excepción', async () => {
    // EBUSY: en Windows, abierto en exclusiva por otro proceso.
    for (const [error, cause] of [[failure('EBUSY'), 'EBUSY'], [new Error('sin código'), 'UNKNOWN']] as const) {
      disk.before = (step) => {
        if (step === 'open') throw error;
      };
      expect(await readConfinedFile(workspace, file(), 100)).toEqual({ ok: false, failure: { code: 'file_unreadable', message: 'No se pudo leer el archivo.', details: { cause } } });
    }
    disk.before = null;
    for (const method of ['stat', 'read'] as const) {
      let closed = false;
      disk.opened = (handle) => {
        const close = handle.close.bind(handle);
        handle.close = () => {
          closed = true;
          return close();
        };
        vi.spyOn(handle, method).mockRejectedValue(failure('EIO'));
      };
      expect(await readConfinedFile(workspace, file(), 100), method).toMatchObject({ ok: false, failure: { code: 'file_unreadable', details: { cause: 'EIO' } } });
      expect(closed, method).toBe(true);
    }
  });

  it('la promesa del puerto tampoco se rechaza', async () => {
    const { documentValidation } = createCapabilityPorts({ workspaceRoot: workspace, documentValidation: {} });
    disk.before = (step) => {
      if (step === 'open') throw failure('EBUSY');
    };
    expect(await documentValidation.validate({ path: 'sub/x.csv', kind: 'csv', assertions: [] }))
      .toMatchObject({ ok: false, failure: { code: 'file_unreadable', details: { cause: 'EBUSY' } } });
  });

  it('un fallo al cerrar no invalida lo leído', async () => {
    disk.opened = (handle) => {
      const close = handle.close.bind(handle);
      handle.close = () => close().then(() => Promise.reject(failure('EIO')));
    };
    expect(await readConfinedFile(workspace, file(), 100)).toMatchObject({ ok: true });
  });

  it('reúne las lecturas parciales', async () => {
    disk.opened = (handle) => {
      const read = handle.read.bind(handle) as (buffer: Buffer, offset: number, length: number, position: null) => Promise<{ bytesRead: number; buffer: Buffer }>;
      handle.read = ((buffer: Buffer, offset: number, length: number) => read(buffer, offset, Math.min(length, 2), null)) as typeof handle.read;
    };
    const result = await readConfinedFile(workspace, file(), 100);
    expect(result.ok && result.value.toString()).toBe('dentro');
  });

  it('admite el tamaño justo y el archivo vacío', async () => {
    expect(await readConfinedFile(workspace, file(), 6)).toMatchObject({ ok: true });
    expect(await readConfinedFile(workspace, file(), 5)).toMatchObject({ ok: false, failure: { code: 'file_too_large', details: { sizeBytes: 6, maxBytes: 5 } } });
    truncateSync(file(), 0);
    const empty = await readConfinedFile(workspace, file(), 5);
    expect(empty.ok && empty.value.length).toBe(0);
  });

  it('el mismo número de archivo en otro volumen es otro archivo', async () => {
    disk.opened = (handle) => {
      const measure = handle.stat.bind(handle) as (options: { bigint: true }) => Promise<import('node:fs').BigIntStats>;
      handle.stat = (async (options: { bigint: true }) => {
        const stats = await measure(options);
        stats.dev += 1n;
        return stats;
      }) as typeof handle.stat;
    };
    expect(await readConfinedFile(workspace, file(), 100)).toMatchObject({ ok: false, failure: { code: 'file_unreadable', details: { cause: 'REPLACED' } } });
  });

  it('un archivo que mengua tras medirlo no se completa con memoria sin inicializar', async () => {
    disk.before = (step) => {
      if (step === 'lstat') truncateSync(file(), 2);
    };
    expect(await readConfinedFile(workspace, file(), 100)).toMatchObject({ ok: false, failure: { code: 'file_unreadable', details: { cause: 'CHANGED' } } });
  });

  it('una ruta que atraviesa un enlace hacia fuera no se confina', async () => {
    expect(await confineExistingPath(workspace, 'enlace/x.csv')).toMatchObject({ ok: false, failure: { code: 'path_outside_workspace' } });
  });

  it('sin cambios lee el archivo', async () => {
    expect(await readWhile(() => false)).toBe('dentro');
  });

  it('enlace al abrir, retirado antes de volver a confinar: lo delata la identidad del archivo', async () => {
    expect(await readWhile((step) => step === 'open')).toBe('file_unreadable:REPLACED');
  });

  it('enlace al abrir, que sigue puesto al volver a confinar: lo delata la ruta', async () => {
    expect(await readWhile(() => true)).toBe('path_outside_workspace');
  });

  it('fuera, dentro y fuera: los tres cambios que burlarían una sola comprobación no bastan', async () => {
    expect(await readWhile((step, occurrence) => step === 'open' || step === 'lstat' || occurrence > 2)).toBe('path_outside_workspace');
    pointOutside(false);
    expect(await readWhile((step, occurrence) => step === 'open' || (step === 'lstat' && occurrence === 1))).toBe('file_unreadable:REPLACED');
  });

  it('LÍMITE CONOCIDO: siete cambios exactos, uno antes de cada paso, leen el archivo ajeno', async () => {
    let changes = 0;
    let last = false;
    const content = await readWhile((step) => {
      const outside = step !== 'realpath';
      if (outside !== last) changes += 1;
      last = outside;
      return outside;
    });
    expect({ content, changes }).toEqual({ content: 'secreto', changes: 7 });
  });

  it('LÍMITE CONOCIDO: un enlace duro a un archivo ajeno se lee', async () => {
    linkSync(join(base, 'ajeno', 'x.csv'), join(workspace, 'duro.csv'));
    const confined = await confineExistingPath(workspace, 'duro.csv');
    if (!confined.ok) throw new Error(confined.failure.code);
    const read = await readConfinedFile(workspace, confined.value.realPath, 100);
    expect(read.ok && read.value.toString()).toBe('secreto');
  });

  it('un archivo que crece tras medirlo no se entrega a medias', async () => {
    let grown = false;
    expect(await readWhile((step) => {
      if (step === 'lstat' && !grown) appendFileSync(join(workspace, 'sub', 'x.csv'), ' y más');
      grown ||= step === 'lstat';
      return false;
    })).toBe('file_unreadable:CHANGED');
  });

  it('un directorio no es un documento', async () => {
    expect(await readConfinedFile(workspace, join(workspace, 'sub'), 100)).toMatchObject({ ok: false, failure: { code: 'file_unreadable', details: { cause: 'NOT_A_FILE' } } });
  });
});

describe('puerto de documentos', () => {
  const input = (path: string): DocumentValidationInput => ({ path, kind: 'csv', assertions: [{ type: 'sheet.cell', cell: 'A1', equals: 'oculto' }] });

  it('no abre flujos alternativos de NTFS', async () => {
    // Fuera de Windows es un nombre de archivo corriente.
    writeFileSync(join(workspace, 'sub', 'x.csv:flujo'), 'oculto');
    const { documentValidation } = createCapabilityPorts({ workspaceRoot: workspace, documentValidation: {} });
    const result = await documentValidation.validate(input('sub/x.csv:flujo'));
    expect(result.ok ? result.value.verdict : result.failure).toEqual(process.platform === 'win32'
      ? { code: 'path_invalid', message: 'La ruta no puede contener flujos alternativos.' }
      : 'PASS');
  });

  it('cerrar mientras se lee el archivo impide lanzar la evaluación', async () => {
    const { documentValidation } = createCapabilityPorts({ workspaceRoot: workspace, documentValidation: {} });
    let closing: Promise<void> | undefined;
    disk.before = (step) => {
      if (step === 'open') closing ??= documentValidation.close();
    };
    expect(await documentValidation.validate(input('sub/x.csv'))).toMatchObject({ ok: false, failure: { code: 'document_evaluation_closed' } });
    expect(closing).toBeDefined();
    await closing;
  });

  it('tras cerrar no se abre ningún archivo más, ni de lo que esperaba turno ni de lo nuevo', async () => {
    const { documentValidation } = createCapabilityPorts({ workspaceRoot: workspace, documentValidation: { isolation: { maxConcurrent: 1 } } });
    let opened = 0;
    let closing: Promise<void> | undefined;
    disk.before = (step) => {
      if (step !== 'open') return;
      opened += 1;
      closing ??= documentValidation.close();
    };
    const results = await Promise.all([1, 2, 3].map(() => documentValidation.validate(input('sub/x.csv'))));
    await closing;
    results.push(await documentValidation.validate(input('sub/x.csv')));
    expect(results.map((result) => (result.ok ? 'ok' : result.failure.code))).toEqual(Array.from({ length: 4 }, () => 'document_evaluation_closed'));
    expect(opened).toBe(1);
  });
});
