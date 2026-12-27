import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkSqliteFts5Capability } from '@qap/knowledge';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AppServiceSqliteStore } from '../application/app-service-store.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

let dir: string;
let path: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'app-store-crash-')));
  path = join(dir, 'app-service.sqlite');
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** Hace fallar `journal_mode = WAL` las primeras `times` veces y cuenta los intentos y los cierres. */
function failWal(errcode: number, times: number) {
  checkSqliteFts5Capability(); // abre y cierra su propia base una sola vez por proceso: fuera del recuento
  const exec = DatabaseSync.prototype.exec;
  const failure = Object.assign(new Error('synthetic SQLite failure'), { code: 'ERR_SQLITE_ERROR', errcode });
  const seen = { attempts: 0, failure, close: vi.spyOn(DatabaseSync.prototype, 'close') };
  vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: InstanceType<typeof DatabaseSync>, sql: string) {
    if (sql.startsWith('PRAGMA journal_mode') && ++seen.attempts <= times) throw failure;
    return exec.call(this, sql);
  });
  return seen;
}

const thrownBy = (action: () => unknown): unknown => {
  try { action(); } catch (error) { return error; }
  throw new Error('expected a failure');
};

it.each([5, 1546])('reopens the store after transient SQLite error %i and closes the failed connections', errcode => {
  const seen = failWal(errcode, 2);
  const store = new AppServiceSqliteStore(path);
  try {
    expect(seen.attempts).toBe(3);
    expect(seen.close).toHaveBeenCalledTimes(2);
    expect(store.get<{ journal_mode: string }>('PRAGMA journal_mode')?.journal_mode).toBe('wal');
    expect(store.get<{ timeout: number }>('PRAGMA busy_timeout')?.timeout).toBe(5000);
    expect(store.get<{ foreign_keys: number }>('PRAGMA foreign_keys')?.foreign_keys).toBe(1);
  } finally { store.close(); }
});

it.each([[5, 5000], [1546, 1000]])('gives up with the original error when SQLite error %i persists for %i ms', (errcode, windowMs) => {
  const seen = failWal(errcode, Number.POSITIVE_INFINITY);
  const started = performance.now();
  expect(thrownBy(() => new AppServiceSqliteStore(path))).toBe(seen.failure);
  expect(performance.now() - started).toBeGreaterThan(windowMs - 100);
  expect(seen.attempts).toBeGreaterThan(1);
  expect(seen.attempts).toBeLessThanOrEqual(windowMs / 20);
  expect(seen.close).toHaveBeenCalledTimes(seen.attempts);
});

// SQLITE_IOERR, SQLITE_IOERR_WRITE, SQLITE_CORRUPT, SQLITE_FULL, SQLITE_NOTADB
it.each([10, 778, 11, 13, 26])('does not retry SQLite error %i', errcode => {
  const seen = failWal(errcode, 1);
  expect(thrownBy(() => new AppServiceSqliteStore(path))).toBe(seen.failure);
  expect(seen.attempts).toBe(1);
  expect(seen.close).toHaveBeenCalledTimes(1);
});

it('reports a corrupt store at the first attempt', () => {
  writeFileSync(path, Buffer.alloc(8192, 0x51));
  const exec = vi.spyOn(DatabaseSync.prototype, 'exec');
  expect(thrownBy(() => new AppServiceSqliteStore(path))).toMatchObject({ errcode: 26 });
  expect(exec.mock.calls.filter(([sql]) => sql.startsWith('PRAGMA journal_mode'))).toHaveLength(1);
});

// Lo que deja un instante un proceso muerto: `-shm` proyectado en memoria y sin bloqueos de SQLite.
const MAPPER = `
$ErrorActionPreference = 'Stop'
$file = [IO.File]::Open($env:QAP_TEST_SHM, 'OpenOrCreate', 'ReadWrite', 'ReadWrite, Delete')
$map = [IO.MemoryMappedFiles.MemoryMappedFile]::CreateFromFile($file, [NullString]::Value, 32768, 'ReadWrite', $null, 'None', $false)
$view = $map.CreateViewAccessor()
[Console]::Out.Write('mapped')
[void][Console]::In.ReadLine()
Start-Sleep -Milliseconds 150
$view.Dispose(); $map.Dispose()
`;

it.runIf(process.platform === 'win32')('opens while Windows still maps the -shm file of a dead process', async () => {
  new AppServiceSqliteStore(path).close();
  const mapper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', MAPPER], {
    env: { ...process.env, QAP_TEST_SHM: `${path}-shm` }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
  });
  const exited = once(mapper, 'exit');
  try {
    const [signal] = await once(mapper.stdout, 'data') as [Buffer];
    expect(signal.toString()).toBe('mapped');
    // El fallo real, sin reintento: así se comprueba que la prueba reproduce ese error y no otro.
    const raw = new DatabaseSync(path);
    try { expect(thrownBy(() => raw.exec('PRAGMA journal_mode = WAL;'))).toMatchObject({ errcode: 1546 }); } finally { raw.close(); }

    // Con el reloj parado no vence la ventana (se prueba arriba): cuándo suelta PowerShell depende de la carga
    // de la máquina. El bucle acaba en cuanto suelta el archivo o termina.
    vi.spyOn(performance, 'now').mockReturnValue(0);
    await new Promise(sent => { mapper.stdin.write('\n', sent); });
    const store = new AppServiceSqliteStore(path);
    try { expect(store.get<{ journal_mode: string }>('PRAGMA journal_mode')?.journal_mode).toBe('wal'); } finally { store.close(); }
  } finally { mapper.stdin.end(); await exited; }
});
