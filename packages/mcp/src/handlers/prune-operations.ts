import {
  copyFileSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, unlinkSync, type Stats,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';

import { FileSystemStorage } from '@qap/knowledge';
import { planQuotaArtifacts, QapDatabase, TTL_DEFAULTS, type RunRow } from '@qap/reporter';

import { resolveContainedPath } from '../application/safe-storage.js';

import { ModuleOperationError, systemFailure } from './root-operation.js';

export interface PruneOptions {
  /** Sin indicar: 30 días para las corridas y ningún límite de edad para las ejecuciones. */
  readonly olderThanDays?: number;
  readonly maxEntries?: number;
  readonly maxBytes?: number;
  readonly includeScreenshots: boolean;
  readonly includeHashes: boolean;
  readonly includeExecutions: boolean;
  readonly dryRun: boolean;
}

interface PlannedFile { readonly path: string; readonly bytes: number }

/** Rutas absolutas e identificadores, nunca contenido del historial: al aplicar se vuelve a leer. */
export interface PrunePlan {
  readonly includeExecutions: boolean;
  readonly runs: ReadonlyArray<PlannedFile & { readonly id: string }>;
  readonly artifacts: readonly PlannedFile[];
  readonly executions: ReadonlyArray<{ readonly id: string; readonly paths: readonly string[]; readonly bytes: number }>;
  readonly hashes: readonly PlannedFile[];
  readonly markedHistoryEntriesCount: number;
  readonly quota?: { readonly quotaSatisfied: boolean; readonly remainingRuntimeBytes: number };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const RUNTIME = '.qa/runtime';
const RUNS = `${RUNTIME}/runs`;
const DATABASE = `${RUNTIME}/qap.sqlite`;
const EXECUTIONS = '.qa/executions';
const HASHES = '.qa/cache/hashes';
const HISTORY = '.qa/cache/history';
const LOCKS = '.qa/cache/locks';
/** Errores de SQLite que dicen que el archivo no es una base utilizable: SQLITE_CORRUPT y SQLITE_NOTADB. */
const UNUSABLE_DATABASE: ReadonlySet<unknown> = new Set([11, 26]);

const labelOf = (root: string, path: string): string => relative(root, path).replaceAll('\\', '/');
const isAbsent = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');

function statOf(path: string): Stats | null {
  try { return lstatSync(path); } catch (error) { if (isAbsent(error)) return null; throw error; }
}
const entriesOf = (directory: string): string[] => statOf(directory) ? readdirSync(directory) : [];

/** Bytes de los archivos normales, sin entrar en enlaces. */
function sizeOf(path: string, excluded: ReadonlySet<string> = new Set()): number {
  const stat = excluded.has(path) ? null : statOf(path);
  if (stat?.isDirectory()) return readdirSync(path).reduce((total, name) => total + sizeOf(join(path, name), excluded), 0);
  return stat?.isFile() ? stat.size : 0;
}

// ---------------------------------------------------------------------------
// Base de corridas
// ---------------------------------------------------------------------------

function listRunsAndClose(database: QapDatabase): RunRow[] {
  try { return database.listRuns(); } finally { database.close(); }
}

/**
 * Consulta una copia privada: abrir la base del usuario, aunque sea para leer, puede crear su archivo `-shm`. Es una estimación,
 * no una instantánea coordinada; si la base cambia mientras se copia, no hay auditoría.
 */
function auditRuns(source: string): RunRow[] {
  const temporaryRoot = resolve(tmpdir());
  const copy = mkdtempSync(join(temporaryRoot, 'qap-prune-audit-'));
  if (dirname(resolve(copy)) !== temporaryRoot || !basename(copy).startsWith('qap-prune-audit-')) {
    throw new Error('Invalid prune audit temporary directory');
  }
  try {
    const fingerprint = (file: string): string | undefined => {
      if (!existsSync(file)) return undefined;
      const { dev, ino, size, mtimeNs, ctimeNs } = statSync(file, { bigint: true });
      return [dev, ino, size, mtimeNs, ctimeNs].join(':');
    };
    // SHM no se copia: SQLite reconstruye ese índice en la carpeta privada.
    const files = [source, `${source}-wal`];
    const before = files.map(fingerprint);
    files.forEach((file, index) => { if (before[index] !== undefined) copyFileSync(file, join(copy, basename(file))); });
    if (files.some((file, index) => fingerprint(file) !== before[index])) {
      throw new ModuleOperationError('prune_audit_busy', 'Prune audit blocked: SQLite changed while copying; retry in a quiet window.');
    }
    return listRunsAndClose(new QapDatabase(copy, false, { readOnly: true }));
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

function readRuns(root: string, dryRun: boolean): RunRow[] {
  const source = resolveContainedPath(root, DATABASE);
  resolveContainedPath(root, `${DATABASE}-wal`);
  // Sin base no hay corridas registradas, y la poda no la crea.
  if (!statOf(source)) return [];
  try {
    if (dryRun) return auditRuns(source);
    try { listRunsAndClose(new QapDatabase(dirname(source), false, { readOnly: true })); } catch (error) {
      // Abrir para escribir un archivo que no es una base dejaría su descriptor abierto hasta que pase el recolector.
      if (UNUSABLE_DATABASE.has((error as { errcode?: unknown }).errcode)) throw error;
    }
    return listRunsAndClose(new QapDatabase(dirname(source)));
  } catch (error) {
    if (error instanceof ModuleOperationError) throw error;
    throw new ModuleOperationError('prune_database_unreadable', `La base ${DATABASE} no se puede leer. No se eliminó nada.`, {}, { cause: error });
  }
}

// ---------------------------------------------------------------------------
// Historial
// ---------------------------------------------------------------------------

type HistoryEntry = Record<string, unknown>;
interface MarkedText { readonly text: string | null; readonly counts: ReadonlyMap<string, number> }

/** `HistoryManager` guarda una entrada por línea; el formato anterior, una lista en un `.json`. */
interface HistoryFormat {
  readonly extension: '.jsonl' | '.json';
  readonly idOf: (entry: HistoryEntry) => unknown;
  readonly parse: (raw: string) => HistoryEntry[];
  readonly serialize: (entries: HistoryEntry[]) => string;
}
const BY_EXECUTION: HistoryFormat = {
  extension: '.jsonl',
  idOf: entry => entry.execution_id,
  parse: raw => raw.trim().split('\n').filter(line => line.length > 0).map(line => JSON.parse(line) as HistoryEntry),
  serialize: entries => entries.map(entry => `${JSON.stringify(entry)}\n`).join(''),
};
const BY_RUN: HistoryFormat = {
  extension: '.json',
  idOf: entry => entry.runId ?? entry.run_id,
  // Un archivo que no es una lista de entradas no es un historial: se deja como está.
  parse: raw => {
    try {
      const value: unknown = JSON.parse(raw);
      return Array.isArray(value) && value.every(entry => entry !== null && entry !== undefined) ? value as HistoryEntry[] : [];
    } catch { return []; }
  },
  serialize: entries => JSON.stringify(entries, null, 2),
};

function markEntries({ idOf, parse, serialize }: HistoryFormat, ids: ReadonlySet<string>, raw: string): MarkedText {
  const counts = new Map<string, number>();
  const marked = parse(raw).map(entry => {
    const id = idOf(entry);
    if (typeof id !== 'string' || !ids.has(id) || entry.execution_exists === false) return entry;
    counts.set(id, (counts.get(id) ?? 0) + 1);
    return { ...entry, execution_exists: false };
  });
  return { text: counts.size > 0 ? serialize(marked) : null, counts };
}

function unmarkEntries({ idOf, parse, serialize }: HistoryFormat, ids: ReadonlySet<string>, raw: string): string | null {
  let changed = false;
  const restored = parse(raw).map(entry => {
    const id = idOf(entry);
    if (typeof id !== 'string' || !ids.has(id) || entry.execution_exists !== false) return entry;
    changed = true;
    return Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'execution_exists'));
  });
  return changed ? serialize(restored) : null;
}

/** Rutas relativas de los historiales de un formato. Un enlace se rechaza, no se omite: sus entradas quedarían sin marcar. */
function historyFiles(root: string, { extension }: HistoryFormat): string[] {
  const directory = resolveContainedPath(root, HISTORY);
  return entriesOf(directory).filter(name => name.endsWith(extension)).map(name => `${HISTORY}/${name}`)
    .filter(label => !statOf(resolveContainedPath(root, label))?.isDirectory());
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

/** Agrupa por el texto anterior al primer punto: <id>/, <id>.json, <id>.report.json… Los ocultos (.gitkeep) no son ejecuciones. */
function listExecutions(root: string) {
  const directory = resolveContainedPath(root, EXECUTIONS);
  const groups = new Map<string, { id: string; paths: string[]; bytes: number; modifiedMs: number }>();
  for (const name of entriesOf(directory)) {
    const path = join(directory, name);
    const stat = statOf(path);
    if (name.startsWith('.') || !stat || stat.isSymbolicLink()) continue;
    const id = name.split('.')[0];
    const group = groups.get(id) ?? { id, paths: [], bytes: 0, modifiedMs: 0 };
    group.paths.push(path);
    group.bytes += sizeOf(path);
    if (name === `${id}.json` || group.modifiedMs === 0) group.modifiedMs = stat.mtimeMs;
    groups.set(id, group);
  }
  return [...groups.values()].sort((a, b) => b.modifiedMs - a.modifiedMs);
}

/** Decide qué se elimina, sin eliminar ni escribir nada en el proyecto. Si algo no se entiende, falla aquí. */
export function planPrune(root: string, options: PruneOptions, now: number): PrunePlan {
  const { olderThanDays, maxEntries = 0, maxBytes } = options;
  const runtimeDir = resolveContainedPath(root, RUNTIME), runsDir = resolveContainedPath(root, RUNS);
  const rows = readRuns(root, options.dryRun);

  const unpinned = rows.filter(run => run.pinned === 0);
  const beyondCount = new Set(maxEntries > 0 && unpinned.length > maxEntries ? [...unpinned]
    .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at)).slice(0, unpinned.length - maxEntries).map(run => run.run_id) : []);
  const recordTtlMs = olderThanDays === undefined ? TTL_DEFAULTS.RECORD_MS : olderThanDays * DAY_MS;

  const runs: Array<PlannedFile & { id: string }> = [];
  const artifacts: PlannedFile[] = [];
  const planned = new Set<string>();
  for (const { run_id: id, pinned, started_at: startedAt } of rows) {
    if (pinned === 1) continue;
    if (dirname(resolve(runsDir, id)) !== runsDir) throw new ModuleOperationError('prune_runtime_invalid', 'Invalid runtime run ID');
    const path = resolveContainedPath(root, `${RUNS}/${id}`);
    const ageMs = now - Date.parse(startedAt);
    if (ageMs >= recordTtlMs || beyondCount.has(id)) {
      planned.add(path);
      runs.push({ id, path, bytes: sizeOf(path) });
      continue;
    }
    const directory = resolveContainedPath(root, `${RUNS}/${id}/artifacts`);
    for (const name of entriesOf(directory)) {
      const expired = (/\.(webm|mp4)$/.test(name) && ageMs >= TTL_DEFAULTS.VIDEO_MS) || (name.endsWith('.zip') && ageMs >= TTL_DEFAULTS.TRACE_MS) ||
        (options.includeScreenshots && /\.(png|jpg)$/.test(name));
      const file = join(directory, name);
      const stat = expired ? statOf(file) : null;
      if (!stat?.isFile()) continue;
      planned.add(file);
      artifacts.push({ path: file, bytes: stat.size });
    }
  }

  let quota: PrunePlan['quota'];
  if (maxBytes !== undefined) {
    for (const { path, bytes } of planQuotaArtifacts(runtimeDir, rows, maxBytes, planned)) {
      planned.add(path);
      artifacts.push({ path, bytes });
    }
    const remainingRuntimeBytes = sizeOf(runsDir, planned);
    quota = { quotaSatisfied: remainingRuntimeBytes <= maxBytes, remainingRuntimeBytes };
  }

  const executions = !options.includeExecutions ? [] : listExecutions(root).filter(({ modifiedMs }, index) =>
    (maxEntries > 0 && index >= maxEntries) || (olderThanDays !== undefined && now - modifiedMs >= olderThanDays * DAY_MS));

  let markedHistoryEntriesCount = 0;
  if (executions.length > 0) {
    const ids = new Set(executions.map(({ id }) => id));
    for (const label of historyFiles(root, BY_EXECUTION)) {
      const raw = readFileSync(resolveContainedPath(root, label), 'utf8');
      try {
        for (const count of markEntries(BY_EXECUTION, ids, raw).counts.values()) markedHistoryEntriesCount += count;
      } catch (error) {
        throw new ModuleOperationError('prune_history_invalid', `El historial ${label} no se puede interpretar. No se eliminó nada.`, {}, { cause: error });
      }
    }
  }
  // Solo para rechazar un enlace antes de borrar nada; las marcas se calculan al aplicar.
  if (options.includeExecutions && runs.length > 0) historyFiles(root, BY_RUN);

  const hashesDir = options.includeHashes ? resolveContainedPath(root, HASHES) : undefined;
  const hashes = !hashesDir ? [] : entriesOf(hashesDir).flatMap((name): PlannedFile[] => {
    const path = join(hashesDir, name);
    const stat = statOf(path);
    return stat?.isFile() && now - stat.mtimeMs >= DAY_MS ? [{ path, bytes: stat.size }] : [];
  });

  return { includeExecutions: options.includeExecutions, runs, artifacts, executions: executions.map(({ id, paths, bytes }) => ({ id, paths, bytes })),
    hashes, markedHistoryEntriesCount, ...(quota ? { quota } : {}) };
}

// ---------------------------------------------------------------------------
// Aplicación
// ---------------------------------------------------------------------------

/** `null`: ya no estaba. */
type OnRemoved = (bytes: number | null) => void;

/** Lo que ya no está cuenta como eliminado: así repetir una poda interrumpida la completa. */
function removeFile(path: string, onRemoved: OnRemoved): void {
  const stat = statOf(path);
  try { if (stat) unlinkSync(path); } catch (error) { if (!isAbsent(error)) throw error; }
  onRemoved(stat?.size ?? null);
}

/** Entrada por entrada: un enlace se quita sin entrar en su destino, y se sabe qué se borró si falla a medias. */
function removeTree(path: string, onRemoved: OnRemoved): void {
  if (!statOf(path)?.isDirectory()) return removeFile(path, onRemoved);
  for (const name of readdirSync(path)) removeTree(join(path, name), onRemoved);
  rmdirSync(path);
  onRemoved(0);
}

/**
 * Ejecuta el plan y se detiene en el primer fallo. El historial va antes que los borrados, porque los identificadores salen de
 * los archivos que se borran: al revés, un fallo dejaría entradas sin marcar para siempre. De cada corrida se borra primero la
 * carpeta y después su fila, para que un fallo la deje como candidata.
 *
 * Todo fallo es `prune_incomplete`, con lo que sí se hizo, y retira las marcas de lo que sigue intacto.
 */
export async function applyPrune(root: string, plan: PrunePlan): Promise<{ markedHistoryEntriesCount: number }> {
  const done = { deletedRunsCount: 0, purgedArtifactsCount: 0, deletedExecutionsCount: 0, deletedHashesCount: 0, bytesFreed: 0 };
  const storage = new FileSystemStorage({ rootDir: root });
  const marks: Array<{ format: HistoryFormat; label: string; counts: ReadonlyMap<string, number> }> = [];
  const targets: Array<{ format: HistoryFormat; ids: ReadonlySet<string> }> = !plan.includeExecutions ? [] : [
    { format: BY_RUN, ids: new Set(plan.runs.map(({ id }) => id)) }, { format: BY_EXECUTION, ids: new Set(plan.executions.map(({ id }) => id)) },
  ].filter(({ ids }) => ids.size > 0);
  /** Identificadores de los que ya se borró algo, por formato de historial: su marca es cierta. */
  const touched = new Map<HistoryFormat, Set<string>>([[BY_RUN, new Set()], [BY_EXECUTION, new Set()]]);
  const countMarks = (): number => marks.filter(({ format }) => format === BY_EXECUTION)
    .reduce((total, { counts }) => [...counts.values()].reduce((sum, count) => sum + count, total), 0);

  let removed = 0;
  let current = DATABASE;
  let database: QapDatabase | undefined;
  const removing = (path: string, remove: (path: string, onRemoved: OnRemoved) => void, format?: HistoryFormat, id?: string): void => {
    current = labelOf(root, path);
    // La carpeta pudo convertirse en un enlace desde que se planificó.
    resolveContainedPath(root, labelOf(root, dirname(path)));
    remove(path, bytes => {
      if (bytes !== null) removed++;
      done.bytesFreed += bytes ?? 0;
      if (format && id !== undefined) touched.get(format)!.add(id);
    });
  };

  try {
    if (plan.runs.length > 0 && statOf(resolveContainedPath(root, DATABASE))) database = new QapDatabase(resolveContainedPath(root, RUNTIME));

    for (const { format, ids } of targets) {
      for (const label of historyFiles(root, format)) {
        current = label;
        // `updateFile` crea la carpeta de bloqueos: solo si hay algo que marcar.
        if (markEntries(format, ids, readFileSync(resolveContainedPath(root, label), 'utf8')).text === null) continue;
        resolveContainedPath(root, LOCKS);
        let counts: ReadonlyMap<string, number> = new Map();
        const written = await storage.updateFile(label, raw => {
          const next = markEntries(format, ids, raw);
          counts = next.counts;
          return next.text;
        });
        if (written) marks.push({ format, label, counts });
      }
    }
    for (const { path } of plan.artifacts) { removing(path, removeFile); done.purgedArtifactsCount++; }
    for (const { id, paths } of plan.executions) {
      for (const path of paths) removing(path, removeTree, BY_EXECUTION, id);
      done.deletedExecutionsCount++;
    }
    for (const { path } of plan.hashes) { removing(path, removeFile); done.deletedHashesCount++; }
    for (const { id, path } of plan.runs) {
      removing(path, removeTree, BY_RUN, id);
      current = DATABASE;
      database?.deleteRun(id);
      done.deletedRunsCount++;
    }
    return { markedHistoryEntriesCount: countMarks() };
  } catch (error) {
    for (const mark of [...marks]) {
      const intact = new Set([...mark.counts.keys()].filter(id => !touched.get(mark.format)!.has(id)));
      if (intact.size === 0) continue;
      try {
        await storage.updateFile(mark.label, raw => unmarkEntries(mark.format, intact, raw));
        mark.counts = new Map([...mark.counts].filter(([id]) => !intact.has(id)));
      } catch { /* Se informa del primer fallo; el recuento conserva la marca que no se pudo retirar. */ }
    }
    const { reason, path = current } = systemFailure(error, root);
    throw new ModuleOperationError('prune_incomplete', 'Prune artifact removal/audit failed; no success may be reported.\n' +
      `Se eliminaron ${removed} elemento(s) antes del fallo en ${path} (${reason}). Repite el comando con las mismas opciones.`,
    { partial: true, ...done, markedHistoryEntriesCount: countMarks() }, { cause: error });
  } finally {
    database?.close();
  }
}
