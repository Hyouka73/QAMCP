# Unificación del CLI sobre `@qap/mcp`

QAP tiene un solo MCP primario (`@qap/mcp`). El CLI debe ser su cliente fino, mediante `withLocalQapClient` y `callLocalQapTool`. Este inventario dice qué parte de cada comando ya pasa por el MCP y qué falta en `@qap/mcp` para cerrar el resto.

Los parámetros y acciones marcados como **propuesto** no existen hoy.

## Resumen

| Comando | Estado | Herramienta usada | Qué falta en `@qap/mcp` |
|---|---|---|---|
| `status` | parcial | `qap_status` | Métricas por módulo, entorno predeterminado y modo sin escritura |
| `plan <module>` | parcial | `qap_plan` | Generación happy path, BVA y RBAC; vista previa |
| `context <module>` | pendiente | ninguna | Lectura del contexto de un módulo |
| `search <query> [module]` | pendiente | ninguna | Búsqueda de selectores |
| `update [module]` | pendiente | ninguna | Diff, respaldo y aplicación |
| `rollback [module]` | pendiente | ninguna | Listado y restauración de respaldos |
| `prune` | pendiente | ninguna | Auditoría real y el resto de opciones de `qap_prune` |

## Detalle por suboperación

### `status`

| Suboperación | Estado | Requisito para cerrarla |
|---|---|---|
| Nombre del proyecto | migrado a `qap_status` (`projectName`) | — |
| Aviso de archivos ilegibles o fuera de esquema, con ruta y motivo | migrado a `qap_status` (`advertencias_archivos`) | — |
| Número de perfiles | migrado a `qap_status` (`stats.authProfiles`) | — |
| Perfiles ilegibles | migrado a `qap_status` (código `legacy_profiles_unreadable`) | — |
| Entorno por defecto | pendiente | `environments` solo trae nombres. Propuesto: campo de salida `default_environment` |
| Detección de "no inicializado" | pendiente | `qap_status` crea el andamiaje de `.qa/`, por lo que consultar inicializaría la carpeta. Propuesto: parámetro `readOnly: boolean` |
| Proyecto con `qa.config.json` y sin `context.yaml` | pendiente (lectura local, sin MCP) | El servidor no lee ese formato y crearía un `context.yaml` con el nombre de la carpeta. Propuesto: que `qap_status` y la preparación del workspace lean `name` y `defaultEnv` de `.qa/project/qa.config.json` |
| Tabla de módulos (rutas, casos, editados) | pendiente | `stats.modules` es solo un total. Propuesto: salida `module_metrics[]` con `module`, `routes`, `test_cases`, `manually_edited` |
| `status <module>` | pendiente | Propuesto: parámetro `module` y, en `module_metrics[]`, además `rules` y `selectors` |

### `plan <module>`

| Suboperación | Estado | Requisito para cerrarla |
|---|---|---|
| Lectura de casos, duplicados, dependencias, orden, checksum y `tests/plan.json` | migrado a `qap_plan` (`module`) | — |
| Generación happy path, BVA y RBAC en `tests/cases/` | pendiente | `case_workflow.action="generate"` parte de propuestas canónicas, no de `rules.yaml`, roles y perfiles. Propuesto: `case_workflow.action="generate_from_module"` con las funciones de `@qap/knowledge` que usa el CLI |
| Conservar casos con `manually_edited: true` | pendiente | Parte de la acción anterior. Hoy `qap_plan` los informa en `preserved_cases`, pero no genera |
| `--preview` | pendiente | Propuesto: parámetro `preview: boolean`, que devuelva casos y categoría sin escribir |

`qap_plan` acepta además `environment`, `tenant_id` y `profile`, que el CLI no expone. Si el alcance es ambiguo, el comando falla con el código del servidor (por ejemplo, `ambiguous_auth_profile`).

### `context <module>`

| Suboperación | Estado | Requisito para cerrarla |
|---|---|---|
| Descripción, URL base, rutas, reglas y variables | pendiente | `qap_context_set` y `qap_context_ingest` **escriben** contexto de **proyecto**; ninguna lee el de un módulo. Propuesto: `qap_project` con `action="module_context"` y `module_key`, de solo lectura |

### `search <query> [module]`

| Suboperación | Estado | Requisito para cerrarla |
|---|---|---|
| Búsqueda en todos los módulos o en uno | pendiente | Ninguna herramienta expone selectores. Propuesto: `qap_project` con `action="search_selectors"`, `query` y `module_key` opcional; salida `matches[]` con `module`, `key`, `selector` |

### `update [module]`

| Suboperación | Estado | Requisito para cerrarla |
|---|---|---|
| Diff y `--dry-run` | pendiente | Propuesto: `qap_project` con `action="module_update_preview"` y `module_key`; salida `diff[]`, `protected_files[]` y `confirmation_token` |
| Aplicación, `--yes`, respaldo y hash semántico | pendiente | Propuesto: `action="module_update_apply"` con `confirmation_token`; salida `backup_id` |
| `--force` | pendiente | Propuesto: `include_protected: boolean` en la vista previa |

La fuente del diff es `.qa/cache/discover/<module>.module.json`. `qap_discover` guarda expedientes en otro almacén, así que hay que decidir cuál manda antes de migrar.

### `rollback [module]`

| Suboperación | Estado | Requisito para cerrarla |
|---|---|---|
| Listar respaldos | pendiente | Propuesto: `qap_project` con `action="module_backups"` y `module_key` |
| Restaurar, `--to`, `--yes` | pendiente | Propuesto: `action="module_rollback"` con `module_key`, `backup_id` y confirmación. Debe conservar la validación de `manifest.json` y `semantic-hash.json`, el bloqueo del módulo y la copia en dos fases |
| `--to` sin módulo | pendiente | Propuesto: `module_key` opcional si `backup_id` es único |

`qap_project` con `action="recover"` recupera proyectos borrados, no respaldos de módulo, y está bloqueada.

### `prune`

No se migró ninguna parte. El comando borra datos y `qap_prune` da hoy menos garantías; repartir el borrado entre ambos dejaría estados intermedios.

| Suboperación | Estado | Requisito en `qap_prune` |
|---|---|---|
| `--dry-run` | pendiente | Con `dryRun: true` devuelve siempre ceros y abre la base real, creándola si falta. Debe auditar una copia y devolver los candidatos |
| `--older-than-days` | pendiente | `olderThanDays` solo afecta a las corridas de runtime. Además, `0` se interpreta como 30 |
| `--max-entries` (50 por defecto) | pendiente | Propuesto: `maxEntries: number` |
| `--max-bytes` | pendiente | Propuesto: `maxBytes: number` hacia `maxDiskUsageBytes`, que `PruningEngine` ya admite; salida `quotaSatisfied` y `remainingRuntimeBytes` |
| `--include-screenshots` | pendiente | Propuesto: `includeScreenshots: boolean` |
| `--include-hashes` | pendiente | Propuesto: `includeHashes: boolean` |
| Poda de `.qa/executions/` | pendiente | No la cubre. Debe seguir la antigüedad y `maxEntries` |
| Marcar `execution_exists: false` en el historial | pendiente | No la cubre. Afecta a `.json` y `.jsonl` de `.qa/cache/history/` |
| Fallo al borrar un artefacto | pendiente | `PruningEngine` lo ignora; el CLI aborta sin declarar éxito. Debe devolver error |

## Selección de workspace

`withLocalQapClient` abre un servidor nuevo sin workspace activo. En ese estado, `targetPath` no lo selecciona y las herramientas responden `workspace_not_bound`, aunque la raíz esté autorizada.

Por eso los comandos pasan el directorio actual con `withLocalQapClient(run, { workspaceRoot })`. El cliente anuncia esa carpeta como única raíz MCP (`roots/list`), igual que un IDE, y el servidor la vincula. No se modifica el entorno del proceso.

Lo usan `status` y `plan` (mediante `src/lib/project-tool.ts`), `test`, `run`, `discover --amend` y `discover --phase repo-map`.

| Situación | Resultado |
|---|---|
| Carpeta autorizada | La herramienta opera sobre ella |
| Carpeta sin autorizar | `workspace_persistent_authority_required`. En Windows interactivo se abre antes el diálogo de autorización. Declarar la raíz no la autoriza |
| `QAP_MCP_WORKSPACE_ROOT` apunta a otra carpeta | `workspace_host_root_mismatch`: prevalece la raíz del operador |
| Proyecto en una ruta de red UNC (`\\servidor\recurso`) | `workspace_roots_unavailable`: el servidor no admite raíces anunciadas con host remoto |

Sin la opción, `withLocalQapClient` se comporta como antes.

## Diferencias visibles en los comandos migrados

| Comando | Antes | Ahora |
|---|---|---|
| `status`, `plan` | No pedían autorización | Exigen que el host autorice la carpeta. En Windows interactivo se abre el diálogo; si no, terminan con código 69 e indican el comando para autorizar |
| `status` | No escribía en el proyecto; en el host solo usaba `project-operations.sqlite`, el archivo del bloqueo | Completa `.qa/`, registra el proyecto en el host y escribe registros. Ver [Qué escribe `qap status`](#qué-escribe-qap-status) |
| `status` | Con solo `environments.yaml` no mostraba nombre ni entorno | Crea `context.yaml` y muestra el nombre de la carpeta |
| `status` | Mostraba el nombre con cualquier `context.yaml` legible, sin avisar si estaba fuera de esquema | Sigue mostrando el nombre si es un texto, y añade "Error al leer la configuracion del proyecto." y un aviso con el archivo y el motivo. Ver [Archivos corruptos](#archivos-corruptos-en-qap-status) |
| `status` | Con un `profiles.json` vacío mostraba "registrados: 0" | Muestra "Ninguno" |
| `status` | No recorría `.qa/` | Tarda más cuantos más archivos haya en `.qa/`, y con más de 20 000 entradas se bloquea. Ver [Coste por volumen](#coste-por-volumen) |
| `status`, `plan` | Leían los archivos de cualquier tamaño | No analizan un YAML de más de 256 KB ni un JSON de más de 8 MB: `status` avisa y `plan` termina con código 65. Ver [límites](#límites-de-lectura) |
| `status <module>` | Si el módulo no existía o su `context.yaml` no se podía leer, código 1 con el mensaje del analizador; sin `selectors.json`, también | Código 65 con `module_not_found` o `project_file_invalid`; sin `selectors.json`, 0 selectores |
| `status` | No dependía de `.qa/runtime/` | Antes de leer el estado, el servidor recupera las publicaciones interrumpidas; si no puede, se bloquea. Ver [Límite conocido: publicaciones interrumpidas](#límite-conocido-publicaciones-interrumpidas) |
| `plan` | `plan.json` tenía `cases` con nombres de archivo y carecía de `_version`, por lo que `qap_test` lo rechazaba | Usa el formato de `qap_plan`: `_version`, `cases_fingerprint` y `matrix.cases` con identificadores |
| `plan` | Escribía los casos generados sin comprobar su tamaño ni su número | Los rechaza antes de escribir si no se podrían leer después. Una regla confirmada de «máximo de 10485760 caracteres» detiene el plan del módulo hasta que se corrija. Ver [límites](#límites-de-lo-que-genera-plan) |
| `plan` | Volvía a escribir los casos con `manually_edited: true`, sin sus comentarios | No los toca |
| `plan` | Un archivo en el lugar de una carpeta terminaba con código 1 y el error del sistema | Código 69 y `project_files_unusable` |
| `plan` | Contaba solo los casos generados y solo leía esos | Lee, cuenta y valida todos los casos ejecutables del módulo. Un caso roto escrito a mano, que antes no afectaba, termina ahora con código 65 (`corrupt_test_case`), igual que los duplicados y las dependencias ausentes o circulares |

Antes de escribir, `plan` comprueba que los casos que genera caben en los [límites de tamaño y número](#límites-de-lo-que-genera-plan) con los que después se leen: mide el texto exacto de cada archivo y suma los demás casos del módulo. Si no caben, no escribe ninguno.

Después de empezar a escribir, el comando todavía puede terminar con error: porque falle la escritura de un archivo, porque se agote el tiempo de análisis del servidor o porque `qap_plan` rechace los casos que ya había (identificadores repetidos, dependencias ausentes o circulares, cadena demasiado larga). Entonces quedan en `tests/cases/` los casos generados que se hayan escrito, todos si el rechazo es de `qap_plan`, y el `plan.json` anterior no cambia. Al repetir el comando se escriben con los mismos nombres. Un caso generado por una regla que después se quita no se borra y sigue contando. Un caso de más de 256 KB que escribiera una versión anterior se sigue rechazando con `project_file_too_large`; hay que borrarlo y corregir la regla que lo pidió.

Tras la llamada al MCP, `status` y `plan` recuperan el bloqueo del proyecto con una espera máxima de 2 s. Si otro proceso lo retiene más tiempo, terminan con código 69 y `project_gate_not_recovered`. El mensaje dice si la operación se completó o si la herramienta no guardó ningún resultado (respuesta `empty` de `qap_plan`). Un `project_storage_busy` (código 1 al empezar, 69 si lo devuelve la herramienta) indica que no se completó.

`status <module>`, `plan --preview` y los comandos pendientes siguen funcionando sin autorización.

## Cómo terminan `status` y `plan`

Con el proyecto en el estado en que lo dejan un accidente o el uso normal (archivos truncados, mal formados, de otro tipo o editados a mano; uniones; permisos denegados; operaciones interrumpidas; archivos bloqueados; mucho volumen; dos comandos a la vez), `qap status` y `qap plan <module>` terminan de una de estas dos formas:

1. Código 0, con los avisos que correspondan.
2. Un bloqueo: una línea `qap: error: <código>: <texto>`, o solo `qap: error: <código>`, con un código de la lista siguiente y el código de salida que indica. Puede llevar debajo líneas con la forma de resolverlo.

Hay una excepción, tanto a esas dos formas de terminar como al tiempo que tardan: el [procesamiento posterior al análisis](#límite-conocido-procesamiento-posterior-al-análisis) no tiene un tope general, y con contenido hecho a propósito el comando puede tardar minutos o agotar la memoria y morir sin código.

La lista de códigos es cerrada: salvo esa excepción, el CLI no muestra otros. `src/__tests__/project-state-contract.test.ts` comprueba que coincide con el código y ejecuta los dos comandos sobre un conjunto de estados, que es una muestra y no una demostración para todos los posibles.

| Código de salida | Significado |
|---|---|
| 0 | El comando terminó, con avisos o sin ellos |
| 1 | El ejecutable se detuvo antes de empezar el comando o al recuperar el bloqueo del proyecto |
| 2 | Uso incorrecto: opción desconocida o falta un argumento. No depende del proyecto |
| 65 | Hay que corregir datos del proyecto |
| 69 | No se pudo consultar: acceso, autorización, estado del host o fallo no previsto |

Fuera de este contrato quedan el propio host y la máquina: si el directorio de datos del host no se puede usar, o la carpeta actual ha desaparecido, el ejecutable termina con código 1 y el mensaje del sistema.

**Datos del proyecto.** El texto nombra archivos, módulos, campos, reglas, longitudes e identificadores de caso; no cita el contenido de los archivos.

| Código | Salida | Comando | Qué significa |
|---|---|---|---|
| `module_not_found` | 65 | `plan`, `status <module>` | El módulo no existe |
| `project_file_invalid` | 65 | `plan`, `status <module>` | Un archivo no se puede interpretar. En `plan`, los generadores no admiten el tipo de algún campo, y el texto da los archivos posibles |
| `project_file_too_large` | 65 | `plan` | Un archivo que hay que leer supera los [límites](#límites-de-lectura), también el de tiempo de análisis |
| `corrupt_test_case` | 65 | `plan` | Un caso está roto, su `id` o `depends_on` es de otro tipo, `depends_on` tiene un elemento que no es texto, o `tags` uno que no es texto, número ni booleano |
| `test_case_limit_exceeded` | 65 | `plan` | El módulo supera un límite de casos: número, cadena de dependencias, tamaño total o lo que generarían sus reglas y roles. Ver [límites](#límites-de-lo-que-genera-plan) |
| `duplicate_case_ids` | 65 | `plan` | Hay identificadores de caso repetidos |
| `missing_dependencies` | 65 | `plan` | Un caso depende de otro que no existe |
| `cyclic_dependency` | 65 | `plan` | Los casos dependen unos de otros en círculo |
| `generated_case_invalid` | 65 | `plan` | Un caso generado no cumple el esquema (no verificado) |
| `no_test_cases` | 65 | `plan` | El módulo no tiene casos (no verificado: `plan` genera al menos uno) |
| `no_executable_test_cases` | 65 | `plan` | El módulo no tiene casos con pasos |
| `persistence_failed` | 65 | `plan` | No se pudo escribir `plan.json` |
| `plan_not_persisted` | 65 | `plan` | `qap_plan` respondió sin guardar el plan ni dar un código de esta lista (no verificado) |

**Acceso a los archivos.** Salvo en `workspace_*`, el texto es el código del sistema (`EPERM`, `EISDIR`, `ENOTDIR`…) y la ruta respecto al proyecto, si se conoce.

| Código | Salida | Comando | Qué significa |
|---|---|---|---|
| `project_state_unreadable` | 69 | Los dos | `qap_status` o `qap_plan` encontró un error que no esperaba, por ejemplo una carpeta de `.qa/` sin permiso de lectura. Si no es un error del sistema, el texto da solo su clase. El original queda en `diagnostics/technical_errors.log` del host |
| `project_files_unusable` | 69 | Los dos | Lo mismo cuando quien lee o escribe es el CLI, por ejemplo un archivo en el lugar de `tests/` |
| `project_entry_limit_exceeded` | 69 | Los dos | `.qa/` tiene más de 20 000 archivos y carpetas |
| `invalid_arguments` | 69 | Los dos | El servidor rechazó la petición. Con un proyecto real, la causa conocida es una unión dentro de `.qa/`; el texto no lo dice |
| `workspace_preparation_failed` | 69 | Los dos | Falló la preparación del workspace, antes de leer el estado. El texto es el mensaje del sistema, de la base de datos o de JavaScript, tal cual, y puede incluir rutas absolutas |
| `workspace_inspection_failed` | 69 | Los dos | El servidor no pudo inspeccionar el workspace (no verificado) |

**Estado del proyecto en el host.** Los de código 1 los emite el ejecutable al empezar, y entonces el texto es solo el código.

| Código | Salida | Comando | Qué significa |
|---|---|---|---|
| `project_storage_busy` | 1 y 69 | Los dos | Otro proceso de QAP usa el almacenamiento: 1 al empezar, 69 durante la consulta |
| `project_reset_incomplete` | 1 y 69 | Los dos | Un restablecimiento del proyecto no ha terminado (no verificado) |
| `project_not_initialized` | 1 y 69 | Los dos | El proyecto se restableció y no se ha vuelto a iniciar (no verificado) |
| `reset_state_invalid` | 1 | Los dos | El registro de restablecimientos del host está dañado (no verificado) |
| `unsafe_storage_path` | 1 | Los dos | El directorio de datos del host contiene un enlace (no verificado) |
| `reset_state_unavailable` | 69 | Los dos | El servidor no pudo leer ese registro (no verificado) |
| `project_deleted_tombstone` | 69 | Los dos | El proyecto fue borrado |
| `project_gate_not_recovered` | 69 | Los dos | La consulta terminó, pero otro proceso retuvo el bloqueo más de 2 s |

**Autorización y selección de la carpeta.** El texto es el del servidor. Salvo el primero y `capability_access_revoked`, no se han provocado desde el CLI en esta batería. Ver [Selección de workspace](#selección-de-workspace).

| Código | Salida | Comando | Qué significa |
|---|---|---|---|
| `workspace_persistent_authority_required` | 69 | Los dos | La carpeta no está autorizada |
| `capability_access_revoked` | 69 | Los dos | El permiso no está vigente. Ver [dos comandos a la vez](#dos-comandos-a-la-vez) |
| `workspace_authorizer_not_configured` | 69 | Los dos | El host no puede pedir la autorización |
| `workspace_authorization_rejected` | 69 | Los dos | El operador la rechazó |
| `workspace_authorization_cancelled` | 69 | Los dos | El operador la canceló |
| `workspace_authorization_expired` | 69 | Los dos | Nadie respondió al diálogo |
| `workspace_gui_unavailable` | 69 | Los dos | No hay escritorio donde mostrar el diálogo |
| `workspace_dialog_start_failed` | 69 | Los dos | El diálogo no se pudo abrir |
| `workspace_host_root_mismatch` | 69 | Los dos | `QAP_MCP_WORKSPACE_ROOT` apunta a otra carpeta |
| `workspace_host_root_changed` | 69 | Los dos | La carpeta fijada cambió durante la consulta |
| `workspace_outside_configured_root` | 69 | Los dos | La carpeta no es la que fijó el operador |
| `workspace_root_unavailable` | 69 | Los dos | La carpeta fijada no está disponible |
| `workspace_roots_unavailable` | 69 | Los dos | El servidor no admite la ruta, por ejemplo una de red |
| `workspace_path_invalid` | 69 | Los dos | La ruta no es admisible |
| `workspace_not_bound` | 69 | Los dos | El servidor no seleccionó ninguna carpeta |
| `workspace_selection_required` | 69 | Los dos | Lo mismo, con varias candidatas |

**Entorno y perfil con los que se planifica.** El texto es el del servidor y puede incluir nombres de entornos, tenants y perfiles. No verificados en el CLI.

| Código | Salida | Comando | Qué significa |
|---|---|---|---|
| `environment_out_of_scope` | 69 | `plan` | El entorno no pertenece al proyecto |
| `ambiguous_environment_scope` | 69 | `plan` | Hay varios entornos posibles |
| `ambiguous_tenant_scope` | 69 | `plan` | Hay varios tenants posibles |
| `tenant_mismatch` | 69 | `plan` | El tenant no corresponde al proyecto |
| `profile_not_found` | 69 | `plan` | El perfil no existe |
| `ambiguous_auth_profile` | 69 | `plan` | Hay varios perfiles posibles |
| `auth_session_revoked` | 69 | `plan` | La sesión del perfil fue revocada |

**Fallos no previstos.** Ningún estado de la batería los produce; verlos indica un defecto de QAP.

| Código | Salida | Comando | Qué significa |
|---|---|---|---|
| `mcp_tool_failed` | 69 | Los dos | La herramienta falló sin causa (`execution_failed`, `internal_tool_error`) o con un código que no está en esta lista. El texto da el original |
| `unexpected_error` | 69 | Los dos | Falló el CLI. El texto da la clase del error; `--debug` muestra el detalle |

### Límites de lectura

El tamaño se comprueba antes de analizar el archivo. Superarlo produce un aviso en `status` y `project_file_too_large` en `plan`; en `status <module>`, un `context.yaml` que lo supera termina con `project_file_invalid`.

| Archivos | Límite |
|---|---|
| YAML del proyecto y de los módulos, incluidos los casos de prueba | 256 KB (262 144 bytes) y 2 000 claves por objeto |
| JSON | 8 MB (8 388 608 bytes), salvo `profiles.json` en `status`, 1 MB (1 048 576 bytes) |
| Índices de módulos, `modules` y `session.plan` de `lifecycle.json` | 20 000 módulos |
| Etiquetas y directivas YAML no reconocidas en un archivo que lee `qap_status` | 100 |
| Tiempo de análisis de YAML | 5 s por archivo y 15 s en total para los que lee el CLI; otro tanto para los que lee el servidor en la misma consulta |

El coste de un YAML depende de su contenido y no solo de su tamaño, así que se limita con un reloj: al vencer el plazo, el motor de JavaScript detiene el análisis esté donde esté, también dentro de la librería. Un comando dedica como máximo unos 30 s a analizar YAML, sea cual sea el contenido. El plazo limita el tiempo, no la memoria. Al agotarse un plazo:

- `status` termina con código 0 y avisa: `tarda más de 5 s en analizarse`, o `no se ha analizado: se agotaron los 15 s…; tampoco los YAML siguientes`, una vez y con el nombre del primero que se quedó sin analizar;
- `plan` termina con `project_file_too_large` si el archivo lo lee el CLI, y con `corrupt_test_case` si es un caso que lee `qap_plan`.

El plazo cubre el análisis de YAML, no la lectura del disco, el resto del trabajo ni el JSON, cuyo coste solo se limita por tamaño. Las pruebas sustituyen el análisis por un bucle sin fin y comprueban que se corta; también leen 256 KB de llaves sueltas y de escapes no válidos en cada archivo YAML que usan los dos comandos.

Además, el análisis se detiene en el primer error de sintaxis. Medido una vez con 256 KB (no verificado por una prueba automática): esos dos contenidos, que a la librería le cuestan entre 11 y 51 s por análisis, tardan menos de 1 s, y un `status` o un `plan` completo con uno de ellos, entre 3 y 10 s. En JSON, 4 MB necesitan 0,7 s y 174 MB de memoria, y 16 MB, 3 s y 544 MB. El límite de claves existe porque otros lectores del servidor usan la búsqueda de claves repetidas de la librería YAML, cuyo coste es cuadrático: 256 KB de claves tardaban 61 s.

Los límites de tamaño cubren los archivos de las dos primeras filas que leen `status`, `plan`, `qap_status` y `qap_plan`. `qap_plan` los comprueba también cuando se le llama sin el CLI, salvo con `case_workflow` (`packages/mcp/src/handlers/case-workflow.ts`, línea 153), que lee los casos sin límite. No cubren los que el servidor lee por su cuenta al preparar el workspace o al registrar la consulta: `.qa/logs/qap-events.jsonl`, los marcadores de `.qa/runtime/runs/` y `.qa/cache/history/`. Uno de cientos de MB en esas rutas podría agotar la memoria (no verificado).

### Límites de lo que genera `plan`

Los generadores de casos no tienen límites propios, así que `plan` los pone alrededor. Todos terminan con `test_case_limit_exceeded` antes de escribir ningún caso, salvo la cadena de dependencias, que comprueba `qap_plan`:

| Qué | Límite |
|---|---|
| Longitud que pide una regla confirmada («máximo de N caracteres», «entre N y M caracteres», `maxlength`) | La que cabe en un caso de 256 KB. Ver [qué garantiza la comprobación](#qué-garantiza-la-comprobación-de-longitud) |
| Suma de los textos que pide cada regla por separado | 134 217 728 caracteres |
| Tamaño de cada caso generado | 256 KB |
| Casos del módulo, contando los existentes y los generados | 5 000, y 32 MB (33 554 432 bytes) en total. `qap_plan` aplica los dos a los casos del disco |
| Roles del proyecto por reglas de categoría `actor` | 100 000 combinaciones |
| Nombre del archivo de un caso, que sale del `id` de la regla | 233 caracteres sin la extensión |
| Tiempo de los generadores y de estas comprobaciones | 10 s en total, con el mismo reloj que el YAML |
| Cadena de casos que dependen uno de otro | 3 000 |

#### Qué garantiza la comprobación de longitud

El generador omite sin avisar las reglas que no entiende o que se contradicen. `plan` comprueba antes, regla por regla, si alguna daría un caso que no cabe. La garantía va en un solo sentido:

- **Garantizado:** `plan` no omite en silencio, por su longitud, un caso que el generador daría con la regla original, ni escribe un caso generado que después rechace por su tamaño. El generador recibe las reglas sin cambios y cada caso se mide antes de escribirlo.
- **Aproximado:** la comprobación previa puede detener el plan por una regla con una cifra mayor que el tope (262 144) aunque el generador fuera a omitirla. El bloqueo es seguro: termina con código 65, nombra la regla y no escribe nada. Se resuelve corrigiendo la regla o quitando su confirmación.

Se sabe que no detienen el plan:

- una regla sin confirmar o sin selector;
- una regla contradictoria consigo misma, con las cifras bien escritas («entre 400000 y 300000 caracteres»);
- una redacción que el generador no reconoce («de 5 a 300000 caracteres», «al menos 300000 caracteres»);
- las cifras mal escritas que se han probado («3e5.0», «300000.0.0», «3e5e1», «300000.000.000»).

Se sabe que sí lo detiene, aunque el generador la omitiría, una regla que por sí sola pediría un caso que no cabe y a la que contradice otra regla del mismo campo («mínimo de 8 caracteres» y «mínimo de 300000 caracteres»). Fuera de estos casos, un bloqueo de más es posible.

### Límite conocido: procesamiento posterior al análisis

Lo que QAP hace con un archivo después de leerlo está en `@qap/knowledge` y `@qap/engine`, que son anteriores a esta migración y no tienen un tope general de tiempo ni de memoria. El CLI y los manejadores del MCP acotan desde fuera los casos conocidos:

| Origen | Contenido | Sin acotar | Ahora |
|---|---|---|---|
| `knowledge/src/plan/bva-generator.ts`, línea 647: repite un carácter tantas veces como diga la regla | «mínimo de 530000000 caracteres» | El proceso moría a los 17 s con código 134 | Código 65 en 1,1 s |
| `knowledge/src/plan/rbac-generator.ts`, líneas 148 y 344: una expresión regular por rol y regla | 14 000 roles y 3 000 reglas | Más de 150 s con 3 400 reglas | Código 65 en 1,6 s |
| Cinco casos por cada regla con rango | 1 900 reglas | Más de 150 s | Código 65 en 1,9 s |
| `shared/src/utils/slug-utils.ts`, línea 18: limpieza cuadrática del nombre del caso | `id` de regla con 200 000 guiones bajos | 109 s | Código 65 en 1,1 s |
| `engine/src/interview-engine.ts`, línea 924: limpieza cuadrática de textos, llamada desde `knowledge/src/document-detector.ts` (líneas 599, 600 y 679) | `name` de `package.json` con 262 144 `<` | Más de 150 s | `status` termina en 12 s: a los 10 s deja de buscar documentos y servicios, y avisa con `project_scan_skipped` |
| La misma línea, al preparar la entrevista o el siguiente paso | `label` o `text` de `selectors.json` o `description` de `rules.yaml` con más de 100 000 `<` | 40 s y más de 150 s | `status` termina en 7 s: a los 5 s deja de calcularlo, avisa con `legacy_project_state_unreadable` y propone corregir los archivos |

Las cifras se midieron una vez con el ejecutable y la máquina sin carga; las pruebas fijan cómo termina cada caso, no cuánto tarda.

**Lo que queda abierto.** El reloj solo cubre las llamadas anteriores, y limita el tiempo pero no la memoria que se reserve dentro del plazo. El resto del código de esos paquetes que recibe datos del proyecto se ejecuta sin tope: la normalización y la validación de los casos contra el esquema, la huella del plan, el estado que recupera el servidor del host y todo lo que hacen las demás herramientas del MCP. Contenido hostil dentro de los límites de tamaño podría alargar `status` o `plan` minutos, o agotar la memoria. Casos conocidos que siguen siendo lentos y terminan bien:

- 900 reglas con rango (4 501 casos): `plan` tarda 64 s con la máquina sin carga y 105 s con ella cargada, y termina con código 0. El tiempo se va en escribir y releer los casos; ver [coste por volumen](#coste-por-volumen).
- `package.json` con 60 000 `<`: `status` tarda 7 s con la máquina sin carga y hasta 13 s con ella cargada, y termina con código 0; solo avisa si llega al plazo de 10 s.

Corrección pendiente en esos paquetes, fuera del alcance de esta migración: recortar los textos antes de limpiarlos, limitar la longitud en el generador y compilar una sola vez las expresiones de los roles.

### Dos comandos a la vez

Si dos comandos consultan a la vez un proyecto autorizado que todavía no está registrado, los dos intentan registrarlo y el servidor puede responder a uno `capability_access_revoked: Renueva el acceso del host a esta raíz.` El mensaje engaña: el permiso existe. Sin repetir la consulta ocurría en 10 de 15 pares, y con el proyecto ya registrado en ninguno de 5; con la repetición que se describe abajo, en ninguno de 10 (medido a mano). El origen es `packages/mcp/src/workspace-bootstrap.ts`, línea 84.

El CLI repite la consulta una sola vez ante ese código. Es seguro porque el servidor lo emite antes de ejecutar la herramienta y vuelve a comprobar el permiso: si está revocado de verdad, el segundo intento falla igual y se muestra. Si aun así aparece con el permiso vigente, basta con repetir el comando. Dos comandos simultáneos también pueden dar `project_storage_busy`.

## Archivos corruptos en `qap status`

Las tablas de este apartado son **ejemplos comprobados, no una lista exhaustiva**. Lo que vale para los demás estados es [el contrato](#cómo-terminan-status-y-plan).

Si uno de los archivos de la primera tabla tiene un problema de los que indica su fila, `qap status` termina con código 0, avisa y muestra el resto. No corrige ni sobrescribe el archivo. Algunos casos que no avisan están en [Qué no se detecta](#qué-no-se-detecta) y los que terminan con otro código, en [Qué bloquea el comando](#qué-bloquea-el-comando).

`packages/mcp/src/__tests__/status-corrupt-project-files.test.ts` fija los avisos, los motivos y la fase; `src/__tests__/status-command.test.ts`, lo que imprime el comando. Lo que no tiene prueba automática lleva la marca "no verificado".

Por cada archivo imprime un solo aviso (los de `context.yaml` del módulo y casos de prueba que superan un límite, después de la tabla), `Aviso: <archivo> <motivo>.`, por ejemplo `Aviso: .qa/project/context.yaml no es YAML válido.` El motivo puede nombrar campos y claves, no valores. `qap_status` devuelve lo mismo en `advertencias_archivos[]` (`codigo`, `archivo`, `motivo`) y repite los códigos en `advertencias`. Los nombres y valores del proyecto se imprimen sin caracteres de control.

Motivos comunes a los archivos de la primera tabla:

| Problema | Motivo |
|---|---|
| La ruta es una carpeta | `no es un archivo` |
| Sintaxis rota, claves repetidas en YAML, o JSON con marca BOM | `no es YAML válido` o `no es JSON válido` |
| Vacío o solo con espacios | `está vacío` |
| La raíz no es una lista en los índices de módulos, o no es un objeto en los demás | El de la forma no válida de ese archivo |
| Etiqueta (`!foo`) o directiva YAML no reconocida | `contiene una etiqueta o directiva YAML no reconocida, que se ignora`. El resto del contenido se usa, salvo en `views/default/context.yaml`. Con `%YAML 1.1`, una raíz `!!binary`, `!!timestamp`, `!!set` u `!!omap` no avisa en `rules.yaml` ni en la vista (no verificado) |
| Más de 262 144 bytes en un YAML | `supera el tamaño máximo admitido (256 KB)` |
| Más de 1 048 576 bytes en `profiles.json` | `supera el tamaño máximo admitido (1 MB)` |
| Más de 8 388 608 bytes en los demás JSON | `supera el tamaño máximo admitido (8 MB)` |
| Más de 2 000 claves en un objeto YAML | `contiene un objeto con más de 2000 claves` |
| Más de 100 etiquetas o directivas YAML no reconocidas | `contiene más de 100 etiquetas o directivas YAML no reconocidas` |
| El análisis de un YAML agota su plazo | `tarda más de 5 s en analizarse`, o `no se ha analizado: se agotaron los 15 s de análisis de la consulta; tampoco los YAML siguientes` |
| Más de 20 000 módulos en un índice, en `modules` o en `session.plan` | `contiene más de 20000 módulos`, precedido del campo en `lifecycle.json` |
| Más de 100 niveles de objetos y listas, contando la raíz, o un alias YAML que forma un ciclo | `tiene una estructura demasiado profunda (más de 100 niveles)`. Con miles de niveles, un YAML puede dar `no es YAML válido` |
| Más de 500 000 elementos, contando cada uso de un alias YAML | `tiene una estructura demasiado grande (más de 500000 elementos)`. Con alias que se multiplican entre sí, `no es YAML válido` |
| El sistema deniega la lectura (comprobado a mano) | `no se puede leer` |

Por debajo de su límite, el tamaño no cambia el motivo. La profundidad y el número de elementos se comprueban en todo el archivo, también en las claves que QAP no usa. `qap_status` no usa nada de un archivo que los supera, salvo los nombres de módulo de `.qa/modules/index.json` para deducir la fase; si lo que se supera es el tamaño o los 20 000 módulos, los nombres salen de las carpetas, también en la tabla. Si uno de los dos archivos de la vista supera el tamaño, las 2 000 claves, las 100 etiquetas o el plazo de análisis, la vista se trata como si estuviera vacía, y el motivo lo dice.

Si examinar el proyecto en busca de documentos y servicios tarda más de 10 s, el aviso es `Aviso: package.json o los documentos del proyecto tardan más de 10 s en examinarse; no se buscan documentos ni servicios del proyecto.`, con el código `project_scan_skipped`. Si preparar la entrevista o el siguiente paso tarda más de 5 s, el motivo es `contiene textos que tardan demasiado en procesarse (más de 5 s)`, con el código `legacy_project_state_unreadable`; nombra `.qa/modules/<módulo>` o `.qa/project`.

Si `package.json`, `.env.example`, `vite.config.*` o un `docker-compose*.yml` o `compose.yml` del proyecto supera 8 MB, el aviso lo nombra (código `project_scan_skipped`) y no se buscan documentos ni servicios del proyecto.

La columna "Forma no válida" añade lo que se comprueba en cada uno.

| Archivo | Cuándo se lee | Forma no válida que avisa | Código | Qué muestra `status` además del aviso |
|---|---|---|---|---|
| `.qa/project/context.yaml` | Siempre | Lo que rechaza `project-context.schema.json`: falta `_version` o `project_name`, campo de tipo erróneo, valor fuera de una enumeración, clave no permitida, `project_name` vacío, elemento `null` | `legacy_context_unreadable_or_incompatible` | "Error al leer la configuracion del proyecto." El nombre solo aparece si el YAML se puede leer y `project_name` es un texto no vacío |
| `.qa/project/environments.yaml` | Siempre | `environments` ausente o que no es un objeto; entorno que no es un objeto; `url` que no es texto; `default` presente que no es texto, incluido `null` | `legacy_environment_unreadable` | "Error al leer la configuracion del proyecto." Entorno: el de `default` si es un texto no vacío; "no válido" si es de otro tipo; "Error de lectura" si falta, está vacío o el YAML no se puede leer |
| `.qa/project/auth/profiles.json` | Siempre | `profiles` ausente o que no es una lista; perfil que no es un objeto; `id` ausente, que no es texto o que no es un nombre válido. Si el archivo es un enlace duro, el motivo es `no se puede usar` | `legacy_profiles_unreadable` | "Perfiles de autenticacion: Error de lectura" |
| `.qa/project/lifecycle.json` | Siempre | Ver [`lifecycle.json`](#lifecyclejson-y-la-fase) | `legacy_lifecycle_unreadable_or_incompatible` | Nada más |
| `.qa/modules/index.json` | Siempre | Elemento que no es un objeto; `name` ausente, que no es texto o que no es un nombre válido | `legacy_module_index_unreadable` | Si el índice es una lista sin elementos `null`, la tabla sale de él y cada elemento sin nombre válido es una fila `ERROR`. Si no, sale de las carpetas |
| `.qa/index.json` | Solo si no existe `.qa/modules/index.json` | La misma que en `.qa/modules/index.json` | `legacy_module_index_unreadable` | Nada más: la tabla no sale de este archivo |
| `.qa/project/module-candidates.json` | Siempre | `candidates` ausente o que no es una lista; candidato que no es un objeto; `nombre` ausente, que no es texto o que contiene `..` como parte de una ruta; `id` o `ruta` que no son texto ni `null`; `flujos` presente que no es una lista de textos | `legacy_module_candidates_unreadable` | Nada más. `qap_status` no propone ninguno de los candidatos |
| `.qa/modules/<módulo>/rules.yaml` | Por cada módulo en estado `observed` o `interviewing`, en las cuatro fases | `rules` o `category_waivers` presentes que no son una lista; elemento que no es un objeto; campo que no es texto ni `null`: `id`, `description`, `view`, `category`, `status`, `source` o `field` en las reglas, y `view`, `category` o `reason` en las exenciones | `legacy_module_rules_unreadable` | Nada más. Las reglas y exenciones bien formadas del mismo archivo se siguen usando |
| `.qa/modules/<módulo>/views/default/selectors.json` | Al proponer la entrevista (ver abajo) | `selectors` ausente o que no es un objeto; `forms`, `inputs`, `fields` o `buttons` presentes que no son una lista; elemento que no es un objeto; campo que no es texto ni `null`: `id` o `selector` en los formularios, `key`, `name`, `id`, `type`, `label` o `pattern` en sus campos, y `key`, `text` o `selector` en los botones | `legacy_module_selectors_unreadable` | Nada más. La vista se trata como si no tuviera formularios ni botones, y el motivo lo dice |
| `.qa/modules/<módulo>/views/default/context.yaml` | Al proponer la entrevista (ver abajo) | `storage_state_used` presente que no es un booleano | `legacy_module_view_context_unreadable` | Fila `ERROR` si es una carpeta, tiene la sintaxis rota o no tiene contenido. Se supone que la vista no usa una sesión guardada, y el motivo lo dice |

Un "nombre válido" es un texto no vacío de 128 caracteres como máximo, distinto de `.` y `..`, sin `/`, `\` ni `:` y sin caracteres de código inferior a 32. Por eso `../a` avisa.

### `lifecycle.json` y la fase

Avisan estas formas no válidas:

- `phase` ausente o desconocida;
- `session`, `modules` o un módulo que no son un objeto, incluido `null`;
- `session.plan` que no es una lista, o un elemento suyo que no es un objeto;
- `module`, `name`, `path` o `priority` del plan que no son texto, incluido `null`;
- `state` de un módulo ausente o que no es texto;
- `plan_revisions` que no es una lista;
- `session.auth` que no es un objeto; dentro de él, `required` que no es un booleano, `profile`, `method` o `source` que no son texto, y `roles` que no es una lista de textos;
- nombre no válido de un módulo en `modules` o en `session.plan`;
- `module` ausente en el plan, solo en `WORKING`;
- `session.id` que no es un nombre válido, incluidos `null` y `0`. Ausente o `""` no avisa: es lo normal en un proyecto sin sesión.

Con uno de esos problemas, `qap_status` descarta el archivo y deduce la fase. Hay dos excepciones que avisan y conservan la fase: un nombre no válido en `session.plan` fuera de `WORKING` y un `session.id` no válido fuera de `WRAP_UP`.

Para deducir la fase, igual que cuando falta `lifecycle.json`, usa los nombres válidos de `.qa/modules/index.json` si es una lista sin elementos `null`; si no, las entradas de `.qa/modules/` que no empiezan por punto, salvo `index.json`. Con algún módulo la fase es `WORKING` y todos cuentan como `observed`; sin ninguno es `ONBOARDING`. Un módulo en disco que no figura en el índice no cuenta: con el índice `[]`, sus archivos no se comprueban.

Los dos archivos de vista solo se comprueban en fase `WORKING`, en módulos `observed` o `interviewing`. `qap_status` recorre los módulos, primero los del plan, y se detiene en el primero con la entrevista incompleta o sin `context.yaml`: los archivos de vista de los siguientes no se comprueban.

Si aun así falla la interpretación de los archivos del proyecto, `qap_status` no termina en error: avisa con el código `legacy_project_state_unreadable` y el motivo `contiene datos que no se pueden interpretar`, nombra `.qa/modules/<módulo>` si sabe cuál es y `.qa/project` si no, y propone corregir los archivos en lugar de un paso de la fase. Lo mismo ocurre si falla la escritura de la respuesta; en ese caso faltan además los datos del plan y del proyecto registrado. No se conoce ningún archivo que lo provoque; las pruebas inyectan el fallo. Como podría deberse a un defecto del servidor, el error original queda en `diagnostics/technical_errors.log` del host con el evento `project_state_interpretation_failed`: clase, traza y mensaje. El mensaje se recorta o se omite si puede citar el contenido de un archivo. Con el mismo código, el motivo `no es una carpeta legible` señala un archivo en el lugar de `.qa/modules` o `.qa/executions`; en el CLI ese caso [bloquea antes](#qué-bloquea-el-comando).

### Qué no se detecta

En estos ejemplos el comando termina con código 0 y **no imprime ningún aviso**:

| Archivo | Problema | Qué muestra `status` |
|---|---|---|
| `context.yaml` | `project_name` con forma de ruta: es solo un texto que se imprime | El texto tal cual |
| `environments.yaml` | `default` ausente o vacío | "local" |
| `environments.yaml` | `default` que no existe en `environments`, nombre de entorno con forma de ruta, `browser_mode` no válido, `_version` ausente o claves desconocidas | El texto de `default` tal cual |
| `lifecycle.json` | Claves desconocidas, `state` de módulo desconocido, `history` de tipo erróneo, `session.auth` o sus campos `profile`, `method`, `source` y `roles` con valor `null`, `method` o `source` desconocidos, `_version`, `session.started_at`, `status`, `acceso`, `flujos` o `provenance` del plan, `updated_at` o elementos de `plan_revisions` de tipo erróneo | Nada. `qap_status` tampoco los devuelve: de cada elemento del plan solo copia los campos conocidos de tipo correcto |
| `auth/profiles.json` | `env`, `role`, `verified`, `login_origin` o `verified_route` de tipo erróneo | El número de perfiles que devuelve `qap_status` |
| `.qa/modules/index.json` | Nombre válido sin carpeta | Fila `ERROR` |
| `module-candidates.json` | `id` o `nombre` repetidos o vacíos | Nada |
| `rules.yaml`, `selectors.json`, `module-candidates.json` e índices de módulos | Tipo erróneo en campos que no figuran en la primera tabla, como `required` o `minlength` | Nada |
| `.qa/modules/<módulo>/context.yaml` | Carpeta, sintaxis rota, sin contenido, o raíz o `routes` de tipo erróneo. `qap_status` solo comprueba que exista; lo lee la tabla del CLI cuando no hay `views/default/context.yaml`, y solo avisa si supera un [límite](#límites-de-lectura) | Fila `ERROR` si es una carpeta, tiene la sintaxis rota o no tiene contenido; 0 rutas si la raíz o `routes` son de otro tipo. Los elementos `null` de `routes` cuentan como rutas |
| `views/default/context.yaml` | `routes` de tipo erróneo, y los problemas de la primera tabla si el módulo no llega a comprobarse | Lo mismo que en la fila anterior |
| Casos de prueba en `tests/` | Carpeta, sintaxis rota, vacío, sin permiso o raíz que no es un objeto. Solo avisa si supera un [límite](#límites-de-lectura) | El caso cuenta en el total, pero no como editado manualmente |
| `lifecycle.json`, `profiles.json`, índices, `rules.yaml`, `.qa/logs` y `.qa/reports` | Que sea una unión rota: equivale a que falte (salvo en `lifecycle.json`, comprobado a mano) | Nada |
| `.qa/executions/*.json` | Contenido: solo se cuentan los archivos | Nada |
| `.qa/project/sessions/<sesión>.report.md` | Contenido: solo se comprueba que exista y sea un archivo | Nada |
| `.qa/project/auth` o `.qa/modules/<módulo>/views` | Que sea un archivo en lugar de una carpeta: equivale a que falte | "Ninguno" en los perfiles; nada en la vista |
| `.qa` o `.qa/project` | Que sea un archivo en lugar de una carpeta | "El proyecto no esta inicializado." |
| `.qa/runtime/qap-version-diagnostics.jsonl` y `.qa/logs/` | Contenido ilegible: son registros propios de QAP | Nada |
| `.qa/runtime` | Que sea un archivo en lugar de una carpeta | Nada |
| `.qa/runtime/qap.sqlite` | Contenido ilegible, si no hay ninguna publicación interrumpida. Si la hay, [bloquea](#límite-conocido-publicaciones-interrumpidas) | Nada |
| `.qa/runtime/runs/<id>/.qap-publication-pending` | Carpeta, JSON roto, vacío, o un JSON sin los datos de una publicación. El valor `null` sí [bloquea](#límite-conocido-publicaciones-interrumpidas) | Nada |
| `package.json`, `.env.example`, `vite.config.ts`, `docker-compose.yml` y `README.md` del proyecto | Contenido ilegible: solo sirven para sugerir servicios y documentos | Nada |

Límite conocido: la librería YAML escribe en stderr, con sus valores, la etiqueta no reconocida, la directiva no reconocida o la clave que es una lista o un objeto cuando están en `views/default/context.yaml` de un módulo en entrevista. Ese archivo lo lee `packages/mcp/src/server.ts` (línea 251). Además, un aviso puede nombrar una clave no permitida de `context.yaml`, y si la clave es una lista, el nombre la incluye entera.

Límite conocido: si `.qa/` no tiene permiso de escritura, `status` puede escribir en stderr la traza `[QAP MCP Technical Diagnostic Log Error]` antes de terminar con un código de la lista (comprobado a mano). La escribe `packages/mcp/src/technical-diagnostics.ts` (línea 65) cuando no puede guardar su registro, y es anterior a esta migración.

Un proyecto con `qa.config.json` y sin `context.yaml` no llama a `qap_status`, no imprime `Aviso` y no se bloquea por lo que indica el apartado siguiente. Si ese archivo no se puede leer o no es un objeto, muestra "Error al leer la configuracion del proyecto." Si `name` o `defaultEnv` faltan, son `null` o están vacíos, muestra "Sin nombre" y "local"; si son de otro tipo que no es texto, "no válido". Un `profiles.json` ilegible muestra "Perfiles de autenticacion: Error de lectura".

### Qué bloquea el comando

Estos son ejemplos de estados del proyecto que terminan con un código distinto de 0; la lista cerrada de códigos está en [Cómo terminan](#cómo-terminan-status-y-plan). En todos el código es 69, salvo donde se indica, haya o no además archivos corruptos. Las que dependen de cómo se selecciona la carpeta están en [Selección de workspace](#selección-de-workspace).

| Causa | Error que muestra |
|---|---|
| Raíz sin autorizar | `workspace_persistent_authority_required` |
| Proyecto borrado | `project_deleted_tombstone` |
| `.qa`, `.qa/project`, `.qa/modules`, `.qa/executions`, `.qa/cache` o `.qa/plans` es una unión (_junction_) | `workspace_preparation_failed: Unsafe …`. Si `.qa/modules` es una unión rota, `ENOENT…` |
| `context.yaml`, `environments.yaml` o `lifecycle.json` del proyecto, o `.qa/.gitignore`, es una unión | `workspace_preparation_failed: Unsafe bootstrap path`. Si está rota, `EISDIR…`, salvo en `lifecycle.json`, que con `context.yaml` presente no avisa |
| `.qa/runtime` o `.qa/runtime/runs` es una unión | `invalid_arguments: Invalid tool arguments.` hasta que el proyecto queda registrado; después, `workspace_preparation_failed: Unsafe symbolic link or reparse point rejected: <ruta>` |
| Unión en otro lugar dentro de `.qa/`, si no está rota | `invalid_arguments: Invalid tool arguments.` |
| Enlace simbólico en lugar de unión (no verificado) | Los mismos |
| `context.yaml`, `environments.yaml` o `lifecycle.json` del proyecto, o `.qa/.gitignore`, con un enlace duro | `workspace_preparation_failed: Unsafe bootstrap path` |
| Un archivo en el lugar de `.qa/modules`, `.qa/executions`, `.qa/cache` o `.qa/plans` | `workspace_preparation_failed: EEXIST…` |
| Una carpeta de `.qa/` sin permiso de lectura (comprobado a mano; la prueba automática simula el error) | `project_state_unreadable: EPERM en .qa/<carpeta>`. Si es `.qa/runtime/runs` y el proyecto ya está registrado, `workspace_preparation_failed: EPERM…` |
| Publicación interrumpida que no se puede recuperar, con el proyecto ya registrado | `workspace_preparation_failed: …`. Ver [abajo](#límite-conocido-publicaciones-interrumpidas) |
| Más de 20 000 archivos y carpetas dentro de `.qa/` | `project_entry_limit_exceeded: .qa/ contiene más de 20000 archivos y carpetas; la mayoría está en .qa/<carpeta>` |
| Almacenamiento del host ocupado durante la consulta. Si ya lo está al empezar, el código es 1 | `project_storage_busy` |
| Otro proceso retiene el bloqueo del proyecto más de 2 s tras la consulta | `project_gate_not_recovered` |
| Permiso del proyecto revocado en el host (la prueba simula la respuesta) | `capability_access_revoked`, tras un segundo intento |

El primer `status` registra el proyecto; las filas que dicen "ya registrado" se aplican desde el segundo.

Con `workspace_preparation_failed`, el mensaje del servidor no siempre nombra el archivo. El CLI lo conserva entero y añade "Revisa en el proyecto:" con las rutas de la tabla que encuentra en ese estado, cinco como máximo.

### Límite conocido: publicaciones interrumpidas

Una ejecución que se interrumpe al publicarse deja el marcador `.qa/runtime/runs/<id>/.qap-publication-pending`. Al preparar el workspace, el servidor intenta terminarla o descartarla. Para ello lee el marcador, `.qa/runtime/qap.sqlite`, `.qa/executions/`, `.qa/cache/history/` y `.qa/reports/screenshots/<operación>/`. Si algo de eso está dañado, bloqueado o es de otro tipo, puede fallar.

La clase es siempre la misma: código 69 y `workspace_preparation_failed:` seguido del mensaje original del sistema, de SQLite o de JavaScript. Ese texto depende de qué falle y no forma parte del contrato. Ejemplos:

| Contenido | Texto |
|---|---|
| El marcador contiene `null`, también en una carpeta `.qa/runtime/runs/.qap-recovery-<operación>` | `Cannot read properties of null (reading 'operationId')` |
| Marcador válido de un proceso terminado y `.qa/runtime/qap.sqlite` sin una cabecera de SQLite | `file is not a database` |
| Lo mismo, con la cabecera intacta y el resto dañado (comprobado a mano) | `database disk image is malformed` |
| Lo mismo, con `qap.sqlite` como carpeta | `unable to open database file` |
| Lo mismo, con una tabla `runs` sin la columna `run_id` | `no such column: run_id` |
| Lo mismo, con `qap.sqlite` retenido por otro proceso (comprobado a mano) | `database is locked` |
| Lo mismo, con la ejecución ya guardada y `.qap-committed` como carpeta | `EISDIR: illegal operation on a directory…` |
| `.qa/runtime/runs` es un archivo, con o sin marcador | `ENOTDIR: not a directory…` |
| Marcador con datos de la ejecución incompletos o de otro tipo (comprobado a mano) | `Cannot read properties of undefined (reading 'map')`, `Cannot read properties of null (reading 'id')`, `Unknown named parameter…` |
| Una carpeta donde va un archivo, o al revés, en `.qa/reports/screenshots/<operación>` o `.qa/cache/history` (comprobado a mano) | `ENOENT…`, `EISDIR…` |
| Una unión en esas rutas (comprobado a mano) | `Unsafe symbolic link or reparse point rejected: <ruta>` |

`status` añade "Revisa en el proyecto:" con el marcador mientras exista; `plan`, no. En algunos fallos, como los datos incompletos de los casos de la ejecución o el historial en una ruta de otro tipo (comprobados a mano), el servidor ya ha borrado el marcador: el mensaje no nombra ninguna ruta, el siguiente `status` termina con código 0 y esa publicación no queda registrada por completo.

El defecto es anterior a esta migración y ya afectaba a las herramientas del MCP. `status` no pasaba por ahí y ahora sí. No se puede corregir desde el CLI ni desde `qap_status`, que todavía no ha empezado. Corrección pendiente, con todos los orígenes conocidos:

- `packages/playwright-runner/src/provisional-execution.ts`:
  - `inspectRecoverableProvisionalPublications` (línea 458) y `recoverProvisionalPublications` (línea 483): salir si `runs` no es una carpeta (líneas 462 y 487).
  - Tras analizar el marcador en ambas, saltarlo si no es un objeto. Hoy se lee `info.operationId` sin comprobarlo (líneas 471 y 496).
  - `hasCommittedRun` (línea 354): si `qap.sqlite` no se puede leer, dejar la publicación pendiente en lugar de lanzar. No se debe devolver `false`, porque eso descarta la ejecución.
  - La escritura de `.qap-committed` y la ruta de las capturas (líneas 500 a 502): tratar el fallo de una publicación sin detener las demás.
- `packages/mcp/src/application/application-service.ts`: la conciliación de intentos (línea 4245) y el registro de la ejecución recuperada (línea 4299) usan los datos del marcador sin validar su forma. Deben validarla antes de borrar el marcador.

Mientras tanto, para desbloquear un proyecto hay que apartar la carpeta de `.qa/runtime/runs/`, o el archivo `.qa/runtime/runs`, que nombra el mensaje. Si es `database is locked`, basta con cerrar el proceso que retiene el archivo.

### Coste por volumen

Antes de responder, `qap_status` comprueba que ninguna entrada de `.qa/` sea un enlace, y esa comprobación resuelve la ruta completa de cada una. Medido una vez con el ejecutable en Windows, con archivos en `.qa/executions/` (no verificado por una prueba automática):

| Archivos | `status` | `status <module>`, que no usa el MCP |
|---|---|---|
| 0 | 2,2 s | 1,4 s |
| 2 000 | 7,6 s | 1,7 s |
| 5 000 | 12,7 s | 1,5 s |
| 19 000 | 41,6 s | 1,1 s |
| 20 001 | Se bloquea en 1,7 s | 1,1 s |

Otra medición, con la máquina ocupada, dio 88 s con 19 000. `plan` hace la misma comprobación: con 19 000 archivos y la máquina ocupada tardó entre 69 y 81 s. El coste está en `noLinks` y `projectRoot`, en `packages/mcp/src/handlers/state-services.ts` (líneas 176 y 204), que comparten todas las herramientas. Corrección pendiente: comprobar la cadena de carpetas una vez por carpeta y no por archivo. El límite de 20 000 es de esa misma comprobación; `qap_status` cuenta las entradas antes de empezarla para no esperar a que falle, y no la omite.

`plan` lee además todos los casos del módulo, y cada uno se comprueba en el CLI y otra vez en `qap_plan`. Medido una vez con el ejecutable, con casos de un paso (no verificado por una prueba automática):

| Casos del módulo | `plan` |
|---|---|
| 0 independientes | 3,6 s |
| 500 independientes | 8,5 s |
| 1 000 independientes | 14,2 s |
| 2 000 independientes | 22,6 s |
| 3 000 independientes | 35,0 s |
| 4 900 independientes | 53,7 s |
| 5 100 independientes | Se bloquea en 1,9 s |
| 2 900 en cadena | 34,6 s |
| 3 100 en cadena | Se bloquea en 31,2 s |

Los límites de 5 000 casos y de 3 000 en cadena los comprueba `qap_plan` antes de ordenar los casos; el primero, también el CLI antes de escribir nada y contando los que va a generar. Existen porque `resolveOrder` y `detectCycles` (`packages/knowledge/src/graph/dependency-graph.ts` y `cycle-detector.ts`) se llaman a sí mismas por cada eslabón: con 8 000 en cadena se agotaba la pila. También enumeran todos los ciclos, así que con dependencias circulares y más de 1 000 dependencias en total, `cyclic_dependency` nombra un solo ciclo. Corrección pendiente: hacerlas iterativas.

## Qué escribe `qap status`

Antes de migrar, `status` solo leía el proyecto. Ahora `qap_status` prepara el workspace antes de responder. No sobrescribe archivos de `.qa/project/` ni `.gitignore`: solo crea los que faltan. `src/__tests__/status-writes.test.ts` fija la tabla de estados y las rutas que cambian en cada uno. Lo marcado con † se dedujo del código y no tiene prueba en el CLI.

| Estado de partida | Workspace | Host |
|---|---|---|
| Sin `context.yaml`, `environments.yaml` ni `qa.config.json` | Nada | Nada |
| `qa.config.json` sin `context.yaml`, con o sin `environments.yaml` | Nada: no llama al MCP | Nada |
| Raíz sin autorizar y sin diálogo | Nada | Diagnóstico y registro del bloqueo |
| Raíz autorizada sin proyecto registrado (por ejemplo, tras `qap init`) | Lo que falte de `.qa/` | Alta del proyecto y diagnóstico |
| Proyecto registrado y completo | Nada, salvo los registros de la tabla siguiente | Diagnóstico |
| Proyecto registrado al que le falta algo | Solo lo que falta | Diagnóstico |

"Nada" en el host no cuenta `project-operations.sqlite`, que el ejecutable `qap` ya creaba antes para el bloqueo.

### En el workspace

| Ruta | Cuándo |
|---|---|
| `.qa/project/`, `.qa/modules/`, `.qa/cache/`, `.qa/executions/`, `.qa/plans/` | Si faltan. `qap init` no crea `plans/`, así que el primer `status` la añade |
| `.qa/project/context.yaml` | Si falta. `project_name` es el nombre de la carpeta |
| `.qa/project/environments.yaml` | Si falta. Entorno predeterminado `local`, sin entornos |
| `.qa/project/lifecycle.json` | Solo si faltan a la vez este archivo y `context.yaml`. Con `context.yaml` presente no se crea |
| `.qa/.gitignore` | Si falta |
| `.qa/runtime/qap-version-diagnostics.jsonl` | Se crea si falta. Añade una línea cuando cambia la versión del servidor o el resultado del diagnóstico, salvo que ya supere 8 MB † |
| `.qa/logs/qap-events.jsonl` y `.qa/logs/QAP_PRUEBA_USUARIO.md` | En cada consulta, si el proyecto tiene registrada la URL de la aplicación (por ejemplo, con `qap_start`). Si el `.md` existe y no lo generó QAP, se usa `QAP_PRUEBA_USUARIO.generated.md` † |
| `.qa/runtime/`, `.qa/executions/` y `.qa/cache/history/` | Solo si una ejecución anterior quedó interrumpida al publicarse: el servidor la termina o la descarta †. Si no puede, el comando [se bloquea](#límite-conocido-publicaciones-interrumpidas) |

### En el host

Las rutas parten de `%USERPROFILE%\.qap`, o de `QAP_MCP_HOST_DATA_DIR`. `QAP_MCP_WORKSPACE_HOST_DIR` y `QAP_MCP_APP_SERVICE_DIR` cambian la ubicación de `workspaces/` y `application/`.

| Ruta | Cuándo |
|---|---|
| `workspaces/project-operations.sqlite` | Archivo del bloqueo. Se crea si falta. Comprobado a mano con el ejecutable |
| `workspaces/<huella de la raíz>/knowledge.sqlite` | Almacén de conocimiento, si falta. Si existe con 0 bytes, se recrea † |
| `application/app-service.sqlite` | Se crea si falta. Si la raíz no tiene proyecto, se dan de alta el proyecto, con el nombre de la carpeta, y su permiso `access`. Un permiso revocado no se repone: el comando se bloquea † |
| `application/projects/<proyecto>/` con `artifacts/` y `sessions/` | Al dar de alta el proyecto |
| `diagnostics/<proceso>/authorization.jsonl` | En cada consulta que llama al MCP. Cada ejecución de `qap` crea su propia carpeta |
| `workspaces/logs/qap-events.jsonl` y `workspaces/logs/QAP_PRUEBA_USUARIO.md` | Si la consulta termina bloqueada o con error y no se puede registrar en el proyecto |
| `diagnostics/technical_errors.log`, y `.qa/logs/technical_errors.log` en el workspace | Si falla la preparación del workspace †. El del host, además, si falla la interpretación del estado o `qap_status` termina con `project_state_unreadable` |
| `workspaces/host-session.key` | En Windows interactivo, si falta y `QAP_SESSION_KEY` no está definida. Comprobado a mano con `qap plan`, que usa el mismo arranque; sin prueba automatizada |
| `workspaces/authorized-roots.json` y `application/app-service.sqlite` | Si el operador aprueba el diálogo de autorización † |

Al arrancar, el servidor también termina borrados de proyectos y limpiezas de credenciales que quedaran pendientes en el host, aunque sean de otro proyecto †.

### Límite conocido: `qa.config.json`

`qap plan` y cualquier otro cliente MCP también preparan el workspace. En un proyecto con `qa.config.json` y sin `context.yaml`, crean `context.yaml` con el nombre de la carpeta, y desde entonces `status` muestra ese nombre. Se comprobó con `qap plan`. El CLI no puede evitarlo: hace falta que el servidor lea `qa.config.json` al crear `context.yaml`, o el parámetro propuesto `readOnly` en `qap_status` para las consultas. Para corregir un proyecto afectado, edita `project_name` en `context.yaml`.
