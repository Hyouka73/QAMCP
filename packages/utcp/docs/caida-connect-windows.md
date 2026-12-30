# Caída `0xc0000409` al abrir conexiones TCP en Windows

**Causa confirmada el 2026-12-27: un defecto de libuv, corregido en Node 24.16.0 y 26.1.0.** No está en el código de QAP ni se puede evitar desde él. Afecta en Windows a cualquier proceso de Node que abra una conexión TCP.

- `uv__is_fast_loopback_fail_supported` llama a `RtlGetVersion` en cada `connect` sin inicializar `dwOSVersionInfoSize`. Si ese campo contiene por azar 284 (el tamaño de `OSVERSIONINFOEXW`), Windows escribe hasta el byte 282 de una estructura de 276 y salta la protección de pila. Con 0, 276 y 12345 solo escribe hasta el 21.
- Versiones con el defecto en su código fuente: 24.0.0, 24.14.0, 24.15.0, 25.9.0, 26.0.0 y, de la rama 22.x, la 22.16.0, la 22.22.0, la 22.23.0 y la 22.24.0, la última el 2026-12-27. Lo corrige el cambio `aabb7651de` de libuv, que Node incorporó en [nodejs/node#62561](https://github.com/nodejs/node/pull/62561).
- Por eso el CI usa una versión corregida (lo exige `packages/mcp/src/__tests__/node-tcp-crash.test.ts`), y el servidor MCP, `qap run` y `qap test` avisan por stderr al arrancar con una afectada.

| Prueba del 2026-12-27, sin semilla | 24.15.0 | 24.22.1 |
| --- | --- | --- |
| Guion de abajo, 40 conexiones | 1 de 600 | 0 de 600 |
| Guion de abajo, semillas 1 a 600 | 1 de 600 (la 386, que repetida cae en 20 de 20) | 0 de 600 |
| Suite completa de `@qap/utcp` | 2 de 40 | 0 de 40 |

En las dos caídas de la suite, el proceso de pruebas terminó con `0xc0000409`, sin señal, y vitest mostró `Worker exited unexpectedly`. Es el mismo mensaje de la caída del CI de `main` del 2026-12-28 (UTC) en `evidence.test.ts`, que usaba 24.15.0 con la semilla 1; de esa no consta el código de salida.

Lo que sigue es el registro de la primera medición.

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

## Lo que no estaba confirmado el 2026-12-22

- Una auditoría independiente no la reprodujo: 0 caídas en 20 corridas de `http-executor.test.ts` con las semillas 70, 73, 89 y 145, 0 en 60 sin semilla y 0 en 850 procesos de un guion con `node:net`. No se sabe por qué difiere.
- Qué semillas caen depende del código que se ejecuta y quizá de la máquina: la 73 caía con una versión anterior del archivo y hoy no.
- **Causa: era una hipótesis**, hoy confirmada (véase arriba). `uv__tcp_connect` llamaría a `RtlGetVersion` sin inicializar `dwOSVersionInfoSize`; con ciertos restos en la pila, Windows escribiría más allá de la estructura y saltaría la protección de pila. Encaja con que haga falta `connect` y con que dependa de la semilla, pero entonces no se había comprobado con un depurador ni con un libuv corregido.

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
