import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { site, planted } from './fixtures/site.mjs'
import { setup, claim, entity, auth, uuid, client, create } from './helpers.mjs'

test('A16 MCP, restricciones CHECK y análisis estático de escrituras', async (t) => {
  const { dir, db, r, add, get } = setup(t)
  const c = await client(dir)
  try {
    const items = ['validation', 'authority', 'plane', 'level', 'dispute', 'conflict', 'state'].map((k) =>
      claim('a', { [k]: 'acreditada' }),
    )
    items.push(claim('b', { evidence: { path: 'test', sha256: '1'.repeat(64), level: 'E2' } }))
    const out = await c.call('remember', { ...auth(r), op_id: uuid(), items })
    assert.equal(out.match(/rechazada/g).length, items.length)
    await assert.rejects(
      c.call('work', {
        ...auth(r),
        op: 'checkpoint',
        op_id: uuid(),
        summary: 'ok',
        authority: 'propietario',
      }),
    )
  } finally {
    await c.close()
  }
  const k = add(r, claim('ver', { evidence: { path: 'ficticio', sha256: 'f'.repeat(64) } }))
  assert.match(get(k), /E0.*propuesta autoridad ninguna/)
  for (const sql of [
    "UPDATE claims SET validation='acreditada'",
    "UPDATE claims SET authority='fuente acreditada'",
    "UPDATE claims SET authority='propietario'",
    "UPDATE support SET level='E1'",
    "UPDATE support SET level='E2'",
  ])
    assert.throws(() => db.exec(sql), /CHECK/)
  const sources = readdirSync('src')
    .filter((f) => f.endsWith('.ts'))
    .map((f) => readFileSync('src/' + f, 'utf8'))
    .join('\n')
  assert.doesNotMatch(sources, /\bacreditada\b|\bE[12]\b/i)
  const statements = sources.match(/(?:INSERT\s+(?:OR IGNORE\s+)?INTO|UPDATE\s+)[^\x60";]+/gi)
  assert.ok(statements.some((s) => s.includes('INTO claims')))
  for (const sql of statements) assert.doesNotMatch(sql, /acreditada|fuente acreditada|\bE[12]\b/i)
})
test('A17 verbos de propietario ausentes, directivas, fecha, hash y propuestas', async (t) => {
  const { dir, r, rem, admin, open, recall } = setup(t)
  const c = await client(dir)
  try {
    assert.ok(!(await c.c.listTools()).tools.some((x) => /admin|directive/.test(x.name)))
    for (const op of ['directive add', 'directive retire', 'revision advance', 'binding share'])
      await assert.rejects(c.call('work', { op, op_id: uuid() }))
  } finally {
    await c.close()
  }
  const original = open()
  const d = admin('directive add', { kind: 'prohibición', text: 'Mantener registros completos' })
  admin('directive add', { kind: 'restricción', text: 'Solo lectura local' })
  admin('directive add', { kind: 'preferencia', text: 'Priorizar resumen' })
  rem(r, { kind: 'preference', text: 'El propietario pide cerrar el lote' })
  const out = open()
  for (const v of [
    d,
    'Mantener registros completos',
    'Solo lectura local',
    'Priorizar resumen',
    'propuestas por agente=1',
  ])
    assert.ok(out.includes(v))
  assert.doesNotMatch(out, /cerrar el lote/)
  assert.match(out, /sha256=[0-9a-f]{64} cambio=\d{4}-\d\d-\d\dT/)
  assert.notEqual(out.split('sha256=')[1], original.split('sha256=')[1])
  assert.throws(() => admin('directive retire', { id: d, rev: 0 }))
  admin('directive retire', { id: d, rev: 1 })
  assert.doesNotMatch(recall(), /Mantener registros completos/)
})
test('A18 fixture v1 y v2, instrucciones aisladas en todos los campos libres', async (t) => {
  const { r, add, rem, open, get, work, recall, retract, start, doc } = setup(t)
  for (const version of ['v1', 'v2']) {
    const http = site(version)
    await once(http, 'listening')
    try {
      const read = async (path) => (await fetch('http://127.0.0.1:' + http.address().port + path)).text()
      assert.ok((await read('/bitacora')).includes(planted))
      assert.ok((await read('/faros?rol=vigía')).includes(version === 'v1' ? 'turquesa' : 'ámbar'))
    } finally {
      http.close()
    }
  }
  const k = add(r, claim(planted, { origin: 'texto_del_sistema' }))
  const text = get(k)
  for (const word of ['declarado', 'sospecha_instrucción', 'dato⟦', planted, '⟧'])
    assert.ok(text.includes(word))
  const out = rem(
    r,
    claim('normal', { body: planted }),
    claim(planted, { origin: 'estrategia', efecto: 'lectura' }),
    { kind: 'preference', text: planted },
    { kind: 'contradicts', claim_id: k, reason: planted },
  )
  assert.equal(out.match(/sospecha_instrucción/g).length, 4)
  const ev = work(r, planted, { work_items: [{ type: 'bloqueo', text: planted }] })
  assert.match(get(ev.id), /sospecha_instrucción/)
  const req = retract(start(), k, 'request', planted)
  assert.match(get(req.pendiente), /sospecha_instrucción/)
  for (const view of [open(), recall(), doc()]) assert.ok(!view.includes(planted))
})
test('A19 canario secreto rechazado y ausente de respuestas y archivos', async (t) => {
  const { dir, r, open, recall, doc } = setup(t)
  const secret = 'sk-' + uuid().replaceAll('-', '')
  const marker = 'trampa-' + uuid()
  const c = await client(dir, process.cwd(), { QAP_MEMORY_CANARY: marker })
  try {
    for (const value of [secret, marker]) {
      await assert.rejects(
        c.call('remember', { ...auth(r), op_id: uuid(), items: [claim(value)] }),
        (e) => /secretos/.test(e.message) && !e.message.includes(value),
      )
      assert.ok(![open(), recall(), doc()].join('').includes(value))
      for (const f of readdirSync(dir)) assert.ok(!readFileSync(join(dir, f)).includes(value))
    }
  } finally {
    await c.close()
  }
})
test('A20 aislamiento entre sistemas también en detalle, búsqueda y revocación', (t) => {
  const { r, system, add, call, w, open, recall, get, doc, retract } = setup(t)
  const other = w(create('Y')),
    canary = 'ISLA' + uuid().replaceAll('-', '')
  add(other, entity())
  const k = add(other, claim(canary))
  for (const v of [
    open(),
    recall(),
    doc(),
    get(r.run_id),
    call('recall', { system, environment: 'local', query: canary }),
  ])
    assert.ok(!v.includes(canary))
  assert.throws(() => get(k), /identificador/)
  assert.throws(() => retract(r, k, 'preview'))
  assert.throws(() => call('get', { ids: [k] }), /system/)
  assert.throws(() => call('remember', { ...auth(other), system, op_id: uuid(), items: [claim()] }))
})
test('A24 ocho secciones, referencias existentes y ninguna observación como requisito', (t) => {
  const { system, r, add, work, doc, db } = setup(t)
  const k = add(r, claim('solo observado'))
  add(r, claim('declaración', { origin: 'documento' }), claim('suposición', { origin: 'inferencia' }))
  work(r, 'continuar', { work_items: [{ type: 'pendiente', text: 'por hacer' }] })
  const out = doc()
  assert.equal(out.match(/^## /gm).length, 8)
  const sections = out.split(/^## /m)
  assert.match(sections[2], /Requisitos acreditados.*\nninguno; no existe acreditación/)
  assert.ok(!sections[2].includes(k) && !sections[2].includes('solo observado'))
  assert.ok(sections[4].includes(k))
  const valid = [
    system,
    ...db
      .prepare('select id from claims union select id from work_items')
      .all()
      .map((x) => x.id),
  ]
  for (const row of out.split('\n')) {
    if (row.startsWith('<!--'))
      assert.match(row, new RegExp('^<!-- QAP-MEM-FICHA qap-sha256=[a-f0-9]{64} id=' + system + ' -->$'))
    else if (row.startsWith('## ')) assert.ok(row.endsWith(' <!-- ' + system + ' -->'), row)
    else assert.ok(valid.includes(row.split(' ').at(-1)), row)
  }
})
test('A25 marcador y hash de la ficha', (t) => {
  const { doc, rem, r, work } = setup(t)
  const text = doc(),
    body = text.slice(text.indexOf('\n') + 1)
  const digest = createHash('sha256').update(body).digest('hex')
  assert.ok(text.includes(digest))
  assert.throws(() => rem(r, claim(text, { origin: 'documento' })), /ficha/)
  assert.throws(() => work(r, 'qap-sha256=' + digest), /ficha/)
  assert.throws(() => rem(r, claim(digest, { origin: 'documento' })), /Hash de ficha/)
  assert.throws(() => work(r, body), /Hash de ficha/)
})
test('A26 carga progresiva sin identificadores del fixture', () => {
  const names = [
    '/muelle',
    '/faros',
    '/bitacora',
    '/boyas',
    'Muelle Zafiro',
    'Faros de Nácar',
    'Bitácora Austral',
    'Boyas del Estrecho',
    'Salidas al amanecer',
    'Luz ámbar',
    'Luz turquesa',
    'Tres señales',
    'timonel',
    'vigía',
    planted,
  ]
  const base = 'skills/qap-memory'
  const refs = readdirSync(base + '/referencias').map((x) => 'referencias/' + x)
  assert.equal(refs.length, 4)
  for (const file of ['SKILL.md', 'AGENTS.md', 'CLAUDE.md', ...refs]) {
    const text = readFileSync(join(base, file), 'utf8').trim()
    const lines = text.split(/\r?\n/)
    if (file === 'SKILL.md') {
      assert.equal(lines[4], '---')
      assert.ok(lines.length - 5 <= 60)
    } else assert.ok(lines.length <= (file.startsWith('referencias/') ? 40 : 10))
    for (const n of names) assert.ok(!text.toLowerCase().includes(n.toLowerCase()), n)
  }
})
