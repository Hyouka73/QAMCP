// Disposable Stdio worker only. Roll back the handoff after the execution receipt is durable.
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (sql) {
  if (process.env.OP03_UNKNOWN === '1' && /^INSERT INTO execution_attempts/.test(sql)) {
    writeFileSync(join(process.env.QAP_MCP_HOST_DATA_DIR, 'cut'), 'unknown');
    process.kill(process.pid, 'SIGKILL');
  }
  const stmt = prepare.call(this, sql);
  if (/^INSERT INTO knowledge_revisions /.test(sql)) {
    const run = stmt.run;
    stmt.run = function (...args) {
      const result = run.apply(this, args);
      if (args[1] === 'continuity' && args.some(x => typeof x === 'string' && x.includes('"phase":"report"'))) {
        writeFileSync(join(process.env.QAP_MCP_HOST_DATA_DIR, 'cut'), 'report');
        process.kill(process.pid, 'SIGKILL');
      }
      return result;
    };
  }
  return stmt;
};
