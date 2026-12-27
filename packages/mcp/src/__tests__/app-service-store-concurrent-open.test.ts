import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { AppServiceSqliteStore } from '../application/app-service-store.js';

// Igual que el último proceso que cierra la base en modo WAL: retiene el bloqueo exclusivo del archivo
// un instante y lo suelta. Avisa por stdout cuando ya lo tiene.
const HOLDER = `
  const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
  db.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;');
  process.stdout.write('locked');
  setTimeout(() => db.close(), 750);
`;

let dir: string;
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'app-store-open-'))); });
afterEach(() => { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

it('waits for another process that is still releasing the store instead of failing to open', async () => {
  const path = join(dir, 'app-service.sqlite');
  new AppServiceSqliteStore(path).close();

  const holder = spawn(process.execPath, ['-e', HOLDER, path], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const closed = once(holder, 'close');
  try {
    const [signal] = await once(holder.stdout, 'data') as [Buffer];
    expect(signal.toString()).toBe('locked');

    const store = new AppServiceSqliteStore(path);
    try {
      expect(store.get<{ journal_mode: string }>('PRAGMA journal_mode')?.journal_mode).toBe('wal');
      expect(store.get<{ timeout: number }>('PRAGMA busy_timeout')?.timeout).toBe(5000);
    } finally { store.close(); }
  } finally { await closed; }
});
