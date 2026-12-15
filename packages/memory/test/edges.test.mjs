import test from 'node:test'
import assert from 'node:assert/strict'
import { setup, claim, confirm, create } from './helpers.mjs'

test('A4 trabajo condicional y reconciliación explícita aun tras finish', (t) => {
  const { work, r, start, open, get } = setup(t)
  const key = work(r, 'fin', {
    op: 'finish',
    work_items: [{ type: 'operación_incierta', text: 'verificar' }],
  }).items[0].split(' ')[0]
  const b = start()
  const update = (x) => work(b, 'continúo', { work_items: [{ id: key, rev: 1, state: 'hecha', ...x }] })
  assert.throws(() => update({}), /reconciliation/)
  assert.match(open(), /verificar/)
  update({ reconciliation: 'efecto comprobado' })
  assert.throws(() => update({ reconciliation: 'tarde' }), /rev/)
  assert.match(get(key), /efecto comprobado/)
  assert.doesNotMatch(open(), /operación_incierta/)
})
test('A5 fallo por elemento aislado incluso tras preparar un conflicto, límites y ciclos', (t) => {
  const { add, r, rem, recall, db } = setup(t)
  const k = add(r, claim('primera'))
  const out = rem(
    r,
    claim('inválida', { locator: '' }),
    claim('correcta', { body: 'x'.repeat(400), property: 'nota' }),
    claim('larga', { body: 'a'.repeat(401) }),
    claim('primera', { depends_on: [k] }),
  )
  assert.equal(out.match(/rechazada/g).length, 3)
  assert.match(recall(), /correcta/)
  assert.doesNotMatch(recall(), /inválida|en_disputa|larga/)
  assert.throws(() => rem(r, ...Array(51).fill(claim())), /50/)
  assert.equal(db.prepare('select count(*) n from support').get().n, 2)
})
test('A8 A9 antigüedad sin marcadores y lecturas sin escrituras de dominio', (t) => {
  const { db, add, r, open, get, recall, doc } = setup(t)
  const k = add(r, claim())
  db.exec('UPDATE claims SET at=0')
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name<>'retrieval_log' AND name NOT LIKE 'search%'",
    )
    .all()
  assert.ok(tables.length > 10)
  for (const { name } of tables)
    for (const event of ['UPDATE', 'INSERT', 'DELETE']) {
      db.exec(
        `CREATE TRIGGER deny_${name}_${event} BEFORE ${event} ON ${name} BEGIN SELECT RAISE(ABORT,'escritura en lectura'); END`,
      )
    }
  open()
  get(k)
  doc()
  assert.match(recall(), /antigüedad/)
  assert.equal(db.prepare('select count(*) n from retrieval_log').get().n, 3)
})
test('A14 alternativa íntegra conserva el grupo correcto tras perder una dependencia', (t) => {
  const { r, add, start, admin, recall } = setup(t)
  const a = add(r, claim('base'))
  const b = start()
  const d = add(b, claim('dependiente', { property: 'nota', depends_on: [a] }))
  add(b, confirm(d))
  add(start(), confirm(d))
  admin('retract apply', { target: a, reason: 'dato inválido' })
  assert.match(recall(), /dependiente.*1 respaldos/)
})
test('A15 solicitud decidida por propietario y restauración. Trabajo y resultado marcados', (t) => {
  const { r, add, start, admin, work, get, retract, recall } = setup(t)
  const k = add(r, claim('vía', { origin: 'estrategia', efecto: 'lectura' }))
  const e = add(r, { kind: 'strategy_outcome', claim_id: k, result: 'funcionó' })
  const w = work(r, 'registrado', { work_items: [{ type: 'pendiente', text: 'otra tarea' }] }).items[0].split(
    ' ',
  )[0]
  const request = retract(start(), r.run_id, 'request')
  assert.match(recall(), /cuestionada/)
  admin('retract apply', { target: request.pendiente })
  for (const key of [e, w]) assert.match(get(key), /"revoked":1/)
  assert.doesNotMatch(recall(), /vía/)
  admin('retract restore', { target: request.pendiente })
  for (const key of [e, w]) assert.match(get(key), /"revoked":0/)
  assert.match(recall(), /vía/)
})
test('A22b emisión repetible mientras siga vigente y denegada tras toma', (t) => {
  const { w, work } = setup(t)
  const a = create('otro')
  const r = w(a)
  assert.deepEqual(w(a), r)
  work(r, 'cedo', { release: true })
  const b = w({ op: 'resume', system: r.system, run_id: r.run_id })
  assert.notEqual(b.lease_token, r.lease_token)
  assert.throws(() => w(a), /emisión vigente/)
  assert.throws(() => w({ ...a, op_id: 'predecible' }), /UUID/)
})

test('A15 revocar el evento con evidencia E0 preserva grupos independientes', (t) => {
  const { r, add, get, recall, retract, start, admin } = setup(t)
  const k = add(r, claim('adjunto', { evidence: { path: 'local', sha256: '1'.repeat(64) } }))
  const target = get(k).match(/^p_[a-f0-9]+/m)[0]
  const preview = retract(r, target, 'preview')
  assert.deepEqual(preview.descartadas, [k])
  const result = retract(r, target)
  assert.deepEqual(result.descartadas, preview.descartadas)
  assert.match(get(k), /descartada revocada/)
  admin('retract restore', { target: result.aplicada })
  add(start(), confirm(k))
  assert.deepEqual(retract(r, target).descartadas, [])
  assert.match(recall(), /adjunto.*1 respaldos/)
})
