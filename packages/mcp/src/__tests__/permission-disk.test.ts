import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { acquireProjectOperation } from '../project-reset.js';
import { PermissionStore } from '../roles/permission-store.js';

import { memoryVault } from './helpers/memory-vault.js';

const disk = vi.hoisted(() => ({ write: 0, read: 0, code: 'EPERM', vault: false }));
const refuse = (kind: 'read' | 'write') => { if (disk[kind] > 0) { disk[kind] -= 1; throw Object.assign(new Error(disk.code), { code: disk.code }); } };
vi.mock('../application/safe-storage.js', async original => {
  const real = await original<typeof import('../application/safe-storage.js')>();
  return { ...real, atomicWritePrivateFile: (file: string, text: string) => { if (file.endsWith('role-permissions.json')) refuse('write'); real.atomicWritePrivateFile(file, text); } };
});
vi.mock('node:fs', async original => {
  const real = await original<typeof import('node:fs')>();
  return { ...real, readFileSync: (...args: Parameters<typeof real.readFileSync>) => { if (String(args[0]).endsWith('role-permissions.json')) refuse('read'); return real.readFileSync(...args); } };
});

/** En Windows otro programa puede tener abierto el archivo de permisos justo cuando QAP lo lee o lo cambia. */
describe('permisos con el disco ocupado', () => {
  const scope = { projectId: 'p', origin: 'http://127.0.0.1:1', account: null };
  const flow = { flowId: 'f', digest: 'd' };
  let base: string, store: PermissionStore, vault: ReturnType<typeof memoryVault>;
  const broken = async <T>(work: () => Promise<T>): Promise<T> => { if (disk.vault) throw new Error('vault_unavailable'); return work(); };
  const spend = (at: number) => store.reserve('ejecutor', scope, flow, at).then(() => 'gastada', (error: Error) => error.message);
  beforeEach(async () => {
    Object.assign(disk, { write: 0, read: 0, code: 'EPERM', vault: false });
    base = mkdtempSync(join(tmpdir(), 'qap-disco-'));
    const saved = memoryVault();
    vault = { read: () => broken(() => saved.read()), write: anchor => broken(() => saved.write(anchor)) };
    store = new PermissionStore(base, vault);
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

  const site = { siteId: 's', currency: 'MXN', perOperation: '100', perTest: '100', total: '100', production: null, sign: { kind: 'nombre', text: 'pruebas' } } as const;
  const withdrawals = {
    sitio: () => store.revokeSite(scope), prueba: () => store.revokeFlow('g'), 'tipos de acción': () => store.revoke(scope, ['pagar']), 'borrar el proyecto': () => store.forgetProject('p'),
  };
  const troubles: Record<string, () => () => void> = {
    'no se puede leer': () => { disk.read = 1000; return () => { disk.read = 0; }; },
    'no se puede escribir': () => { disk.write = 1000; return () => { disk.write = 0; }; },
    'no se puede leer ni escribir': () => { Object.assign(disk, { read: 1000, write: 1000 }); return () => { Object.assign(disk, { read: 0, write: 0 }); }; },
    'falla el almacén de credenciales': () => { disk.vault = true; return () => { disk.vault = false; }; },
    'otro programa tiene el cerrojo': () => acquireProjectOperation(join(base, 'role-permissions-lock')),
  };
  it.each(Object.keys(withdrawals).flatMap(what => Object.keys(troubles).map(trouble => [what, trouble] as const)))('retirar (%s) vale aunque %s', async (what, trouble) => {
    const own = { flowId: 'g', digest: 'd' };
    await store.grantSite(scope, site, 60_000, await store.withdrawalMark());
    await store.grantFlow(scope, { ...own, effects: ['pagar', 'pagar'], site: { siteId: 's', amounts: [1n, 1n] } }, 60_000, await store.withdrawalMark());
    await store.reserve('ejecutor', scope, own, 0);
    const form = await store.withdrawalMark();
    const free = troubles[trouble]();
    await withdrawals[what as keyof typeof withdrawals]();
    // Durante el problema y al acabar, también para otra conexión: ni gasta otra, ni pulsa la que ya había gastado.
    const other = new PermissionStore(base, vault);
    for (const stage of ['durante', 'después']) {
      if (stage === 'después') free();
      for (const each of [other, store]) {
        await expect(each.stillPermitted('ejecutor', scope, own, 0), stage).rejects.toThrow('flow_not_authorized');
        await expect(each.reserve('ejecutor', scope, own, 1), stage).rejects.toThrow();
      }
    }
    // Un formulario que estaba abierto ya no concede. Uno nuevo, sí.
    await expect(store.grantFlow(scope, { flowId: 'h', digest: 'd', effects: ['pagar'] }, 60_000, form)).rejects.toThrow('permission_withdrawn_meanwhile');
    await store.grantFlow(scope, { flowId: 'h', digest: 'd', effects: ['pagar'] }, 60_000, await store.withdrawalMark());
    await other.reserve('ejecutor', scope, { flowId: 'h', digest: 'd' }, 0);
    await expect(other.reserve('ejecutor', scope, own, 1)).rejects.toThrow('flow_not_authorized');
  });

  it('sin problemas, retirar una prueba no toca las demás', async () => {
    await store.grantFlow(scope, { flowId: 'g', digest: 'd', effects: ['crear'] }, 60_000, await store.withdrawalMark());
    await store.revokeFlow('g');
    expect(await spend(0)).toBe('gastada');
  });

  it('otro error no se repite', async () => {
    Object.assign(disk, { write: 1, code: 'ENOSPC' });
    expect(await spend(0)).toBe('ENOSPC');
    expect(disk.write).toBe(0);
  });
});
