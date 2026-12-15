import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import {
  type Row,
  Scope,
  canonical,
  data,
  hash,
  id,
  inspect,
  json,
  need,
  option,
  str,
  tokens,
  transaction,
  suspect,
} from './core.js'
import { migrate, check } from './schema.js'
import { validate } from './catalog.js'
import { advance, bind, issue, lease, resolve, work } from './work.js'
import { remember } from './remember.js'
import { decide, preview, retract } from './retract.js'
import { context, doc, get } from './read.js'

export const defaultDir = () =>
  process.env.QAP_MEMORY_DIR ||
  join(
    process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'),
    'QAP',
    'Memory',
  )
export class Memory {
  #db: DatabaseSync
  readonly startup: string
  readonly maxAge: number
  readonly ttl: number
  constructor(dir = defaultDir()) {
    this.ttl = Number(process.env.QAP_LEASE_MS ?? 900000)
    this.maxAge = Number(process.env.QAP_MAX_AGE_MS ?? 2592000000)
    need(
      [this.ttl, this.maxAge].every((n) => Number.isSafeInteger(n) && n > 0),
      'plazos positivos en ms',
    )
    mkdirSync(dir, { recursive: true })
    this.#db = new DatabaseSync(join(dir, 'memory.sqlite'))
    this.#db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON')
    this.startup = transaction(this.#db, () => {
      migrate(this.#db)
      return check(this.#db)
    })
  }
  close() {
    this.#db.close()
  }
  #scope(system: string) {
    const s = new Scope(this.#db, str(system, 'system'), Date.now())
    s.get('systems', s.system, 'system_id')
    return s
  }
  call(name: string, a: Row): string {
    const started = performance.now()
    const read = validate(name, a)
    const { lease_token, ...payload } = a
    const simulation = name === 'qap_retract' && a.op === 'preview'
    inspect(payload, !read && !simulation)
    if (simulation) return transaction(this.#db, () => json(preview(this.#scope(a.system), a)), false)
    if (!read) return transaction(this.#db, () => this.#write(name, a, payload))
    return transaction(
      this.#db,
      () => {
        const open = name === 'qap_open'
        const ids = open ? resolve(this.#db, a.hints, a.environment) : [a.system]
        if (!ids.length)
          return (
            'desconocido' +
            (tokens('desconocido') > (a.budget_tokens ?? 1200)
              ? '\npresupuesto_excedido_por_obligatorio'
              : '')
          )
        if (ids.length > 1) {
          const result =
            'ambiguo\n' +
            ids
              .map((key) => {
                const n = this.#scope(key).get('systems', key, 'system_id').name
                return key + ' ' + (suspect(n) ? 'sospecha_instrucción' : data(n))
              })
              .join('\n')
          return (
            result +
            (tokens(result) > (a.budget_tokens ?? 1200) ? '\npresupuesto_excedido_por_obligatorio' : '')
          )
        }
        const s = this.#scope(ids[0])
        const result =
          name === 'qap_get'
            ? get(s, a, this.maxAge)
            : name === 'qap_doc'
              ? doc(s, a, this.maxAge)
              : context(s, a, open, this.maxAge)
        if (!open) {
          const served = [...new Set(result.match(/\b(?:c|r|ev|p|g|w|rt|d|s)_[a-f0-9]{32}\b/g) ?? [])]
          const digest = name === 'qap_doc' ? hash(result.slice(result.indexOf('\n') + 1)) : null
          s.run(
            'INSERT INTO retrieval_log VALUES(:s,?,?,?,?,?,?,?)',
            name,
            json(served),
            json(a.ids ?? []),
            tokens(result),
            performance.now() - started,
            s.now,
            digest,
          )
        }
        return result
      },
      name !== 'qap_open',
    )
  }
  #write(name: string, a: Row, payload: Row) {
    const create = name === 'qap_work' && a.op === 'start' && a.create_system
    const op = hash(str(a.op_id, 'op_id')),
      digest = hash(canonical([name, payload]))
    // La clave global solo permite detectar reutilización, sin recuperar resultados ajenos.
    const prior = this.#db.prepare('SELECT system_id,digest FROM op_log WHERE op=?').get(op)
    need(!prior || prior.digest === digest, 'op_id nuevo o carga idéntica')
    const s =
      create && !prior
        ? new Scope(this.#db, id('s'), Date.now())
        : this.#scope(create ? (prior!.system_id as string) : a.system)
    // La ficha sin marcador también se reconoce por el hash de su contenido.
    const issued = this.#db.prepare('SELECT 1 FROM retrieval_log WHERE doc_hash=? LIMIT 1')
    function checkSource(x: unknown) {
      if (x && typeof x === 'object') Object.values(x).forEach(checkSource)
      if (typeof x === 'string' && (x.includes('\n') || /^[0-9a-f]{64}$/.test(x))) {
        const digest = x.includes('\n') ? hash(x.trim().replaceAll('\r\n', '\n')) : x
        need(!issued.get(digest), 'fuente primaria. Hash de ficha ya emitida')
      }
    }
    checkSource(payload)
    const old = s.one('SELECT * FROM op_log WHERE system_id=:s AND op=?', op)
    const issuance = name === 'qap_work' && ['start', 'resume'].includes(a.op)
    if (issuance)
      need(
        /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(a.op_id),
        'op_id UUID v4 privado para emisión de arrendamiento',
      )
    const r = issuance
      ? undefined
      : lease(
          s,
          a,
          old && (a.op === 'finish' || (a.op === 'checkpoint' && a.release)) ? old.epoch : undefined,
        )
    let result: any
    if (old) {
      result = JSON.parse(old.result)
      if (issuance) {
        const current = s.get('runs', old.run)
        need(
          current.epoch === old.epoch && !current.closed && current.expires > s.now,
          'emisión vigente. Solicita resume con otro op_id',
        )
      }
    } else {
      if (name === 'qap_remember') result = remember(s, r!, a)
      else if (name === 'qap_work') result = work(s, a, this.ttl, r)
      else result = retract(s, r!, a)
      s.run(
        'INSERT INTO op_log VALUES(:s,?,?,?,?,?)',
        op,
        digest,
        json(result),
        r?.id ?? result.run_id,
        r?.epoch ?? result.epoch,
      )
    }
    if (issuance) {
      const { seed, epoch, ...publicResult } = result
      result = { ...publicResult, lease_token: issue(seed, a.op_id) }
    }
    return typeof result === 'string' ? result : json(result)
  }
  admin(command: string, a: Row) {
    return transaction(this.#db, () => {
      if (command === 'check') {
        const status = check(this.#db)
        return this.startup.includes('reconstruido') ? this.startup : status
      }
      const s = this.#scope(a.system)
      switch (command) {
        case 'directive add': {
          const k = id('d')
          const kind = option(a.kind, ['prohibición', 'restricción', 'preferencia'])
          s.run(
            "INSERT INTO directives VALUES(:s,?,?,?,1,1,?,'propietario')",
            k,
            kind,
            str(a.text, 'text', 2000),
            s.now,
          )
          return k
        }
        case 'directive retire':
          need(
            s.run(
              'UPDATE directives SET active=0,rev=rev+1,at=? WHERE system_id=:s AND id=? AND rev=? AND active=1',
              s.now,
              str(a.id, 'id'),
              Number(a.rev),
            ),
            'id y rev vigentes',
          )
          return a.id as string
        case 'binding share':
          bind(s, a.binding, true)
          return s.system
        case 'revision advance':
          advance(s, str(a.environment, 'environment'), a.markers ?? {}, true)
          return s.system
        case 'retract apply':
        case 'retract restore':
          return decide(s, command.endsWith('restore'), str(a.target, 'target'), a.reason)
        default:
          need(false, 'directive add|retire, binding share, revision advance, retract apply|restore o check')
      }
    })
  }
}
