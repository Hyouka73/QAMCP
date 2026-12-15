import { type Row, Scope, data, json, list, need, scope, str, suspect } from './core.js'

export function select(s: Scope, env: Row, a: Row, maxAge: number, detail = false) {
  const sc = scope(a.scope)
  const keys = a.entities ? list(a.entities, 'entities').map((k) => str(k, 'entity')) : []
  const kinds = a.kinds ? list(a.kinds, 'kinds').map((k) => str(k, 'kind')) : []
  const terms = a.query ? str(a.query, 'query').match(/[\p{L}\p{N}_]+/gu) : []
  need(!a.query || terms?.length, 'query con palabras')
  const match = terms!.map((t) => '"' + t + '"').join(' AND ')
  const rank = match ? 'search.rank' : '0.0'
  const join = match ? 'JOIN search ON search.rowid=f.rid AND search MATCH ?' : ''
  const applicable = Object.keys(sc)
    .map((k) => `(? IN ('*','desconocido') OR json_extract(c.scope,'$.${k}') IN ('*','desconocido',?))`)
    .join(' AND ')
  const rows = s.all(
    `WITH RECURSIVE
    filtered AS MATERIALIZED (
      SELECT c.rowid rid,c.* FROM claims c WHERE c.system_id=:s
      AND (? OR c.env=? OR NOT EXISTS(SELECT 1 FROM claims local WHERE local.system_id=:s AND local.env=?
        AND local.entity=c.entity AND local.property=c.property AND local.plane=c.plane AND local.scope=c.scope
        AND local.revoked=0 AND local.discarded IS NULL AND local.suspect=0))
      AND ${applicable} AND (? OR (c.revoked=0 AND c.discarded IS NULL)) AND (? OR c.suspect=0)
    ), roots(k) AS (SELECT value FROM json_each(?)),
    tree(k) AS (SELECT k FROM roots UNION SELECT e.key FROM entities e JOIN tree t ON e.parent=t.k WHERE e.system_id=:s),
    hits AS MATERIALIZED (
      SELECT f.*, f.entity IN roots exact, ${rank} score FROM filtered f ${join}
      WHERE (?=0 OR f.entity IN tree) AND (?=0 OR f.plane IN (SELECT value FROM json_each(?))
        OR f.property IN (SELECT value FROM json_each(?)))
    ), selected AS (
      SELECT * FROM hits UNION ALL SELECT f.*,f.entity IN roots,0 FROM filtered f
      WHERE f.dispute IN (SELECT dispute FROM hits WHERE dispute IS NOT NULL)
        AND NOT EXISTS(SELECT 1 FROM hits h WHERE h.id=f.id)
    )
    SELECT t.*,
    (SELECT count(DISTINCT p.run) FROM support p WHERE p.system_id=:s AND p.claim=t.id AND p.revoked=0) n,
    EXISTS(SELECT 1 FROM retractions q WHERE q.system_id=:s AND q.status='pendiente' AND
      (q.target=t.id OR EXISTS(SELECT 1 FROM support p WHERE p.system_id=:s AND p.claim=t.id AND q.target IN (p.run,p.id)))) questioned,
    NOT EXISTS(SELECT 1 FROM support g WHERE g.system_id=:s AND g.claim=t.id AND g.revoked=0
      AND NOT EXISTS(SELECT 1 FROM support p JOIN claim_support d ON d.system_id=:s AND d.event=p.id
        JOIN claims b ON b.system_id=:s AND b.id=d.ref_id WHERE p.system_id=:s AND p.claim=g.claim
        AND p.run=g.run AND p.revoked=0 AND d.kind='afirmación' AND b.discarded IN ('sustituida','refutada'))) dependency,
    CASE WHEN t.plane='operativo' THEN (SELECT json_group_array(json(payload)) FROM events e
      WHERE e.system_id=:s AND e.ref=t.id AND e.kind='strategy_outcome' AND e.revoked=0 AND e.suspect=0
      AND e.rowid IN (SELECT max(z.rowid) FROM events z WHERE z.system_id=:s AND z.ref=t.id AND z.kind='strategy_outcome'
      AND z.revoked=0 AND z.suspect=0 GROUP BY json_extract(z.payload,'$.result'))) END outcomes,
    EXISTS(SELECT 1 FROM filtered b WHERE b.entity=t.entity AND b.property=t.property AND b.env=t.env
      AND b.scope=t.scope AND b.value<>t.value AND b.plane<>t.plane AND b.plane IN ('observado','declarado')
      AND t.plane IN ('observado','declarado') AND b.property<>'nota' AND b.discarded IS NULL AND b.revoked=0) discrepancy
    FROM selected t ORDER BY exact DESC, score, t.at DESC,t.id`,
    Number(detail),
    env.env,
    env.env,
    ...Object.values(sc).flatMap((v) => [v, v]),
    Number(!!a.include_discarded),
    Number(detail),
    json(keys),
    ...(match ? [match] : []),
    keys.length,
    kinds.length,
    json(kinds),
    json(kinds),
  )
  const specifics = new Set<string>()
  for (const c of rows) {
    const causes = []
    if (c.dependency) causes.push('dependencia')
    if (c.questioned) causes.push('cuestionada')
    if (c.env !== env.env) causes.push('otro_entorno')
    else if (c.rev < env.rev) causes.push('revisión')
    else if (!env.rev && s.now - c.at > maxAge) causes.push('antigüedad')
    c.cause = causes.join(', ')
    c.discard = c.revoked ? 'revocada' : c.discarded
    c.state = c.discard ? 'descartada' : c.cause ? 'por_revalidar' : 'vigente'
    c.specificity = 0
    c.topic = json([c.env, c.entity, c.property, c.plane])
    for (const [key, v] of Object.entries(JSON.parse(c.scope))) {
      if (v !== '*' && v !== 'desconocido') {
        c.specificity++
        specifics.add(c.topic + key)
      }
    }
  }
  for (const c of rows) {
    c.unclear = Object.entries(JSON.parse(c.scope)).some(
      ([k, v]) => v === '*' && ['*', 'desconocido'].includes(sc[k]) && specifics.has(c.topic + k),
    )
    c.urgent = Number(Boolean(c.dependency || c.questioned))
  }
  // El SQL ya ordenó por coincidencia, BM25 y fecha. Permutar únicamente
  // posiciones del mismo tema evita un comparador no transitivo entre temas.
  rows.sort((x, y) => y.urgent - x.urgent)
  const slots = new Map<string, number[]>()
  rows.forEach((c, i) => {
    const key = c.urgent + c.topic
    if (!slots.has(key)) slots.set(key, [])
    slots.get(key)!.push(i)
  })
  for (const indices of slots.values()) {
    if (indices.length < 2) continue
    const sorted = indices.map((i) => rows[i]).sort((x, y) => y.specificity - x.specificity)
    indices.forEach((i, j) => (rows[i] = sorted[j]))
  }
  return rows
}

export function line(c: Row) {
  const status = [
    c.state,
    c.discard || c.cause,
    c.dispute ? 'en_disputa ' + c.dispute : '',
    c.discrepancy ? 'discrepancia' : '',
    c.unclear ? 'indeterminado' : '',
    c.suspect ? 'sospecha_instrucción' : '',
  ]
    .filter(Boolean)
    .join(' ')
  const effect = c.effect
    ? ' pista no verificada · efecto ' +
      data(c.effect) +
      ' sin autoridad' +
      JSON.parse(c.outcomes)
        .map(
          (o: Row) =>
            ' | ' +
            o.result +
            ' rev ' +
            (o.rev || 'desconocida') +
            (o.failure_class ? ' failure_class ' + data(o.failure_class) : ''),
        )
        .join('')
    : ''
  return `${c.id} | ${c.plane} | ${data(c.entity)} · ${c.property} = ${data(JSON.parse(c.value))} | ${data(JSON.parse(c.scope))} | ${suspect(c.env) ? 'sospecha_instrucción' : data(c.env)} rev ${c.rev || 'desconocida'} | ${c.n} respaldos | E0 | ${status}${effect}`
}
