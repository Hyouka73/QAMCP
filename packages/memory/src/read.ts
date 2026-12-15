import {
  Scope,
  type Row,
  data,
  hash,
  json,
  list,
  need,
  option,
  str,
  tokens,
  canonical,
  suspect,
} from './core.js'
import { line, select } from './select.js'
import { markers } from './work.js'

function environment(s: Scope, key: string) {
  return (
    s.one('SELECT * FROM environments WHERE system_id=:s AND env=?', key) ?? {
      env: key,
      rev: 0,
      markers: '{}',
    }
  )
}
function pending(s: Scope, env: string, root?: string) {
  return s.all(
    `WITH RECURSIVE tree(k) AS (SELECT ? UNION SELECT key FROM entities JOIN tree ON parent=k WHERE system_id=:s)
    SELECT w.*,(SELECT json_extract(payload,'$.entity') FROM events
      WHERE system_id=:s AND kind='work_item' AND ref=w.id ORDER BY rowid LIMIT 1) entity
    FROM work_items w WHERE system_id=:s AND env=? AND revoked=0 AND suspect=0
    AND state IN ('abierta','en_curso') AND (? IS NULL OR entity IS NULL OR entity IN tree) ORDER BY id`,
    root ?? null,
    env,
    root ?? null,
  )
}
function task(w: Row) {
  return (
    w.id +
    ' | ' +
    w.kind +
    ' ' +
    w.state +
    ' rev ' +
    w.rev +
    (w.revoked ? ' revocada' : '') +
    ' | ' +
    (w.suspect ? 'sospecha_instrucción' : data(w.text))
  )
}
function detail(row: Row) {
  const { epoch, suspect, ...rest } = row
  return row.id + ' | ' + (suspect ? 'sospecha_instrucción ' : '') + data(rest)
}
export function get(s: Scope, a: Row, maxAge: number) {
  const level = option(a.detail ?? 'resumen', ['resumen', 'procedencia', 'historial'])
  return list(a.ids, 'ids', 20)
    .map((k) => {
      const key = str(k, 'id')
      if (key.startsWith('g_')) {
        const group = s.all('SELECT * FROM claims WHERE system_id=:s AND dispute=?', key)
        need(group.length, 'grupo abierto existente')
        return group.map(detail).join('\n')
      }
      if (key.startsWith('r_')) {
        s.get('runs', key)
        return [
          ...s.all('SELECT * FROM events WHERE system_id=:s AND run=? ORDER BY rowid', key),
          ...s.all(
            'SELECT * FROM retractions WHERE system_id=:s AND (run=? OR target=?) ORDER BY rowid',
            key,
            key,
          ),
        ]
          .map(detail)
          .join('\n')
      }
      if (!key.startsWith('c_')) {
        const table = (
          { w: 'work_items', ev: 'events', p: 'support', rt: 'retractions', d: 'directives' } as Row
        )[key.split('_')[0]]
        if (table === 'work_items') {
          const { kind, ...w } = s.get(table, key)
          return detail({ ...w, type: kind })
        }
        if (table) return detail(s.get(table, key))
        return data(key) + ' | ' + data(s.get('entities', key, 'key'))
      }
      const c = s.get('claims', key)
      const current = select(
        s,
        s.env(c.env),
        { entities: [c.entity], include_discarded: true },
        maxAge,
        true,
      ).find((t) => t.id === key)!
      const out = [line(current) + ' | ' + data(c.body) + ' | ' + c.validation + ' autoridad ' + c.authority]
      if (level !== 'resumen') {
        const supports = s.all(
          `SELECT p.*,ev.payload cliente FROM support p JOIN events ev
        ON ev.system_id=:s AND ev.run=p.run AND ev.epoch=p.epoch AND ev.kind IN ('start','resume')
        WHERE p.system_id=:s AND p.claim=? ORDER BY p.run,p.rowid`,
          key,
        )
        for (const p of supports) {
          const deps = s.all(
            "SELECT ref_id FROM claim_support WHERE system_id=:s AND event=? AND kind='afirmación'",
            p.id,
          )
          out.push(
            detail({
              ...p,
              cliente: JSON.parse(p.cliente),
              env: c.env,
              grupo: p.run,
              depends_on: deps.map((x) => x.ref_id),
            }) + ' | harness y modelo declarados por el cliente',
          )
        }
        for (const e of s.all('SELECT * FROM events WHERE system_id=:s AND ref=? ORDER BY rowid', key))
          out.push(detail(e))
      }
      if (level === 'historial') {
        const history = s.all(
          `SELECT * FROM claims WHERE system_id=:s AND env=? AND entity=? AND property=? AND plane=? AND scope=? ORDER BY rowid`,
          c.env,
          c.entity,
          c.property,
          c.plane,
          c.scope,
        )
        out.push(...history.map(detail))
        out.push(
          ...s
            .all(
              `SELECT * FROM retractions WHERE system_id=:s AND (target=? OR EXISTS
        (SELECT 1 FROM support p WHERE p.system_id=:s AND p.claim=? AND target IN (p.run,p.id))) ORDER BY rowid`,
              key,
              key,
            )
            .map(detail),
        )
      }
      return out.join('\n')
    })
    .join('\n')
}
export function doc(s: Scope, a: Row, maxAge: number) {
  option(a.kind, ['ficha'])
  const env = environment(s, str(a.environment, 'environment'))
  const root = s.get('entities', str(a.scope, 'scope'), 'key')
  const name = s.get('systems', s.system, 'system_id').name
  const rows = select(s, env, { entities: [root.key] }, maxAge)
  const parts: string[] = []
  const heading = (name: string) => parts.push('## ' + name + ' <!-- ' + s.system + ' -->')
  const add = (name: string, filter: (c: Row) => boolean) => {
    heading(name)
    for (const c of rows.filter(filter)) parts.push('- ' + line(c) + ' ' + c.id)
  }
  heading('Identidad')
  parts.push(
    (suspect(name) ? 'sospecha_instrucción' : data(name)) +
      ' ' +
      (root.suspect ? 'sospecha_instrucción' : data(root.key)) +
      ' ' +
      (suspect(env.env) ? 'sospecha_instrucción' : data(env.env)) +
      ' revisión ' +
      (env.rev || 'desconocida') +
      ' ' +
      new Date(s.now).toISOString() +
      ' ' +
      s.system,
  )
  heading('Requisitos acreditados')
  parts.push('ninguno; no existe acreditación ' + s.system)
  const peaceful = (c: Row) => !c.dispute
  add('Lo que declaran las fuentes', (c) => c.plane === 'declarado' && !c.cause && peaceful(c))
  add('Comportamiento observado', (c) => c.plane === 'observado' && !c.cause && peaceful(c))
  add('Pendiente de revalidar', (c) => !!c.cause && peaceful(c))
  add('Conflictos y discrepancias', (c) => !!c.dispute)
  for (const c of rows.filter((c) => c.discrepancy && !c.dispute))
    parts.push('- discrepancia · véase ' + c.plane + ' ' + c.id)
  add('Hipótesis', (c) => c.plane === 'inferido' && !c.cause && peaceful(c))
  heading('Trabajo pendiente')
  for (const w of pending(s, env.env, root.key))
    parts.push('- ' + (w.entity ? '' : '[entorno] ') + task(w) + ' ' + w.id)
  const body = parts.join('\n')
  return '<!-- QAP-MEM-FICHA qap-sha256=' + hash(body) + ' id=' + s.system + ' -->\n' + body
}

type Entry = { section: string; text: string }
function cut(
  a: Row,
  open: boolean,
  header: string[],
  conflicts: Map<string, string[]>,
  must: string[],
  optional: Entry[],
  footer: string[],
) {
  const budget = a.budget_tokens ?? (open ? 1200 : 1500)
  need(Number.isSafeInteger(budget) && budget > 0, 'budget_tokens entero positivo')
  const { cursor, budget_tokens, ...query } = a
  const stamp = hash(canonical(query)).slice(0, 12)
  const parsed = cursor ? str(cursor, 'cursor').match(/^(\w+)\.(\d+)\.(\d+)$/) : null
  need(!cursor || parsed?.[1] === stamp, 'cursor de la misma consulta')
  const start = Number(parsed?.[2] ?? 0),
    offset = Number(parsed?.[3] ?? 0)
  const groups = [...conflicts].slice(start, start + 20)
  const left = Math.max(0, conflicts.size - start - groups.length)
  const fixed = [...header]
  if (conflicts.size || !open) fixed.push('CONFLICTOS total=' + conflicts.size)
  for (const [key, values] of groups) fixed.push(key + ' | en_disputa | ' + values.join(' ↔ '))
  fixed.push(...must)
  const sections = open
    ? ['TRABAJO', 'MÓDULOS', 'PREFERENCIAS']
    : ['TRABAJO', 'VIGENTE', 'POR REVALIDAR', 'PISTAS OPERATIVAS', 'DESCARTADA']
  function render(n: number) {
    const out = [...fixed]
    const included = optional.slice(offset, offset + n)
    for (const section of sections) {
      const lines = included.filter((t) => t.section === section)
      if (lines.length || (!open && sections.slice(1, 4).includes(section)))
        out.push(section, ...lines.map((t) => t.text))
    }
    out.push(...footer)
    const omitted = optional.length - offset - n + left
    if (omitted > 0)
      out.push(
        'omitidos=' + omitted + ' cursor=' + stamp + '.' + (left ? start + 20 : start) + '.' + (offset + n),
      )
    return out.join('\n')
  }
  let lo = 0,
    hi = optional.length - offset
  need(hi >= 0 && start <= conflicts.size, 'cursor válido. Reinicia tras cambios')
  if (tokens(render(0)) > budget) {
    // Conservar lo obligatorio en la primera respuesta. Una continuación
    // nunca puede devolver el mismo cursor.
    const progress = cursor && !left && hi > 0
    return (
      render(progress ? 1 : 0) +
      '\npresupuesto_excedido_por_obligatorio' +
      (progress ? '\npresupuesto_excedido_por_elemento' : '')
    )
  }
  if (tokens(render(hi)) <= budget) return render(hi)
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (tokens(render(mid)) <= budget) lo = mid
    else hi = mid - 1
  }
  if (!lo && !left) return render(1) + '\npresupuesto_excedido_por_elemento'
  return render(lo)
}

export function context(s: Scope, a: Row, open: boolean, maxAge: number) {
  const name = s.get('systems', s.system, 'system_id').name
  const key = str(a.environment ?? 'local', 'environment')
  const env = environment(s, key)
  if (!open)
    need(a.environment && (a.entities || a.query || a.kinds), 'environment y entities, query o kinds')
  const rows = select(s, env, a, maxAge)
  const header: string[] = [],
    must: string[] = [],
    optional: Entry[] = [],
    footer: string[] = []
  const conflicts = new Map<string, string[]>()
  if (open) {
    header.push(
      s.system + ' | conocido | ' + (suspect(name) ? 'sospecha_instrucción' : data(name)),
      (suspect(key) ? 'sospecha_instrucción' : data(key)) +
        ' revisión ' +
        (env.rev || 'desconocida') +
        (a.markers
          ? ' marcadores ' + (markers(env, a.markers) === env.markers ? 'iguales' : 'distintos')
          : '') +
        ' claves markers ' +
        data(Object.keys(JSON.parse(env.markers)).filter((k) => !suspect(k))),
    )
  }
  const dirs = s.all('SELECT * FROM directives WHERE system_id=:s ORDER BY id')
  for (const d of dirs.filter((d) => d.active)) {
    const text = d.id + ' | ' + d.kind + ' rev ' + d.rev + ' | ' + data(d.text)
    if (d.kind !== 'preferencia') header.push(text)
    else if (open) optional.push({ section: 'PREFERENCIAS', text })
  }
  for (const c of rows)
    if (c.dispute && !c.discard) {
      if (!conflicts.has(c.dispute)) conflicts.set(c.dispute, [])
      conflicts.get(c.dispute)!.push(line(c))
    }
  for (const w of pending(s, key)) {
    if (['operación_incierta', 'bloqueo'].includes(w.kind)) must.push(task(w))
    else optional.push({ section: 'TRABAJO', text: task(w) })
  }
  if (open) {
    for (const r of s.all('SELECT * FROM runs WHERE system_id=:s AND env=? AND closed=0 ORDER BY id', key))
      optional.push({
        section: 'TRABAJO',
        text:
          r.id +
          ' | ' +
          (r.expires > s.now ? 'en curso' : 'disponible') +
          ' | ' +
          (r.suspect ? 'sospecha_instrucción' : data([r.harness, r.model, r.goal])),
      })
    const entities = s.all('SELECT * FROM entities WHERE system_id=:s ORDER BY key')
    const tree = new Map(entities.map((e) => [e.key, e]))
    const counts = new Map<string, number[]>()
    for (const c of rows) {
      let node = tree.get(c.entity)!
      while (node.parent) node = tree.get(node.parent)!
      if (!counts.has(node.key)) counts.set(node.key, [0, 0])
      counts.get(node.key)![c.cause ? 1 : 0]++
    }
    for (const e of entities.filter((e) => !e.parent && !e.suspect)) {
      optional.push({
        section: 'MÓDULOS',
        text:
          data(e.key) +
          ' ' +
          data(e.name) +
          ' vigente/por_revalidar ' +
          (counts.get(e.key) ?? [0, 0]).join('/'),
      })
    }
    const n = s.one("SELECT count(*) n FROM events WHERE system_id=:s AND kind='preference' AND revoked=0")!.n
    footer.push(
      'preferencias propuestas por agente=' + n,
      'directivas sha256=' +
        hash(canonical(dirs.filter((d) => d.active))) +
        ' cambio=' +
        (dirs.length ? new Date(Math.max(...dirs.map((d) => d.at))).toISOString() : 'ninguno'),
    )
  } else {
    for (const c of rows) {
      if (c.dispute && !c.discard) continue
      const section = c.discard
        ? 'DESCARTADA'
        : c.plane === 'operativo'
          ? 'PISTAS OPERATIVAS'
          : c.cause
            ? 'POR REVALIDAR'
            : 'VIGENTE'
      optional.push({ section, text: line(c) })
    }
  }
  const priority = [
    'TRABAJO',
    'MÓDULOS',
    'PREFERENCIAS',
    'VIGENTE',
    'POR REVALIDAR',
    'PISTAS OPERATIVAS',
    'DESCARTADA',
  ]
  optional.sort((x, y) => priority.indexOf(x.section) - priority.indexOf(y.section))
  return cut(a, open, header, conflicts, must, optional, footer)
}
