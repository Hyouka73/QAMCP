import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { readFileSync, readdirSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { setup, claim, entity, uuid, auth, create, client, temp } from './helpers.mjs'

test('A1 A4 A6 procesos stdio sucesivos, cambio de carpeta y continuidad', async (t) => {
  const dir = temp(t)
  const a = await client(dir)
  const tools = (await a.c.listTools()).tools
  assert.equal(tools.length, 7)
  assert.deepEqual(
    tools.filter((x) => x.annotations.readOnlyHint).map((x) => x.name),
    ['qap_open', 'qap_recall', 'qap_get', 'qap_doc'],
  )
  const r = JSON.parse(await a.call('work', create()))
  const saved = await a.call('remember', {
    ...auth(r),
    op_id: uuid(),
    items: [entity(), claim('verdad', { body: 'completa' })],
  })
  const k = saved.split('\n')[1].split(' ')[0]
  await a.call('work', {
    ...auth(r),
    op_id: uuid(),
    op: 'checkpoint',
    summary: 'punto confirmado',
    next: 'revisar',
    release: true,
    work_items: [
      { type: 'operación_incierta', text: 'comprobar' },
      { type: 'pendiente', text: 'seguir' },
    ],
  })
  await a.close()
  const b = await client(dir, dir)
  try {
    const { system, run_id } = r
    const out = await b.call('open', { hints: { name: 'X' } })
    for (const word of [system, 'screen:a', '1/0', 'comprobar', 'seguir', 'disponible'])
      assert.ok(out.includes(word))
    assert.match(
      await b.call('recall', { system, environment: 'local', entities: ['screen:a'] }),
      /verdad.*observado|observado.*verdad/,
    )
    const detail = await b.call('get', { system, ids: [k], detail: 'procedencia' })
    for (const word of ['verdad', 'completa', 'pie', run_id, 'observación']) assert.ok(detail.includes(word))
    const take = JSON.parse(await b.call('work', { op: 'resume', system, run_id, op_id: uuid() }))
    assert.equal(take.checkpoint.summary, 'punto confirmado')
    assert.equal(take.checkpoint.next, 'revisar')
    assert.equal(take.checkpoint.items.length, 2)
  } finally {
    await b.close()
  }
})
test('A5 interrupción real después del primer INSERT, rollback y reenvío', (t) => {
  const { dir, r, db, call, recall } = setup(t)
  const a = { ...auth(r), op_id: uuid() }
  const p = spawnSync(process.execPath, ['test/interrupt.mjs'], {
    input: JSON.stringify(a),
    env: { ...process.env, QAP_MEMORY_DIR: dir },
  })
  assert.equal(p.status, 73, p.stderr.toString())
  assert.equal(db.prepare('select count(*) n from claims').get().n, 0)
  assert.doesNotMatch(recall(), /corte|fin/)
  const items = [claim('corte'), claim('fin', { property: 'nota' })]
  const text = call('remember', { ...a, items })
  assert.equal(call('remember', { items, ...a }), text)
  assert.equal(db.prepare('select count(*) n from support').get().n, 2)
  assert.throws(() => call('remember', { ...a, items: [entity()] }), /op_id/)
  assert.throws(() => call('work', { ...a, op: 'finish', summary: 'termina' }), /op_id/)
})
test('A21 dos escritores stdio simultáneos, sin pérdidas ni corrupción', async (t) => {
  const { dir, system, db } = setup(t)
  const clients = await Promise.all([client(dir), client(dir)])
  try {
    await Promise.all(
      clients.map(async (c, i) => {
        const r = JSON.parse(await c.call('work', { op_id: uuid(), op: 'start', system, goal: 'lote' }))
        for (let j = 0; j < 20; j++) {
          const items = Array.from({ length: 5 }, (_, k) => claim([i, j, k].join('-'), { property: 'nota' }))
          const out = await c.call('remember', { ...auth(r), op_id: uuid(), items })
          assert.equal(out.match(/creada/g)?.length, 5)
        }
      }),
    )
    assert.equal(db.prepare('select count(distinct value) n from claims').get().n, 200)
    assert.equal(db.prepare('pragma integrity_check').get().integrity_check, 'ok')
    assert.deepEqual(db.prepare('pragma foreign_key_check').all(), [])
    db.exec("INSERT INTO search(search,rank) VALUES('integrity-check',1)")
  } finally {
    await Promise.all(clients.map((c) => c.close()))
  }
})
test('A22 carrera por caducidad, tokens, cierre y ausencia en lecturas y registros', async (t) => {
  const { dir, r, system, w, add, work, open, get, recall, doc, db } = setup(t)
  const clients = await Promise.all([client(dir), client(dir)])
  const short = await client(dir, process.cwd(), { QAP_LEASE_MS: '50' })
  try {
    const take = (run_id) => ({ op: 'resume', run_id, system, op_id: uuid() })
    assert.throws(() => w(take(r.run_id)), /vencido/)
    const expiring = JSON.parse(
      await short.call('work', { op_id: uuid(), op: 'start', system, goal: 'carrera' }),
    )
    await sleep(80)
    assert.throws(() => add(expiring, claim()), /lease_token/)
    const attempts = await Promise.allSettled(clients.map((c) => c.call('work', take(expiring.run_id))))
    const wins = attempts.filter((x) => x.status === 'fulfilled')
    assert.equal(wins.length, 1)
    assert.match(attempts.find((x) => x.status === 'rejected').reason.message, /vencido/)
    const b = JSON.parse(wins[0].value)
    assert.notEqual(b.lease_token, expiring.lease_token)
    assert.throws(() => add(expiring, claim()), /lease_token/)
    assert.throws(() => work({ ...b, lease_token: 'inventado' }), /lease_token/)
    const k = add(b, claim())
    const views = [open(), get(k), get(b.run_id), recall(), doc()].join('\n')
    assert.doesNotMatch(views, /lease_token|lt_[a-f0-9]{64}/)
    work(b, 'fin', { op: 'finish' })
    assert.throws(() => w(take(b.run_id)), /vencido/)
    db.exec('pragma wal_checkpoint(PASSIVE)')
    for (const f of readdirSync(dir)) {
      const bytes = readFileSync(join(dir, f))
      for (const x of [r, b, expiring]) assert.ok(!bytes.includes(x.lease_token))
    }
  } finally {
    await Promise.all([...clients, short].map((c) => c.close()))
  }
})
test('A22b checkpoint, lote y revocación idempotentes tras toma', (t) => {
  const { r, work, call, w, db, system, retract } = setup(t)
  const opts = { op_id: uuid(), work_items: [{ type: 'pendiente', text: 'único' }] }
  assert.deepEqual(work(r, 'ok', opts), work(r, 'ok', opts))
  assert.equal(db.prepare('select count(*) n from work_items').get().n, 1)
  const batch = { op_id: uuid(), items: [claim()] }
  const out = call('remember', { ...auth(r), ...batch })
  work(r, 'cedo', { release: true })
  const b = w({ op: 'resume', system, run_id: r.run_id })
  assert.equal(call('remember', { ...batch, ...auth(b) }), out)
  assert.equal(db.prepare('select count(*) n from support').get().n, 1)
  const op_id = uuid()
  const retry = () => retract(b, r.run_id, 'request', 'errata', op_id)
  assert.deepEqual(retry(), retry())
  assert.equal(db.prepare('select count(*) n from retractions').get().n, 1)
})
test('A23 corrupción FTS externa detectada y reparada por qap-admin check y arranque', (t) => {
  const { dir, db, r, add, recall } = setup(t)
  for (let i = 0; i < 3; i++) {
    add(r, claim('huella' + i, { property: 'nota' }))
    db.exec("INSERT INTO search(search,rank) VALUES('integrity-check',1)")
  }
  db.exec("INSERT INTO search(search) VALUES('delete-all')")
  assert.doesNotMatch(recall({ query: 'huella1' }), /huella1/)
  const p = spawnSync(process.execPath, ['dist/admin.js', 'check'], {
    env: { ...process.env, QAP_MEMORY_DIR: dir },
  })
  assert.equal(p.status, 0, p.stderr.toString())
  assert.match(p.stderr.toString(), /inconsistente/)
  assert.match(p.stdout.toString(), /reconstruido/)
  assert.match(recall({ query: 'huella1' }), /huella1/)
  db.exec("INSERT INTO search(search,rank) VALUES('integrity-check',1)")
})
