# Migración a 3.0.0

Compara la 2.1.2, la última versión publicada en npm, con la 3.0.0.

## Antes de actualizar

1. Instala Node.js 22.16.0 o posterior.
2. Autoriza las carpetas en las que uses `qap status`, `qap prune` o el servidor MCP ([cómo](#carpetas-autorizadas)).
3. Busca en tus scripts `qap clean`, `qap reset`, `qap auth`, `qap discover`, `qap run`, `qap serve`, `qap report --serve` y `qap prune`, y revisa su apartado. Busca también `qap_auth_add`, `qap_validate`, `qap_server` y `qap_clean` en las instrucciones de tus agentes y en tus clientes MCP ([qué cambia](#servidor-mcp)).
4. Vuelve a guardar las contraseñas de los perfiles.
5. Al actualizar, cierra todos los servidores QAP abiertos antes de usar la nueva versión. Un servidor de una versión anterior que siga abierto puede volver a activar una autorización de sesión ya revocada.

## Node.js

El mínimo es 22.16.0. La 2.1.2 no declaraba ninguno y se compilaba para Node 18. npm avisa si la versión no cumple, pero solo impide la instalación con `engine-strict`.

En Windows usa la 24.16.0 o posterior; si estás en la rama 26, la 26.1.0 o posterior. Las anteriores, y toda la rama 22 hasta la 22.24.0, tienen un defecto de Node que de vez en cuando cierra el proceso al abrir una conexión de red (código `0xc0000409`, sin mensaje). Si el servidor MCP se cierra así, vuelve a conectarlo. El servidor, `qap run` y `qap test` avisan al arrancar con una versión afectada, pero funcionan igual.

## Carpetas autorizadas

La 2.1.2 trabajaba en cualquier carpeta. Ahora el servidor MCP y los comandos que lo usan exigen que esté autorizada en el equipo:

| Comando | Sin autorización |
|---|---|
| `status` | Código 69, si el proyecto ya está inicializado. `status <módulo>` no la necesita |
| `prune` | Código 69, también con `--dry-run`. Si la carpeta no tiene `.qa/`, termina con 0 porque no hay nada que podar |
| `plan`, `context`, `search`, `update`, `rollback` | Código 69. En la 2.1.2 no estaban implementados o no existían. `plan --preview` no la necesita |

En Windows con escritorio se abre antes un diálogo para autorizarla. En los demás casos, el error muestra el comando que la autoriza. Para hacerlo por adelantado:

```bash
node "$(npm root -g)/@hyouka73/qap-cli/dist/assets/scripts/qap-authorize-workspace.mjs" "<ruta-absoluta-del-proyecto>"
```

La autorización se guarda en `~/.qap`, o en la carpeta que indique `QAP_MCP_HOST_DATA_DIR`. En integración continua define `QAP_DISABLE_INTERACTIVE_AUTH=1` para que nunca se abra ese diálogo.

`qap status` además completa los archivos que falten en `.qa/` y registra el proyecto en el equipo. En la 2.1.2 solo leía.

## `clean` y `reset` (solo Windows)

| 2.1.2 | 3.0.0 |
|---|---|
| `qap clean --yes`, `qap clean --force` | Opción desconocida: código 2, sin borrar nada |
| `qap clean` sin terminal interactiva borraba `.qa/` tras un aviso | Exige confirmar en un diálogo de Windows. Si no se puede abrir, termina con código 1 (`reset_authorization_unavailable`) sin borrar nada |
| Borraba solo `.qa/` | Borra también los datos del proyecto que QAP guarda en el equipo. `qap clean --preview` muestra el inventario |

No hay forma de confirmar el borrado desde un script. En Linux y macOS solo funciona `--preview`.

## Perfiles y contraseñas

**`auth add`.** Los perfiles nuevos necesitan `--username`:

```bash
qap auth add admin --username admin@example.com
```

Sin él, el comando muestra un error y no guarda el perfil, pero termina con código 0: un script no lo detecta por el código de salida.

**`auth set-secret` (solo Windows).** Se usa con el perfil como único argumento, y la contraseña se escribe en un diálogo:

```bash
qap auth set-secret admin
```

- Con el secreto como argumento o con `--secret`, termina con código 1 y no guarda nada.
- En Linux y macOS termina con código 1 (`DIALOG_DESKTOP_UNAVAILABLE`).
- El perfil debe tener `application_id` y `login_origin`, que `qap auth add` no pide. Añádelos con la herramienta MCP `qap_auth_add` o en `.qa/project/auth/profiles.json`.

**Contraseñas de la 2.1.2.** El nombre con el que se guardan en el llavero del sistema cambió de `qap.<carpeta>.<perfil>` a `qap.vnext.<huella>.<perfil>`. La 3.0.0 no lee ni borra las antiguas: guárdalas de nuevo y elimina las anteriores desde el llavero. La huella depende de la ruta del proyecto, la aplicación, el entorno, el perfil y la cuenta; si cambia alguno, también hay que volver a guardarlas.

## Autorizaciones de sesión

Una autorización revocada en un servidor podía seguir valiendo en otro. La 3.0.0 lo corrige, pero solo entre servidores de esta versión: por eso hay que cerrar los anteriores al actualizar.

Si QAP avisa de que `qa-session-authorizations.enc` no se puede leer, cierra todos los servidores QAP y cambia el nombre de ese archivo, que está en la carpeta `workspaces` de los datos de QAP (`~/.qap` por defecto). QAP creará otro y tendrás que volver a autorizar los perfiles. `qap reset` no lo resuelve.

## `discover`

- `--phase navigate` termina con código 1 (`operation_disabled`). Para navegar, usa la herramienta MCP `qap_discover`.
- `--phase repo-map` y `--amend` exigen una carpeta autorizada y un módulo descubierto con `qap_discover`. Ya no les basta el archivo que creaba la fase `navigate`.
- El nombre del módulo solo admite letras sin acento, números, guiones y guiones bajos.

## `run` y `test`

`run` ejecuta el plan vigente del módulo mediante el servidor MCP e imprime una línea JSON por módulo. En la 2.1.2 terminaba siempre con código 1, porque llamaba a una función que el motor no tenía (deducido del código). `test` no estaba implementado y ahora hace lo mismo que `run`.

| Código | Significado |
|---|---|
| 0 | Todas las pruebas pasaron con veredicto funcional |
| 10 | Hay pruebas fallidas, funcionales o de estructura, y ningún otro problema |
| 11 | Hay pruebas fallidas y, además, otras bloqueadas, sin ejecutar o con error |
| 12 | Error técnico o ejecución parcial |
| 14 | Bloqueado, por ejemplo por falta de autorización o de plan, o sin veredicto |
| 15 | Unos módulos pasaron y otros solo se observaron |
| 16 | Todas las comprobaciones de estructura pasaron; no hay veredicto funcional |
| 17 | No había nada que ejecutar |
| 18 | La huella de la ejecución no coincide |

El 13 está reservado: ningún resultado lo produce hoy. Un fallo anterior a la ejecución termina con código 1, y `--tags`, `--shard`, `--retries`, `--fail-fast` y `--force-unlock`, que `test` rechaza por ahora, con 65.

Las comprobaciones que hoy se pueden ejecutar con el paquete instalado son de estructura: si pasan, el código es **16, no 0**, porque ver un elemento en la página no demuestra que la función cumpla su regla de negocio. Un script de CI que acepte ese alcance debe admitir el 16 de forma explícita y tratar cualquier otro código distinto de 0 como fallo. En las versiones preliminares de la 3.0.0, una comprobación de estructura fallida también terminaba con 16; ahora termina con 10.

## `serve` y `report --serve`

- Exigen `QAP_VIEWER_ACCESS_TOKEN`, de 32 a 128 letras, números, guiones o guiones bajos. Sin él terminan con código 1.
- El navegador pide usuario y contraseña: `qap` y el token.
- Escuchan en `127.0.0.1`. Usa `http://127.0.0.1:9280`: con `localhost` responden 403.
- Solo admiten lectura (`GET` y `HEAD`).

Los reportes estáticos (`qap report <id> --format html`) no necesitan el token.

## `prune`

Sin opciones no cambia: elimina las corridas de 30 días o más, los videos de 7 y las trazas de 14, sin límite por cantidad y sin preguntar. No elimina nada de `.qa/executions/`.

Con opciones sí cambia:

| Opción | 2.1.2 | 3.0.0 |
|---|---|---|
| `--older-than-days N` | Solo corridas | También las ejecuciones de `.qa/executions/` con esa antigüedad |
| `--older-than-days 0` | Equivalía a 30 días | Elimina **todas** las corridas sin fijar y **todas** las ejecuciones |
| `--max-entries N` | No existía | Conserva las N corridas sin fijar y las N ejecuciones más recientes. `0` es sin límite |
| `--max-bytes N` | Eliminaba cualquier archivo de `artifacts/`, incluidas las capturas | Solo elimina videos y trazas |
| `--max-bytes 0` | Equivalía a no indicar cuota | Elimina todos los videos y trazas de las corridas sin fijar |
| Un valor que no es un número | Se ignoraba | Código 1, sin eliminar nada |

Al eliminar una ejecución se borran su archivo, sus reportes y su carpeta, y sus entradas de `.qa/cache/history/` quedan marcadas con `execution_exists: false`. Usa `--dry-run` para ver antes lo que se eliminaría.

## `update` y `rollback` en scripts

`update` no estaba implementado en la 2.1.2 y `rollback` no existía. Los dos piden confirmación. Sin terminal interactiva y sin `--yes` terminan con código 2 y no escriben nada; `update --dry-run` y un módulo sin diferencias terminan con 0.

## Secretos en las respuestas

El servidor MCP, los reportes y el visor sustituyen por `[REDACTED]` la frase que contiene una contraseña, un token u otro secreto, aunque proceda de un documento que cargaste.

- **Solo afecta a lo que se muestra.** Los datos de `.qa` y de la base de QAP se guardan sin cifrar, con el texto original. Los reportes generados con una versión anterior tampoco cambian.
- Reconoce el secreto por la palabra que lo acompaña (`contraseña: …`, «la contraseña es …», `--password …`), por su forma (`Bearer …`, un JWT, una clave de API conocida) o por la columna de una tabla. No reconoce una palabra suelta que no dice qué es.
- El mismo detector decide lo que se guarda: QAP no guarda una regla, un dato o la frase de un documento que lleve un secreto, y responde `sensitive_text_rejected` o lo avisa.
- Puede ocultar alguna frase que no lleva ningún secreto.

No pongas contraseñas reales en los documentos que cargues.

## Límites

La 2.1.2 no tenía estos topes:

| Qué | Tope | Al superarlo |
|---|---|---|
| Archivo YAML del proyecto | 256 KB | `status` avisa; `plan`, `context`, `update` y `rollback` terminan con código 65 |
| Archivo JSON del proyecto | 8 MB | Igual |
| Entradas en `.qa/` | 20 000 | `plan` termina con código 69 (`project_entry_limit_exceeded`) y `status` se bloquea |
| Casos por módulo | 5 000 | `plan` termina con código 65 |
| Preparar y escribir los casos de `plan` | 30 s | Código 65. Repetir el comando continúa donde se quedó |
| Memoria del proceso al procesar el proyecto | 1 024 MB o la mitad del heap de Node, lo que sea menor | `plan` termina con código 65; `status` avisa |

No se pueden cambiar desde el CLI. Todos los detalles están en [Unificación del CLI sobre el MCP](mcp-unification.md).

## Servidor MCP

- Las herramientas se bloquean en una carpeta sin autorizar.
- `qap_clean` ya no está en el catálogo. Usa `qap_project_reset`, que también exige el diálogo de Windows.
- `qap_auth_add` ya no acepta `secret`. Con él, o con cualquier argumento que no esté en su esquema, responde `invalid_auth_arguments` y no guarda ni el perfil ni la contraseña. Quita `secret` de la llamada y sigue estos pasos:
  1. Crea el perfil con `action: "create"` y `username`. Sin `action`, la herramienta ya no registra el perfil: intenta iniciar sesión.
  2. Guarda la contraseña con `qap_auth_provision` (`targetPath`, `env` y `profile`) o con `qap auth set-secret <perfil>`. En los dos casos se escribe en un diálogo de Windows.
     Otra opción es darla en el chat: el agente llama a `qap_start` con `base_url`, `username` y `password`, y QAP pregunta en el chat si puede entrar. En ese caso no hace falta crear el perfil antes.
  3. Si la contraseña estaba escrita en un script o en las instrucciones de un agente, bórrala de ahí y cámbiala.

  En Linux y macOS, o con `QAP_DISABLE_INTERACTIVE_AUTH=1`, `qap_auth_add` responde `legacy_auth_operation_disabled`: crea el perfil con `qap auth add`. Sin ese diálogo, la contraseña solo se puede guardar dándola en el chat con `qap_start`.
- `qap_validate` está deshabilitada: ya no aparece en el catálogo y responde `operation_disabled`, con o sin `path`. Usa el comando `qap validate [ruta]`. Sin ruta revisa `.qa/definitions`, termina con 0 si las definiciones son válidas y con 65 si no lo son o si la carpeta no existe.
- `qap_server` también está deshabilitada y responde `operation_disabled`. Para abrir el visor usa `qap serve --port <puerto>`, con los requisitos de [`serve` y `report --serve`](#serve-y-report---serve).
- `qap mcp register`, nuevo en la 3.0.0, crea la entrada del cliente con el nombre `qap:<proyecto>` y la versión exacta del CLI que lo ejecuta (`npx -y @hyouka73/qap-cli@3.0.0 mcp --project <carpeta>`). Al actualizar el CLI, vuelve a ejecutarlo en cada proyecto: hasta entonces, el cliente sigue abriendo la versión anterior.
- Una entrada escrita a mano con `npx -y @hyouka73/qap-cli mcp` sigue funcionando, pero sin fijar la versión. Si usas `qap mcp register`, elimínala si tiene otro nombre, para no tener el servidor dos veces.
