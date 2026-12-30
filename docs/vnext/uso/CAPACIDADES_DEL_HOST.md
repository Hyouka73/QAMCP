# Capacidades del host: `qap_utcp`, `qap_mobile` y `qap_document_validate`

El operador del host decide qué pueden hacer estas tres herramientas mediante `capabilities.json`. Ningún argumento de una llamada cambia esa configuración.

| Herramienta | Acciones | Sin `capabilities.json` |
| --- | --- | --- |
| `qap_utcp` | `discover_contracts`, `register_contract`, `list_contracts`, `check_destination`, `invoke` | `not_configured` |
| `qap_mobile` | `list_devices`, `capture_hierarchy`, `capture_screen`, `find_node`, `wait_for_node`, `tap`, `type_text`, `swipe`, `press_back`, `compile_plan`, `replay_plan` | `not_configured` |
| `qap_document_validate` | `validate` | Funciona, con 10 s y 512 MB por documento |

Un resultado correcto de `qap_utcp` acredita la invocación, no un requisito de negocio.

## Dónde va el archivo

Junto a `authorized-roots.json`, en el primer directorio que corresponda:

1. `QAP_MCP_WORKSPACE_HOST_DIR`
2. `<QAP_MCP_HOST_DATA_DIR>/workspaces`
3. `~/.qap/workspaces`

Debe ser un archivo normal, sin enlaces simbólicos ni duros. Se lee al arrancar: para aplicar un cambio hay que reiniciar el servidor.

## Formato

```json
{
  "version": 1,
  "utcp": {
    "project_roots": ["C:\\proyectos\\tienda"],
    "http": {
      "allowed_origins": ["https://api.qa.ejemplo.test", "http://127.0.0.1:8080"],
      "allowed_methods": ["GET", "HEAD"],
      "allow_private": ["127.0.0.1:8080"],
      "timeout_ms": 30000,
      "max_response_bytes": 1048576
    },
    "cli": {
      "cwd": "C:\\herramientas\\qa",
      "commands": {
        "generador": {
          "executable": "C:\\herramientas\\qa\\generador.exe",
          "args_prefix": ["reporte", "--json"],
          "allowed_options": ["--folio"]
        }
      },
      "inherit_env": ["SystemRoot"],
      "timeout_ms": 30000,
      "max_output_bytes": 1048576
    },
    "sensitive_names": ["folio_interno"],
    "expose_output": false
  },
  "mobile": {
    "project_roots": ["C:\\proyectos\\tienda"],
    "adb_path": "C:\\Android\\platform-tools\\adb.exe",
    "allowed_devices": ["emulator-5554"],
    "artifact_directory": ".qa/evidence/mobile"
  },
  "document_validation": {
    "timeout_ms": 10000,
    "max_heap_mb": 512,
    "max_concurrent": 2,
    "max_file_bytes": 52428800,
    "trust_stale_formula_cache": false
  }
}
```

Las tres secciones son opcionales. Una clave desconocida o un valor fuera de rango invalida su sección, que responde `invalid_configuration`; las demás siguen funcionando. Si el JSON es ilegible, supera 262 144 caracteres, su `version` no es 1 o tiene una clave raíz desconocida, se invalidan las tres. El servidor arranca igualmente y nombra en stderr las secciones que no pudo interpretar.

Algunos valores solo se comprueban al usar la herramienta: responde `invalid_configuration`, sin aviso en stderr. Son `mobile.adb_path` relativa, `executable` relativo o `.bat`/`.cmd`, y una entrada de `allow_private` que no sea `host:puerto` ni CIDR (por ejemplo, `10.0.0.1` sin puerto).

### `utcp`

| Clave | Obligatoria | Valor |
| --- | --- | --- |
| `project_roots` | Sí | De 1 a 50 rutas absolutas y reales de los workspaces que pueden usarla |
| `http.allowed_origins` | Con `http` | De 1 a 50 orígenes exactos (`https://host:puerto`), sin ruta ni barra final |
| `http.allowed_methods` | No | Por defecto `["GET", "HEAD"]` |
| `http.allow_private` | No | `host:puerto` o CIDR de destinos privados. Los metadatos de nube siguen bloqueados |
| `http.timeout_ms`, `cli.timeout_ms` | No | Hasta 60 000 |
| `http.max_response_bytes`, `cli.max_output_bytes` | No | Hasta 8 388 608 |
| `cli.cwd` | Con `cli` | Ruta absoluta |
| `cli.commands.<nombre>.executable` | Sí | Ruta absoluta; no se admiten `.bat` ni `.cmd` |
| `cli.commands.<nombre>.args_prefix` | Sí | Primeros argumentos exigidos; puede ser `[]`, pero hay que escribirlo |
| `cli.commands.<nombre>.allowed_options` | No | Opciones que un contrato puede usar; por defecto, ninguna |
| `cli.inherit_env` | No | Nombres de variables, nunca valores |
| `sensitive_names` | No | Nombres de argumento adicionales que se tratan como secretos |
| `expose_output` | No | Por defecto `false`: la salida se retiene (véase [Salida retenida](#salida-retenida)) |

Hace falta `http`, `cli` o ambas. Las redirecciones no se siguen.

`args_prefix` **se comprueba, no se antepone**: el contrato debe repetir esos valores como sus primeros argumentos literales.

Antes de autorizar un comando:

- Un valor posicional puede ser cualquier ruta del host que el ejecutable sepa abrir. El límite real es qué comandos se autorizan.
- Autorizar un intérprete (`node`, `python`) o `git` con `args_prefix` vacío equivale a permitir la ejecución de código arbitrario.
- En Windows, muchos ejecutables usan opciones con barra (`/delete`). `allowed_options` solo controla las que empiezan por `-`: una con barra pasa como valor posicional. No autorices un ejecutable cuyas opciones con barra sean peligrosas; `args_prefix` no impide añadirlas después.

Antes de autorizar `POST`: un destino puede tratarlo como otro método. Se rechazan las cabeceras `X-HTTP-Method-Override` y similares y el parámetro `_method` en la consulta o en el primer nivel del cuerpo, pero no cualquier otro mecanismo propio del destino.

El origen se comprueba al registrar el contrato y otra vez sobre la URL final, antes de resolver DNS. La plantilla de URL no admite espacios, caracteres de control, `\` ni credenciales, y los marcadores solo pueden ir en la ruta.

Un documento, contrato o `args` con una clave llamada `password`, `token`, `secret`, `cookie`, `authorization`, `apiKey` o similar, a cualquier nivel, se rechaza entero con `invalid_auth_arguments`, sin decir cuál es. Ocurre también si la clave es solo una propiedad de un esquema OpenAPI que no se va a usar, y `contract_id` no lo evita: hay que retirar esas partes antes de enviarlo.

El HTTP autenticado no está disponible: los contratos no pueden usar cabeceras de credencial y este archivo no guarda secretos.

Los contratos registrados viven en memoria: se pierden al reiniciar el servidor. `list_contracts` sustituye por su tamaño los `inputs` muy grandes.

#### Salida retenida

La salida se retiene si `expose_output` es `false` y también, aunque sea `true`, cuando la invocación lleva un valor sensible, porque el destino podría repetirlo. En ambos casos:

- `output` es siempre `{ "withheld": true, "reason": …, "contract_check": "not_reported" }`. **No se comprueba `outputs`**: quien redacta el contrato podría reconstruir la salida preguntando si cumple un `pattern` tras otro. `code: "ok"` no indica que la respuesta tenga la forma esperada.
- No se informa de nada más de la respuesta: ni tamaño, ni SHA-256, ni cabeceras, ni si llegó `Location` o adónde apuntaba, ni stdout, stderr, código de salida o señal concreta.
- La petición se muestra tal como se conocía antes de enviarla, con los argumentos sensibles ocultos. Lo que trae la respuesta no la cambia: si no, bastaría con enviar conjeturas y ver cuál aparece como `[REDACTED]`.
- Con `expose_output: false` no se registran contratos con `Range`, `If-Match`, `If-None-Match`, `If-Range`, `If-Modified-Since` ni `If-Unmodified-Since`, que preguntan al destino por el contenido.

Esto es todo lo que se informa de una invocación con la salida retenida:

| Qué | Campos | De qué depende |
| --- | --- | --- |
| La petición y el contrato | `action`, `capability`, `output` (fijo, como arriba), `contract`, `accreditation`; de `evidence`: `kind`, `contract`, `request` (método, URL, cabeceras, SHA-256 y tamaño del cuerpo enviado) y `timing.timeoutMs`; en un comando, `command`, `argv` (cantidad y SHA-256) y `envNames`; `violations`, si los argumentos no cumplen el contrato | La llamada, el contrato y la configuración |
| La conexión | `dispatched`; de `evidence`: `guardDecisions` y `connectedAddress` | El DNS, la política y si se pudo conectar o lanzar el proceso, antes de enviar nada |
| El desenlace HTTP | `status`, `code`, `razon`, `category`, `retryable`, `desbloquear_con`; `evidence.response` (`status` y `complete`, o `null`) | Solo el estado HTTP y cuál de estos ocurrió: respuesta entera, tope de tamaño superado, plazo agotado, fallo de red o llamada cancelada. Si se rechazó antes de enviarla, de las filas anteriores |
| El desenlace de un comando | Los mismos campos; `evidence.timedOut` y `evidence.killConfirmed` | Solo cuál de estos ocurrió: terminó bien, con error o por una señal, no arrancó, tope de tamaño superado, plazo agotado o llamada cancelada; y si se confirmó el cierre del proceso que hubo que matar. Si se rechazó antes de lanzarlo, de las filas anteriores |
| Un fallo interno | `code: "internal_error"`, sin evidencia; `dispatched`, si aparece, es `"unknown"` | Un error del propio servidor, no de lo que contestó el destino |
| El tiempo | `evidence.timing.startedAt` y `durationMs`, redondeada hacia arriba a 100 ms | El reloj |
| El recorte por tamaño | `truncated: true`; `{ "omitted": true, "chars": … }` en lugar de cada valor muy grande; en un fallo, `violations` recortada y `total` (cuántas había) | El tamaño de esta misma contestación, que supera 262 144 caracteres: lo fijan la petición y el contrato, más los campos de esta tabla |

Un estado 301, 302, 303, 307 o 308 es siempre `blocked_redirect_not_followed`, con `Location` o sin ella. `http_network_error` incluye una respuesta cortada, una que no es HTTP válido y unas cabeceras de más de 16 KB, el máximo de Node.

La bitácora (`.qa/logs`: `qap-events.jsonl`, su resumen `QAP_PRUEBA_USUARIO.md` y, si hay conversación, un archivo por conversación) registra de cada llamada la hora, la duración en milisegundos y, del resultado, solo `status`, `code` y `retryable`. El resto es contexto que no sale de la respuesta: versión, identificadores de sesión, petición y conversación, herramienta, huella de `targetPath`, fase de la campaña, estado de autorización y, en un fallo, `error`, que repite el código y clasifica la excepción del servidor si la hubo.

Límites conocidos. Un destino cuyo comportamiento dependa del contenido puede revelar algo con lo anterior:

- **El desenlace.** Un destino que admita búsquedas (`?q=…`) o un comando como `grep` contestan con el estado HTTP o el resultado a preguntas del agente. El tope de tamaño y el plazo también son una respuesta de sí o no, y `timeout_ms` lo elige el agente.
- **La duración.** El redondeo de `durationMs` no la oculta: el agente puede cronometrar la llamada y leer la bitácora. Una respuesta grande tarda más que una pequeña, y repitiendo llamadas se puede estimar su tamaño o distinguir un destino que tarda más según el contenido. Si eso importa, no autorices ese destino o ese comando.

Con `expose_output: true`, una variable de `inherit_env` solo se considera sensible por su nombre (`API_TOKEN` sí, `VALOR` no): añádelo a `sensitive_names` si hace falta.

#### Caída de Node en Windows

En Windows se ha visto abortar con `0xc0000409`, con baja probabilidad, un proceso de Node que abre conexiones TCP (medidas en `packages/utcp/docs/caida-connect-windows.md`). Es un defecto de Node corregido en la 24.16.0 y la 26.1.0; la rama 22.x lo conserva. `qap_utcp` conecta dentro del proceso del servidor MCP: si ocurre en uso real, se lleva el servidor completo y hay que volver a conectarlo y a registrar los contratos. La semilla fija de las pruebas no protege al servidor.

### `mobile`

`project_roots`, `adb_path` (ruta absoluta) y `allowed_devices` (de 1 a 50 identificadores, sin comodines) son obligatorias. `list_devices` indica cuántos dispositivos conectados no están autorizados, sin nombrarlos. Las capturas se guardan en `artifact_directory`, dentro del workspace, con un máximo de 1000 archivos o 1 GiB: al alcanzarlo hay que retirar capturas a mano.

El directorio de capturas se comprueba antes de lanzar adb, no al escribir. Otro proceso con escritura en el workspace que lo sustituya por un enlace durante la captura podría hacer que el archivo nuevo se cree fuera; no puede sobrescribir uno existente.

`type_text` solo admite ASCII imprimible.

### `document_validation`

Los valores del ejemplo son los máximos: se pueden reducir, no aumentar. `max_heap_mb` no puede bajar de 32. Cada documento se evalúa en un proceso aparte, y el servidor ejecuta como mucho dos a la vez.

## Ejemplos de llamada

`qap_utcp`, tras descubrir y registrar el contrato, con el SHA-256 que devolvió el registro:

```json
{
  "targetPath": "C:\\proyectos\\tienda",
  "action": "invoke",
  "contract_id": "getOrder",
  "expected_sha256": "<SHA256_DEL_CONTRATO>",
  "args": { "id": "7" }
}
```

`qap_mobile`:

```json
{
  "targetPath": "C:\\proyectos\\tienda",
  "action": "tap",
  "device_id": "emulator-5554",
  "selector": { "resourceId": "com.ejemplo.tienda:id/entrar" }
}
```

`qap_document_validate`:

```json
{
  "targetPath": "C:\\proyectos\\tienda",
  "action": "validate",
  "path": "descargas/pedidos.csv",
  "kind": "csv",
  "assertions": [{ "id": "total", "type": "sheet.cell", "cell": "B2", "equals": "10" }]
}
```

`status: "success"` indica que se pudo evaluar; el resultado está en `verdict` (`PASS`, `FAIL` o `INDETERMINATE`).
