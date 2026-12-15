import type { DatabaseSync } from 'node:sqlite'

const migrations = [
  `
CREATE TABLE systems(system_id TEXT PRIMARY KEY,name TEXT NOT NULL);
CREATE TABLE bindings(system_id TEXT REFERENCES systems,type TEXT,value TEXT,prefix TEXT,env TEXT,
 PRIMARY KEY(system_id,type,value,prefix,env));
CREATE INDEX by_value ON bindings(type,value,prefix,env);
CREATE TABLE environments(system_id TEXT REFERENCES systems,env TEXT,rev INTEGER DEFAULT 0,
 markers TEXT DEFAULT '{}',owner_rev INTEGER DEFAULT 0,PRIMARY KEY(system_id,env));
CREATE TABLE revisions(system_id TEXT,env TEXT,rev INTEGER,markers TEXT,actor TEXT,at INTEGER,
 PRIMARY KEY(system_id,env,rev));
CREATE TABLE entities(system_id TEXT,key TEXT,type TEXT,name TEXT,parent TEXT,aliases TEXT,suspect INTEGER,
 PRIMARY KEY(system_id,key),FOREIGN KEY(system_id,parent) REFERENCES entities);
CREATE INDEX children ON entities(system_id,parent);
CREATE TABLE runs(system_id TEXT,id TEXT PRIMARY KEY,env TEXT,goal TEXT,harness TEXT,model TEXT,
 epoch INTEGER,proof TEXT,expires INTEGER,closed INTEGER DEFAULT 0,suspect INTEGER,checkpoint TEXT,
 FOREIGN KEY(system_id,env) REFERENCES environments);
CREATE INDEX sessions ON runs(system_id,closed);
CREATE TABLE events(system_id TEXT,id TEXT PRIMARY KEY,run TEXT REFERENCES runs,epoch INTEGER,
 kind TEXT,ref TEXT,payload TEXT,at INTEGER,suspect INTEGER,revoked INTEGER DEFAULT 0,
 authority TEXT NOT NULL DEFAULT 'ninguna' CHECK(authority='ninguna'));
CREATE INDEX by_run ON events(system_id,run,kind);
CREATE INDEX by_ref ON events(system_id,ref);
CREATE TABLE work_items(system_id TEXT,id TEXT PRIMARY KEY,env TEXT,run TEXT,epoch INTEGER,
 kind TEXT,state TEXT,text TEXT,rev INTEGER,reconciliation TEXT,suspect INTEGER,revoked INTEGER DEFAULT 0);
CREATE INDEX pending ON work_items(system_id,state,env);
CREATE TABLE directives(system_id TEXT,id TEXT PRIMARY KEY,kind TEXT,text TEXT,rev INTEGER,active INTEGER,at INTEGER,
 authority TEXT DEFAULT 'propietario' CHECK(authority='propietario'));
CREATE TABLE claims(system_id TEXT,id TEXT PRIMARY KEY,env TEXT,entity TEXT,property TEXT,plane TEXT,
 scope TEXT,value TEXT,body TEXT,effect TEXT,rev INTEGER,at INTEGER,suspect INTEGER,dispute TEXT,
 discarded TEXT,revoked INTEGER DEFAULT 0,validation TEXT NOT NULL DEFAULT 'propuesta'
 CHECK(validation IN ('propuesta','rechazada')),authority TEXT NOT NULL DEFAULT 'ninguna' CHECK(authority='ninguna'),
 FOREIGN KEY(system_id,entity) REFERENCES entities,FOREIGN KEY(system_id,env) REFERENCES environments);
CREATE INDEX semantic ON claims(system_id,env,entity,property,plane,scope,value);
CREATE INDEX validity ON claims(system_id,revoked,discarded,suspect);
CREATE INDEX branch ON claims(system_id,entity);
CREATE TABLE support(system_id TEXT,id TEXT PRIMARY KEY,claim TEXT REFERENCES claims,run TEXT REFERENCES runs,
 epoch INTEGER,rev INTEGER,origin TEXT,locator TEXT,body TEXT,evidence TEXT,at INTEGER,suspect INTEGER,
 revoked INTEGER DEFAULT 0,level TEXT NOT NULL DEFAULT 'E0' CHECK(level='E0'));
CREATE INDEX support_group ON support(system_id,claim,run);
CREATE TABLE claim_support(system_id TEXT,claim_id TEXT,group_no TEXT,kind TEXT CHECK(kind IN ('corrida','afirmación')),
 ref_id TEXT,event TEXT REFERENCES support,PRIMARY KEY(system_id,event,kind,ref_id));
CREATE INDEX incoming ON claim_support(system_id,kind,ref_id);
CREATE TABLE retractions(system_id TEXT,id TEXT PRIMARY KEY,target TEXT,run TEXT,epoch INTEGER,
 status TEXT,reason TEXT,suspect INTEGER,at INTEGER,authority TEXT CHECK(authority IN ('ninguna','propietario')),
 changed INTEGER);
CREATE INDEX questions ON retractions(system_id,target,status);
CREATE TABLE op_log(system_id TEXT,op TEXT PRIMARY KEY,digest TEXT,result TEXT,run TEXT,epoch INTEGER);
CREATE TABLE retrieval_log(system_id TEXT,tool TEXT,served TEXT,requested TEXT,size INTEGER,ms REAL,at INTEGER,doc_hash TEXT);
CREATE INDEX issued_docs ON retrieval_log(system_id,doc_hash);
CREATE VIRTUAL TABLE search USING fts5(entity,property,value,body,content='claims',content_rowid='rowid');
CREATE TRIGGER created AFTER INSERT ON claims BEGIN
 INSERT INTO search(rowid,entity,property,value,body) VALUES(new.rowid,new.entity,new.property,new.value,new.body);
END;
CREATE TRIGGER removed AFTER DELETE ON claims BEGIN
 INSERT INTO search(search,rowid,entity,property,value,body)
 VALUES('delete',old.rowid,old.entity,old.property,old.value,old.body);
END;
CREATE TRIGGER changed AFTER UPDATE OF entity,property,value,body ON claims BEGIN
 INSERT INTO search(search,rowid,entity,property,value,body)
 VALUES('delete',old.rowid,old.entity,old.property,old.value,old.body);
 INSERT INTO search(rowid,entity,property,value,body) VALUES(new.rowid,new.entity,new.property,new.value,new.body);
END;
`,
]

export function migrate(db: DatabaseSync) {
  if (!db.prepare("SELECT 1 FROM pragma_module_list WHERE name='fts5'").get())
    throw Error('SQLite sin FTS5. Usa Node ≥22.16 con FTS5.')
  const current = Number(db.prepare('PRAGMA user_version').get()!.user_version)
  if (current > migrations.length) throw Error('Esquema posterior. Actualiza QAP Memory.')
  migrations.slice(current).forEach((sql, i) => db.exec(sql + '; PRAGMA user_version=' + (current + i + 1)))
}

// https://www.sqlite.org/fts5.html#the_integrity_check_command (rank=1 incluye el contenido externo)
// https://www.sqlite.org/fts5.html#the_rebuild_command
export function check(db: DatabaseSync) {
  const verify = () => db.exec("INSERT INTO search(search,rank) VALUES('integrity-check',1)")
  try {
    verify()
    return 'FTS5 íntegro'
  } catch (error: any) {
    if ((error.errcode & 255) !== 11) throw error
    db.exec("INSERT INTO search(search) VALUES('rebuild')")
    verify()
    console.error('FTS5 inconsistente. Índice reconstruido y verificado.')
    return 'FTS5 reconstruido y verificado'
  }
}
