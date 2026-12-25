import fs, { existsSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { FileSystemStorage } from '@qap/knowledge';
import { QapDatabase } from '@qap/reporter';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyPrune, planPrune, type PruneOptions } from '../handlers/prune-operations.js';
import { acquireProjectOperation } from '../project-reset.js';
import { createMcpServer } from '../server.js';

import { LocalProject, type Answer } from './helpers/local-project.js';
import { toolText } from './helpers/tool-result.js';

const hooks = vi.hoisted(() => ({ unlink: undefined as ((path: string) => void) | undefined, copied: undefined as ((from: string) => void) | undefined }));
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof fs>();
  const unlinkSync = (path: string) => { hooks.unlink?.(path); actual.unlinkSync(path); };
  const copyFileSync = (from: string, to: string) => { actual.copyFileSync(from, to); hooks.copied?.(from); };
  return { ...actual, unlinkSync, copyFileSync, default: { ...actual, unlinkSync, copyFileSync } };
});

const DAY = 86_400_000;
const HISTORY = '.qa/cache/history/checkout.jsonl';
const OPTIONS: PruneOptions = { includeScreenshots: false, includeHashes: false, includeExecutions: false, dryRun: false };

describe('qap_prune', { timeout: 30_000 }, () => {
  let project: LocalProject;
  beforeEach(() => { project = new LocalProject(); });
  afterEach(() => { hooks.unlink = undefined; hooks.copied = undefined; project.dispose(); });

  const prune = (args: Record<string, unknown> = {}) => project.call('qap_prune', args);
  const run = (id: string, ageDays: number, { pinned = false, artifacts = {} }: { pinned?: boolean; artifacts?: Record<string, number> } = {}) => {
    const at = new Date(Date.now() - ageDays * DAY).toISOString();
    const database = new QapDatabase(project.path('.qa/runtime'));
    try {
      database.saveRun({ runId: id, startedAt: at, finishedAt: at, totalDurationMs: 1, overallStatus: 'passed',
        environment: { gitCommit: '', gitBranch: '', hostOs: '', runnerFramework: '' }, steps: [],
        artifacts: { totalDiskUsageBytes: 0, screenshots: [] }, lifecycle: { pinned, createdAt: at } });
    } finally { database.close(); }
    for (const [name, bytes] of Object.entries(artifacts)) project.write(`.qa/runtime/runs/${id}/artifacts/${name}`, Buffer.alloc(bytes));
  };
  const execution = (id: string, ageDays: number) => {
    for (const name of [`${id}.json`, `${id}.report.json`]) project.write(`.qa/executions/${name}`, '{}', ageDays);
  };
  const entry = (id: string, extra: Record<string, unknown> = {}) => JSON.stringify({ timestamp: 't', event: 'test', execution_id: id, ...extra });
  const history = (...lines: string[]) => project.write(HISTORY, `${lines.join('\n')}\n`);
  const entries = (): Answer[] => project.read(HISTORY).trim().split('\n').map(line => JSON.parse(line) as Answer);
  const rows = (): string[] => {
    const database = new QapDatabase(project.path('.qa/runtime'));
    try { return database.listRuns().map(({ run_id }) => run_id).sort(); } finally { database.close(); }
  };
  const artifacts = (id: string) => readdirSync(project.path(`.qa/runtime/runs/${id}/artifacts`)).sort();
  const seed = () => {
    const files = { 'a.webm': 1000, 'b.zip': 700, 'c.png': 300, 'd.json': 50 };
    run('fijada', 400, { pinned: true, artifacts: files });
    run('vieja', 40, { artifacts: files });
    run('media', 10, { artifacts: files });
    run('reciente', 1, { artifacts: files });
    execution('ejec-vieja', 40); execution('ejec-media', 10); execution('ejec-reciente', 1);
    history(entry('ejec-vieja'), entry('ejec-vieja', { execution_exists: false }), entry('ejec-media'), entry('ejec-reciente'));
    project.write('.qa/cache/history/legado.json', JSON.stringify([{ runId: 'vieja' }, { run_id: 'media' }]));
    project.write('.qa/cache/hashes/viejo.hash', 'viejo', 2);
    project.write('.qa/cache/hashes/reciente.hash', 'reciente');
    mkdirSync(project.path('.qa/cache/hashes/carpeta'));
  };

  describe('alcance', () => {
    it('la llamada de siempre conserva sus campos y no toca ejecuciones, historial ni hashes', async () => {
      seed();
      const untouched = () => ['.qa/executions', '.qa/cache'].map(folder => project.tree(folder));
      const before = untouched();
      const answer = await prune({ olderThanDays: 30 });
      expect(answer).toMatchObject({ isError: false, status: 'success', directorio_objetivo: project.root, dryRun: false,
        deletedRunsCount: 1, purgedArtifactsCount: 1, candidateHashesCount: 0, candidateExecutionsCount: 0, markedHistoryEntriesCount: 0 });
      expect(answer).not.toHaveProperty('read_only');
      expect(answer).not.toHaveProperty('quotaSatisfied');
      expect(untouched()).toEqual(before);
      expect(rows()).toEqual(['fijada', 'media', 'reciente']);
      expect(existsSync(project.path('.qa/runtime/runs/vieja'))).toBe(false);
      expect(artifacts('fijada')).toHaveLength(4);
      expect(artifacts('media')).toEqual(['b.zip', 'c.png', 'd.json']);
    });

    it('la simulación no escribe nada y anuncia exactamente lo que después se elimina', async () => {
      seed();
      const options = { olderThanDays: 20, maxEntries: 2, maxBytes: 100, includeScreenshots: true, includeHashes: true, includeExecutions: true };
      const before = project.tree();
      const { read_only: readOnly, ...audit } = await prune({ ...options, dryRun: true });
      expect(readOnly).toBe(true);
      expect(audit).toMatchObject({ isError: false, dryRun: true, candidateRunsCount: 1, candidateArtifactsCount: 6, candidateHashesCount: 1,
        candidateExecutionsCount: 1, markedHistoryEntriesCount: 1, quotaSatisfied: false });
      expect(audit.deletedRunsCount).toBe(audit.candidateRunsCount);
      expect(project.tree()).toEqual(before);

      const actual = await prune(options);
      expect(actual).toEqual({ ...audit, dryRun: false });
      expect(rows()).toEqual(['fijada', 'media', 'reciente']);
      expect(artifacts('media')).toEqual(['d.json']);
      expect(artifacts('fijada')).toHaveLength(4);
      expect(readdirSync(project.path('.qa/executions')).sort()).toEqual(['ejec-media.json', 'ejec-media.report.json', 'ejec-reciente.json', 'ejec-reciente.report.json']);
      expect(readdirSync(project.path('.qa/cache/hashes')).sort()).toEqual(['carpeta', 'reciente.hash']);
      expect(entries().map(({ execution_id, execution_exists }) => [execution_id, execution_exists])).toEqual([
        ['ejec-vieja', false], ['ejec-vieja', false], ['ejec-media', undefined], ['ejec-reciente', undefined]]);
      expect(JSON.parse(project.read('.qa/cache/history/legado.json'))).toEqual([{ runId: 'vieja', execution_exists: false }, { run_id: 'media' }]);
      // Repetir no encuentra nada más: tampoco vuelve a contar las marcas.
      expect(await prune(options)).toMatchObject({ candidateRunsCount: 0, candidateArtifactsCount: 0, candidateExecutionsCount: 0, markedHistoryEntriesCount: 0 });
    });

    it('sin base ni runtime no los crea', async () => {
      expect(await prune({ dryRun: true })).toEqual({ isError: false, status: 'success', directorio_objetivo: project.root,
        message: 'No hay directorio runtime para podar.', freedBytes: 0 });
      execution('ejec-vieja', 40);
      const before = project.tree();
      expect(await prune({ dryRun: true, includeExecutions: true, olderThanDays: 30, maxBytes: 0 })).toMatchObject({ candidateExecutionsCount: 1, quotaSatisfied: true, remainingRuntimeBytes: 0 });
      expect(project.tree()).toEqual(before);
      expect(await prune({ includeExecutions: true, olderThanDays: 30 })).toMatchObject({ candidateExecutionsCount: 1, candidateRunsCount: 0 });
      expect(existsSync(project.path('.qa/runtime'))).toBe(false);
    });
  });

  describe('cada límite', () => {
    it('olderThanDays: 0 es cero, no el valor por defecto, y también se admite como texto', async () => {
      run('reciente', 1); run('fijada', 1, { pinned: true });
      expect(await prune({ dryRun: true })).toMatchObject({ candidateRunsCount: 0 });
      expect(await prune({ dryRun: true, olderThanDays: '0' })).toMatchObject({ candidateRunsCount: 1 });
      expect(await prune({ olderThanDays: 0 })).toMatchObject({ candidateRunsCount: 1 });
      expect(rows()).toEqual(['fijada']);
    });

    it('maxEntries conserva las corridas y ejecuciones más recientes sin contar las fijadas; 0 no limita', async () => {
      seed();
      expect(await prune({ dryRun: true, maxEntries: 0, includeExecutions: true })).toMatchObject({ candidateRunsCount: 1, candidateExecutionsCount: 0 });
      expect(await prune({ maxEntries: 1, includeExecutions: true })).toMatchObject({ candidateRunsCount: 2, candidateExecutionsCount: 2 });
      expect(rows()).toEqual(['fijada', 'reciente']);
      expect(readdirSync(project.path('.qa/executions')).sort()).toEqual(['ejec-reciente.json', 'ejec-reciente.report.json']);
    });

    it('maxBytes elimina multimedia de la corrida más antigua primero y dice si no alcanza', async () => {
      run('uno', 2, { artifacts: { 'a.webm': 1000 } }); run('dos', 1, { artifacts: { 'a.webm': 1000 } });
      const registros = Object.entries(project.tree('.qa/runtime/runs')).filter(([path, kind]) => kind !== 'directory' && !path.endsWith('.webm'))
        .reduce((total, [path]) => total + fs.statSync(project.path(path)).size, 0);
      expect(await prune({ maxBytes: registros + 1000 })).toMatchObject({ candidateArtifactsCount: 1, candidateBytes: 1000, quotaSatisfied: true, remainingRuntimeBytes: registros + 1000 });
      expect([artifacts('uno'), artifacts('dos')]).toEqual([[], ['a.webm']]);
      expect(await prune({ dryRun: true, maxBytes: 0 })).toMatchObject({ candidateArtifactsCount: 1, quotaSatisfied: false, remainingRuntimeBytes: registros });
      expect(rows()).toEqual(['dos', 'uno']);
    });

    it('sin indicar antigüedad, las ejecuciones no caducan', async () => {
      execution('ejec-vieja', 400);
      expect(await prune({ dryRun: true, includeExecutions: true })).toMatchObject({ candidateExecutionsCount: 0 });
      expect(await prune({ dryRun: true, includeExecutions: true, olderThanDays: 30 })).toMatchObject({ candidateExecutionsCount: 1 });
    });
  });

  describe('rechazos sin borrar nada', () => {
    it.each([
      { dry_run: true }, { dryRun: 'false' }, { dryRun: 1 }, { includeExecutions: 'true' }, { olderThanDays: -1 }, { olderThanDays: '-1' }, { olderThanDays: '' },
      { olderThanDays: 'abc' }, { olderThanDays: null }, { olderThanDays: '9'.repeat(400) }, { maxEntries: -1 }, { maxEntries: 1.5 }, { maxEntries: '3' }, { maxBytes: -1 }, { runtimeDir: '..' },
    ])('argumentos %j', async (args) => {
      run('vieja', 400);
      const before = project.tree();
      expect(await prune({ olderThanDays: 0, ...args })).toMatchObject({ isError: true, status: 'error', code: 'invalid_arguments' });
      expect(project.tree()).toEqual(before);
    });

    it.each([true, false])('un historial corrupto detiene la poda solo si hay que marcarlo (dryRun: %s)', async (dryRun) => {
      seed();
      project.write('.qa/cache/history/roto.jsonl', `${entry('ejec-vieja')}\n{SECRETO\n`);
      const before = project.tree();
      expect(await prune({ dryRun, olderThanDays: 30, includeExecutions: true })).toEqual({ isError: true, status: 'error', code: 'prune_history_invalid',
        mensaje: 'El historial .qa/cache/history/roto.jsonl no se puede interpretar. No se eliminó nada.' });
      expect(project.tree()['.qa/executions/ejec-vieja.json']).toBe(before['.qa/executions/ejec-vieja.json']);
      expect(rows()).toHaveLength(4);
      expect(entries()[0]).not.toHaveProperty('execution_exists');
      expect(await prune({ dryRun, includeExecutions: true })).toMatchObject({ isError: false, candidateExecutionsCount: 0 });
      expect(await prune({ dryRun, olderThanDays: 5 })).toMatchObject({ isError: false });
    });

    it.each([true, false])('una base ilegible no se confunde con una vacía y queda cerrada (dryRun: %s)', async (dryRun) => {
      project.write('.qa/runtime/qap.sqlite', 'esto no es una base '.repeat(100));
      execution('ejec-vieja', 40);
      const before = project.tree();
      expect(await prune({ dryRun, olderThanDays: 30, includeExecutions: true })).toEqual({ isError: true, status: 'error', code: 'prune_database_unreadable',
        mensaje: 'La base .qa/runtime/qap.sqlite no se puede leer. No se eliminó nada.' });
      expect(project.tree()).toEqual(before);
      rmSync(project.path('.qa/runtime'), { recursive: true });
    });

    it('la auditoría se detiene si la base cambia mientras la copia', async () => {
      run('vieja', 40);
      hooks.copied = from => { hooks.copied = undefined; fs.appendFileSync(from, 'x'); };
      expect(await prune({ dryRun: true })).toEqual({ isError: true, status: 'error', code: 'prune_audit_busy',
        mensaje: 'Prune audit blocked: SQLite changed while copying; retry in a quiet window.' });
    });

    it('un run_id que sale de runs solo importa en una corrida sin fijar', async () => {
      project.write('.qa/importante.txt', 'x');
      const insert = (pinned: number) => {
        const database = new QapDatabase(project.path('.qa/runtime'));
        const { db } = database as unknown as { db: { prepare(sql: string): { run(...values: unknown[]): void } } };
        try {
          db.prepare("INSERT OR REPLACE INTO runs (run_id, started_at, finished_at, overall_status, total_duration_ms, pinned) VALUES ('../..', '2020-01-01', '2020-01-01', 'passed', 1, ?)").run(pinned);
        } finally { database.close(); }
      };
      insert(1);
      expect(await prune({ maxBytes: 0 })).toMatchObject({ isError: false, candidateRunsCount: 0 });
      insert(0);
      expect(await prune()).toEqual({ isError: true, status: 'error', code: 'prune_runtime_invalid', mensaje: 'Invalid runtime run ID' });
      expect(existsSync(project.path('.qa/importante.txt'))).toBe(true);
    });

    it.each(['.qa/runtime/runs', '.qa/runtime/runs/vieja', '.qa/runtime/runs/media/artifacts', '.qa/executions', '.qa/cache/hashes', '.qa/cache/history'])('no sigue una unión en %s', async (folder) => {
      seed();
      const outside = join(project.base, 'fuera');
      renameSync(project.path(folder), outside);
      symlinkSync(outside, project.path(folder), 'junction');
      const before = readdirSync(outside, { recursive: true });
      expect(await prune({ olderThanDays: 30, maxEntries: 1, includeHashes: true, includeExecutions: true, ...(folder.includes('media') ? { maxEntries: 0 } : {}) })).toMatchObject({ isError: true, code: 'project_path_unsafe' });
      expect(readdirSync(outside, { recursive: true })).toEqual(before);
      expect(rows()).toHaveLength(4);
    });

    it('una unión dentro de lo que se borra se quita sin tocar su destino', async () => {
      run('vieja', 40, { artifacts: { 'a.webm': 10 } });
      const outside = join(project.base, 'fuera');
      mkdirSync(outside);
      writeFileSync(join(outside, 'mio.txt'), 'x');
      symlinkSync(outside, project.path('.qa/runtime/runs/vieja/artifacts/enlace'), 'junction');
      expect(await prune()).toMatchObject({ isError: false, candidateRunsCount: 1 });
      expect(existsSync(project.path('.qa/runtime/runs/vieja'))).toBe(false);
      expect(readdirSync(outside)).toEqual(['mio.txt']);
    });
  });

  describe('autorización', () => {
    it('exige una concesión, también para simular', async () => {
      project.dispose();
      project = new LocalProject({ authorized: false });
      run('vieja', 40);
      const before = project.tree();
      for (const dryRun of [true, false]) expect(await prune({ dryRun })).toMatchObject({ isError: true, code: 'workspace_persistent_authority_required' });
      expect(project.tree()).toEqual(before);
    });

    it('sin acceso al proyecto, o con el host ocupado, no borra', async () => {
      run('vieja', 40);
      const release = acquireProjectOperation(project.hostDirectory);
      try { expect(await prune()).toMatchObject({ isError: true, code: 'project_storage_busy' }); } finally { release(); }
      project.register({ access: false });
      expect(await prune()).toMatchObject({ isError: true, code: 'capability_access_revoked' });
      expect(rows()).toEqual(['vieja']);
    });

    it('un servidor sin servicio de autorización no poda', async () => {
      run('vieja', 40);
      vi.spyOn(process, 'cwd').mockReturnValue(project.root);
      const client = new Client({ name: 'prueba', version: '1' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = createMcpServer({ projectRoots: [project.root, project.base] });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        expect(JSON.parse(toolText(await client.callTool({ name: 'qap_prune', arguments: {} })))).toMatchObject({ status: 'blocked', code: 'workspace_persistent_authority_required' });
      } finally { vi.mocked(process.cwd).mockRestore(); await client.close(); await server.close(); }
      expect(rows()).toEqual(['vieja']);
    });
  });

  describe('fallos al aplicar', () => {
    const denied = (path: string) => { throw Object.assign(new Error('denegado'), { code: 'EPERM', path }); };

    it('dice qué quedó hecho, retira las marcas de lo que sigue intacto y repetir lo completa', async () => {
      run('vieja', 40, { artifacts: { 'a.webm': 1000 } });
      run('media', 10, { artifacts: { 'a.webm': 500 } });
      for (const id of ['uno', 'dos']) execution(id, 40);
      history(entry('uno'), entry('dos'));
      project.write('.qa/cache/history/legado.json', JSON.stringify([{ runId: 'vieja' }]));
      const options = { olderThanDays: 30, includeExecutions: true };
      // El orden de las ejecuciones no importa: falla el primer archivo de la segunda.
      let first: string | undefined;
      hooks.unlink = path => {
        const id = /executions[\\/](uno|dos)\./.exec(path)?.[1];
        first ??= id;
        if (id && id !== first) denied(path);
      };

      const failed = await prune(options);
      const intact = first === 'uno' ? 'dos' : 'uno';
      expect(failed).toMatchObject({ isError: true, status: 'error', code: 'prune_incomplete', partial: true, purgedArtifactsCount: 1, bytesFreed: 504,
        deletedExecutionsCount: 1, deletedRunsCount: 0, deletedHashesCount: 0, markedHistoryEntriesCount: 1 });
      expect(failed.mensaje).toMatch(new RegExp('^Prune artifact removal/audit failed; no success may be reported\\.\\n' +
        `Se eliminaron 3 elemento\\(s\\) antes del fallo en \\.qa/executions/${intact}\\.(report\\.)?json \\(EPERM\\)\\. Repite el comando con las mismas opciones\\.$`));
      expect(Object.fromEntries(entries().map(({ execution_id, execution_exists }) => [execution_id, execution_exists]))).toEqual({ [first!]: false, [intact]: undefined });
      expect(JSON.parse(project.read('.qa/cache/history/legado.json'))).toEqual([{ runId: 'vieja' }]);
      expect(rows()).toEqual(['media', 'vieja']);

      hooks.unlink = undefined;
      expect(await prune(options)).toMatchObject({ isError: false, candidateRunsCount: 1, candidateExecutionsCount: 1, markedHistoryEntriesCount: 1 });
      expect(rows()).toEqual(['media']);
      expect(entries().every(({ execution_exists }) => execution_exists === false)).toBe(true);
      expect(readdirSync(project.path('.qa/executions'))).toEqual([]);
    });

    it('si falla la carpeta de una corrida, conserva su fila para poder repetir', async () => {
      run('vieja', 40, { artifacts: { 'a.webm': 10 } });
      hooks.unlink = path => { if (path.endsWith('a.webm')) denied(path); };
      expect(await prune()).toMatchObject({ code: 'prune_incomplete', deletedRunsCount: 0 });
      expect(rows()).toEqual(['vieja']);
      hooks.unlink = undefined;
      expect(await prune()).toMatchObject({ isError: false, candidateRunsCount: 1 });
      expect(rows()).toEqual([]);
    });

    it('el fallo al borrar un hash tampoco se calla', async () => {
      project.write('.qa/cache/hashes/viejo.hash', 'viejo', 2);
      hooks.unlink = denied;
      expect(await prune({ includeHashes: true })).toMatchObject({ code: 'prune_incomplete', partial: true, deletedHashesCount: 0 });
    });

    it('un artefacto sustituido por una carpeta desde el plan no se borra', async () => {
      run('media', 10, { artifacts: { 'a.webm': 10 } });
      const plan = planPrune(project.root, OPTIONS, Date.now());
      const path = '.qa/runtime/runs/media/artifacts/a.webm';
      rmSync(project.path(path));
      project.write(`${path}/mio.txt`, 'x');
      await expect(applyPrune(project.root, plan)).rejects.toMatchObject({ code: 'prune_incomplete', extra: { purgedArtifactsCount: 0 } });
      expect(project.read(`${path}/mio.txt`)).toBe('x');
    });

    it('una carpeta convertida en unión desde el plan no se sigue', async () => {
      execution('ejec-vieja', 40);
      const plan = planPrune(project.root, { ...OPTIONS, includeExecutions: true, olderThanDays: 30 }, Date.now());
      const outside = join(project.base, 'fuera');
      renameSync(project.path('.qa/executions'), outside);
      symlinkSync(outside, project.path('.qa/executions'), 'junction');
      await expect(applyPrune(project.root, plan)).rejects.toMatchObject({ code: 'prune_incomplete' });
      expect(readdirSync(outside)).toHaveLength(2);
    });

    it('conserva una entrada del historial añadida entre el plan y la aplicación', async () => {
      execution('ejec-vieja', 40);
      history(entry('ejec-vieja'));
      const plan = planPrune(project.root, { ...OPTIONS, includeExecutions: true, olderThanDays: 30 }, Date.now());
      await new FileSystemStorage({ rootDir: project.root }).appendHistory('checkout', { execution_id: 'nueva' });
      expect(await applyPrune(project.root, plan)).toEqual({ markedHistoryEntriesCount: 1 });
      expect(entries()).toMatchObject([{ execution_id: 'ejec-vieja', execution_exists: false }, { execution_id: 'nueva' }]);
    });
  });
});
