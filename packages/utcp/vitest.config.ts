import { defineConfig } from 'vitest/config';

/**
 * En Windows, un proceso de Node 24.15.0 que abre conexiones TCP a veces aborta con 0xc0000409. Medido el
 * 2026-12-22, con el `http-executor.test.ts` de esa fecha: con las semillas de V8 70, 89 y 145 cae en 5 de 5
 * corridas; con la 73, en 0 de 5; sin semilla, en 0 de 30. La suite completa cae sin semilla en 1 de 20 y con la 1
 * en 0 de 10. Un guion que solo usa `node:net` cae sin semilla en 4 de 900 procesos. Es un defecto de libuv corregido en Node 24.16.0: véase
 * `docs/caida-connect-windows.md`.
 *
 * La semilla solo ayuda a quien ejecute las pruebas con un Node anterior, y no lo garantiza: el CI cayó una vez, casi seguro por esto, con
 * ella. No es un reintento ni oculta fallos de las pruebas. Retírela cuando nadie use esas versiones. Requiere el pool `forks`,
 * porque un worker thread no admite opciones de V8.
 */
const execArgv = process.platform === 'win32' ? ['--random-seed=1'] : [];

export default defineConfig({
  test: { include: ['src/**/*.test.ts', 'test/**/*.test.ts'], pool: 'forks', execArgv },
});
