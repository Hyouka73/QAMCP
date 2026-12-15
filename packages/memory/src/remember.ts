import {
  Scope,
  type Row,
  canonical,
  fields,
  id,
  json,
  list,
  need,
  option,
  scope,
  str,
  suspect,
} from './core.js'
import { recompute } from './retract.js'

export const planes: Record<string, string> = {
  observación: 'observado',
  texto_del_sistema: 'declarado',
  documento: 'declarado',
  expectativa: 'esperado',
  inferencia: 'inferido',
  estrategia: 'operativo',
}
const vocabulary: Record<string, string> = {
  módulo: 'ruta requiere_rol',
  componente: 'estado_tras validación',
  ruta: 'ruta requiere_rol navega_a llama_a',
  pantalla: 'ruta requiere_rol campos validación estado_tras navega_a llama_a mensaje_error',
  api: 'ruta requiere_rol campos validación estado_tras mensaje_error',
  rol: 'navega_a',
}
const prefixes: Record<string, string> = {
  módulo: 'module',
  componente: 'component',
  ruta: 'route',
  pantalla: 'screen',
  api: 'api',
  rol: 'role',
}
function entity(s: Scope, r: Row, x: Row) {
  fields(x, 'kind key type name parent aliases')
  const type = option(x.type, Object.keys(vocabulary)),
    key = str(x.key, 'key')
  const prefix = prefixes[type] + ':'
  need(
    key.startsWith(prefix) && key.length > prefix.length && !/[|\r\n]/.test(key),
    'clave ' + prefix + '… acorde al tipo',
  )
  const parent = x.parent ? s.get('entities', str(x.parent, 'parent'), 'key').key : null
  const aliases = x.aliases ? list(x.aliases, 'aliases').map((k) => str(k, 'alias')) : []
  const name = str(x.name, 'name')
  const old = s.one('SELECT * FROM entities WHERE system_id=:s AND key=?', key)
  if (old)
    need(
      old.type === type && old.parent === parent && old.name === name,
      'misma identidad, nombre y parent para reutilizar key',
    )
  else
    s.run('INSERT INTO entities VALUES(:s,?,?,?,?,?,?)', key, type, name, parent, json(aliases), suspect(x))
  s.event(r, 'entity', key, x)
  return (suspect(x) ? 'entidad marcada' : key) + ' | ' + (old ? 'corroborada' : 'creada')
}
function live(s: Scope, r: Row, k: string) {
  const c = s.get('claims', str(k, 'claim_id'))
  need(!c.discarded && !c.revoked && c.env === r.env, 'afirmación activa del entorno de la corrida')
  return c
}
function support(s: Scope, r: Row, c: Row, x: Row, rev: number) {
  const locator = str(x.locator, 'locator', 500)
  if (x.evidence !== undefined) {
    fields(x.evidence, 'path sha256')
    str(x.evidence.path, 'path', 500)
    need(
      typeof x.evidence.sha256 === 'string' && /^[\da-f]{64}$/i.test(x.evidence.sha256),
      'sha256 hexadecimal de 64 posiciones',
    )
  }
  const key = id('p')
  const deps = x.depends_on ? list(x.depends_on, 'depends_on').map((k) => live(s, r, k).id) : []
  s.run(
    `INSERT INTO support(system_id,id,claim,run,epoch,rev,origin,locator,body,evidence,at,suspect)
    VALUES(:s,?,?,?,?,?,?,?,?,?,?,?)`,
    key,
    c.id,
    r.id,
    r.epoch,
    rev,
    x.origin ?? 'observación',
    locator,
    x.body ?? null,
    json(x.evidence ?? null),
    s.now,
    suspect(x),
  )
  for (const dep of new Set(deps)) {
    need(
      !s.one(
        `WITH RECURSIVE upstream(k) AS (SELECT ? UNION SELECT ref_id FROM claim_support d
      JOIN upstream ON d.claim_id=upstream.k WHERE d.system_id=:s AND kind='afirmación')
      SELECT 1 FROM upstream WHERE k=?`,
        dep,
        c.id,
      ),
      'depends_on sin ciclos',
    )
    s.run("INSERT INTO claim_support VALUES(:s,?,?,'afirmación',?,?)", c.id, r.id, dep, key)
  }
  s.run("INSERT INTO claim_support VALUES(:s,?,?,'corrida',?,?)", c.id, r.id, r.id, key)
  s.run(
    'UPDATE claims SET at=?,rev=?,suspect=max(suspect,?) WHERE system_id=:s AND id=?',
    s.now,
    rev,
    suspect(x),
    c.id,
  )
}
function dispute(s: Scope, r: Row, keys: string[], group = id('g')) {
  for (const k of keys) {
    s.run('UPDATE claims SET dispute=? WHERE system_id=:s AND id=?', group, k)
    s.event(r, 'conflicto', k, { group })
  }
  return group
}

function claim(s: Scope, r: Row, x: Row) {
  fields(x, 'kind entity property origin value body scope locator evidence depends_on efecto')
  const e = s.get('entities', str(x.entity, 'entity'), 'key')
  const prop = option(x.property, ('existe nota ' + vocabulary[e.type]).split(' '))
  const plane = planes[option(x.origin, Object.keys(planes))]
  const effect = plane === 'operativo' ? str(x.efecto, 'efecto') : null
  need(effect || x.efecto === undefined, 'efecto solo en estrategia')
  const value = json(
    typeof x.value === 'boolean' || Number.isFinite(x.value) ? x.value : str(x.value, 'value'),
  )
  const body = x.body === undefined ? null : str(x.body, 'body', 400)
  const sc = canonical(scope(x.scope)),
    env = s.env(r.env)
  const parts = [r.env, e.key, prop, plane, sc]
  const peers = s.all(
    `SELECT * FROM claims WHERE system_id=:s AND env=? AND entity=? AND property=? AND plane=?
    AND scope=? AND discarded IS NULL AND revoked=0 ORDER BY rev DESC`,
    ...parts,
  )
  const same = peers.find((p) => p.value === value)
  const key = same?.id ?? id('c')
  let result = same ? 'corroborada' : 'creada'
  if (!same)
    s.run(
      `INSERT INTO claims(system_id,id,env,entity,property,plane,scope,value,body,effect,rev,at,suspect)
    VALUES(:s,?,?,?,?,?,?,?,?,?,?,?,?)`,
      key,
      ...parts,
      value,
      body,
      effect,
      env.rev,
      s.now,
      Math.max(e.suspect, suspect(x)),
    )
  let disputed = peers.filter((p) => p.dispute)
  if (prop === 'nota') {
    // Una nota admite varios valores. No se refutan notas ajenas al punto observado.
    const matches = disputed.filter((p) =>
      same
        ? p.id === key
        : s.one(
            'SELECT 1 FROM support WHERE system_id=:s AND claim=? AND revoked=0 AND locator=?',
            p.id,
            str(x.locator, 'locator', 500),
          ),
    )
    disputed = matches.length === 1 ? matches : []
  }
  const independent =
    disputed.length &&
    plane === 'observado' &&
    !disputed.some(
      (p) =>
        s.one('SELECT 1 FROM support WHERE system_id=:s AND claim=? AND run=?', p.id, r.id) ||
        s.one(
          "SELECT 1 FROM events WHERE system_id=:s AND ref=? AND run=? AND kind='contradicts'",
          p.id,
          r.id,
        ),
    )
  const discard = (p: Row, cause: string) => {
    s.run('UPDATE claims SET discarded=?,dispute=NULL WHERE system_id=:s AND id=?', cause, p.id)
    s.event(r, cause, p.id, { valor_nuevo: key, grupo: p.dispute })
  }
  if (independent) {
    for (const p of disputed) {
      if (p.id !== key) discard(p, 'refutada')
      else {
        s.run('UPDATE claims SET dispute=NULL WHERE system_id=:s AND id=?', key)
        s.event(r, 'resuelta', key, { group: p.dispute })
      }
    }
    result = 'revalidada'
  } else if (prop !== 'nota') {
    const others = peers.filter((p) => p.id !== key)
    const collisions = others.filter((p) => p.dispute || plane !== 'observado' || p.rev === env.rev)
    for (const p of others)
      if (!collisions.includes(p)) {
        result = 'cambio_detectado'
        if (env.owner_rev === env.rev) discard(p, 'sustituida')
      }
    if (collisions.length || same?.dispute) {
      result = 'conflicto ' + dispute(s, r, [key, ...collisions.map((p) => p.id)], disputed[0]?.dispute)
    }
  }
  support(s, r, { id: key }, x, env.rev)
  return key + ' | ' + result
}
function item(s: Scope, r: Row, x: Row) {
  need(x && typeof x === 'object', 'elemento con kind')
  switch (x.kind) {
    case 'entity':
      return entity(s, r, x)
    case 'claim':
      return claim(s, r, x)
    case 'confirm': {
      fields(x, 'kind claim_ids locator evidence')
      const ids = list(x.claim_ids, 'claim_ids')
      const conflicts = new Set<string>(),
        rev = s.env(r.env).rev
      for (const k of new Set(ids)) {
        const c = live(s, r, k)
        need(c.plane === 'observado', 'confirm solo sobre plano observado')
        if (c.property !== 'nota') {
          const rivals = s.all(
            `SELECT id,dispute FROM claims WHERE system_id=:s AND env=? AND entity=?
           AND property=? AND plane=? AND scope=? AND value<>? AND discarded IS NULL AND revoked=0
           AND (rev=? OR dispute IS NOT NULL)`,
            r.env,
            c.entity,
            c.property,
            c.plane,
            c.scope,
            c.value,
            rev,
          )
          if (rivals.length)
            conflicts.add(
              dispute(
                s,
                r,
                [c.id, ...rivals.map((p) => p.id)],
                c.dispute ?? rivals.find((p) => p.dispute)?.dispute,
              ),
            )
        }
        if (c.dispute) conflicts.add(c.dispute)
        support(s, r, c, x, rev)
      }
      return ids.join(',') + (conflicts.size ? ' | conflicto ' + [...conflicts].join(',') : ' | revalidada')
    }
    case 'contradicts': {
      fields(x, 'kind claim_id reason')
      const c = live(s, r, x.claim_id),
        group = c.dispute ?? id('g')
      str(x.reason, 'reason', 500)
      need(
        s.one("SELECT count(*) n FROM events WHERE system_id=:s AND run=? AND kind='contradicts'", r.id)!.n <
          10,
        'máximo 10 contradicciones por corrida',
      )
      s.run('UPDATE claims SET dispute=? WHERE system_id=:s AND id=?', group, c.id)
      return s.event(r, x.kind, c.id, { ...x, group }) + ' | conflicto ' + group
    }
    case 'strategy_outcome': {
      fields(x, 'kind claim_id result failure_class')
      const c = live(s, r, x.claim_id)
      need(c.plane === 'operativo', 'estrategia de plano operativo')
      option(x.result, ['funcionó', 'falló'])
      if (x.failure_class !== undefined) str(x.failure_class, 'failure_class')
      return s.event(r, x.kind, c.id, { ...x, rev: s.env(r.env).rev }) + ' | creada'
    }
    case 'preference':
      fields(x, 'kind text')
      str(x.text, 'text', 500)
      return s.event(r, x.kind, r.id, x) + ' | creada propuesta por agente'
    default:
      need(false, 'kind entity, claim, confirm, contradicts, preference o strategy_outcome')
  }
}
export function remember(s: Scope, r: Row, a: Row) {
  const result = list(a.items, 'items').map((x) =>
    s.savepoint(() => item(s, r, x) + (suspect(x) ? ' | sospecha_instrucción' : '')),
  )
  if (s.one("SELECT 1 FROM retractions WHERE system_id=:s AND status='aplicada'")) recompute(s)
  return result.join('\n')
}
