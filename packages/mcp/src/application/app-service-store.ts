import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

import { checkSqliteFts5Capability } from '@qap/knowledge';

import { assertSafeHostPath, ensurePrivateDir } from './safe-storage.js';

const require = createRequire(import.meta.url);
function openSqliteDatabase(dbPath: string): DatabaseSync {
  const sqlite = require('node:sqlite') as typeof import('node:sqlite');
  return new sqlite.DatabaseSync(dbPath);
}

const BUSY_TIMEOUT_MS = 5000;
const REOPEN_DELAY_MS = 20;
/**
 * Errores transitorios al abrir que `busy_timeout` no cubre, y durante cuánto se reintenta cada uno:
 * - SQLITE_BUSY (5): al convertir una base recién creada a WAL, SQLite responde en el acto, sin esperar, si
 *   otro proceso hace lo mismo a la vez. El plazo es el de `busy_timeout`, compartido por todos los intentos.
 * - SQLITE_IOERR_TRUNCATE (1546): la primera conexión en WAL trunca el índice `-shm`, y Windows lo impide
 *   mientras siga proyectado en memoria, como queda un instante si otro proceso QAP muere sin cerrar.
 * Cualquier otro error, incluida la corrupción, se propaga al primer intento.
 */
const REOPEN_WINDOW_MS: ReadonlyMap<unknown, number> = new Map([[5, BUSY_TIMEOUT_MS], [1546, 1000]]);

function configureConnection(dbPath: string, busyTimeoutMs: number): DatabaseSync {
  const db = openSqliteDatabase(dbPath);
  try {
    // Antes que nada: `journal_mode = WAL` ya necesita bloquear el archivo, y sin plazo de espera falla en
    // el acto (SQLITE_BUSY) si otro proceso QAP lo está abriendo o cerrando en ese instante.
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
    return db;
  } catch (error) {
    // Un fallo de apertura no debe dejar el archivo bloqueado.
    try { db.close(); } catch { /* Preserve original failure */ }
    throw error;
  }
}

function openConfiguredDatabase(dbPath: string): DatabaseSync {
  const started = performance.now();
  for (;;) {
    const remainingMs = BUSY_TIMEOUT_MS - (performance.now() - started);
    try {
      return configureConnection(dbPath, Math.max(1, Math.ceil(remainingMs)));
    } catch (error) {
      const windowMs = REOPEN_WINDOW_MS.get((error as { errcode?: unknown }).errcode) ?? 0;
      if (performance.now() - started + REOPEN_DELAY_MS >= windowMs) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, REOPEN_DELAY_MS);
    }
  }
}

export const APP_SERVICE_SCHEMA_VERSION = 8;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS app_schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL,
  checksum TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  project_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  canonical_root TEXT NOT NULL,
  root_hash TEXT NOT NULL,
  application_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK(status IN ('active','suspended','deleting','deleted')),
  objective TEXT,
  active_env_id TEXT,
  active_campaign_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_projects_root_hash_status ON projects(root_hash, status);

CREATE TABLE IF NOT EXISTS deletion_tombstones (
  project_id TEXT PRIMARY KEY,
  canonical_root TEXT NOT NULL,
  root_hash TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  recovery_bundle_path TEXT NOT NULL,
  recovery_bundle_hash TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tombstones_root_hash ON deletion_tombstones(root_hash);

CREATE TABLE IF NOT EXISTS environments (
  env_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  is_production INTEGER NOT NULL DEFAULT 0,
  destructive_actions_allowed INTEGER NOT NULL DEFAULT 0,
  safe_domains_json TEXT NOT NULL,
  tenant_mode TEXT NOT NULL CHECK(tenant_mode IN ('single','multi_tenant')) DEFAULT 'single',
  default_tenant TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, name)
);

CREATE TABLE IF NOT EXISTS profiles (
  profile_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  env_id TEXT NOT NULL REFERENCES environments(env_id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  role_name TEXT,
  tenant_id TEXT,
  login_mode TEXT NOT NULL CHECK(login_mode IN ('auto','handoff','interactive_window')),
  credential_ref_key TEXT,
  session_artifact_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending','verified','expired','revoked','failed')),
  verified_at TEXT,
  expires_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, env_id, label)
);

CREATE TABLE IF NOT EXISTS modules (
  module_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  route_hint TEXT,
  priority TEXT NOT NULL CHECK(priority IN ('high','medium','low')) DEFAULT 'medium',
  criticality TEXT NOT NULL CHECK(criticality IN ('low','medium','high','critical')) DEFAULT 'medium',
  status TEXT NOT NULL CHECK(status IN ('candidate','planned','observed','interviewing','consolidated','closed','waived')),
  knowledge_module_id TEXT,
  knowledge_revision INTEGER,
  waiver_reason TEXT,
  closed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, key)
);

CREATE TABLE IF NOT EXISTS campaigns (
  campaign_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  env_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('investigate','investigate_and_test','investigate_bug','continue')),
  phase TEXT NOT NULL CHECK(phase IN ('ONBOARDING','SCOPING','WORKING','WRAP_UP')),
  status TEXT NOT NULL CHECK(status IN ('active','paused','draining','completed','aborted')),
  objective TEXT,
  target_module_ids_json TEXT NOT NULL DEFAULT '[]',
  reused_from_campaign_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_campaigns_project_status ON campaigns(project_id, status);

CREATE TABLE IF NOT EXISTS tasks (
  task_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  module_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','in_progress','blocked','waiting_decision','completed','cancelled','failed')),
  progress_current INTEGER NOT NULL DEFAULT 0,
  progress_total INTEGER NOT NULL DEFAULT 1,
  progress_unit TEXT NOT NULL DEFAULT 'steps',
  pending_decision_json TEXT,
  recovery_cursor_json TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_project_campaign ON tasks(project_id, campaign_id, updated_at);

CREATE TABLE IF NOT EXISTS permission_grants (
  grant_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  env_id TEXT,
  capability TEXT NOT NULL CHECK(capability IN ('access','login','observe','execute','accept')),
  scope_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('active','revoked','expired')),
  granted_by TEXT NOT NULL,
  policy_hash TEXT NOT NULL,
  granted_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  revoked_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_grants_project_cap_status ON permission_grants(project_id, capability, status);

CREATE TABLE IF NOT EXISTS pending_delete_requests (
  token_hash TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  scope_hash TEXT NOT NULL,
  scope_preview_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  consumed_at TEXT
);

CREATE TABLE IF NOT EXISTS owned_artifacts (
  artifact_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, relative_path)
);

CREATE TABLE IF NOT EXISTS import_manifests (
  import_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  importer_version INTEGER NOT NULL,
  source_root TEXT NOT NULL,
  source_manifest_hash TEXT NOT NULL,
  entities_imported_json TEXT NOT NULL,
  secrets_redacted INTEGER NOT NULL DEFAULT 0,
  imported_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_imports_project_root ON import_manifests(project_id, source_root, imported_at);

CREATE TABLE IF NOT EXISTS import_entries (
  import_id TEXT NOT NULL REFERENCES import_manifests(import_id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (import_id, relative_path)
);

CREATE TABLE IF NOT EXISTS host_session_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

const SCHEMA_V2_SQL = `
CREATE TABLE IF NOT EXISTS ingested_documents (
  doc_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  source_ref TEXT NOT NULL,
  format TEXT NOT NULL CHECK(format IN ('md','markdown','txt','inline_text')),
  sha256 TEXT NOT NULL,
  byte_length INTEGER NOT NULL,
  analyzed_by TEXT NOT NULL CHECK(analyzed_by IN ('agent','heuristic')),
  extracted_json TEXT NOT NULL,
  ingested_at TEXT NOT NULL,
  UNIQUE(project_id, source_ref, sha256)
);

CREATE INDEX IF NOT EXISTS idx_ingested_docs_project ON ingested_documents(project_id, ingested_at DESC);

CREATE TABLE IF NOT EXISTS context_discrepancies (
  discrepancy_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  field TEXT NOT NULL,
  source_a TEXT NOT NULL,
  value_a TEXT NOT NULL,
  source_b TEXT NOT NULL,
  value_b TEXT NOT NULL,
  severity TEXT NOT NULL CHECK(severity IN ('warning','blocking')),
  resolution_status TEXT NOT NULL CHECK(resolution_status IN ('pending_user_decision','kept_source_a','kept_source_b','dismissed')),
  resolved_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_discrepancies_project_status ON context_discrepancies(project_id, resolution_status);

CREATE TABLE IF NOT EXISTS module_candidates (
  candidate_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  route_hint TEXT,
  provenance_source TEXT NOT NULL CHECK(provenance_source IN ('observed_dom','spa_dom','markdown_doc','route_scan','user')),
  evidence_refs_json TEXT NOT NULL,
  confidence TEXT NOT NULL CHECK(confidence IN ('low','medium','high')),
  status TEXT NOT NULL CHECK(status IN ('candidate','approved','rejected','promoted')),
  promoted_module_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, key)
);

CREATE INDEX IF NOT EXISTS idx_module_candidates_project ON module_candidates(project_id, status);

CREATE TABLE IF NOT EXISTS partial_inventories (
  inventory_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  execution_id TEXT NOT NULL,
  target_url TEXT NOT NULL,
  mode TEXT NOT NULL,
  routes_visited INTEGER NOT NULL,
  routes_candidate INTEGER NOT NULL,
  routes_blocked INTEGER NOT NULL,
  views_count INTEGER NOT NULL,
  controls_count INTEGER NOT NULL,
  forms_count INTEGER NOT NULL,
  candidate_keys_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_partial_inventories_project ON partial_inventories(project_id, created_at DESC);
`;

const SCHEMA_V3_SQL = `
CREATE TABLE IF NOT EXISTS service_requirements (
  requirement_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  module_id TEXT NOT NULL REFERENCES modules(module_id) ON DELETE CASCADE,
  module_key TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('functional','business_rule','security','ui','ux','regression','performance')),
  source TEXT NOT NULL CHECK(source IN ('user','ingested_doc','observed_dom','spa_dom','agent_inferred')),
  validation_status TEXT NOT NULL CHECK(validation_status IN ('inferred','pending_oracle','confirmed','rejected')),
  acceptance_criteria_json TEXT NOT NULL,
  risk_level TEXT NOT NULL CHECK(risk_level IN ('low','medium','high','critical')) DEFAULT 'medium',
  risk_decision TEXT NOT NULL CHECK(risk_decision IN ('not_required','pending','accepted_by_qa','rejected')) DEFAULT 'not_required',
  risk_note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, module_key, requirement_id)
);

CREATE INDEX IF NOT EXISTS idx_service_requirements_project_mod ON service_requirements(project_id, module_key);

CREATE TABLE IF NOT EXISTS service_test_cases (
  case_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  module_id TEXT NOT NULL REFERENCES modules(module_id) ON DELETE CASCADE,
  module_key TEXT NOT NULL,
  requirement_id TEXT,
  requirement_revision INTEGER NOT NULL DEFAULT 1,
  title TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  observation_json TEXT NOT NULL,
  inference_json TEXT NOT NULL,
  expectation_json TEXT NOT NULL,
  oracle_status TEXT NOT NULL CHECK(oracle_status IN ('accredited','missing_oracle','confirmed_by_qa')),
  risk_level TEXT NOT NULL CHECK(risk_level IN ('low','medium','high','critical')) DEFAULT 'medium',
  risk_decision TEXT NOT NULL CHECK(risk_decision IN ('not_required','pending','accepted_by_qa','rejected')) DEFAULT 'not_required',
  steps_json TEXT NOT NULL,
  conformity_status TEXT NOT NULL CHECK(conformity_status IN ('pending_oracle','proposed','approved','rejected','pass','fail','not_run','technical_error','human_accepted')),
  confirmation_digest TEXT,
  confirmed_by TEXT,
  confirmed_at TEXT,
  campaign_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_service_cases_project_mod ON service_test_cases(project_id, module_key, version);

CREATE TABLE IF NOT EXISTS execution_attempts (
  attempt_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  module_id TEXT NOT NULL REFERENCES modules(module_id) ON DELETE CASCADE,
  module_key TEXT NOT NULL,
  env_id TEXT NOT NULL,
  profile_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('prepared','running','completed','partial','technical_error','blocked','aborted')),
  case_ids_json TEXT NOT NULL,
  case_versions_json TEXT NOT NULL,
  requirement_revisions_json TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  error_code TEXT,
  error_message TEXT,
  raw_execution_path TEXT,
  trace_path TEXT,
  result_digest TEXT
);

CREATE INDEX IF NOT EXISTS idx_exec_attempts_project_mod ON execution_attempts(project_id, module_key, started_at DESC);

CREATE TABLE IF NOT EXISTS execution_case_results (
  result_row_id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL REFERENCES execution_attempts(attempt_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  module_key TEXT NOT NULL,
  requirement_id TEXT,
  requirement_revision INTEGER NOT NULL DEFAULT 1,
  case_id TEXT NOT NULL,
  case_version INTEGER NOT NULL DEFAULT 1,
  verdict TEXT NOT NULL CHECK(verdict IN ('PASS','FAIL','not_run','technical_error','human_accepted')),
  human_acceptance_reason TEXT,
  human_accepted_by TEXT,
  human_accepted_at TEXT,
  step_results_json TEXT NOT NULL,
  evidence_refs_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_exec_case_results_attempt ON execution_case_results(attempt_id, case_id);

CREATE TABLE IF NOT EXISTS report_publications (
  publication_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  campaign_id TEXT,
  attempt_id TEXT,
  execution_id TEXT NOT NULL,
  module_key TEXT NOT NULL,
  requested_formats_json TEXT NOT NULL,
  published_formats_json TEXT NOT NULL,
  failed_format TEXT,
  status TEXT NOT NULL CHECK(status IN ('partial','completed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_report_publications_project_exec ON report_publications(project_id, execution_id, updated_at DESC);
`;

const SCHEMA_V4_SQL = `
CREATE TABLE IF NOT EXISTS discovery_revisions (
  revision_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  application_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  environment_name TEXT NOT NULL,
  tenant_id TEXT,
  profile_id TEXT,
  role TEXT,
  module_key TEXT NOT NULL,
  module_title TEXT NOT NULL,
  target_url TEXT NOT NULL,
  execution_id TEXT NOT NULL,
  inventory_id TEXT,
  content_hash TEXT NOT NULL,
  scope_hash TEXT NOT NULL,
  dossier_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, module_key, scope_hash, content_hash)
);

CREATE INDEX IF NOT EXISTS idx_discovery_revisions_project_mod
  ON discovery_revisions(project_id, module_key, created_at DESC);
`;

const SCHEMA_V5_SQL = `
CREATE TABLE IF NOT EXISTS discovery_scope_heads (
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  scope_hash TEXT NOT NULL,
  module_key TEXT NOT NULL,
  active_revision_id TEXT NOT NULL REFERENCES discovery_revisions(revision_id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, scope_hash)
);

CREATE INDEX IF NOT EXISTS idx_discovery_scope_heads_project_updated
  ON discovery_scope_heads(project_id, updated_at DESC);
`;

const SCHEMA_V6_SQL = `
CREATE TABLE IF NOT EXISTS scoped_business_rules (
  rule_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  source_kind TEXT NOT NULL CHECK(source_kind IN ('confirmed_requirement','ingested_doc')),
  source_id TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  source_version TEXT NOT NULL,
  source_digest TEXT,
  module_key TEXT NOT NULL,
  route_pathname TEXT NOT NULL,
  environment_name TEXT,
  tenant_id TEXT,
  role TEXT,
  scope_declaration TEXT NOT NULL CHECK(scope_declaration IN ('exact','general_compatible','unscoped_legacy')),
  authority_status TEXT NOT NULL CHECK(authority_status IN ('accredited','unaccredited')),
  rule_key TEXT NOT NULL,
  title TEXT NOT NULL,
  expected_outcome TEXT NOT NULL,
  assert_selector TEXT,
  assert_type TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scoped_business_rules_project_scope
  ON scoped_business_rules(project_id, module_key, environment_name, tenant_id, role, authority_status);

CREATE INDEX IF NOT EXISTS idx_scoped_business_rules_source
  ON scoped_business_rules(project_id, source_kind, source_id);
`;

const SCHEMA_V7_SQL = `
CREATE TABLE IF NOT EXISTS rule_confirmation_decisions (
  decision_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  requirement_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  rule_key TEXT NOT NULL,
  module_key TEXT NOT NULL,
  route_pathname TEXT NOT NULL,
  environment_name TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  role TEXT NOT NULL,
  scope_declaration TEXT NOT NULL CHECK(scope_declaration IN ('exact','general_compatible')),
  revision INTEGER NOT NULL,
  question_id TEXT NOT NULL,
  question_text TEXT NOT NULL,
  expected_outcome TEXT NOT NULL,
  title TEXT NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('confirm','reject','defer')),
  approval_id TEXT NOT NULL UNIQUE,
  request_digest TEXT NOT NULL,
  presented_statement_digest TEXT NOT NULL,
  reviewer TEXT NOT NULL,
  mechanism TEXT NOT NULL,
  evidence_refs_json TEXT NOT NULL DEFAULT '[]',
  discovery_revision_id TEXT,
  decided_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rule_confirmation_decisions_project_scope
  ON rule_confirmation_decisions(project_id, module_key, environment_name, tenant_id, role, revision DESC);
`;

/**
 * v8 — identidad y linaje de casos (P0.3b-01A).
 *
 * `ALTER TABLE ... ADD COLUMN` no es idempotente: este paso NO se re-ejecuta con `IF NOT EXISTS`.
 * Solo se aplica cuando `app_schema_migrations` no tiene la versión 8 y la tabla conserva la
 * estructura v7 exacta; en cualquier otro caso se valida checksum y estructura sin emitir DDL.
 * Todas las columnas son anulables: las filas legacy conservan íntegramente su información.
 */
const SCHEMA_V8_SQL = `
ALTER TABLE service_test_cases ADD COLUMN execution_key TEXT;
ALTER TABLE service_test_cases ADD COLUMN execution_lineage_json TEXT;
ALTER TABLE service_test_cases ADD COLUMN execution_content_digest TEXT;
ALTER TABLE service_test_cases ADD COLUMN execution_approval_id TEXT;
CREATE UNIQUE INDEX idx_service_cases_project_execution_key
  ON service_test_cases(project_id, execution_key)
  WHERE execution_key IS NOT NULL;
`;

const V8_CASE_COLUMNS = [
  'execution_key',
  'execution_lineage_json',
  'execution_content_digest',
  'execution_approval_id',
] as const;
const V8_CASE_INDEX = 'idx_service_cases_project_execution_key';

function sqlChecksum(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}

/** Migraciones declaradas, en orden. v1–v7 son históricas e inmutables (SQL y checksum). */
export const APP_SERVICE_MIGRATIONS: ReadonlyArray<{
  readonly version: number;
  readonly sql: string;
  readonly checksum: string;
}> = Object.freeze(
  [
    [1, SCHEMA_SQL],
    [2, SCHEMA_V2_SQL],
    [3, SCHEMA_V3_SQL],
    [4, SCHEMA_V4_SQL],
    [5, SCHEMA_V5_SQL],
    [6, SCHEMA_V6_SQL],
    [7, SCHEMA_V7_SQL],
    [8, SCHEMA_V8_SQL],
  ].map(([version, sql]) =>
    Object.freeze({ version: version as number, sql: sql as string, checksum: sqlChecksum(sql as string) }),
  ),
);

export class AppServiceSqliteStore {
  readonly db: DatabaseSync;
  readonly dbPath: string;
  private closed = false;

  constructor(dbPath: string) {
    const preflight = checkSqliteFts5Capability();
    if (!preflight.supported) {
      throw new Error(preflight.error ?? 'SQLite FTS5 capability unavailable');
    }
    this.dbPath = assertSafeHostPath(dbPath);
    ensurePrivateDir(dirname(this.dbPath));
    this.db = openConfiguredDatabase(this.dbPath);
    try {
      this.migrate();
    } catch (error) {
      // Un fallo de migración no debe dejar el archivo bloqueado ni el store a medio abrir.
      this.closed = true;
      try {
        this.db.close();
      } catch {
        // Preserve original failure
      }
      throw error;
    }
  }

  private applySchemaStep(version: number, sql: string): void {
    const checksum = createHash('sha256').update(sql).digest('hex');
    this.db.exec(sql);
    const existing = this.db
      .prepare('SELECT version, checksum FROM app_schema_migrations WHERE version = ?')
      .get(version) as { version: number; checksum: string } | undefined;
    if (!existing) {
      this.db
        .prepare('INSERT INTO app_schema_migrations (version, applied_at, checksum) VALUES (?, ?, ?)')
        .run(version, new Date().toISOString(), checksum);
    } else if (existing.checksum !== checksum) {
      throw new Error(`Incompatible application service SQLite schema checksum (v${version})`);
    }
  }

  /**
   * Aplica una migración de DDL no idempotente (ALTER TABLE). Debe ejecutarse dentro de la
   * transacción IMMEDIATE de `migrate()`, de modo que DDL y registro confirman o revierten juntos.
   *
   * Orden obligatorio: (1) registro y checksum, (2) estructura, (3) DDL, (4) registro.
   * Nunca reconstruye ni elimina tablas: ante estructura incompatible solo falla.
   */
  private applyNonIdempotentSchemaStep(version: number, sql: string): void {
    const checksum = sqlChecksum(sql);
    const existing = this.db
      .prepare('SELECT version, checksum FROM app_schema_migrations WHERE version = ?')
      .get(version) as { version: number; checksum: string } | undefined;

    if (existing) {
      if (existing.checksum !== checksum) {
        throw new Error(`Incompatible application service SQLite schema checksum (v${version})`);
      }
      this.assertV8Structure();
      return;
    }

    const columns = this.tableColumnNames('service_test_cases');
    if (columns.size === 0) {
      throw new Error(`Incompatible application service SQLite schema structure (v${version}): service_test_cases missing`);
    }
    const alreadyPresent = V8_CASE_COLUMNS.filter((column) => columns.has(column));
    if (alreadyPresent.length > 0) {
      throw new Error(
        `Incompatible application service SQLite schema structure (v${version}): ` +
          `columns present without migration record (${alreadyPresent.join(', ')})`,
      );
    }

    this.db.exec(sql);
    this.db
      .prepare('INSERT INTO app_schema_migrations (version, applied_at, checksum) VALUES (?, ?, ?)')
      .run(version, new Date().toISOString(), checksum);
  }

  private tableColumnNames(table: string): Set<string> {
    const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return new Set(rows.map((row) => row.name));
  }

  private assertV8Structure(): void {
    const columns = this.db.prepare('PRAGMA table_info(service_test_cases)').all() as Array<{
      name: string;
      type: string;
      notnull: number;
    }>;
    for (const name of V8_CASE_COLUMNS) {
      const column = columns.find((c) => c.name === name);
      if (!column || column.type.toUpperCase() !== 'TEXT' || column.notnull !== 0) {
        throw new Error(`Incompatible application service SQLite schema structure (v8): column ${name}`);
      }
    }
    const index = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ? AND tbl_name = 'service_test_cases'")
      .get(V8_CASE_INDEX) as { sql: string | null } | undefined;
    const list = this.db.prepare('PRAGMA index_list(service_test_cases)').all() as Array<{
      name: string;
      unique: number;
      partial: number;
    }>;
    const entry = list.find((i) => i.name === V8_CASE_INDEX);
    const indexed = (
      this.db.prepare(`PRAGMA index_info(${V8_CASE_INDEX})`).all() as Array<{ seqno: number; name: string }>
    )
      .sort((a, b) => a.seqno - b.seqno)
      .map((i) => i.name);
    if (
      !index ||
      !entry ||
      entry.unique !== 1 ||
      entry.partial !== 1 ||
      indexed.join(',') !== 'project_id,execution_key' ||
      !/execution_key\s+IS\s+NOT\s+NULL/i.test(index.sql ?? '')
    ) {
      throw new Error(`Incompatible application service SQLite schema structure (v8): index ${V8_CASE_INDEX}`);
    }
  }

  private migrate(): void {
    this.transaction('IMMEDIATE', () => {
      this.applySchemaStep(1, SCHEMA_SQL);
      this.applySchemaStep(2, SCHEMA_V2_SQL);
      this.applySchemaStep(3, SCHEMA_V3_SQL);
      this.applySchemaStep(4, SCHEMA_V4_SQL);
      this.applySchemaStep(5, SCHEMA_V5_SQL);
      this.applySchemaStep(6, SCHEMA_V6_SQL);
      this.applySchemaStep(7, SCHEMA_V7_SQL);
      this.applyNonIdempotentSchemaStep(8, SCHEMA_V8_SQL);
    });
  }

  transaction<T>(mode: 'DEFERRED' | 'IMMEDIATE', fn: () => T, beforeRollback?: () => void): T {
    if (this.closed) {
      throw new Error('Application service SQLite store is closed');
    }
    this.db.exec(`BEGIN ${mode}`);
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try { beforeRollback?.(); } catch { /* Preserve the original failure. */ }
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Preserve original failure
      }
      throw error;
    }
  }

  run(sql: string, ...params: SQLInputValue[]): { changes: number | bigint; lastInsertRowid: number | bigint } {
    return this.db.prepare(sql).run(...params);
  }

  get<T = Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  all<T = Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  integrityCheck(): boolean {
    if (!existsSync(this.dbPath)) return false;
    const row = this.db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
    const fk = this.db.prepare('PRAGMA foreign_key_check').all();
    return row?.integrity_check === 'ok' && fk.length === 0;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
