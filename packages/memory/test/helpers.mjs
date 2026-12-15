import { Memory } from '../dist/index.js'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
export const uuid = randomUUID
export const entity = (key = 'screen:a', parent) => ({
  kind: 'entity',
  key,
  type: 'pantalla',
  name: key,
  ...(parent ? { parent } : {}),
})
export const claim = (value = 'alfa', more = {}) => ({
  kind: 'claim',
  entity: 'screen:a',
  property: 'ruta',
  origin: 'observación',
  locator: 'pie',
  value,
  ...more,
})
export const confirm = (...claim_ids) => ({ kind: 'confirm', locator: 'cabecera', claim_ids })
export const first = (x) => x.split(' ')[0]
export const auth = ({ system, run_id, lease_token }) => ({ system, run_id, lease_token })
export const create = (name = 'X', bindings = [{ type: 'alias', value: name }]) => ({
  op: 'start',
  goal: 'probar',
  op_id: uuid(),
  create_system: { name, bindings },
})
export function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'qap-mem-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }))
  return dir
}
export function setup(t, opts = {}) {
  let m, db
  t.after(() => {
    db?.close()
    m?.close()
  })
  const dir = temp(t)
  m = new Memory(dir)
  db = new DatabaseSync(join(dir, 'memory.sqlite'))
  const call = (name, a) => m.call('qap_' + name, a)
  const w = (a) => JSON.parse(call('work', { op_id: uuid(), ...a }))
  const r = w({ ...create(), ...opts })
  const system = r.system
  const start = (environment = 'local', more = {}) =>
    w({ op: 'start', goal: 'revisión', system, environment, ...more })
  const work = (run, summary = 'listo', more = {}) => w({ ...auth(run), op: 'checkpoint', summary, ...more })
  const rem = (run, ...items) => call('remember', { ...auth(run), op_id: uuid(), items })
  const add = (run, ...items) => first(rem(run, ...items))
  const recall = (a = {}) => call('recall', { system, environment: 'local', entities: ['screen:a'], ...a })
  const open = (a = {}) => call('open', { hints: { system }, ...a })
  const get = (k, detail = 'historial') => call('get', { system, ids: [k], detail })
  const retract = (run, target, op = 'apply', reason = 'errata', op_id = uuid()) =>
    JSON.parse(call('retract', { ...auth(run), op_id, op, target, reason }))
  const admin = (cmd, args = {}) => m.admin(cmd, { system, ...args })
  const doc = () => call('doc', { system, environment: 'local', kind: 'ficha', scope: 'screen:a' })
  add(r, entity())
  return { dir, db, m, call, w, r, system, start, work, rem, add, recall, open, get, retract, admin, doc }
}
export async function client(dir, cwd = process.cwd(), env = {}) {
  const c = new Client({ name: 'sintético', version: '1' })
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      cwd,
      args: [fileURLToPath(new URL('../dist/server.js', import.meta.url))],
      env: { QAP_MEMORY_DIR: dir, ...env },
    }),
  )
  const call = async (name, args) => {
    const result = await c.callTool({ name: 'qap_' + name, arguments: args })
    const text = result.content[0].text
    if (result.isError) throw Error(text)
    return text
  }
  return { c, call, close: () => c.close() }
}
