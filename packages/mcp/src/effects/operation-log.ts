import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { ensurePrivateDir } from '../application/safe-storage.js';
import type { PermissionScope } from '../roles/permission-store.js';
import type { Effect } from '../roles/policy.js';

const openDatabase = (path: string) => new (createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')).DatabaseSync(path);

export type OperationState = 'preparada' | 'enviada' | 'confirmada' | 'parcial' | 'rechazada' | 'fallida' | 'incierta';

/** Ya enmascarado y sin secretos: es lo que se guarda. */
export interface NewOperation {
  readonly operationId: string;
  readonly flowId: string;
  readonly actionIndex: number;
  readonly caseId: string;
  readonly stepIndex: number;
  readonly stepDigest: string;
  readonly effect: Effect;
  readonly label: string;
  readonly page: string;
  readonly amount: string | null;
  readonly currency: string | null;
  readonly data: Readonly<Record<string, string | number>>;
  readonly reference: string;
  readonly reverts: string | null;
}
export interface OperationEvent { readonly at: string; readonly state: OperationState; readonly detail: Readonly<Record<string, unknown>> }
export interface Operation extends NewOperation, PermissionScope { readonly state: OperationState; readonly events: readonly OperationEvent[] }

/** Se hizo o pudo hacerse. Solo un «no» de QAP o del sistema lo descarta. */
export const mayHaveHappened = ({ state }: Pick<Operation, 'state'>) => state !== 'rechazada' && state !== 'fallida';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS effect_operations (
  operation_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, origin TEXT NOT NULL, account TEXT, flow_id TEXT NOT NULL,
  action_index INTEGER NOT NULL, step_digest TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(flow_id, action_index));
CREATE INDEX IF NOT EXISTS effect_operations_project ON effect_operations(project_id);
CREATE TABLE IF NOT EXISTS effect_operation_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, operation_id TEXT NOT NULL REFERENCES effect_operations(operation_id) ON DELETE CASCADE,
  at TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('preparada','enviada','confirmada','parcial','rechazada','fallida','incierta')), detail TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS effect_operations_fixed BEFORE UPDATE ON effect_operations BEGIN SELECT RAISE(ABORT, 'append_only'); END;
CREATE TRIGGER IF NOT EXISTS effect_events_fixed BEFORE UPDATE ON effect_operation_events BEGIN SELECT RAISE(ABORT, 'append_only'); END;`;

/** Qué se hizo sobre el sistema probado. Solo crece: cada cambio de estado es una línea nueva. */
export class OperationLog {
  private readonly db: DatabaseSync;

  constructor(directory: string, private readonly now: () => number = Date.now) {
    ensurePrivateDir(directory);
    this.db = openDatabase(join(directory, 'effect-operations.sqlite'));
    // FULL: la línea «enviada» debe estar en el disco antes de pulsar.
    this.db.exec(`PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; ${SCHEMA}`);
  }

  static forgetProject(directory: string, projectId: string): void {
    if (!existsSync(join(directory, 'effect-operations.sqlite'))) return;
    const log = new OperationLog(directory);
    try { log.db.prepare('DELETE FROM effect_operations WHERE project_id = ?').run(projectId); } finally { log.close(); }
  }

  close(): void { this.db.close(); }

  prepare(scope: PermissionScope, operation: NewOperation): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO effect_operations VALUES (?,?,?,?,?,?,?,?)').run(operation.operationId, scope.projectId, scope.origin, scope.account,
        operation.flowId, operation.actionIndex, operation.stepDigest, JSON.stringify(operation));
      this.add(operation.operationId, 'preparada');
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  add(operationId: string, state: OperationState, detail: Readonly<Record<string, unknown>> = {}): void {
    this.db.prepare('INSERT INTO effect_operation_events (operation_id, at, state, detail) VALUES (?,?,?,?)')
      .run(operationId, new Date(this.now()).toISOString(), state, JSON.stringify(detail));
  }

  list(projectId: string, flowId?: string): Operation[] {
    const rows = this.db.prepare(`SELECT * FROM effect_operations WHERE project_id = ? ${flowId ? 'AND flow_id = ?' : ''} ORDER BY rowid`)
      .all(...(flowId ? [projectId, flowId] : [projectId])) as Array<Record<string, string | null>>;
    const events = this.db.prepare('SELECT at, state, detail FROM effect_operation_events WHERE operation_id = ? ORDER BY id');
    return rows.map(row => {
      const history = (events.all(row.operation_id) as Array<Record<string, string>>)
        .map(({ at, state, detail }) => ({ at, state: state as OperationState, detail: JSON.parse(detail) as Record<string, unknown> }));
      return { ...JSON.parse(row.body!) as NewOperation, projectId: row.project_id!, origin: row.origin!, account: row.account,
        state: history[history.length - 1].state, events: history };
    });
  }

  /** Solo con el cerrojo del proyecto: nadie la está ejecutando, así que no se sabe cómo acabó. Devuelve los flujos cortados. */
  recover(projectId: string): string[] {
    const halted = this.list(projectId).filter(({ state }) => state === 'preparada' || state === 'enviada');
    for (const { operationId } of halted) this.add(operationId, 'incierta', { motivo: 'interrumpida' });
    return [...new Set(halted.map(item => item.flowId))];
  }
}
