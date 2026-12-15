import { type Row, Scope, hash, json, id, need, str, suspect } from './core.js'

type Group = { events: Row[]; deps: Set<string> }
export function groups(s: Scope, actions: Row[]) {
  const byClaim = new Map<string, Map<string, Group>>()
  const disabled = new Set<string>()
  for (const row of s.all(`SELECT p.id,p.run,p.epoch,p.claim,p.rev,p.at,p.suspect,p.body,d.kind,d.ref_id FROM support p
    JOIN claim_support d ON d.system_id=p.system_id AND d.event=p.id WHERE p.system_id=:s`)) {
    if (!byClaim.has(row.claim)) byClaim.set(row.claim, new Map())
    if (
      actions.some(
        (a) =>
          (a.target === row.claim || a.target === row.run || a.target === row.id) &&
          (!a.epoch || (a.run === row.run && a.epoch === row.epoch)),
      )
    ) {
      disabled.add(row.id)
      continue
    }
    const runs = byClaim.get(row.claim)!
    if (!runs.has(row.run)) runs.set(row.run, { events: [], deps: new Set() })
    const g = runs.get(row.run)!
    if (row.kind === 'corrida') g.events.push(row)
    else g.deps.add(row.ref_id)
  }
  // Los ciclos se rechazan al registrar. Un grupo puede necesitar varios hechos.
  const valid = new Map<string, Row[]>()
  function evaluate(key: string): Row[] {
    if (!valid.has(key)) {
      const live: Row[] = []
      for (const group of byClaim.get(key)!.values()) {
        if ([...group.deps].every((d) => evaluate(d).length)) live.push(...group.events)
        else for (const event of group.events) disabled.add(event.id)
      }
      valid.set(key, live)
    }
    return valid.get(key)!
  }
  for (const key of byClaim.keys()) evaluate(key)
  return { valid, disabled }
}
export function active(s: Scope) {
  return s.all("SELECT * FROM retractions WHERE system_id=:s AND status='aplicada'")
}
export function recompute(s: Scope) {
  const actions = active(s)
  const { valid, disabled } = groups(s, actions)
  const entities = new Map(
    s.all('SELECT key,suspect FROM entities WHERE system_id=:s').map((e) => [e.key, e.suspect]),
  )
  const claims = s.all('SELECT * FROM claims WHERE system_id=:s ORDER BY id')
  for (const c of claims) {
    const key = c.id,
      live = valid.get(key) ?? []
    const body = live.find((p) => p.body)?.body
    const last = live.sort((a, b) => b.rev - a.rev || b.at - a.at)[0]
    c.rev = last?.rev ?? c.rev
    c.revoked = Number(!last)
    s.run(
      `UPDATE claims SET suspect=?,body=?,revoked=?,rev=coalesce(?,rev),at=coalesce(?,at)
      WHERE system_id=:s AND id=?`,
      Number(
        entities.get(c.entity) || live.some((p) => p.suspect) || suspect(c.effect) || (!last && c.suspect),
      ),
      last ? (body ?? null) : c.body,
      c.revoked,
      last?.rev ?? null,
      last?.at ?? null,
      key,
    )
  }
  s.run('UPDATE support SET revoked=0 WHERE system_id=:s AND revoked=1')
  for (const k of disabled) s.run('UPDATE support SET revoked=1 WHERE system_id=:s AND id=?', k)
  for (const table of ['events', 'work_items']) {
    s.run(`UPDATE ${table} SET revoked=EXISTS(SELECT 1 FROM retractions t WHERE t.system_id=:s
      AND t.status='aplicada' AND t.target=${table}.run AND (t.epoch IS NULL OR t.epoch=${table}.epoch))
      WHERE system_id=:s`)
  }
  rebuildDisputes(s, claims)
}

// Los valores se comparan una vez restaurados los respaldos y su revisión.
// Un cierre explícito impide reabrir un contradicts ya resuelto.
function rebuildDisputes(s: Scope, claims: Row[]) {
  const objections = new Set<string>(),
    previous = new Map<string, string>(),
    linked = new Map<string, string>()
  for (const e of s.all(`SELECT ref,kind,payload,revoked FROM events WHERE system_id=:s
   AND kind IN ('contradicts','resuelta','conflicto') ORDER BY rowid`)) {
    const group = JSON.parse(e.payload).group
    if (group) previous.set(e.ref, group)
    if (e.revoked) continue
    if (e.kind === 'conflicto') linked.set(e.ref, group)
    if (e.kind === 'resuelta') {
      objections.delete(e.ref)
      linked.delete(e.ref)
    }
    if (e.kind === 'contradicts') objections.add(e.ref)
  }
  const buckets = new Map<string, Row[]>()
  for (const c of claims) {
    if (c.revoked || c.discarded) continue
    const key = json([c.env, c.entity, c.property, c.plane, c.scope, c.property === 'nota' ? c.id : null])
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key)!.push(c)
  }
  const current = new Map<string, string>()
  const used = new Set<string>()
  for (const rows of buckets.values()) {
    // Una confirmación puede promover solo un miembro de una disputa a
    // otra revisión. La oposición registrada sigue activa hasta su resolución.
    const first = new Map<string, string>(),
      collisions = new Set<string>()
    const keys = (c: Row) => [
      'rev:' + (c.plane === 'observado' ? c.rev : '*'),
      ...(linked.has(c.id) ? [linked.get(c.id)!] : []),
    ]
    for (const c of rows)
      for (const k of keys(c)) {
        if (!first.has(k)) first.set(k, c.value)
        else if (first.get(k) !== c.value) collisions.add(k)
      }
    const affected = rows.filter((c) => objections.has(c.id) || keys(c).some((k) => collisions.has(k)))
    if (!affected.length) continue
    const group =
      affected.map((c) => c.dispute ?? previous.get(c.id)).find((g) => g && !used.has(g)) ?? id('g')
    used.add(group)
    for (const c of affected) current.set(c.id, group)
  }
  for (const c of claims) {
    const group = current.get(c.id) ?? null
    if (c.dispute !== group) s.run('UPDATE claims SET dispute=? WHERE system_id=:s AND id=?', group, c.id)
  }
}
function targetRows(s: Scope, target: string) {
  // §7. La ruta E0 pertenece al evento. No añade otro tipo de grupo.
  if (target.startsWith('p_')) {
    const p = s.get('support', target)
    need(p.evidence !== 'null', 'evento de respaldo con evidencia E0')
    return [p]
  }
  const run = target.startsWith('r_')
  s.get(run ? 'runs' : 'claims', target)
  if (!run) return s.all('SELECT run,epoch FROM support WHERE system_id=:s AND claim=? AND revoked=0', target)
  return ['support', 'events', 'work_items'].flatMap((table) =>
    s.all('SELECT DISTINCT run,epoch FROM ' + table + ' WHERE system_id=:s AND run=? AND revoked=0', target),
  )
}

function impact(s: Scope, target: string, action?: Row) {
  const actions = active(s)
  if (action) actions.push(action)
  const { valid } = groups(s, actions)
  const rows = s.all(
    `WITH RECURSIVE affected(k) AS (
   SELECT claim FROM support WHERE system_id=:s AND revoked=0 AND ? IN (claim,run,id)
   UNION SELECT d.claim_id FROM affected a JOIN claim_support d ON d.system_id=:s
     AND d.kind='afirmación' AND d.ref_id=a.k
     JOIN support p ON p.system_id=:s AND p.id=d.event AND p.revoked=0)
   SELECT id FROM claims WHERE system_id=:s AND id IN affected AND discarded IS NULL AND revoked=0 ORDER BY id`,
    target,
  )
  const descartadas: string[] = [],
    sobreviven: string[] = []
  for (const { id } of rows) (valid.get(id)?.length ? sobreviven : descartadas).push(id)
  return { descartadas, sobreviven }
}

export function preview(s: Scope, a: Row) {
  const target = str(a.target, 'target'),
    rows = targetRows(s, target)
  const r =
    a.run_id && s.one('SELECT id,epoch,proof,expires,closed FROM runs WHERE system_id=:s AND id=?', a.run_id)
  // Solo describe titularidad de la época. La caducidad se comprueba al escribir.
  const holder = r && !r.closed && r.expires > 0 && a.lease_token && hash(a.lease_token) === r.proof
  const own = (p: Row) => holder && p.run === r.id && p.epoch === r.epoch
  const partial = holder && (target === r.id || rows.some(own))
  const request = !partial || rows.some((p) => !own(p))
  return {
    ...impact(s, target, { target, run: null, epoch: null }),
    solicitud: request,
    alcance_propio: partial ? impact(s, target, { target, run: r.id, epoch: r.epoch }) : null,
    ...(partial ? { aplicable_con_lease_vigente_hasta: r.expires } : {}),
  }
}

export function retract(s: Scope, r: Row, a: Row) {
  const target = str(a.target, 'target')
  const rows = targetRows(s, target)
  const own = (p: Row) => p.run === r.id && p.epoch === r.epoch
  const apply = a.op !== 'request' && (rows.some(own) || target === r.id)
  const request = a.op === 'request' || !apply || rows.some((p) => !own(p))
  const result: Row = {
    ...impact(s, target, apply ? { target, run: r.id, epoch: r.epoch } : undefined),
    solicitud: request,
  }
  const reason = request
    ? str(a.reason, 'reason para solicitud', 500)
    : a.reason
      ? str(a.reason, 'reason', 500)
      : ''
  if (request)
    need(
      s.one('SELECT count(*) n FROM retractions WHERE system_id=:s AND run=? AND epoch IS NULL', r.id)!.n < 5,
      'máximo 5 solicitudes por corrida',
    )
  for (const status of [apply ? 'aplicada' : '', request ? 'pendiente' : ''].filter(Boolean)) {
    const key = id('rt')
    s.run(
      "INSERT INTO retractions VALUES(:s,?,?,?,?,?,?,?,?,'ninguna',NULL)",
      key,
      target,
      r.id,
      status === 'aplicada' ? r.epoch : null,
      status,
      reason,
      suspect(reason),
      s.now,
    )
    result[status] = key
  }
  if (apply) recompute(s)
  return result
}

export function decide(s: Scope, restore: boolean, key: string, reason?: string) {
  if (key.startsWith('rt_')) {
    const t = s.get('retractions', key)
    need(
      restore ? t.status !== 'restaurada' : t.status === 'pendiente',
      'solicitud pendiente o revocación restaurable',
    )
    s.run(
      "UPDATE retractions SET status=?,authority='propietario',changed=? WHERE system_id=:s AND id=?",
      restore ? 'restaurada' : 'aplicada',
      s.now,
      key,
    )
  } else {
    need(!restore, 'id de revocación para restore')
    targetRows(s, key)
    const target = key
    key = id('rt')
    s.run(
      "INSERT INTO retractions VALUES(:s,?,?,NULL,NULL,'aplicada',?,0,?,'propietario',NULL)",
      key,
      target,
      str(reason, 'reason', 500),
      s.now,
    )
  }
  recompute(s)
  return key
}
