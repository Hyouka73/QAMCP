import { existsSync, mkdirSync, writeFileSync, mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { ModuleBackupManager } from '../plan/module-backup-manager.js';

describe('ModuleBackupManager (S7-008)', () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'qap-backup-test-'));
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
  });

  it('devuelve null si el módulo no tiene carpeta existente', () => {
    const result = ModuleBackupManager.backupModule(rootDir, 'inexistente');
    expect(result).toBeNull();
  });

  it('devuelve null si la carpeta del módulo existe pero no tiene archivos respaldables', () => {
    const moduleDir = join(rootDir, '.qa', 'modules', 'checkout');
    mkdirSync(moduleDir, { recursive: true });

    const result = ModuleBackupManager.backupModule(rootDir, 'checkout');
    expect(result).toBeNull();
  });

  it('copia context.yaml a .qa/cache/backups/<modulo>/<timestamp>/', () => {
    const moduleDir = join(rootDir, '.qa', 'modules', 'checkout');
    mkdirSync(moduleDir, { recursive: true });
    writeFileSync(join(moduleDir, 'context.yaml'), 'module: checkout\ndescription: original\n');

    const backupPath = ModuleBackupManager.backupModule(rootDir, 'checkout');

    expect(backupPath).not.toBeNull();
    expect(existsSync(join(backupPath!, 'context.yaml'))).toBe(true);
    expect(readFileSync(join(backupPath!, 'context.yaml'), 'utf-8')).toContain('original');
  });

  it('listBackups devuelve los backups más recientes primero', () => {
    const moduleDir = join(rootDir, '.qa', 'modules', 'checkout');
    mkdirSync(moduleDir, { recursive: true });
    writeFileSync(join(moduleDir, 'context.yaml'), 'module: checkout\n');

    const first = ModuleBackupManager.backupModule(rootDir, 'checkout');
    const second = ModuleBackupManager.backupModule(rootDir, 'checkout');

    const list = ModuleBackupManager.listBackups(rootDir, 'checkout');

    expect(list.length).toBe(2);
    // El más reciente (second) debe ir primero, por orden reverse() alfabético de timestamp ISO
    expect(join(rootDir, '.qa', 'cache', 'backups', 'checkout', list[0])).toBe(second);
    void first;
  });

  it('si falla una copia no publica un respaldo a medias ni deja el temporal', () => {
    const moduleDir = join(rootDir, '.qa', 'modules', 'checkout');
    // Una carpeta con el nombre del segundo archivo: el primero ya se copió cuando falla.
    mkdirSync(join(moduleDir, 'repo-map.json'), { recursive: true });
    writeFileSync(join(moduleDir, 'context.yaml'), 'module: checkout\n');

    expect(() => ModuleBackupManager.backupModule(rootDir, 'checkout')).toThrow();

    expect(readdirSync(join(rootDir, '.qa', 'cache', 'backups', 'checkout'))).toEqual([]);
    expect(ModuleBackupManager.listBackups(rootDir, 'checkout')).toEqual([]);
  });

  it('listBackups omite un respaldo que no llegó a publicarse', () => {
    const backupsDir = join(rootDir, '.qa', 'cache', 'backups', 'checkout');
    mkdirSync(join(backupsDir, '.2026-01-10T09-00-00-000Z.tmp'), { recursive: true });
    mkdirSync(join(backupsDir, '2026-01-09T09-00-00-000Z'));
    expect(ModuleBackupManager.listBackups(rootDir, 'checkout')).toEqual(['2026-01-09T09-00-00-000Z']);
  });

  it('incluye los archivos adicionales sin anotarlos en el manifiesto', () => {
    const moduleDir = join(rootDir, '.qa', 'modules', 'checkout');
    mkdirSync(moduleDir, { recursive: true });
    writeFileSync(join(moduleDir, 'context.yaml'), 'module: checkout\n');

    const backupPath = ModuleBackupManager.backupModule(rootDir, 'checkout', { 'semantic-hash.json': '{"hash":"x"}' })!;

    expect(readFileSync(join(backupPath, 'semantic-hash.json'), 'utf-8')).toBe('{"hash":"x"}');
    const manifest = JSON.parse(readFileSync(join(backupPath, 'manifest.json'), 'utf-8')) as { files: Record<string, string> };
    expect(Object.keys(manifest.files)).toEqual(['context.yaml']);
  });

  it('dos respaldos del mismo milisegundo reciben identificadores distintos y ordenados', () => {
    const moduleDir = join(rootDir, '.qa', 'modules', 'checkout');
    mkdirSync(moduleDir, { recursive: true });
    writeFileSync(join(moduleDir, 'context.yaml'), 'module: checkout\n');
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 0, 10, 9));
    try {
      const names = [1, 2].map(() => basename(ModuleBackupManager.backupModule(rootDir, 'checkout')!));
      expect(names).toEqual(['2026-01-10T09-00-00-000Z', '2026-01-10T09-00-00-001Z']);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
