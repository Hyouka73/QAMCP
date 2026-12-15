import type { DatabaseSync } from 'node:sqlite'
import {
  Scope,
  Invalid,
  type Row,
  canonical,
  fields,
  hash,
  id,
  json,
  list,
  need,
  option,
  str,
  suspect,
} from './core.js'
import { randomBytes } from 'node:crypto'

const kinds = ['web_origin', 'android_app_id', 'repo_remote', 'openapi_title', 'alias']
function url(value: string) {
  try {
    const u = new URL(value)
    if (['http:', 'https:'].includes(u.protocol) && !u.username && !u.password) return u
  } catch {}
  throw new Invalid('URL rechazada. Usa un origen HTTP sin credenciales.')
}
function binding(b: Row) {
  fields(b, 'type value prefix environment')
  const type = option(b.type, kinds),
    value = str(b.value, 'value', 500)
  const prefix = b.prefix ? str(b.prefix, 'prefix') : ''
  need(!prefix || (type === 'web_origin' && prefix.startsWith('/')), 'prefix de ruta solo para web_origin')
  if (type === 'web_origin')
    need(
      url(value).pathname === '/' && !url(value).search && !url(value).hash,
      'origen sin ruta y prefix por separado',
    )
  return [
    type,
    type === 'web_origin' ? url(value).origin : value,
    prefix.replace(/\/$/, ''),
    b.environment ? str(b.environment, 'environment') : '',
  ]
}
export function bind(s: Scope, b: Row, share = false) {
  const args = binding(b)
  // La comprobación de exclusividad no entrega datos de otro sistema.
  const existing = s.one(
    'SELECT 1 FROM bindings WHERE system_id<>:s AND type=? AND value=? AND prefix=? AND env=?',
    ...args,
  )
  need(
    share ? existing : !existing,
    share
      ? 'vínculo exacto de otro sistema para compartir'
      : 'vínculo libre. Usa binding share para compartir',
  )
  need(
    !s.one(
      'SELECT 1 FROM bindings WHERE system_id=:s AND type=? AND value=? AND prefix=? AND env=?',
      ...args,
    ),
    'vínculos sin duplicados',
  )
  s.run('INSERT INTO bindings VALUES(:s,?,?,?,?)', ...args)
  if (args[3]) s.run('INSERT OR IGNORE INTO environments(system_id,env) VALUES(:s,?)', args[3])
}

// Solo identidad, antes de disponer de system_id. Los nombres se leen después, en Scope.
export function resolve(db: DatabaseSync, h: Row, env?: string): string[] {
  fields(h, 'url applicationId repo_remote openapi_title name system')
  need(Object.keys(h).length, 'al menos una pista de identidad')
  let matches: Set<string> | undefined
  for (const [key, input] of Object.entries(h)) {
    const v = str(input, key, 500)
    const u = key === 'url' ? url(v) : null
    const type = ({ url: 'web_origin', applicationId: 'android_app_id', name: 'alias' } as Row)[key] ?? key
    let ids = db
      .prepare(
        `SELECT system_id,prefix FROM bindings WHERE type=? AND value=?
      AND (env='' OR env=? OR ?='')`,
      )
      .all(type, u?.origin ?? v, env ?? '', env ?? '')
    if (u) {
      const prefixed = ids.filter(
        (b) => b.prefix && (u.pathname === b.prefix || u.pathname.startsWith(b.prefix + '/')),
      )
      ids = prefixed.length ? prefixed : ids.filter((b) => !b.prefix)
    }
    const found = new Set(ids.map((x) => String(x.system_id)))
    if (key === 'name' || key === 'system') {
      const column = key === 'name' ? 'name' : 'system_id'
      for (const r of db.prepare('SELECT system_id FROM systems WHERE ' + column + '=?').all(v))
        found.add(String(r.system_id))
    }
    if (!matches) matches = found
    else for (const k of matches) if (!found.has(k)) matches.delete(k)
  }
  return [...matches!].sort()
}

export function markers(env: Row, input: Row) {
  need(input && typeof input === 'object' && !Array.isArray(input), 'markers como objeto')
  const pairs = Object.entries(input).map(([k, v]) => [str(k, 'marcador'), str(v, k, 500)])
  return canonical({ ...JSON.parse(env.markers), ...Object.fromEntries(pairs) })
}
export function advance(s: Scope, env: string, input: Row, owner = false) {
  const prior = s.env(env),
    next = markers(prior, input)
  if (!owner && prior.markers === next) return
  const rev = prior.rev + 1
  s.run(
    'UPDATE environments SET rev=?,markers=?,owner_rev=? WHERE system_id=:s AND env=?',
    rev,
    next,
    owner ? rev : prior.owner_rev,
    env,
  )
  s.run('INSERT INTO revisions VALUES(:s,?,?,?,?,?)', env, rev, next, owner ? 'propietario' : 'agente', s.now)
}

function workItem(s: Scope, r: Row, w: Row) {
  fields(w, 'id rev type state text reconciliation entity')
  const prior = w.id ? s.get('work_items', str(w.id, 'id')) : undefined
  const key = prior?.id ?? id('w')
  if (w.entity !== undefined) {
    need(!prior, 'entity solo al crear el trabajo')
    s.get('entities', str(w.entity, 'entity'), 'key')
    w = { ...w, entity: str(w.entity, 'entity') }
  }
  const kind = option(w.type ?? prior?.kind, [
    'objetivo',
    'pendiente',
    'bloqueo',
    'operación_incierta',
    'decisión',
  ])
  const state = option(w.state ?? prior?.state ?? 'abierta', ['abierta', 'en_curso', 'hecha', 'cancelada'])
  const text = str(w.text ?? prior?.text, 'text', 500)
  const reconciliation = w.reconciliation ? str(w.reconciliation, 'reconciliation', 500) : null
  need(
    kind !== 'operación_incierta' || !['hecha', 'cancelada'].includes(state) || reconciliation,
    'reconciliation antes de cerrar una operación incierta',
  )
  if (prior) {
    need(
      prior.env === r.env && prior.kind === kind && prior.rev === w.rev,
      'mismo entorno, tipo y rev actual del trabajo',
    )
    need(
      s.run(
        `UPDATE work_items SET rev=rev+1,state=?,text=?,reconciliation=?,suspect=?
      WHERE system_id=:s AND id=? AND rev=?`,
        state,
        text,
        reconciliation,
        suspect([text, reconciliation]),
        key,
        w.rev,
      ),
      'rev vigente',
    )
  } else
    s.run(
      'INSERT INTO work_items VALUES(:s,?,?,?,?,?,?,?,1,?,?,0)',
      key,
      r.env,
      r.id,
      r.epoch,
      kind,
      state,
      text,
      reconciliation,
      suspect(w),
    )
  s.event(r, 'work_item', key, w)
  return key + ' rev ' + ((prior?.rev ?? 0) + 1)
}
export function lease(s: Scope, a: Row, replayEpoch?: number) {
  const r = s.get('runs', str(a.run_id, 'run_id'))
  need(
    typeof a.lease_token === 'string' &&
      hash(a.lease_token) === r.proof &&
      ((r.epoch === replayEpoch && r.expires === 0) || (!r.closed && r.expires > s.now)),
    'lease_token vigente de la corrida abierta. Usa resume tras caducar o start tras finish',
  )
  return r
}

// La semilla aleatoria y el op_id privado de emisión permiten repetir la respuesta
// sin persistir el token ni el op_id original. El digest de la operación no basta.
export const issue = (seed: string, op: string) => 'lt_' + hash(seed + '|' + op)
export function work(s: Scope, a: Row, ttl: number, r?: Row) {
  const expires = s.now + ttl
  if (a.op === 'start' || a.op === 'resume') {
    const seed = randomBytes(32).toString('hex'),
      proof = hash(issue(seed, a.op_id))
    const harness = str(a.harness ?? 'desconocido', 'harness'),
      model = str(a.model ?? 'desconocido', 'model')
    if (a.op === 'start') {
      const env = str(a.environment ?? 'local', 'environment'),
        goal = str(a.goal, 'goal', 500)
      if (a.create_system) {
        fields(a.create_system, 'name bindings')
        s.run('INSERT INTO systems VALUES(:s,?)', str(a.create_system.name, 'name'))
        for (const b of list(a.create_system.bindings, 'bindings')) bind(s, b)
      }
      s.run('INSERT OR IGNORE INTO environments(system_id,env) VALUES(:s,?)', env)
      if (a.markers) advance(s, env, a.markers)
      const key = id('r')
      s.run(
        'INSERT INTO runs VALUES(:s,?,?,?,?,?,1,?,?,0,?,NULL)',
        key,
        env,
        goal,
        harness,
        model,
        proof,
        expires,
        suspect([goal, harness, model]),
      )
      r = s.get('runs', key)
    } else {
      r = s.get('runs', str(a.run_id, 'run_id'))
      need(
        s.run(
          `UPDATE runs SET epoch=epoch+1,proof=?,expires=?,harness=?,model=?,suspect=?
        WHERE system_id=:s AND id=? AND epoch=? AND closed=0 AND expires<=?`,
          proof,
          expires,
          harness,
          model,
          suspect([r.goal, harness, model]),
          r.id,
          r.epoch,
          s.now,
        ),
        'corrida abierta con arrendamiento vencido o cedido',
      )
      r = s.get('runs', r.id)
    }
    s.event(r, a.op, r.id, { harness, model, goal: r.goal })
    return {
      system: s.system,
      run_id: r.id,
      epoch: r.epoch,
      environment: r.env,
      expires,
      seed,
      checkpoint: r.checkpoint ? JSON.parse(r.checkpoint) : null,
    }
  }
  need(r, 'corrida activa')
  const finish = a.op === 'finish'
  const summary = str(a.summary, 'summary', 1000)
  const next = a.next ? str(a.next, 'next', 500) : null
  const items =
    a.work_items === undefined ? [] : list(a.work_items, 'work_items').map((w) => workItem(s, r!, w))
  if (a.markers) advance(s, r.env, a.markers)
  const event = {
    tipo: 'dato',
    summary,
    next,
    items,
    sospecha_instrucción: Boolean(suspect([summary, next])),
  }
  const key = s.event(r, a.op, r.id, event)
  s.run(
    'UPDATE runs SET checkpoint=?,closed=?,expires=? WHERE system_id=:s AND id=?',
    json(event),
    Number(finish),
    a.release || finish ? 0 : expires,
    r.id,
  )
  return { id: key, run_id: r.id, items, revision: s.env(r.env).rev }
}
