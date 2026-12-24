# Caída `0xc0000409` al abrir conexiones TCP en Windows

Medido el 2026-12-22 con Node 24.15.0 (libuv 1.51.0, V8 13.6.233.17) en Windows 11 Home 10.0.26300, un proceso cada vez.

## Resultados

| Prueba | Semilla | Procesos caídos |
| --- | --- | --- |
| Guion de abajo, 40 conexiones | ninguna | 4 de 900 |
| Guion de abajo, 40 conexiones | 1 a 300, una vez cada una | 1 de 300 (la 171) |
| Guion de abajo, 40 conexiones | 171 | 18 de 20 |
| Guion de abajo, 40 conexiones | 1 | 0 de 20 |
| Control: 40 `listen`/`close` sin `connect` | ninguna | 0 de 300 |
| Control: 40 `listen`/`close` sin `connect` | 171 | 0 de 20 |
| `test/http-executor.test.ts` | 70, 89 y 145 | 5 de 5 con cada una |
| `test/http-executor.test.ts` | 73 | 0 de 5 |
| `test/http-executor.test.ts` | ninguna | 0 de 30 |
| Suite completa | 1 | 0 de 10 |
| Suite completa | ninguna | 1 de 20 |

Antes de esas 20 corridas, otra tanda de 10 sin semilla terminó con 2 fallidas, pero no se guardó su salida: no se cuentan como caídas. En la caída de la suite tampoco consta qué archivo se ejecutaba.

En el guion, el código de salida fue `0xc0000409` en todas las caídas. En las de vitest solo se registró `Worker exited unexpectedly`, no el código.

## Lo que no está confirmado

- Una auditoría independiente no la reprodujo: 0 caídas en 20 corridas de `http-executor.test.ts` con las semillas 70, 73, 89 y 145, 0 en 60 sin semilla y 0 en 850 procesos de un guion con `node:net`. No se sabe por qué difiere.
- Qué semillas caen depende del código que se ejecuta y quizá de la máquina: la 73 caía con una versión anterior del archivo y hoy no.
- **Causa: es una hipótesis.** `uv__tcp_connect` llamaría a `RtlGetVersion` sin inicializar `dwOSVersionInfoSize`; con ciertos restos en la pila, Windows escribiría más allá de la estructura y saltaría la protección de pila. Encaja con que haga falta `connect` y con que dependa de la semilla, pero hoy no se ha comprobado con un depurador ni con un libuv corregido.

## Reproducción

`connect.mjs`. Cierra con RST para no dejar puertos efímeros en `TIME_WAIT`:

```js
import net from 'node:net';
const total = Number(process.argv[2] ?? 40);
const server = net.createServer((s) => s.on('error', () => {})).listen(0, '127.0.0.1', () => {
  let n = 0;
  const next = () => {
    if (n++ === total) return server.close();
    const s = net.connect(server.address().port, '127.0.0.1', () => { s.resetAndDestroy(); setImmediate(next); });
    s.on('error', () => {});
  };
  next();
});
```

`campaign.mjs`. Lanza los procesos de uno en uno:

```js
import { spawnSync } from 'node:child_process';
const [from, to, mode] = process.argv.slice(2);
const crashed = {};
for (let i = Number(from); i <= Number(to); i += 1) {
  const { status } = spawnSync(process.execPath, [...(mode === 'seed' ? [`--random-seed=${i}`] : []), 'connect.mjs', '40']);
  if (status !== 0) (crashed[`0x${(status >>> 0).toString(16)}`] ??= []).push(i);
}
console.log(crashed);
```

```sh
node campaign.mjs 1 300 none             # sin semilla
node campaign.mjs 1 300 seed             # semillas 1 a 300
node --random-seed=171 connect.mjs 40    # repetir; en PowerShell, $LASTEXITCODE es -1073740791
```

Con la suite, desde `packages/utcp`, cambie `--random-seed=1` por otra semilla en `vitest.config.ts` y ejecute `pnpm exec vitest run test/http-executor.test.ts`.
