import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { checkSqliteFts5Capability, SqliteKnowledgeAdapter } from '../storage/sqlite-knowledge-adapter.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

let dir: string;
let path: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'knowledge-crash-')));
  path = join(dir, 'knowledge.sqlite');
  new SqliteKnowledgeAdapter(path).close();
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** Hace fallar la primera lectura las primeras `times` aperturas; cuenta aperturas y cierres. */
function failFirstRead(errcode: number, times: number) {
  checkSqliteFts5Capability(); // abre y cierra su propia base una sola vez por proceso: fuera del recuento
  const exec = DatabaseSync.prototype.exec;
  const seen = { attempts: 0, close: vi.spyOn(DatabaseSync.prototype, 'close') };
  vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: InstanceType<typeof DatabaseSync>, sql: string) {
    if (sql.includes('PRAGMA user_version') && ++seen.attempts <= times) throw Object.assign(new Error('synthetic SQLite failure'), { errcode });
    return exec.call(this, sql);
  });
  return seen;
}

it('reopens the store after the transient truncate error and closes the failed connections', () => {
  const seen = failFirstRead(1546, 2);
  const store = new SqliteKnowledgeAdapter(path);
  try {
    expect(seen.attempts).toBe(3);
    expect(seen.close).toHaveBeenCalledTimes(2);
  } finally { store.close(); }
});

it('gives up as UNAVAILABLE when the truncate error persists for a second', () => {
  const seen = failFirstRead(1546, Number.POSITIVE_INFINITY);
  const started = performance.now();
  expect(() => new SqliteKnowledgeAdapter(path)).toThrow(expect.objectContaining({ code: 'UNAVAILABLE' }));
  expect(performance.now() - started).toBeGreaterThan(900);
  expect(seen.attempts).toBeGreaterThan(1);
  expect(seen.attempts).toBeLessThanOrEqual(50);
  expect(seen.close).toHaveBeenCalledTimes(seen.attempts);
});

// SQLITE_BUSY, SQLITE_IOERR, SQLITE_IOERR_WRITE, SQLITE_CORRUPT, SQLITE_NOTADB
it.each([5, 10, 778, 11, 26])('does not retry SQLite error %i', errcode => {
  const seen = failFirstRead(errcode, 1);
  expect(() => new SqliteKnowledgeAdapter(path)).toThrow(expect.objectContaining({ code: 'UNAVAILABLE' }));
  expect(seen.attempts).toBe(1);
  expect(seen.close).toHaveBeenCalledTimes(1);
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
  const mapper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', MAPPER], {
    env: { ...process.env, QAP_TEST_SHM: `${path}-shm` }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
  });
  const exited = once(mapper, 'exit');
  try {
    const [signal] = await once(mapper.stdout, 'data') as [Buffer];
    expect(signal.toString()).toBe('mapped');
    // El fallo real, sin reintento: así se comprueba que la prueba reproduce ese error y no otro.
    const raw = new DatabaseSync(path);
    try { expect(() => raw.exec('BEGIN IMMEDIATE')).toThrow(expect.objectContaining({ errcode: 1546 })); } finally { raw.close(); }

    // Con el reloj parado no vence la ventana (se prueba arriba): cuándo suelta PowerShell depende de la carga
    // de la máquina. El bucle acaba en cuanto suelta el archivo o termina.
    vi.spyOn(performance, 'now').mockReturnValue(0);
    await new Promise(sent => { mapper.stdin.write('\n', sent); });
    new SqliteKnowledgeAdapter(path).close();
  } finally { mapper.stdin.end(); await exited; }
});
