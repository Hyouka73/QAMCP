#!/usr/bin/env node
import { Memory } from './index.js'
import { readFileSync } from 'node:fs'

try {
  const [cmd, verb, arg] = process.argv.slice(2)
  const mem = new Memory()
  try {
    console.log(
      cmd === 'check'
        ? mem.admin('check', {})
        : mem.admin(cmd + ' ' + verb, JSON.parse(arg ?? readFileSync(0, 'utf8'))),
    )
  } finally {
    mem.close()
  }
} catch (e: any) {
  console.error(e instanceof SyntaxError ? 'Se requiere un objeto JSON por stdin o argumento' : e.message)
  process.exitCode = 1
}
