import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PermissionStore } from '../roles/permission-store.js';

import { memoryVault } from './helpers/memory-vault.js';

const disk = vi.hoisted(() => ({ write: 0, read: 0, code: 'EPERM' }));
const refuse = (kind: 'read' | 'write') => { if (disk[kind] > 0) { disk[kind] -= 1; throw Object.assign(new Error(disk.code), { code: disk.code }); } };
vi.mock('../application/safe-storage.js', async original => {
  const real = await original<typeof import('../application/safe-storage.js')>();
  return { ...real, atomicWritePrivateFile: (file: string, text: string) => { refuse('write'); real.atomicWritePrivateFile(file, text); } };
});
vi.mock('node:fs', async original => {
  const real = await original<typeof import('node:fs')>();
  return { ...real, readFileSync: (...args: Parameters<typeof real.readFileSync>) => { if (String(args[0]).endsWith('role-permissions.json')) refuse('read'); return real.readFileSync(...args); } };
});

/** En Windows otro programa puede tener abierto el archivo de permisos justo cuando QAP lo lee o lo cambia. */
describe('permisos con el disco ocupado', () => {
  const scope = { projectId: 'p', origin: 'http://127.0.0.1:1', account: null };
  const flow = { flowId: 'f', digest: 'd' };
  let base: string, store: PermissionStore;
  const spend = (at: number) => store.reserve('ejecutor', scope, flow, at).then(() => 'gastada', (error: Error) => error.message);
  beforeEach(async () => {
    Object.assign(disk, { write: 0, read: 0, code: 'EPERM' });
    base = mkdtempSync(join(tmpdir(), 'qap-disco-'));
    store = new PermissionStore(base, memoryVault());
    await store.grantFlow(scope, { ...flow, effects: ['pagar', 'pagar'] }, 60_000, await store.withdrawalMark());
  });
  afterEach(() => { Object.assign(disk, { write: 0, read: 0 }); rmSync(base, { recursive: true, force: true, maxRetries: 5 }); });

  it.each(['write', 'read'] as const)('un fallo pasajero (%s) no pierde los permisos ni gasta dos veces', async kind => {
    for (const code of ['EPERM', 'EBUSY']) {
      Object.assign(disk, { [kind]: 2, code });
      expect(await spend(code === 'EPERM' ? 0 : 1)).toBe('gastada');
    }
    expect([await spend(0), await spend(1)]).toEqual(['action_already_used', 'action_already_used']);
  });

  it('si no se puede leer, no gasta ni borra lo que había', async () => {
    disk.read = 1000;
    expect(await spend(0)).toBe('EPERM');
    disk.read = 0;
    expect(await spend(0)).toBe('gastada');
  });

  it('si no se puede guardar, queda cerrado', async () => {
    disk.write = 1000;
    expect(await spend(0)).toBe('EPERM');
    disk.write = 0;
    expect(await spend(0)).toBe('flow_not_authorized');
  });

  it('otro error no se repite', async () => {
    Object.assign(disk, { write: 1, code: 'ENOSPC' });
    expect(await spend(0)).toBe('ENOSPC');
    expect(disk.write).toBe(0);
  });
});
