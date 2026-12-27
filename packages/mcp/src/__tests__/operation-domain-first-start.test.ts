import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { AppServiceSqliteStore } from '../application/app-service-store.js';
import { OperationDomain } from '../application/operation-domain.js';
import { acquireProjectOperation } from '../project-reset.js';

// Otro proceso QAP que está fijando el dominio: tiene la puerta del host y la suelta enseguida.
const HOLDER = `
  const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
  db.exec('BEGIN EXCLUSIVE');
  process.stdout.write('held');
  setTimeout(() => db.close(), 400);
`;

let dir: string;
let host: string;
let store: AppServiceSqliteStore;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'operation-domain-')));
  host = join(dir, 'host');
  store = new AppServiceSqliteStore(join(dir, 'app', 'app-service.sqlite'));
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function whileAnotherProcessHolds(directory: string, action: () => void): Promise<void> {
  acquireProjectOperation(directory)(); // crea el directorio y su base
  const holder = spawn(process.execPath, ['-e', HOLDER, join(directory, 'project-operations.sqlite')],
    { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  const closed = once(holder, 'close');
  try {
    const [signal] = await once(holder.stdout, 'data') as [Buffer];
    expect(signal.toString()).toBe('held');
    action();
  } finally { await closed; }
}

it('waits on a first start for another process that is pinning the domain', async () => {
  await whileAnotherProcessHolds(host, () => {
    const domain = new OperationDomain(store, host);
    expect(domain.directory).toBe(host);
    expect(() => domain.assertBound()).not.toThrow();
  });
});

it.each(['previous', 'new'] as const)('waits for the %s domain when the first attachment binds it', async held => {
  const previous = join(dir, 'previous');
  store.run('INSERT INTO host_session_state (key,value,updated_at) VALUES (?,?,?)', 'project_operation_domain:v1',
    JSON.stringify({ directory: previous, explicit: false }), new Date().toISOString());
  await whileAnotherProcessHolds(held === 'previous' ? previous : host, () => {
    const domain = new OperationDomain(store);
    domain.bind(host);
    expect(domain.directory).toBe(host);
    expect(() => domain.assertBound()).not.toThrow();
  });
});

it('still reports project_storage_busy when the other process does not release the gate', () => {
  const release = acquireProjectOperation(host);
  try { expect(() => new OperationDomain(store, host)).toThrow('project_storage_busy'); } finally { release(); }
  expect(new OperationDomain(store, host).directory).toBe(host);
});
