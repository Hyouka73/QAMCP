# @qap/mobile

Librería interna de automatización Android determinista. `@qap/mcp` la consume a través de `MobileRunnerPort`; no expone servidor MCP, binario ni login propios, y no usa Appium.

```ts
const executor = createAdbExecutor({ adbPath: 'C:/Android/platform-tools/adb.exe' });
const sink = createDirectoryArtifactSink('C:/campaña/evidencia');
if (!executor.ok || !sink.ok) return;
const runner = new AdbUiAutomator2Runner({ executor: executor.value, deviceId: 'emulator-5554', artifactSink: sink.value });
const result = await runner.tap({ selector: { resourceId: 'com.example:id/login' } });
if (!result.ok) console.error(result.error.code, result.error.message);
```

## Puerto

`MobileRunnerPort` ofrece `listDevices`, `dumpHierarchy`, `find`, `tap`, `type`, `swipe`, `back`, `waitFor` y `screenshot`. Todos devuelven `MobileResult<T>`: `{ ok: true, value }` o `{ ok: false, error: { code, message, details? } }`. Ninguno rechaza su promesa. Las llamadas a un mismo dispositivo deben ser secuenciales.

- **Selectores:** `resourceId`, `contentDesc`, `text`, `className` y `bounds`, combinados con AND. `text` y `contentDesc` admiten una cadena exacta, `{ exact }`, `{ contains }` o `{ regex, flags }`. Varias coincidencias sin `instance` (base 0, orden de documento) dan `ambiguous_selector`.
- **Tap por selector:** pulsa el centro de `bounds`. Exige `enabled`; si no, `node_disabled`. Un área vacía da `node_no_bounds`. Un centro fuera de los nodos raíz da `node_off_screen`; no se hace scroll automático. No exige `clickable`, porque suele pulsarse un texto dentro de un contenedor pulsable.
- **`waitFor`:** sondea hasta resolver un único nodo, con un último sondeo al vencer el plazo. Un volcado en curso no se interrumpe y puede rebasar el plazo.
- **WebView:** `inWebView` es verdadero en el `android.webkit.WebView` y en su subárbol.
- **Volcado:** usa `exec-out uiautomator dump /dev/tty`. `uiautomator` puede salir con código 0 aunque falle; con un archivo intermedio se leería el volcado de una pantalla anterior.
- **Artefactos:** solo se guardan si se pasa `artifactName` (letras, dígitos, `-` y `_`). El directorio debe existir y nunca se sobrescribe un archivo.

## Seguridad de comandos

1. **Host:** `execFile` con `shell: false` y argumentos en array. `adbPath` debe ser absoluta y no puede ser `.bat`, `.cmd` ni `.ps1`.
2. **Dispositivo:** `adb shell a b c` une los argumentos y los entrega al `sh` del dispositivo, así que `shell: false` no basta. Solo el texto de `type` es libre y se procesa así:
   - Se rechaza lo que no sea ASCII imprimible (`text_unrepresentable`): controles, saltos de línea, NUL, tildes, ñ y emoji.
   - Se rechaza la secuencia literal `%s`, que `input` convierte en espacio sin forma de escaparla.
   - Los espacios se envían como `%s`.
   - Todo va entre comillas simples, donde `sh` no expande nada, y cada `'` se emite como `'\''`.
3. **Resto de argumentos:** `deviceId` pasa una allowlist y no puede empezar por `-`. Coordenadas y duraciones son enteros acotados. El keycode y la ruta del volcado son constantes.

Los mensajes de error y la evidencia nunca incluyen el texto tecleado. **La traza y el plan sí lo contienen en claro**: no deben llevar credenciales reales.

## Traza y pasos

`compileTrace(trace)` es una función pura. Cada evento lleva el volcado de la pantalla **antes** de la acción:

```json
{
  "schemaVersion": 1,
  "events": [
    { "kind": "tap", "hierarchyXml": "<hierarchy ...>", "target": { "x": 540, "y": 970 } },
    { "kind": "tap", "hierarchyXml": "...", "target": { "nodePath": "/0/0/4" } },
    { "kind": "type", "hierarchyXml": "...", "text": "ana" },
    { "kind": "swipe", "hierarchyXml": "...", "from": { "x": 500, "y": 900 }, "to": { "x": 500, "y": 300 }, "durationMs": 400 },
    { "kind": "back", "hierarchyXml": "..." }
  ]
}
```

Produce un `MobilePlan` `{ schemaVersion, steps, sha256 }`, con un `waitFor` antes de cada acción:

```json
{
  "id": "step-0002",
  "sourceEvent": 0,
  "kind": "tap",
  "target": { "selector": { "resourceId": "com.example:id/login" } },
  "stability": { "fragile": false, "strategy": "resource-id" }
}
```

El selector se elige en este orden: `resource-id` único, `content-desc` único, `text` único, `class` + atributo, `class` + `instance` y, por último, coordenadas con `fragile: true` y un `reason`. Un tap crudo solo se convierte en selector si pulsar el centro elegido activa el mismo elemento. `serializePlan` emite JSON canónico y `parsePlan` valida los pasos y el hash.

`runSteps(port, steps)` se detiene en el primer paso que no sea `PASS`; los siguientes quedan como `INDETERMINATE` / `not_executed`.

| Veredicto | Significado |
|---|---|
| `PASS` | El paso se ejecutó. Acredita la reproducción, no un requisito de negocio. |
| `FAIL` | La pantalla se observó y no estaba como exige el plan. |
| `INDETERMINATE` | No se pudo decidir: selector ambiguo, interfaz no observable, paso no ejecutado o plan vacío. |
| `ERROR` | Fallo técnico de adb o del dispositivo, o paso inválido. |

## Pruebas

`pnpm exec vitest run` no necesita dispositivo. Los volcados de `test/fixtures/` están escritos a mano con el formato de UIAutomator; no provienen de un dispositivo.
