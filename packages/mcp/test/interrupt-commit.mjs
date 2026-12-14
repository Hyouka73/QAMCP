// Failpoint in the disposable server only. Kill after the row, before links and COMMIT.
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (sql) {
  const stmt = prepare.call(this, sql);
  if (/^INSERT INTO knowledge_revisions /.test(sql)) {
    const run = stmt.run;
    stmt.run = function (...values) {
      const output = run.apply(this, values);
      if (values[1] === 'continuity') {
        writeFileSync(join(process.env.QAP_MCP_HOST_DATA_DIR, 'interrupted'), String(values[3]));
        process.kill(process.pid, 'SIGKILL');
      }
      return output;
    };
  }
  return stmt;
};
