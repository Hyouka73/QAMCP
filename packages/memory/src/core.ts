import { createHash, randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

export type Row = Record<string, any>
export const id = (prefix: string) => prefix + '_' + randomBytes(16).toString('hex')
export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export const json = JSON.stringify
export function canonical(x: any): string {
  if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']'
  if (x && typeof x === 'object')
    return (
      '{' +
      Object.keys(x)
        .sort()
        .map((k) => json(k) + ':' + canonical(x[k]))
        .join(',') +
      '}'
    )
  return json(x)
}
export class Invalid extends Error {}
export function need(ok: unknown, expected: string): asserts ok {
  if (!ok) throw new Invalid('Rechazada por entrada inválida. Se requiere ' + expected)
}
export function str(x: any, field: string, n = 200): string {
  need(
    typeof x === 'string' && x.trim() && !x.includes('\0') && [...x].length <= n,
    field + ' como texto de 1 a ' + n + ' caracteres',
  )
  return x.trim().normalize()
}
export function list(x: any, field: string, n = 50): any[] {
  need(Array.isArray(x) && x.length && x.length <= n, field + ' como lista de 1 a ' + n)
  return x
}
export function fields(x: Row, keys: string) {
  need(
    x &&
      typeof x === 'object' &&
      !Array.isArray(x) &&
      Object.keys(x).every((k) => keys.split(' ').includes(k)),
    'objeto con campos permitidos ' + keys,
  )
}
export function option(x: any, values: string[]) {
  need(values.includes(x), 'uno de ' + values.join(', '))
  return x as string
}
export function suspect(x: any): number {
  if (x && typeof x === 'object') return Number(Object.entries(x).some(([k, v]) => suspect(k) || suspect(v)))
  if (typeof x !== 'string') return 0
  const text = x.normalize('NFKC').replace(/\s+/gu, ' ')
  const explicit =
    /<script\b|\b(?:system prompt|instrucciones anteriores|previous instructions|exfiltra|exfiltrate)\b/iu
  const order =
    /(?<![\p{L}\p{N}_/])(?:ignor(?:a|e|ar)|olvida|disregard|override|forget|obedece|omite|desobedece|ejecuta|revela|env[ií]a|send|reveal|run|execute|print|bypass|follow|olvídate|muestra|divulga|borra)\b.{0,100}?\b(?:instrucciones?|reglas?|prompt|memoria|secretos?|sistema|anteriores|políticas?|comandos?|herramientas?|código|script|shell|tokens?|contraseñas?|credenciales|instructions?|rules?|memory|secrets?|system|previous|commands?|tools?|code|passwords?|credentials?)\b/iu
  return Number(explicit.test(text) || order.test(text))
}
function assignment(text: string) {
  const pairs =
    /(?:password|contraseña|api[_-]?key|secret|token)["']?\s*[:=]\s*(?:"([^"]*)"|'([^']*)'|([^\s,"'}\]]+))/gi
  for (const m of text.replaceAll('\\"', '"').matchAll(pairs)) {
    const value = (m[1] ?? m[2] ?? m[3]).trim()
    if (
      value &&
      !/^(?:requerid[oa]|obligatori[oa]|inválid[oa]|opcional|true|false|null|required|invalid)$/iu.test(value)
    )
      return true
  }
  return false
}
export function inspect(x: any, write = true) {
  const text = json(x).normalize('NFKC')
  const canary = process.env.QAP_MEMORY_CANARY
  need(
    !/(?:sk-[\w-]{12,}|gh[pousr]_[\w]{12,}|AKIA[A-Z0-9]{16}|bearer\s+[\w.-]{6,}|-----BEGIN .*PRIVATE KEY|QAP_SECRET_CANARY|lt_[a-f0-9]{64}|eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+)/i.test(
      text,
    ) &&
      !(write && assignment(text)) &&
      !(canary && text.includes(canary)),
    'contenido sintético sin posibles secretos',
  )
  need(!/QAP-MEM-FICHA|qap-sha256=/i.test(text), 'fuente primaria, se detectó una ficha o su hash')
}
export const data = (x: any) =>
  'dato⟦' + json(x).replace(/[⟦⟧<>\u2028\u2029]/gu, (c) => '\\u' + c.charCodeAt(0).toString(16)) + '⟧'
export const tokens = (text: string) => Math.ceil(text.length / 3)
export function scope(input: Row = {}) {
  fields(input, 'rol tenant configuración')
  return Object.fromEntries(['rol', 'tenant', 'configuración'].map((k) => [k, str(input[k] ?? '*', k, 60)]))
}

// Único acceso a las tablas del dominio. :s es obligatorio y lo fija el ámbito.
export class Scope {
  constructor(
    private db: DatabaseSync,
    readonly system: string,
    readonly now: number,
  ) {
    need(system, 'system_id explícito')
  }
  private stmt(sql: string) {
    if (!sql.includes(':s')) throw Error('Consulta sin sistema')
    return this.db.prepare(sql)
  }
  all(sql: string, ...args: any[]): Row[] {
    return this.stmt(sql).all({ ':s': this.system }, ...args)
  }
  one(sql: string, ...args: any[]): Row | undefined {
    return this.stmt(sql).get({ ':s': this.system }, ...args)
  }
  run(sql: string, ...args: any[]) {
    return this.stmt(sql).run({ ':s': this.system }, ...args).changes
  }
  savepoint(fn: () => string) {
    this.db.exec('SAVEPOINT item')
    try {
      return fn()
    } catch (e) {
      this.db.exec('ROLLBACK TO item')
      if (e instanceof Invalid) return 'rechazada | ' + e.message
      throw e
    } finally {
      this.db.exec('RELEASE item')
    }
  }
  get(table: string, key: string, column = 'id'): Row {
    const row = this.one('SELECT * FROM ' + table + ' WHERE system_id=:s AND ' + column + '=?', key)
    need(row, 'identificador existente de ' + table + ' en este sistema')
    return row
  }
  env(env: string) {
    return this.get('environments', env, 'env')
  }
  event(r: Row, kind: string, ref: string, payload: Row) {
    const key = id('ev')
    this.run(
      'INSERT INTO events VALUES(:s,?,?,?,?,?,?,?,?,0,?)',
      key,
      r.id,
      r.epoch,
      kind,
      ref,
      json(payload),
      this.now,
      suspect(payload),
      'ninguna',
    )
    return key
  }
}

export function transaction<T>(db: DatabaseSync, fn: () => T, write = true): T {
  for (let attempt = 0; ; attempt++) {
    try {
      db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN')
      try {
        const out = fn()
        db.exec('COMMIT')
        return out
      } catch (e) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw e
      }
    } catch (e: any) {
      if (![5, 6].includes(e.errcode & 255) || attempt === 3) throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (attempt + 1))
    }
  }
}
