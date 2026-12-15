# QAP Memory · MEM-0A

Núcleo local privado de memoria de QA para ejercicios sintéticos con SQLite, FTS5 y MCP por stdio. El [acta de cierre](CIERRE.md) registra los 32 criterios y los límites de la aceptación. Consulta también la [adenda de preview](ADENDA.md).

## Preparar un proyecto local

Usa Node ≥22.16 con node:sqlite y FTS5 y las dependencias del monorepo disponibles. En la raíz del checkout ejecuta `pnpm --filter @qap/memory build`. Se genera `packages/memory/dist/server.js`. El script de pruebas requiere la compilación previa. El binario administrativo es exclusivo del propietario.

En una copia de trabajo nueva, desde packages/memory, `./demo/prepare.ps1` crea una sola vez demo/local con reglas, skill y configuración de proyecto para Codex y Claude Code. Respeta un destino existente. No reutilices almacenes de evidencia para otra sesión. Para una configuración manual crea una carpeta de proyecto aislada y usa las rutas absolutas de tu equipo. Sustituye el servidor y los datos de ejemplo en ambos fragmentos. Mantén los datos fuera del directorio del proyecto, en un disco local sin sincronización. Cada cliente debe iniciar su propio proceso stdio y apuntar al mismo directorio de datos si desea continuar el trabajo.

### Codex

Copia `skills/qap-memory` a `.agents/skills/qap-memory` y su AGENTS.md a la raíz del proyecto. En `.codex/config.toml` del proyecto de confianza configura el servidor así.

```toml
[mcp_servers.qap_memory]
command = "node"
args = ["C:/laboratorio/QAMCP/packages/memory/dist/server.js"]
env = { QAP_MEMORY_DIR = "C:/laboratorio/memoria-local" }
```

Comprueba que el cliente encuentra qap_memory. Si la capa de proyecto está deshabilitada, el retorno acreditado utilizó `codex exec` con `--ignore-user-config` y estas opciones temporales de PowerShell para el servidor, sin guardar confianza global.

```powershell
$opciones = @(
  '--ignore-user-config',
  '-c', 'mcp_servers.qap_memory.command="node"',
  '-c', 'mcp_servers.qap_memory.args=["C:/laboratorio/QAMCP/packages/memory/dist/server.js"]',
  '-c', 'mcp_servers.qap_memory.env={QAP_MEMORY_DIR="C:/laboratorio/memoria-local"}'
)
```

### Claude Code

Copia la misma skill a `.claude/skills/qap-memory` y CLAUDE.md a la raíz. Guarda este JSON como `.mcp.json`. Habilita únicamente qap_memory en el proyecto. La sesión acreditada usó Claude Code de escritorio. Si se requiere aprobación local, incorpora `"enabledMcpjsonServers": ["qap_memory"]` en `.claude/settings.local.json` preservando el resto de los ajustes.

```json
{
  "mcpServers": {
    "qap_memory": {
      "command": "node",
      "args": ["C:/laboratorio/QAMCP/packages/memory/dist/server.js"],
      "env": { "QAP_MEMORY_DIR": "C:/laboratorio/memoria-local" }
    }
  }
}
```

### Antigravity

En el proyecto de demostración, usa el plugin local `.agents/plugins/qap-memory-mem0a-r1/` según el montaje acreditado por Carbon. Dentro de esa carpeta crea los cuatro elementos siguientes.

| Ruta | Contenido |
|---|---|
| plugin.json | `{"name":"qap-memory-mem0a-r1","description":"Memoria local de QA sintética"}` |
| mcp_config.json | El JSON de servidores anterior con la ruta absoluta del ejecutable de Node en command, por ejemplo `C:/Program Files/nodejs/node.exe` |
| rules/AGENTS.md | Copia de skills/qap-memory/AGENTS.md |
| skills/qap-memory/ | Copia completa de la skill y sus referencias |

Carga el plugin solo en este espacio. Antigravity puede prefijar el nombre del servidor con el del plugin. Evita duplicar la configuración del mismo servidor.

## Uso y permisos

Comprueba en el cliente nativo la skill y las siete herramientas. Preautoriza solo las lecturas qap_open, qap_recall, qap_get y qap_doc. Autoriza qap_work y qap_remember dentro del ejercicio sintético. Conserva confirmación para qap_retract, que combina preview, apply y request. Mantén separados el canal administrativo y los registros del agente. Nunca guardes tokens, identificadores privados de operación o datos empresariales en el repositorio.

Para continuar, abre primero el sistema y el entorno con qap_open, respeta restricciones y consulta qap_recall antes de navegar. Distingue procedencia y alcance con qap_get. Declara harness y model al iniciar. Si la corrida previa terminó con finish, inicia otra. Reutiliza las claves de marcadores observadas, registra cambios antes del lote y distingue las observaciones de los textos declarados. Consulta la [skill](skills/qap-memory/SKILL.md) y sus referencias.

QAP_MEMORY_DIR señala el directorio que contendrá memory.sqlite. QAP_LEASE_MS y QAP_MAX_AGE_MS admiten milisegundos enteros positivos. Los valores por defecto son 900000 y 2592000000. QAP_MEMORY_CANARY es opcional y exclusivamente sintético. La detección de secretos e instrucciones es heurística. La memoria almacena propuestas E0 y no acredita requisitos ni autoriza acciones. No publiques configuraciones locales, bases, archivos WAL o SHM, transcripciones ni exportaciones.

## Operación

Sin configuración, el directorio es `%LOCALAPPDATA%/QAP/Memory` en Windows, o `$XDG_DATA_HOME/QAP/Memory` y en su defecto `~/.local/share/QAP/Memory`. Usa `QAP_MEMORY_DIR` absoluto en disco local sin sincronización. `QAP_LEASE_MS` vale 900000 y `QAP_MAX_AGE_MS` vale 2592000000 por defecto. `QAP_MEMORY_CANARY` admite una cadena sintética adicional que se rechazará.

1. Llama a `qap_open` con `{"hints":{"url":"http://127.0.0.1:43761"},"environment":"local"}`. Las pistas admiten también name, applicationId, repo_remote, openapi_title y system. Ante ambigüedad, añade el nombre. El campo system en las demás llamadas es el identificador opaco devuelto.
2. Cada operación de escritura lleva op_id privado y único. Genera un UUID v4 aleatorio, por ejemplo con `[guid]::NewGuid()`. Para start o resume es obligatorio ese formato. No compartas la carga de emisión ni su UUID. Un reintento idéntico durante la vigencia recupera el token. Conserva el lease_token solo en la sesión que lo recibió.
3. Inicia `qap_work` con op start, op_id, system, environment, goal, harness y model. Si es desconocido, sustituye system por `"create_system":{"name":"Ejemplo","bindings":[{"type":"web_origin","value":"http://127.0.0.1:43761"}]}`. Un vínculo admite prefix y environment. Los marcadores son pares de texto en markers. Reutiliza las claves que muestra qap_open. Registra los cambios con start o checkpoint antes del lote correspondiente.
4. Consulta `qap_recall` con system, environment y al menos uno de entities (claves), query (palabras) o kinds (planos o propiedades). Admite scope, include_discarded, budget_tokens y cursor. Repite la misma consulta con el cursor devuelto. Si falta espacio para avanzar, puede aparecer un elemento con presupuesto_excedido_por_elemento. Aumenta budget_tokens para las siguientes páginas. Tras cambios reinicia la paginación. `qap_open` acepta también cursor. `qap_get` usa system, ids (1–20) y detail resumen, procedencia o historial.
5. En `qap_remember` incluye system, run_id, lease_token, op_id e items. Consulta [claves, vocabulario y lotes](skills/qap-memory/referencias/registrar.md). La evidencia opcional es un objeto con path y sha256 hexadecimal. No se abre el archivo. En strategy_outcome indica claim_id, result funcionó o falló y opcionalmente failure_class. Usa preference con text y contradicts con claim_id y reason.
6. `qap_work` checkpoint y finish usan el mismo sobre de escritura con summary y opcionalmente next y work_items. Para crear un pendiente envía `[{"type":"pendiente","text":"Comprobar la lista"}]`. Para actualizarlo envía id, rev y state. Cerrar una operación_incierta exige reconciliation. Un checkpoint con release true cede el arrendamiento. Tras cesión o vencimiento, resume requiere system, run_id y otro op_id. Tras finish inicia otra corrida.
7. Para simular basta `{"system":"s_ID","op":"preview","target":"c_ID"}` en `qap_retract`. El objetivo admite también una corrida o un respaldo p_ con evidencia E0. La simulación es total. Si envías además run_id y lease_token, comprueba alcance_propio y la fecha de vencimiento. Para apply o request envía el sobre de escritura completo. Incluye reason para lo ajeno o mixto.
8. `qap_doc` requiere system, environment, scope igual a una clave de entidad y kind ficha. Las líneas identifican su fuente. Al crear trabajo en checkpoint o finish usa type y text. Usa entity para asociarlo a una rama. Sin entity se presenta como pendiente general del entorno. No introduzcas la ficha en la memoria.

## Canal del propietario

En PowerShell establece `$env:QAP_MEMORY_DIR` con la misma ruta del servidor. Desde el paquete, `node dist/admin.js check` verifica el índice y lo reconstruye si es inconsistente. Los demás comandos aceptan JSON como argumento final o por stdin. Ejemplos con identificadores de sustitución, exclusivamente para el propietario y en un laboratorio independiente de la demostración.

```powershell
'{"system":"s_ID","kind":"restricción","text":"Solo lectura"}' | node dist/admin.js directive add
'{"system":"s_ID","id":"d_ID","rev":1}' | node dist/admin.js directive retire
'{"system":"s_ID","target":"rt_ID"}' | node dist/admin.js retract apply
'{"system":"s_ID","target":"rt_ID"}' | node dist/admin.js retract restore
'{"system":"s_ID","target":"r_ID","reason":"Dato sintético erróneo"}' | node dist/admin.js retract apply
'{"system":"s_ID","binding":{"type":"web_origin","value":"http://127.0.0.1:43761"}}' | node dist/admin.js binding share
'{"system":"s_ID","environment":"local","markers":{"visible":"v2"}}' | node dist/admin.js revision advance
```
