import test from 'node:test'
import assert from 'node:assert/strict'
import { setup, claim, confirm, entity, create } from './helpers.mjs'

test('A2 subárbol, filtros previos y búsqueda por FTS5', (t) => {
  const { add, r, recall, start, admin, system, call } = setup(t)
  add(r, entity('screen:b', 'screen:a'), entity('screen:c'))
  const hit = add(
    r,
    claim('piedra', { entity: 'screen:b', scope: { rol: 'analista', tenant: 'uno', configuración: 'xy' } }),
  )
  add(r, claim('piedra fuera', { entity: 'screen:c' }), claim('piedra privada', { scope: { rol: 'autor' } }))
  const gone = add(r, claim('piedra retirada', { property: 'nota' }))
  admin('retract apply', { target: gone, reason: 'errata' })
  add(
    start('qa'),
    claim('piedra ajena', {
      entity: 'screen:b',
      scope: { rol: 'analista', tenant: 'uno', configuración: 'xy' },
    }),
  )
  const out = recall({ query: 'piedra', scope: { rol: 'analista', tenant: 'uno', configuración: 'xy' } })
  assert.ok(out.includes(hit))
  assert.doesNotMatch(out, /fuera|privada|retirada|ajena/)
  assert.ok(!recall({ scope: { tenant: 'dos' } }).includes(hit))
  assert.ok(!recall({ scope: { configuración: 'z' } }).includes(hit))
  assert.match(
    call('recall', { system, environment: 'local', kinds: ['nota'], include_discarded: true }),
    /descartada revocada/,
  )
})
test('A3 presupuesto, avisos completos y cursor en ambas lecturas', (t) => {
  const { add, r, admin, work, recall, open } = setup(t)
  admin('directive add', { kind: 'prohibición', text: 'no modificar' })
  work(r, 'ok', {
    work_items: [
      { type: 'operación_incierta', text: 'conciliar' },
      { type: 'bloqueo', text: 'pausa' },
    ],
  })
  add(r, claim('azul'), claim('verde'))
  for (let n = 0; n < 25; n++) add(r, entity('screen:r' + n), claim('prueba' + n, { property: 'nota' }))
  for (const fn of [open, recall]) {
    const tiny = fn({ budget_tokens: 1 })
    for (const text of [
      'presupuesto_excedido_por_obligatorio',
      'no modificar',
      'conciliar',
      'pausa',
      'azul',
      'verde',
      'omitidos=',
      'cursor=',
    ])
      assert.ok(tiny.includes(text), text)
    const mid = fn({ budget_tokens: 450 })
    assert.ok(Math.ceil(mid.length / 3) <= 450)
    const next = fn({ cursor: mid.match(/cursor=(\S+)/)[1], budget_tokens: 10000 })
    assert.doesNotMatch(next, /omitidos=/)
    assert.ok(next !== mid)
  }
})
test('A7 vínculos duplicados, prefijo, nombre, ambigüedad y múltiples orígenes', (t) => {
  const { w, admin, call, system } = setup(t)
  const origin = { type: 'web_origin', value: 'http://localhost:4545' }
  const other = { ...origin, value: 'http://localhost:4546' }
  const y = w(create('Y', [origin, other, { ...origin, prefix: '/y' }]))
  assert.throws(() => w(create('Z', [origin])), /vínculo libre/)
  admin('binding share', { binding: origin })
  const find = (url, name) => call('open', { hints: { url, ...(name ? { name } : {}) } })
  const ambiguous = find(origin.value)
  assert.match(ambiguous, /ambiguo/)
  assert.ok(ambiguous.includes(system) && ambiguous.includes(y.system))
  assert.ok(find(origin.value, 'X').startsWith(system))
  assert.ok(find(origin.value + '/y/a').startsWith(y.system))
  assert.ok(find(other.value).startsWith(y.system))
  assert.match(find(origin.value + '/yo'), /ambiguo/)
  assert.equal(call('open', { hints: { name: 'Z' } }), 'desconocido')
})
test('A8 open no escribe y cambios de hash avanzan con info.version constante', (t) => {
  const markers = { 'info.version': '1', hash: 'a' }
  const { open, r, work, db } = setup(t, { markers })
  markers.hash = 'b'
  const changes = () => db.prepare('PRAGMA data_version').get().data_version
  const n = changes()
  assert.match(open({ markers }), /revisión 1 marcadores distintos/)
  assert.equal(changes(), n)
  assert.equal(work(r, 'cambio', { markers }).revision, 2)
  assert.equal(work(r, 'igual', { markers }).revision, 2)
  assert.match(open({ markers }), /revisión 2 marcadores iguales/)
})
test('A9 entorno en clave, confirm y pista de otro entorno', (t) => {
  const { r, start, add, recall, work } = setup(t)
  const k = add(r, claim('uno'))
  work(r, 'actualizar', { markers: { v: '2' } })
  assert.match(recall(), /POR REVALIDAR\n.*por_revalidar revisión/)
  add(r, confirm(k))
  assert.match(recall(), /VIGENTE\n.*uno.*vigente/)
  const qa = start('qa')
  assert.match(recall({ environment: 'qa' }), /uno.*otro_entorno/)
  add(qa, claim('dos'))
  assert.doesNotMatch(recall(), /dos⟧|en_disputa|"dos"/)
  assert.doesNotMatch(recall({ environment: 'qa' }), /uno|en_disputa/)
  assert.match(recall({ environment: 'qa' }), /"dos"/)
})
test('A9b marcadores del agente no sustituyen, el avance del propietario sí', (t) => {
  const { r, add, rem, work, recall, admin, get } = setup(t)
  const k = add(r, claim('primero'))
  work(r, 'cambio', { markers: { v: '2' } })
  assert.match(rem(r, claim('segundo')), /cambio_detectado/)
  assert.match(recall(), /segundo[\s\S]*primero.*por_revalidar revisión/)
  admin('revision advance', { environment: 'local' })
  assert.match(rem(r, claim('tercero')), /cambio_detectado/)
  assert.doesNotMatch(recall(), /primero|segundo/)
  assert.match(get(k), /descartada sustituida/)
})
test('A10 planos, nota, vocabulario y resultado de estrategia', (t) => {
  const { r, rem, add, recall, get } = setup(t)
  for (const [origin, plane] of Object.entries({
    observación: 'observado',
    expectativa: 'esperado',
    inferencia: 'inferido',
    texto_del_sistema: 'declarado',
    documento: 'declarado',
    estrategia: 'operativo',
  })) {
    const k = add(r, claim(plane, { origin, ...(origin === 'estrategia' ? { efecto: 'lectura' } : {}) }))
    assert.ok(recall().includes(k + ' | ' + plane))
    if (plane === 'operativo') {
      add(r, { kind: 'strategy_outcome', claim_id: k, result: 'falló', failure_class: 'demora' })
      assert.match(get(k), /demora/)
    }
  }
  assert.match(rem(r, claim('x', { property: 'inventada' })), /rechazada.*nota.*campos/)
  add(r, claim('x', { property: 'nota' }), claim('y', { property: 'nota' }))
  assert.doesNotMatch(recall(), /en_disputa/)
})
test('A11 el mismo valor agrega respaldo sin duplicar', (t) => {
  const { r, add, rem, start, recall } = setup(t)
  const k = add(r, claim())
  assert.equal(rem(start(), claim()), k + ' | corroborada')
  assert.equal(recall().split('alfa').length, 2)
  assert.match(recall(), /2 respaldos/)
})
test('A12 disputa, dos participantes impedidos, observación independiente refuta', (t) => {
  const { r, add, start, recall, get } = setup(t)
  const b = start(),
    old = add(r, claim('vieja'))
  add(b, claim('nueva'))
  assert.match(recall({ query: 'vieja' }), /en_disputa.*(nueva.*vieja|vieja.*nueva)/)
  for (const run of [r, b]) {
    add(run, claim('nueva'))
    assert.match(recall(), /en_disputa.*(nueva.*vieja|vieja.*nueva)/)
  }
  add(start(), claim('nueva'))
  assert.doesNotMatch(recall(), /vieja|en_disputa/)
  assert.match(get(old), /descartada refutada/)
})
test('A12b específico primero y general indeterminado sin filtro', (t) => {
  const { r, add, recall } = setup(t)
  add(r, claim('especial', { scope: { rol: 'analista' } }), claim('general', { scope: { rol: '*' } }))
  assert.match(recall(), /especial.*\n.*general.*indeterminado/)
  const scoped = recall({ scope: { rol: 'analista' } })
  assert.match(scoped, /especial.*\n.*general/)
  assert.doesNotMatch(scoped, /indeterminado|en_disputa/)
})
test('A13 discrepancia entre planos sin ganador', (t) => {
  const { r, add, recall } = setup(t)
  add(r, claim('uno'), claim('dos', { origin: 'documento' }))
  assert.equal(recall().match(/discrepancia/g).length, 2)
  assert.doesNotMatch(recall(), /en_disputa/)
})
test('A14 grupos alternativos, dependencia transitiva, confirm y restauración', (t) => {
  const { r, add, start, recall, get, admin } = setup(t)
  const b = start(),
    c = start()
  const one = add(r, claim('única')),
    two = add(r, claim('doble', { property: 'nota' }))
  add(b, confirm(two))
  for (let i = 0; i < 3; i++) add(r, confirm(one))
  assert.match(get(one), /1 respaldos/)
  const dep = add(b, claim('derivada', { property: 'nota', depends_on: [one] }))
  add(c, claim('transitiva', { property: 'nota', depends_on: [dep] }))
  const rt = admin('retract apply', { target: r.run_id, reason: 'inválida' })
  assert.match(recall(), /doble/)
  assert.doesNotMatch(recall(), /única|derivada|transitiva/)
  assert.match(get(dep), /descartada revocada/)
  admin('retract restore', { target: rt })
  assert.match(recall(), /transitiva/)
})
test('A14 dependencia sustituida o refutada exige revalidar', (t) => {
  const { r, add, start, recall, admin } = setup(t)
  const a = add(r, claim('vieja'))
  add(r, claim('dependiente', { property: 'nota', depends_on: [a] }))
  admin('revision advance', { environment: 'local' })
  const b = add(r, claim('nueva'))
  assert.match(recall(), /dependiente.*por_revalidar dependencia/)
  add(r, claim('otra', { property: 'nota', depends_on: [b] }), claim('final'))
  add(start(), claim('final'))
  assert.match(recall(), /otra.*por_revalidar dependencia/)
})
test('A14b confirm solo observado y no borra cuestionada ni disputa', (t) => {
  const { r, add, rem, start, recall, retract } = setup(t)
  const d = add(r, claim('texto', { origin: 'documento' }))
  assert.match(rem(r, confirm(d)), /rechazada.*observado/)
  const a = add(r, claim('abc'))
  add(r, claim('def'))
  const b = start()
  retract(b, a, 'request')
  add(b, confirm(a))
  assert.match(recall(), /abc.*cuestionada en_disputa/)
})
test('A15 preview, toma, apply propio, solicitud ajena, límite, restore', (t) => {
  const { r, add, work, w, system, recall, retract, admin, db } = setup(t)
  const old = add(r, claim('previa'))
  work(r, 'cedo', { release: true })
  const b = w({ system, op: 'resume', run_id: r.run_id })
  const own = add(b, claim('mía', { property: 'nota' }))
  const n = db.prepare('PRAGMA data_version').get().data_version
  const preview = retract(b, r.run_id, 'preview')
  assert.equal(db.prepare('PRAGMA data_version').get().data_version, n)
  const result = retract(b, r.run_id)
  assert.deepEqual(preview.descartadas, [old, own].sort())
  assert.deepEqual(preview.sobreviven, [])
  assert.equal(preview.solicitud, true)
  assert.deepEqual(result.descartadas, preview.alcance_propio.descartadas)
  assert.deepEqual(result.sobreviven, preview.alcance_propio.sobreviven)
  assert.deepEqual(result.sobreviven, [old])
  assert.deepEqual(result.descartadas, [own])
  assert.match(recall(), /previa.*cuestionada/)
  assert.doesNotMatch(recall(), /mía/)
  admin('retract restore', { target: result.aplicada })
  admin('retract restore', { target: result.pendiente })
  assert.match(recall(), /mía/)
  assert.doesNotMatch(recall(), /cuestionada/)
  assert.throws(() => retract(b, old, 'apply', ''), /reason/)
  for (let n = 0; n < 4; n++) assert.ok(retract(b, old, 'apply').pendiente)
  assert.throws(() => retract(b, old, 'request'), /máximo 5/)
})
test('A15b 10 contradicciones por corrida, grupos paginados de 20', (t) => {
  const { r, start, add, rem, open } = setup(t)
  let run = r
  for (let n = 0; n < 21; n++) {
    const claim_id = add(run, claim('nota' + n, { property: 'nota' }))
    const x = { kind: 'contradicts', claim_id, reason: 'duda' }
    if (n && n % 10 === 0) {
      assert.match(rem(run, x), /rechazada.*10/)
      run = start()
    }
    assert.match(rem(run, x), /conflicto/)
  }
  const page = open()
  assert.equal(page.match(/^g_/gm).length, 20)
  assert.match(page, /CONFLICTOS total=21/)
  assert.equal(open({ cursor: page.match(/cursor=(\S+)/)[1] }).match(/^g_/gm).length, 1)
})
