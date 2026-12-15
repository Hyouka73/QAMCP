// Interrumpe el proceso después del primer INSERT de una transacción real.
import { DatabaseSync } from 'node:sqlite'
import { Memory } from '../dist/index.js'
import { claim } from './helpers.mjs'
const a = JSON.parse(await Array.fromAsync(process.stdin).then((chunks) => chunks.join('')))
const mem = new Memory()
const prepare = DatabaseSync.prototype.prepare
DatabaseSync.prototype.prepare = function (sql) {
  const stmt = prepare.call(this, sql)
  if (sql.includes('INSERT INTO claims(')) {
    const run = stmt.run.bind(stmt)
    stmt.run = (...args) => {
      run(...args)
      process.exit(73)
    }
  }
  return stmt
}
mem.call('qap_remember', { ...a, items: [claim('corte'), claim('fin')] })
