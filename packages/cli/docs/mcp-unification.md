# Unificación del CLI sobre `@qap/mcp`

QAP tiene un solo MCP primario (`@qap/mcp`). El CLI debe ser su cliente fino, mediante `withLocalQapClient` y `callLocalQapTool`. Los siete comandos de este inventario ya pasan por él: `context`, `search`, `update`, `rollback` y `prune`, enteros; `status` y `plan`, en parte. Las tablas dicen con qué herramienta y qué falta en `@qap/mcp` para cerrar esos dos.

Los parámetros y acciones marcados como **propuesto** no existen hoy.

## Resumen

| Comando | Estado | Herramienta usada | Qué falta en `@qap/mcp` |
|---|---|---|---|
| `status` | parcial | `qap_status` | Métricas por módulo, entorno predeterminado y modo sin escritura |
| `plan <module>` | parcial | `qap_plan` | Generación happy path, BVA y RBAC; vista previa |
| `context <module>` | migrado | `qap_project` (`module_context`) | Nada |
| `search <query> [module]` | migrado | `qap_project` (`search_selectors`) | Nada |
| `update [module]` | migrado | `qap_project` (`module_update_preview`, `module_update_apply`) | Nada |
| `rollback [module]` | migrado | `qap_project` (`module_backups`, `module_rollback`) | Nada |
| `prune` | migrado | `qap_prune` | Nada |

En los cinco últimos, el CLI valida las opciones, pregunta e imprime; leer, comparar, respaldar, restaurar y borrar lo hace el servidor. Usan `src/lib/module-tool.ts`. No se añadió ninguna herramienta: son acciones nuevas de `qap_project` y parámetros nuevos de `qap_prune`.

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

| Suboperación | Estado | Cómo |
|---|---|---|
| Descripción, URL base, rutas, reglas y variables | migrado | `qap_project` con `action="module_context"` y `module_key`; solo lectura (las variables sensibles se redactan con `[REDACTED]`). Los elementos vacíos de `rules` se omiten y se avisa en `advertencias_archivos[]` (código `module_context_rules_invalid`) |

### `search <query> [module]`

| Suboperación | Estado | Cómo |
|---|---|---|
| Búsqueda en todos los módulos o en uno | migrado | `action="search_selectors"`, `query` y `module_key` opcional; salida `matches[]` con `module`, `key` y `selector`, y `total` |

### `update [module]`

| Suboperación | Estado | Cómo |
|---|---|---|
| Diff y `--dry-run` | migrado | `action="module_update_preview"` y `module_key`; salida `diff[]`, `protected_files[]`, `confirmation_token` y, si una vista tiene prioridad sobre lo que se va a escribir, `shadowed_by[]` |
| Aplicación, `--yes`, respaldo y hash semántico | migrado | `action="module_update_apply"` con `confirmation_token`; salida `applied[]` (las entradas del diff que el servidor encuentra en disco al releer lo escrito), `applied_count` (su número), `backup_id` y `backup_path`. Sin `--yes`, el CLI pregunta entre las dos llamadas; si no hay terminal interactiva, no llama a `module_update_apply` y termina con código 2. Solo anuncia el éxito si `applied` coincide con el diff que mostró |
| `--force` | migrado | `include_protected: true` en las dos acciones |

La fuente del diff es `.qa/cache/discover/<module>.module.json`. Los expedientes de `qap_discover` están en otro almacén y no intervienen.

La vista previa y la aplicación salen del mismo cálculo. Se compara con `context.yaml` y `selectors.json` de la raíz del módulo, que es donde se escribe. Si a lo descubierto le falta la descripción, las etiquetas o la ruta, se conserva el valor guardado: no se anuncia ni se escribe. Solo se escriben los campos y selectores del diff; el resto de cada archivo queda como estaba.

### `rollback [module]`

| Suboperación | Estado | Cómo |
|---|---|---|
| Listar respaldos | migrado | `action="module_backups"` con `module_key`; salida `backups[]`, `selected` y `confirmation_token` |
| Restaurar, `--to`, `--yes` | migrado | `action="module_rollback"` con `module_key`, `backup_id` y `confirmation_token`. Conserva la validación de `manifest.json` y `semantic-hash.json`, el bloqueo del módulo y la copia en dos fases. Sin `--yes`, el CLI pregunta entre las dos llamadas; si no hay terminal interactiva, no llama a `module_rollback` y termina con código 2 |
| `--to` sin módulo | migrado | `module_backups` solo con `backup_id`: usa el primer módulo que tenga ese respaldo |

`qap_project` con `action="recover"` recupera proyectos borrados, no respaldos de módulo, y está bloqueada.

### `prune`

El comando pasa entero por `qap_prune` y siempre envía `includeExecutions: true`. Una llamada directa a la herramienta que no lo indique no toca `.qa/executions/` ni el historial.

| Suboperación | Estado | Parámetro de `qap_prune` |
|---|---|---|
| `--dry-run` | migrado | `dryRun`: audita una copia de la base y devuelve los candidatos |
| `--older-than-days` | migrado | `olderThanDays`. Sin la opción no se envía: vale 30 días para las corridas y ningún límite de edad para las ejecuciones |
| `--max-entries` (sin límite por defecto) | migrado | `maxEntries`; sin la opción se envía `0`, que es sin límite por cantidad |
| `--max-bytes` | migrado | `maxBytes`; salida `quotaSatisfied` y `remainingRuntimeBytes` |
| `--include-screenshots` | migrado | `includeScreenshots` |
| `--include-hashes` | migrado | `includeHashes` |
| Poda de `.qa/executions/` y marca `execution_exists: false` en el historial | migrado | `includeExecutions` |
| Fallo al borrar | migrado | Error `prune_incomplete`, con lo que se llegó a borrar |

El servidor planifica todo antes de borrar nada. Después marca el historial y borra, en este orden, artefactos, ejecuciones, hashes y corridas; se detiene en el primer fallo.

## Selección de workspace

`withLocalQapClient` abre un servidor nuevo sin workspace activo. En ese estado, `targetPath` no lo selecciona y las herramientas responden `workspace_not_bound`, aunque la raíz esté autorizada.

Por eso los comandos pasan el directorio actual con `withLocalQapClient(run, { workspaceRoot })`. El cliente anuncia esa carpeta como única raíz MCP (`roots/list`), igual que un IDE, y el servidor la vincula. No se modifica el entorno del proceso.

Lo usan `status` y `plan` (mediante `src/lib/project-tool.ts`), `context`, `search`, `update`, `rollback` y `prune` (mediante `src/lib/module-tool.ts`, que se apoya en el anterior), `test`, `run`, `discover --amend` y `discover --phase repo-map`.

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
| `context`, `search`, `update`, `rollback`, `prune` | No pedían autorización | Exigen que el host autorice la carpeta, también para consultar o simular; si no, código 69. Afecta a los scripts que los usen en carpetas sin autorizar. Si la carpeta no tiene `.qa/`, responden como antes sin consultar al servidor |
| Los cinco | Funcionaban en un proyecto borrado del host | Código 69 y `project_deleted_tombstone` (no verificado en el CLI) |
| Los cinco | Seguían los enlaces y uniones de `.qa/` | Código 69: `Una carpeta de .qa es un enlace o una unión; QAP no la sigue.` `search` sin módulo omite el módulo enlazado |
| Los cuatro que reciben un módulo | Un nombre como `../x` o `a/b` salía de `.qa/modules/` o entraba en una subcarpeta. En Windows, `checkout.` abría `checkout` | Se tratan como un módulo que no existe, igual que los nombres reservados de Windows (`con`, `nul`, `com1`…) y los terminados en punto o espacio, en cualquier sistema |
| `context`, `update`, `rollback` | Interpretaban archivos de cualquier tamaño | Un YAML de más de 256 KB, un JSON de más de 8 MB o un YAML que agota el plazo de análisis termina con código 65 sin escribir nada |
| `context`, `update`, `rollback`, `prune` | Ante un archivo ilegible mostraban el mensaje del analizador, de SQLite o de JavaScript | El mismo código 1, con un texto que nombra el archivo y no cita su contenido |
| `context` | Mostraba todas las variables del módulo en claro | Oculta con `[REDACTED]` las variables de nombre sensible o cuyo valor contiene credenciales o secretos |
| `context` | Con un elemento vacío en `rules` de `context.yaml` terminaba con código 1 antes de mostrar las variables | Lo omite, muestra `Aviso: <archivo> 'rules' tiene N elemento(s) vacío(s), que se omiten.` y termina con código 0. Las variables se redactan igual |
| `search` | Mostraba todas las coincidencias y admitía cualquier consulta | Muestra como máximo 20 000 filas, u 8 MB de texto, con el total real; una consulta de más de 4096 caracteres termina con código 69 (`invalid_arguments`). `search` omite un módulo cuyo archivo supera los límites. A los 15 s deja de leer módulos; si no los revisó todos, muestra `Búsqueda incompleta: no se revisaron todos los módulos.` y el total es el de los revisados |
| `update`, `rollback` | Si los archivos cambiaban durante la pregunta, aplicaban lo que hubiera | Código 69 y no escriben nada |
| `update` | Si la raíz de `context.yaml` era una lista, mezclaba sus índices como claves | La sustituye por un contexto limpio. El original queda en el respaldo |
| `update` | Anunciaba como `(vacío)` la descripción, las etiquetas o la ruta que lo descubierto no traía, creaba un respaldo y no las cambiaba, así que el diff reaparecía en cada ejecución | Conserva el valor guardado y no lo anuncia. Solo escribe los campos y selectores del diff |
| `update` | Anunciaba el éxito con el número de cambios de la vista previa, sin comprobar lo escrito | Lo anuncia solo si el servidor encuentra en disco, uno por uno, los cambios que se mostraron. Si no, código 1 |
| `update` | Con `views/default/` comparaba contra la vista y escribía en la raíz del módulo, así que el diff se repetía | Compara y escribe la raíz, y avisa de que la vista tiene prioridad. No modifica la vista |
| `update` | En un fallo a medias mostraba solo dónde estaba el respaldo | Añade qué cambios llegaron a escribirse |
| `update` | Sin `--yes` y sin terminal interactiva abría igualmente el diálogo de confirmación: con la entrada vacía terminaba con código 1 y un error del diálogo, y una `y` recibida por la entrada redirigida aplicaba los cambios | Muestra el diff, no modifica ni respalda nada y termina con código 2 y un texto que pide `--yes`. Afecta a los scripts y a la integración continua que lo llamen sin `--yes`, también a los que respondían por la entrada. `--dry-run` y un módulo sin diferencias siguen terminando con código 0 |
| `rollback` | Un fallo a medias mostraba el error del sistema y podía dejar archivos `.rollback-tmp` | El mismo código 1, con cuántos archivos se restauraron y sin temporales |
| `rollback` | Un archivo del manifiesto fuera del respaldo se leía para comparar su hash | Se da por ausente, con el mismo código 65 |
| `rollback` | Listaba las carpetas de respaldo que empiezan por punto. `--to` sin módulo fallaba con `ENOTDIR` si había un archivo suelto en `.qa/cache/backups/` | Las omite: son respaldos que no llegaron a publicarse. El archivo suelto se ignora |
| `rollback` | Sin `--yes` y sin terminal interactiva restauraba sin preguntar | Lista los respaldos, no restaura nada y termina con código 2 y un texto que pide `--yes`. Afecta a los scripts y a la integración continua que lo llamen sin `--yes` |
| `prune` | Sin `--max-entries` conservaba como mucho 50 corridas sin fijar y 50 ejecuciones | No limita por cantidad. Sin opciones solo caducan las corridas de 30 días, los videos de 7 y las trazas de 14; no elimina ejecuciones |
| `prune` | Con un `.jsonl` corrupto terminaba con código 1 después de borrar | El mismo código, sin borrar nada |
| `prune` | Si no podía borrar un hash o reescribir un `.json` del historial, terminaba con código 0 sin avisar | Código 1 y `prune_incomplete` |
| `prune --include-hashes` | Contaba las carpetas de `.qa/cache/hashes/`, que no borraba | No las cuenta |
| `prune` | Creaba `.qa/runtime/qap.sqlite` si no existía | No la crea. Si marca el historial, deja la carpeta vacía `.qa/cache/locks/`, la de los bloqueos de archivo |

Antes de escribir, `plan` comprueba que los casos que genera caben en los [límites de tamaño y número](#límites-de-lo-que-genera-plan) con los que después se leen: mide el texto exacto de cada archivo y suma los demás casos del módulo. Si no caben, no escribe ninguno.

Después de empezar a escribir, el comando todavía puede terminar con error: porque falle la escritura de un archivo, porque venza el plazo de 30 s para prepararlos y escribirlos, porque `qap_plan` agote el suyo o el de análisis, o porque `qap_plan` rechace los casos que ya había (identificadores repetidos, dependencias ausentes o circulares, cadena demasiado larga). Entonces quedan en `tests/cases/` los casos generados que se hayan escrito, todos si el rechazo es de `qap_plan`, y el `plan.json` anterior no cambia. Al repetir el comando se escriben, con los mismos nombres, solo los que faltan o cambiaron; un caso cuyos datos ya son los mismos no se reescribe. Un caso generado por una regla que después se quita no se borra y sigue contando. Un caso de más de 256 KB que escribiera una versión anterior se sigue rechazando con `project_file_too_large`; hay que borrarlo y corregir la regla que lo pidió.

Tras cada llamada al MCP, los siete comandos recuperan el bloqueo del proyecto con una espera máxima de 2 s. Si otro proceso lo retiene más tiempo, terminan con código 69 y `project_gate_not_recovered`. El mensaje dice si la operación se completó, y dónde está el respaldo en `update`; si solo se completó una consulta, como la previa de `update` y `rollback`, y no se modificó nada; o si la herramienta no guardó ningún resultado (respuesta `empty` de `qap_plan`). Un `project_storage_busy` (código 1 al empezar, 69 si lo devuelve la herramienta) indica que esa llamada no se completó.

`status <module>` y `plan --preview` siguen funcionando sin autorización. `context`, `search`, `update`, `rollback` y `prune` la exigen, salvo si la carpeta no tiene `.qa/`.

## Cómo terminan `context`, `search`, `update`, `rollback` y `prune`

Con código 0, o con una línea `qap: error: <texto>` y otro código:

- **Errores propios.** Son los de la tabla. Muestran solo el texto, sin el código delante, como antes de migrar.
- **Bloqueos del host.** Autorización, almacenamiento ocupado, proyecto restablecido o borrado, argumentos rechazados. Llevan el código delante y terminan en 69, como en [`status` y `plan`](#cómo-terminan-status-y-plan). Los que detecta el ejecutable al empezar terminan en 1.
- **Opciones de `prune` que no son números válidos.** Código 1, sin consultar al servidor.
- **Uso incorrecto.** Falta un argumento obligatorio o la opción no existe: código 2. `update` sin módulo y `rollback` sin módulo ni `--to`: código 65.
- **`rollback` sin `--yes` y sin terminal interactiva.** Código 2. Lista los respaldos, no restaura nada y el texto pide repetir el comando con `--yes`. La falta de respaldos, un identificador que no existe y los bloqueos del host se informan antes, con su código.
- **`update` sin `--yes` y sin terminal interactiva.** Código 2, con el mismo criterio que `rollback`: la entrada estándar no es una terminal. Muestra el diff, no llama a `module_update_apply`, no modifica ni respalda nada, y el texto pide repetir el comando con `--yes`, o con `--dry-run` para ver solo el diff. Solo ocurre cuando habría que preguntar: `--dry-run` y un módulo sin diferencias terminan con código 0 sin `--yes`. Un módulo que no existe o sin descubrir, un archivo ilegible y los bloqueos del host se informan antes, con su código.
- **`update` que el servidor no confirma.** Si `applied` no coincide con el diff mostrado, entrada por entrada y en el mismo orden, el CLI no anuncia el éxito: código 1, con cuántos cambios confirmó el servidor y, si hubo respaldo, el `qap rollback` que lo restaura. No lleva código delante ni está en la tabla.

`src/__tests__/unified-commands.test.ts` comprueba que la tabla coincide con `MODULE_ERROR_CODES`.

| Código | Salida | Comando | Qué significa |
|---|---|---|---|
| `module_context_not_found` | 1 | `context` | El módulo no existe o no tiene `context.yaml` |
| `module_file_invalid` | 1 | `context`, `update`, `rollback` | Un archivo no se puede interpretar. El texto lo nombra |
| `module_file_too_large` | 65 | `context`, `update`, `rollback` | Un archivo supera los límites de lectura. El texto lo nombra |
| `module_not_found` | 65 | `update` | El módulo no existe |
| `module_not_discovered` | 65 | `update` | Falta ejecutar `qap discover` sobre el módulo |
| `module_operation_failed` | 1 | Todos menos `prune` | Un fallo del sistema o no previsto. El texto da el código del sistema y la ruta, si se conocen |
| `confirmation_stale` | 69 | `update`, `rollback` | Los archivos cambiaron después de la vista previa o, en `update`, mientras se leían. No se modificó nada |
| `update_incomplete` | 1 | `update` | Falló el respaldo o la escritura, o lo que quedó en disco no es lo anunciado. La respuesta trae `applied` y `pending` |
| `backups_not_found` | 65 | `rollback` | No hay respaldos |
| `backup_not_found` | 65 | `rollback` | El identificador no existe |
| `backup_integrity_failed` | 65 | `rollback` | El respaldo no coincide con su `manifest.json` o su `semantic-hash.json`. No se modificó el módulo |
| `module_locked` | 1 | `rollback` | Otro proceso, por ejemplo una prueba, usa el módulo |
| `rollback_incomplete` | 1 | `rollback` | Falló la copia o el reemplazo |
| `prune_audit_busy` | 1 | `prune --dry-run` | La base cambió mientras se copiaba |
| `prune_database_unreadable` | 1 | `prune` | `.qa/runtime/qap.sqlite` no se puede leer. No se eliminó nada |
| `prune_runtime_invalid` | 1 | `prune` | El identificador de una corrida apunta fuera de `runs/`. No se eliminó nada |
| `prune_history_invalid` | 1 | `prune` | Un `.jsonl` que hay que marcar no se puede interpretar. No se eliminó nada |
| `prune_incomplete` | 1 | `prune` | Falló un borrado o una escritura. El texto dice cuántos elementos se eliminaron y dónde falló |
| `prune_failed` | 1 | `prune` | Otro fallo al planificar. No se eliminó nada |
| `project_path_unsafe` | 69 | Los cinco | Una ruta de `.qa/` es un enlace o una unión |

`module_context_rules_invalid` no es un error y no está en la tabla: es el código del aviso que `module_context` devuelve en `advertencias_archivos[]` (`codigo`, `archivo`, `motivo`) cuando omite elementos vacíos de `rules`. El campo solo aparece si se omitió alguno. El archivo es el `context.yaml` que se leyó, el de la vista o el de la raíz, y el motivo da el número de elementos, no su contenido. `context` lo imprime bajo las reglas, sin caracteres de control, y termina con código 0.

`context`, `search`, `update --dry-run` y `prune --dry-run` no escriben en el proyecto ni lo registran en el host. Un servidor MCP de larga vida con el proyecto ya vinculado sí anota la llamada en `.qa/logs/`; el que abre el CLI, no.

**Token de confirmación.** `module_update_preview` y `module_backups` devuelven una huella de los archivos que intervienen, y la acción que escribe la vuelve a calcular con el proyecto bloqueado. No se guarda, así que sirve entre dos servidores distintos, y no concede ningún permiso. En `update`, además, todo lo que se interpreta tiene que coincidir con esa huella, y los archivos que se van a sobrescribir se comprueban otra vez justo antes del respaldo. Si algo no coincide, la respuesta es `confirmation_stale`: hay que repetir el comando y revisar el nuevo diff o la nueva lista. No hay reintento automático.

**Qué queda tras un fallo a medias:**

- `update`: si falla el respaldo, el módulo no cambia. Si falla después, el comando imprime la ruta del respaldo y el `qap rollback` que lo restaura. En los dos casos añade `Cambios escritos antes del fallo (a de n):` con los campos que el servidor encontró escritos, o `ninguno.`; un archivo que no se puede releer no cuenta como escrito. El `qap rollback` que sugiere no lleva `--yes`: sin terminal interactiva hay que añadirlo, igual que al propio `update`.
- `rollback`: si falla la copia, el módulo no cambia. Si falla el reemplazo, el texto dice cuántos archivos se restauraron; el respaldo sigue intacto y repetir el comando lo completa.
- `prune`: lo ya borrado no se recupera. Las marcas del historial de ejecuciones que no se llegaron a borrar se retiran, y repetir el comando con las mismas opciones continúa.

**Límites conocidos:**

- `context` y `module_context` ocultan con `[REDACTED]` las variables de nombre sensible o cuyo valor presenta formato de credencial o secreto; un secreto bajo un nombre genérico y sin formato reconocible seguiría visible, por lo que no se deben guardar contraseñas en `variables`.
- En los demás textos se oculta la frase que lleva el secreto. Solo cambia lo que se muestra: los datos guardados en `.qa` siguen sin cifrar. El detalle está en la [guía de migración](migracion-3.0.0.md#secretos-en-las-respuestas).
- `rules` no tiene esquema: `module_context` devuelve sus elementos, salvo los vacíos, y `context` imprime entero el que no tiene `description` ni `name`. Un `rules` que no es una lista cuenta como vacío, sin aviso.
- `qap_prune` exige una autorización publicada también en un host que la llame sin el CLI. Rechaza claves desconocidas, booleanos escritos como texto y números negativos, y `olderThanDays: 0` ya no equivale a 30.
- Con `views/default/` presente, `update` compara y escribe la raíz del módulo, y no modifica la vista: QAP sigue leyendo la vista y no lo actualizado. Solo avisa: `shadowed_by` en las dos respuestas, con los archivos de la vista que corresponden a los que se sobrescriben, y una línea `Aviso: <archivo> tiene prioridad sobre el archivo que se actualiza; QAP seguirá leyendo la vista.` en el CLI, tras el diff.
- El CLI y `@qap/mcp` tienen que ser de la misma versión. Con un `@qap/mcp` anterior, que no devuelve `applied`, `update` termina con código 1 y `el servidor confirmó 0 de N cambio(s)` aunque los cambios se hayan escrito. Ocurre, por ejemplo, con `packages/mcp/dist` sin recompilar.
- Si el proceso muere durante el reemplazo de `rollback`, el módulo puede quedar a medias. Si muere entre la marca y el borrado de `prune`, el historial marca como ausentes ejecuciones que siguen en disco. En los dos casos se resuelve repitiendo el comando (deducido del código, sin prueba).
- Un editor externo puede cambiar un archivo entre la última comprobación y la escritura. Los comandos de QAP que toman el bloqueo no. `qap discover` con `--amend` no lo toma al guardar `.qa/cache/discover/<module>.module.json`: si coincide con un `update`, este aplica lo que mostró o termina con `confirmation_stale`.
- `context` muestra de otra forma algunos valores YAML poco comunes: `.inf` y `.nan` en rutas y reglas se tratan como nulos, y una lista vacía en `description` o `baseUrl`, como si faltara. Una regla que es solo `.inf` o `.nan` no se muestra ni produce aviso (deducido del código, sin prueba).
- Cada llamada abre un servidor: `context`, `search` y `prune` hacen una; `update` y `rollback`, dos.

## Cómo terminan `status` y `plan`

Con el proyecto en el estado en que lo dejan un accidente o el uso normal (archivos truncados, mal formados, de otro tipo o editados a mano; uniones; permisos denegados; operaciones interrumpidas; archivos bloqueados; mucho volumen; dos comandos a la vez), `qap status` y `qap plan <module>` terminan de una de estas dos formas:

1. Código 0, con los avisos que correspondan.
2. Un bloqueo: una línea `qap: error: <código>: <texto>`, o solo `qap: error: <código>`, con un código de la lista siguiente y el código de salida que indica. Puede llevar debajo líneas con la forma de resolverlo.

El [procesamiento posterior al análisis](#límite-conocido-procesamiento-posterior-al-análisis) tiene topes de tiempo, de volumen y de memoria del proceso, y superarlos es uno de esos bloqueos. Queda una excepción más estrecha: la memoria se mide entre dos pasos del trabajo, así que una sola asignación muy grande entre dos medidas, o un proceso arrancado con menos de unos 256 MB de heap, todavía puede agotarla y morir sin código.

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
| `project_file_too_large` | 65 | `plan` | Un archivo que hay que leer supera los [límites](#límites-de-lectura), también el de tiempo de análisis, o anida o repite con alias demasiados elementos para analizarlo |
| `corrupt_test_case` | 65 | `plan` | Un caso está roto, su `id` o `depends_on` es de otro tipo, `depends_on` tiene un elemento que no es texto, o `tags` uno que no es texto, número ni booleano |
| `test_case_limit_exceeded` | 65 | `plan` | El módulo supera un límite de casos: número, cadena de dependencias, tamaño total, tamaño del `plan.json` que se guardaría o lo que generarían sus reglas y roles. También si vence el plazo o se supera el volumen de `plan` o de `qap_plan`. Ver [límites](#límites-de-lo-que-genera-plan) |
| `duplicate_case_ids` | 65 | `plan` | Hay identificadores de caso repetidos |
| `missing_dependencies` | 65 | `plan` | Un caso depende de otro que no existe |
| `cyclic_dependency` | 65 | `plan` | Los casos dependen unos de otros en círculo |
| `generated_case_invalid` | 65 | `plan` | Un caso generado no cumple el esquema (no verificado) |
| `no_test_cases` | 65 | `plan` | El módulo no tiene casos (no verificado: `plan` genera al menos uno) |
| `no_executable_test_cases` | 65 | `plan` | El módulo no tiene casos con pasos |
| `persistence_failed` | 65 | `plan` | No se pudo escribir `plan.json` |
| `plan_not_persisted` | 65 | `plan` | `qap_plan` respondió sin guardar el plan ni dar un código de esta lista (no verificado) |
| `sensitive_text_rejected` | 65 | Ambos | El texto enviado parece contener una contraseña, un código o un acceso. No se guarda nada |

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
| Alias de una misma ancla en un YAML, contando los que se multiplican entre sí | 49 en `status` y `qap_status`; 99 en `plan`, `qap_plan` y la comprobación del plan de `qap_test` |
| JSON | 8 MB (8 388 608 bytes), salvo `profiles.json` en `status`, 1 MB (1 048 576 bytes) |
| Índices de módulos, `modules` y `session.plan` de `lifecycle.json` | 20 000 módulos |
| Etiquetas y directivas YAML no reconocidas en un archivo que lee `qap_status` | 100 |
| Tiempo de análisis de YAML | 5 s por archivo y 15 s en total para los que lee el CLI; otro tanto para los que lee el servidor en la misma consulta. `qap_plan` y la comprobación del plan de `qap_test` analizan juntos los casos del módulo, con un solo plazo: lo que quede de esos 15 s |

El coste de un YAML depende de su contenido y no solo de su tamaño, así que se limita con un reloj: al vencer el plazo, el motor de JavaScript detiene el análisis esté donde esté, también dentro de la librería. Un comando dedica como máximo unos 30 s a analizar YAML, sea cual sea el contenido. El plazo limita el tiempo, no la memoria. Al agotarse un plazo:

- `status` termina con código 0 y avisa: `tarda más de 5 s en analizarse`, o `no se ha analizado: se agotaron los 15 s…; tampoco los YAML siguientes`, una vez y con el nombre del primero que se quedó sin analizar;
- `plan` termina con `project_file_too_large` y el nombre del archivo, lo lea el CLI o `qap_plan`, sea un caso o el `context.yaml` del módulo;
- `qap_test`, al comprobar el plan, responde `status: blocked` con ese mismo código y no ejecuta nada.

Cada análisis con plazo abre un hilo vigilante del motor, y el tiempo de crearlo se descuenta del plazo. `qap_plan` y la comprobación del plan de `qap_test` leen primero todos los casos del módulo y después los analizan juntos, con un solo vigilante para el lote; el `context.yaml` del módulo tiene el suyo, con su corte a los 5 s. Son dos vigilantes por llamada, sea cual sea el número de casos. Dentro del lote, un caso que tarda más de 5 s se rechaza igual, con `tarda más de 5 s en analizarse`, termine bien o con un error. Un caso que no termina, en cambio, no se corta a los 5 s, sino al agotarse el total de la llamada, y el mensaje depende de lo que llevara entonces: con 5 s o más, el del archivo; con menos, el de los 15 s. En los dos casos nombra el archivo y el código es `project_file_too_large`. El CLI, `qap_status` y las operaciones de módulo de `qap_project` siguen abriendo un vigilante por archivo.

En `plan`, en `qap_plan` y en esa comprobación de `qap_test` responde igual un YAML cuya profundidad o cuyos alias no admite el analizador, también si es `rules.yaml` o el `context.yaml` del proyecto, que solo lee `plan`. `status` avisa con `anida o repite con alias demasiados elementos para analizarlo` si es un caso o un `context.yaml` de módulo que `qap_status` no comprueba. Si es el `views/default/context.yaml` que `qap_status` comprueba al proponer la entrevista, el aviso es `no es YAML válido; se supone que la vista no usa una sesión guardada`, también con código 0. En `status <module>`, que no llama a `qap_status`, el `context.yaml` del módulo, sea o no el de la vista, termina con `project_file_invalid`. Ninguno de esos límites se confunde con un caso roto (`corrupt_test_case`) ni con un contexto vacío. Solo un archivo de configuración ausente o mal escrito (`context.yaml`, `selectors.json` y, en `plan`, también `rules.yaml` y `profiles.json`) cuenta como vacío.

El plazo cubre el análisis de YAML, no la lectura del disco, el resto del trabajo ni el JSON, cuyo coste solo se limita por tamaño. Las pruebas sustituyen el análisis por un bucle sin fin y comprueban que se corta; también leen 256 KB de llaves sueltas y de escapes no válidos en cada archivo YAML que usan los dos comandos.

Además, el análisis se detiene en el primer error de sintaxis. Medido una vez con 256 KB (no verificado por una prueba automática): esos dos contenidos, que a la librería le cuestan entre 11 y 51 s por análisis, tardan menos de 1 s, y un `status` o un `plan` completo con uno de ellos, entre 3 y 10 s. En JSON, 4 MB necesitan 0,7 s y 174 MB de memoria, y 16 MB, 3 s y 544 MB. El límite de claves existe porque otros lectores del servidor usan la búsqueda de claves repetidas de la librería YAML, cuyo coste es cuadrático: 256 KB de claves tardaban 61 s.

Los límites de tamaño cubren los archivos de las dos primeras filas que leen `status`, `plan`, `qap_status`, `qap_plan` y, al comprobar el plan, `qap_test`. El de 2 000 claves por objeto lo aplican los tres primeros; `qap_plan` y `qap_test` no, porque buscan las claves repetidas con un coste lineal. `qap_plan` comprueba los de tamaño también cuando se le llama sin el CLI, salvo con `case_workflow` (`packages/mcp/src/handlers/case-workflow.ts`, línea 153), que lee los casos sin límite. No cubren los que el servidor lee por su cuenta al preparar el workspace o al registrar la consulta: `.qa/logs/qap-events.jsonl`, los marcadores de `.qa/runtime/runs/` y `.qa/cache/history/`. Uno de cientos de MB en esas rutas podría agotar la memoria (no verificado).

### Límites de lo que genera `plan`

Los generadores tienen los límites generales del [procesamiento posterior al análisis](#límite-conocido-procesamiento-posterior-al-análisis). `plan` añade los suyos, más estrictos o más concretos. Todos terminan con `test_case_limit_exceeded` antes de escribir ningún caso, salvo la cadena de dependencias, el tamaño de `plan.json` y el plazo de `qap_plan`, que se comprueban con los casos ya escritos, y el plazo del comando, que puede vencer mientras los escribe:

| Qué | Límite |
|---|---|
| Longitud que pide una regla confirmada («máximo de N caracteres», «entre N y M caracteres», `maxlength`) | La que cabe en un caso de 256 KB. Ver [qué garantiza la comprobación](#qué-garantiza-la-comprobación-de-longitud) |
| Suma de los textos que pide cada regla por separado, con el `id` de la regla y su campo repetidos en cada caso | 134 217 728 caracteres |
| Tamaño de cada caso generado | 256 KB |
| Casos del módulo, contando los existentes y los generados | 5 000, y 32 MB (33 554 432 bytes) en total. `qap_plan` y `qap_test` aplican los dos a los casos del disco. Los tres dejan de leer casos al superar el total, y `plan` no guarda en memoria el contenido de los que lee: de un caso protegido con el nombre de uno generado conserva el `id` y las dependencias, y recortados el nombre y la categoría |
| Tamaño del `plan.json` que guarda `qap_plan`, que depende de los identificadores de los casos | 8 MB (8 388 608 bytes), el máximo con que se lee después |
| Roles del proyecto por reglas de categoría `actor` | 100 000 combinaciones |
| Nombre del archivo de un caso, que sale del `id` de la regla | 233 caracteres sin la extensión |
| Tiempo de los generadores y de estas comprobaciones | 10 s en total, con el mismo reloj que el YAML |
| Tiempo del comando hasta tener escritos los casos: generar, leer los que hay, ordenar, dar formato y escribir | 30 s en total |
| Tiempo de `qap_plan`: comprobar los enlaces de `.qa/`, leer los casos, ordenarlos y calcular las huellas | 30 s en total |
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

**Cerrado:** tiene topes de tiempo, de volumen y de memoria del proceso. Lo que sigue abierto está al final del apartado.

Lo que QAP hace con un archivo después de leerlo está en `@qap/knowledge` y `@qap/engine`. Los dos comprueban un presupuesto de tiempo, de volumen y de memoria, `ProcessingBudget` (`packages/engine/src/processing-budget.ts`):

| Límite | Por defecto | Máximo |
|---|---|---|
| `timeout_ms`: plazo desde que se crea | 10 000 | 60 000 |
| `items`: reglas, casos, combinaciones de rol y regla, nodos y dependencias, entradas de carpeta, líneas de un informe | 250 000 | 1 000 000 |
| `characters`: caracteres de los textos generados, de los archivos de configuración leídos o de los casos al calcular su huella, contados cada vez que un alias los repite | 134 217 728 | 268 435 456 |
| `depth`: niveles de anidamiento al calcular la huella semántica y la de los casos | 200 | 1 000 |
| `memory_mb`: memoria en uso de todo el proceso (el heap de V8), en MB de 2^20 bytes. Se mide en las comprobaciones del presupuesto: en la primera y después como mucho una vez por milisegundo. El tope efectivo es el menor entre este valor y la mitad, redondeada hacia abajo al MB, del límite de heap que declara el motor (`heap_size_limit`) | 1 024 | 16 384 |

- **Dónde se aplica:** los generadores de casos, el orden y los ciclos de las dependencias, la huella semántica, la detección de documentos y servicios, los candidatos a módulo, el informe de brechas, las preguntas de la entrevista y del onboarding, la escritura de casos por lotes (`FileSystemStorage.writeFiles`), y toda la llamada a `qap_plan`, incluida la huella de los casos. `qap_test` comprueba el plan antes de ejecutarlo con los mismos límites que `qap_plan`: tamaño de cada archivo y del módulo, número de casos, tiempo de análisis, plazo, volumen y memoria. El plazo empieza en esa comprobación y no cubre el resto de `qap_test`. `qap_plan` y esa comprobación analizan todos los casos del módulo en un solo tramo, sin comprobaciones del presupuesto entre caso y caso: ahí miden además la memoria antes de analizar cada caso (`ProcessingBudget.checkMemory`, que no mira el reloj).
- **Cómo se configura:** solo desde código, con la opción `{ budget: new ProcessingBudget({ timeout_ms: 5000 }) }` de cada función. No hay variable de entorno ni opción del CLI. Sin la opción, cada llamada usa los valores por defecto, salvo `qap_plan`, que usa 30 000 ms y 1 000 000 de `items`; un host los cambia, también para la comprobación de `qap_test`, con `createMcpServer({ planLimits: { timeout_ms: 45000 } })`. `memory_mb` se configura igual, por ejemplo `createMcpServer({ planLimits: { memory_mb: 512 } })`, y `qap_plan` no cambia su valor por defecto; el CLI no tiene forma de cambiarlo. Una opción sin definir (`undefined`) deja el valor de `qap_plan`. Un valor que no es entero, menor que 1 o mayor que el máximo se rechaza con `INVALID_LIMITS`.
- **Qué ocurre al superarlo:** la función lanza `ProcessingLimitError` con `TIME_EXCEEDED`, `VOLUME_EXCEEDED`, `DEPTH_EXCEEDED` o `MEMORY_EXCEEDED`. El mensaje es corto y no cita el contenido del proyecto. El plazo se comprueba antes que la memoria. Con la memoria, el mensaje es `Se superan los N MB de memoria del proceso (<etapa>).`, donde N es el tope efectivo, que puede ser menor que el configurado; `plan` y `qap_plan` lo dicen así («no cabe en la memoria del proceso», «no caben…», «no se pueden escribir los casos…») y nunca como que la operación «tarda»; `qap_status` avisa de que los documentos «no se pueden examinar con la memoria que el proceso tiene disponible» o, si el corte llega al interpretar el estado del proyecto, de que el archivo o la carpeta implicados «no se puede procesar con la memoria que el proceso tiene disponible»; y las operaciones de módulo de `qap_project` que calculan la huella semántica responden `module_operation_failed` con ese mensaje (código 1 en el CLI), no `module_file_too_large`. `plan` y `qap_plan` responden `test_case_limit_exceeded`, con código 65 en el CLI. `qap_test` responde `status: blocked` con ese mismo código, o con `project_file_too_large` si lo que no cabe es un archivo o su análisis, y no ejecuta nada. `qap_status` sigue y avisa (`project_scan_skipped` o `legacy_project_state_unreadable`). Las demás herramientas de la lista anterior responden `processing_limit_exceeded`, nunca `execution_failed`; las que solo buscaban documentos para sugerirlos (`qap_init`, `qap_context_set`, `qap_context_ingest`) terminan y lo dicen en `advertencias`.

Las respuestas tampoco crecen sin tope con el contenido del proyecto:

- Los errores de `qap_plan` que enumeran casos (`missing_dependencies`, `duplicate_case_ids`, `cyclic_dependency`) nombran como mucho 20 elementos por lista, con cada identificador recortado a 120 caracteres, y el total aparte (`missing_dependencies_total`, `duplicate_ids_total`, `cycles_total`, `total_cases`, `preserved_cases_total`).
- Las demás respuestas de `qap_plan` (`success` y `no_executable_test_cases`) dan las listas enteras, que no pasan de 5 000 casos, con cada identificador recortado a 128 caracteres, el máximo que admite `case_ids` de `qap_test`. `plan.json` guarda los identificadores sin recortar.
- Un caso protegido sin pasos cuyo `id` no es un texto aparece en `preserved_cases` con el nombre de su archivo.
- Los motivos con que `qap_test` rechaza un plan recortan a 120 caracteres lo que citan de `plan.json` (versiones, módulo, entorno, `stored_checksum` y `stored_cases_fingerprint`); de un valor que no es texto, número ni booleano dicen solo si es una lista o un objeto.
- Un texto recortado termina en «…», y un carácter de control se sustituye por «�» (U+FFFD).

`qap_plan` forma la respuesta antes de guardar `plan.json`, así que no puede fallar por ella con el plan ya cambiado. Si el guardado falla cuando el archivo ya se reemplazó, por ejemplo al liberar su bloqueo, comprueba que contiene el plan nuevo y responde `success`; `persistence_failed` significa que no lo contiene.

`plan` tiene 30 s hasta que los casos están escritos, y dentro de ellos 10 s para generarlos, normalizarlos y validarlos; `qap_plan` tiene después otros 30 s. El volumen se decide antes de escribir. Si vence el plazo mientras escribe, se detiene entre dos archivos y dice cuántos quedaron: todos están completos, `plan.json` no cambia y repetir el comando continúa donde se quedó. Si vence el de `qap_plan`, los casos quedan escritos y `plan.json` no cambia. Con la memoria ocurre lo mismo en los tres momentos, y el mensaje nombra la memoria y no el plazo: antes de escribir no se escribe nada; al escribir se detiene entre dos archivos y dice cuántos quedaron; y en `qap_plan` los casos quedan escritos y `plan.json` no cambia. Fuera de esos plazos quedan el arranque y las comprobaciones de acceso anteriores a la herramienta.

La comprobación es cooperativa: el código la hace en cada vuelta de sus bucles. Para que entre dos comprobaciones no haya trabajo sin acotar, las expresiones que eran cuadráticas ahora son lineales y las dependencias se recorren sin recursión. Los topes que el CLI y los manejadores del MCP ponían desde fuera siguen como segunda barrera. Estos son los casos que los motivaron, medidos con esos topes externos:

| Origen | Contenido | Sin acotar | Con los topes externos |
|---|---|---|---|
| `knowledge/src/plan/bva-generator.ts`: repite un carácter tantas veces como diga la regla | «mínimo de 530000000 caracteres» | El proceso moría a los 17 s con código 134 | Código 65 en 1,1 s |
| `knowledge/src/plan/rbac-generator.ts`: una expresión regular por rol y regla | 14 000 roles y 3 000 reglas | Más de 150 s con 3 400 reglas | Código 65 en 1,6 s |
| Cinco casos por cada regla con rango | 1 900 reglas | Más de 150 s | Código 65 en 1,9 s |
| `shared/src/utils/slug-utils.ts`: limpieza cuadrática del nombre del caso | `id` de regla con 200 000 guiones bajos | 109 s | Código 65 en 1,1 s |
| `engine/src/interview-engine.ts`: limpieza cuadrática de textos, llamada desde `knowledge/src/document-detector.ts` | `name` de `package.json` con 262 144 `<` | Más de 150 s | `status` terminaba en 12 s, con el aviso `project_scan_skipped` |
| La misma limpieza, al preparar la entrevista o el siguiente paso | `label` o `text` de `selectors.json` o `description` de `rules.yaml` con más de 100 000 `<` | 40 s y más de 150 s | `status` terminaba en 7 s, con el aviso `legacy_project_state_unreadable` |

Las cifras se midieron una vez con el ejecutable y la máquina sin carga. Las de `status` son anteriores a la limpieza lineal: ahora esos textos se procesan enteros, sin aviso. Las pruebas `processing-limits.test.ts` de `packages/knowledge` y de `packages/mcp` y `processing-budget.test.ts` de `packages/engine` fijan dónde corta `ProcessingBudget` con un reloj propio. El corte por memoria lo fijan con una sonda propia en lugar de la medida real, sin ocupar memoria: la de `packages/mcp` lo provoca en cada una de las medidas de una llamada a `qap_plan` y, dentro del lote, antes del primer caso, del segundo y del tercero, también en la comprobación del plan de `qap_test`; `plan-command.test.ts` de `packages/cli` fija lo que dice `plan`. Una prueba mide el proceso de verdad, con `planLimits: { memory_mb: 1 }`. El tiempo de análisis de los YAML usa el reloj real, pero en el servidor `ParseBudget` solo lo lee, y solo crea el hilo vigilante, a través de `watchdog` (`packages/mcp/src/handlers/status.handler.ts`), que las pruebas sustituyen. `processing-limits.test.ts` de `packages/mcp` cuenta los vigilantes sin temporizador: dos por llamada, con 3 casos y con 4 500, en `qap_plan` y en la comprobación del plan. `status-corrupt-project-files.test.ts` fija los cortes del lote con plazos de milisegundos, un reloj simulado y el corte real del motor. Donde una prueba no lo sustituye, el plazo sigue siendo el real.

**900 reglas con rango (4 501 casos).** Medido con el ejecutable en Windows:

| Situación | `plan` |
|---|---|
| Antes de estos cambios | 64 s con la máquina sin carga y 105 s con ella cargada |
| Primera vez, tres ejecuciones | 25,9 s, 25,5 s y 26,1 s, con código 0 |
| Repetido sin cambios, dos ejecuciones | 24,0 s y 24,5 s, con código 0 |
| 1 100 reglas (5 501 casos) | Código 65 en 1,2 s, sin escribir nada |

Generar los casos nunca fue lo caro: el tiempo se iba en tomar un bloqueo por cada archivo escrito y en comprobar los enlaces de `.qa/`, resolviendo cada ruta varias veces. De los 26 s, unos 9 s son la escritura, y 6 s, la comprobación de enlaces. La prueba con 900 reglas de `packages/mcp/src/__tests__/processing-limits.test.ts` planifica los casos con el reloj del presupuesto parado y sin el reloj de análisis de YAML, así que su resultado no depende de la máquina. Con el procesador muy ocupado, `qap_plan` llegó a responder `project_file_too_large` (`se agotaron los 15 s de análisis de la consulta`) con ese módulo, que está dentro de los límites de volumen: ocurrió una vez al ejecutar en paralelo toda la batería de `@qap/mcp`. La causa era que cada caso abría su propio hilo vigilante y el tiempo de crearlo se descontaba de los 15 s: un cuarto de milisegundo con la máquina sin carga y una décima de segundo con 20 procesos ocupando el procesador (medido una vez), es decir, unos 450 s para 4 500 casos. Ahora los casos se analizan en un lote con un solo vigilante, y la llamada abre dos, sea cual sea su número. Lo fija, en el mismo archivo, la prueba «con la CPU ocupada, 4500 casos caben en los 15 s de análisis»: con un reloj simulado que cobra 100 ms por vigilante, los 4 500 casos gastan 200 ms del plazo y el plan se guarda. No se ha repetido con carga real. El caso no está en la batería del ejecutable: escribe miles de archivos y su duración sí depende de ella.

**Lo que queda abierto.**

- Fuera de la lista «Dónde se aplica» no hay presupuesto. Por ejemplo, `qap_plan` con `case_workflow`, el resto de `qap_test`, que lee `environments.yaml` sin límite, y los archivos del proyecto que leen otras herramientas.
- El tope de memoria es cooperativo y mide el heap de V8 de todo el proceso, con la basura aún sin recoger y lo que ocupe el host; no cuenta la memoria de fuera del heap (los `Buffer`, por ejemplo). No interrumpe una operación en curso: lo que un solo análisis o una sola asignación ocupe entre dos medidas no se corta. Un host que ya ocupa más que el tope recibe el bloqueo en la primera medida. El caso que lo motivó: `qap_plan` y `qap_test` tienen a la vez en memoria todos los casos ejecutables del módulo, y un texto de 256 KB entre comillas dobles ocupa unos 8 MB una vez analizado; 125 casos así caben en los 32 MB del módulo. Medido una vez con Node 24.15 en Windows, llamando a `qap_plan` del paquete compilado (no está en la batería): sin opciones de Node, responde `test_case_limit_exceeded` al llegar a 1 024 MB, en la lectura de los casos y a los 5,7 s, sin tocar `plan.json`; con `--max-old-space-size=256` (tope efectivo de 224 MB) responde lo mismo tras analizar 18 casos, y con `512` (352 MB), tras 33, cuando con la medida anulada el proceso moría en ambos con código 134. Con `--max-old-space-size=128` sigue muriendo con 134 aunque el tope esté activo: el motor declara allí 320 MB de límite, el tope efectivo queda en 160 MB y la memoria se agota antes (la causa se deduce de esas cifras, sin más prueba).
- No interrumpe una operación en curso: una lectura de disco, el formato de un caso o la validación de uno contra el esquema terminan antes de la siguiente comprobación. Con los casos generados las acota el tope de 256 KB por caso.
- Los plazos no se adaptan a la máquina: en una bastante más lenta, un módulo grande que antes terminaba tarde se detiene con `test_case_limit_exceeded`.
- La comprobación de enlaces de `.qa/` que hace `qap_plan` no se interrumpe a medias: si agota el plazo, se detiene al terminarla y el mensaje lo dice. Ver [coste por volumen](#coste-por-volumen).
- El analizador de rutas del código (`knowledge/src/route-scanner.ts`), que usan otras herramientas del MCP, tiene sus propios límites de archivos y de tiempo, que comprueba entre archivos y no dentro de uno.
- Solo `qap_plan` y la comprobación del plan de `qap_test` analizan los casos con un vigilante por lote. El CLI, `qap_status` y las operaciones de módulo de `qap_project` siguen abriendo uno por archivo y descontando de sus 15 s el tiempo de crearlo: con miles de YAML y el procesador muy ocupado pueden agotar el plazo aunque los archivos sean pequeños (deducido del código y de la medición anterior, sin prueba).
- El análisis del lote es un tramo síncrono de hasta 15 s: mientras dura, el servidor no atiende cancelaciones ni otras peticiones.
- Los textos de todos los casos del módulo, hasta 32 MB, están en memoria a la vez antes de analizarse y se sueltan al terminar de cargarlos. Además, tras un caso que no se puede analizar ya se han leído los archivos siguientes; el resultado es el mismo.
- La mejora con el procesador ocupado está probada con un reloj simulado, no con carga real.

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
| Más de 500 000 elementos, contando cada uso de un alias YAML | `tiene una estructura demasiado grande (más de 500000 elementos)`. Con 50 o más usos de una misma ancla con contenido, o con alias que se multiplican entre sí, `no es YAML válido` |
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

Otra medición, con la máquina ocupada, dio 88 s con 19 000. `plan` hace la misma comprobación: con 19 000 archivos y la máquina ocupada tardó entre 69 y 81 s. El coste está en `noLinks` y `projectRoot`, en `packages/mcp/src/handlers/state-services.ts`, que comparten todas las herramientas. Corrección pendiente: comprobar la cadena de carpetas una vez por carpeta y no por archivo. El límite de 20 000 es de esa misma comprobación; `qap_status` cuenta las entradas antes de empezarla para no esperar a que falle, y no la omite.

`plan` lee además todos los casos del módulo, y cada uno se comprueba en el CLI y otra vez en `qap_plan`. Medido una vez con el ejecutable, con casos de un paso, antes de que cada caso se leyera una sola vez en el CLI y de los [plazos actuales](#límite-conocido-procesamiento-posterior-al-análisis) (no verificado por una prueba automática):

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

Los límites de 5 000 casos y de 3 000 en cadena los comprueba `qap_plan` antes de ordenar los casos; el primero, también el CLI antes de escribir nada y contando los que va a generar. `resolveOrder` y `detectCycles` (`packages/knowledge/src/graph/dependency-graph.ts` y `cycle-detector.ts`) ya no se llaman a sí mismas por cada eslabón, así que una cadena larga no agota la pila; el límite de la cadena se conserva. Enumeran todos los ciclos: por eso, con dependencias circulares y más de 1 000 dependencias en total, `cyclic_dependency` nombra un solo ciclo.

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
