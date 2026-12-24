# P0.3b-01A-R2-A-ENC — barrera de la etapa 1-A

El coordinador existente `acquireProjectOperation()` y el archivo del host
`project-operations.sqlite` son la barrera común de revocación y publicación
local. Esta etapa conserva los CAS de generación y las transacciones existentes.
No cierra D1-B, R4 ni la etapa 1 completa.

## Propiedad y dominio persistente

`ProjectOperationContext` es una prueba opaca registrada en un `WeakMap` privado.
Se verifica su identidad, dominio y vigencia antes de reutilizarla. La liberación
es idempotente e invalida la prueba antes de cerrar SQLite. Un objeto fabricado,
copiado, de otro dominio o ya liberado se rechaza.

`withProjectOperation()` propaga la propiedad mediante `AsyncLocalStorage`.
Las llamadas internas anidadas reutilizan el contexto y no abren otro lock.
El contexto no viaja por MCP ni se acepta desde argumentos de herramientas.
Los callbacks del host deben esperar todo su trabajo protegido antes de terminar.

ApplicationService guarda el dominio en `host_session_state`, bajo
`project_operation_domain:v1`. Las instancias y procesos que abren esa base leen
la misma vinculación antes de mutar y la verifican otra vez bajo el coordinador.
`projectOperationDirectory` configura explícitamente el dominio. La composición
del host, bootstrap y el helper administrativo vinculan el directorio real de
workspaces.

En uso independiente se registra inicialmente el directorio convencional del
host (`QAP_MCP_WORKSPACE_HOST_DIR`, o `QAP_MCP_HOST_DATA_DIR/workspaces`, o el
directorio predeterminado del usuario). La primera vinculación explícita toma
las barreras antigua y nueva antes de actualizar SQLite. Después se rechaza una
vinculación contradictoria con `project_operation_domain_mismatch`. Un escritor
que hubiera leído la vinculación anterior vuelve a comprobarla bajo la barrera.
No se sustituye el coordinador del workspace por un lock en el directorio de la
base de ApplicationService.

**Incompatibilidad explícita:** un callback público opaco de
`publishRootAuthorization()` no permite deducir dónde está su registro JSON.
Esa API exige un dominio explícitamente vinculado; sin él devuelve
`project_operation_domain_required` antes de invocar el callback. Un consumidor
con almacenamiento personalizado debe configurar `projectOperationDirectory`
o vincularlo con `bindProjectOperationDirectory()`. Un `PermissionAuthority`
independiente necesita también el dominio; la integración admitida es
`service.authority`. No se infiere otro lock a partir del path de su SQLite.

## APIs protegidas

- `PermissionAuthority.grant()`, `revokeGrant()` y `revokeProjectAccess()`.
- La actualización de expiración persistida que puede realizar `check()`.
- `completeRootDeletionCleanup()`, `recordRootAuthorizationGrant()`,
  `publishRootAuthorization()`, `revokeRootAuthorizationGrant()`,
  `clearResetTombstone()` y `completeResetDeletion()`.
- `createProject()`, `recoverDeletedProject()` y `confirmDelete()` completa,
  con su drenaje y su limpieza del vault incluidos.
- `upsertProfile()`, `saveProfileSession()` y `expireProfileSession()`.
- `WorkspaceBootstrap.prepare()`: apertura/limpieza del almacenamiento Knowledge,
  commit inicial, scaffold `.qa`, identidad de ApplicationService, entorno y
  concesión inicial de acceso.
- La limpieza del registro de raíces por el servidor vuelve a comprobar la
  lápida dentro de la barrera; `acknowledgeProjectInitialization()` también
  participa. `ProjectReset` conserva su coordinador existente.

Bootstrap comprueba la lápida, el estado `deleting`, un reset pendiente y la
autoridad vigente dentro de su sección de publicación. Para una raíz con
historial exige la misma combinación de concesión publicada y entrada JSON que
ya exige el servidor. Una concesión de acceso revocada o expirada no se concede
de nuevo automáticamente al preparar un proyecto existente. Las reglas para
raíces sin historial no se amplían en esta etapa.

## Orden y esperas

El orden de publicación es coordinador del host → transacciones SQLite breves →
locks locales de Knowledge. La cola local de bootstrap solo programa trabajo;
no mantiene una transacción ni un mutex mientras espera admisión. La revisión
optimista inicial se comprueba después de adquirir la barrera y conserva los
conflictos de inicialización en revisión cero. Las preparaciones simultáneas de
una raíz ya inicializada con la misma URL comparten una sola publicación
protegida; así no repiten veinte veces el mismo I/O local.

El coordinador directo y bootstrap fallan sin espera si otro propietario los
ocupa. ApplicationService admite hasta 2.000 ms de contención para operaciones
locales breves; después lanza `ProjectOperationError`, con código recuperable y
`retryable: true`. Los adaptadores MCP convierten el conflicto en respuesta
bloqueada recuperable. El timeout se valida numéricamente antes de formar el
PRAGMA.

El servidor deja de conservar el lock durante toda una llamada MCP. Diálogos,
roots del cliente, navegador y red quedan fuera de la sección protegida. El
borrado es la excepción deliberada: conserva el lock mientras drena y mientras
limpia el vault.

`confirmDelete()` adquiere el coordinador una sola vez, o reutiliza el contexto
de quien la llama, y lo retiene hasta que su promesa termina, con éxito o con
error. No lo libera antes del drenaje ni antes del vault, y no vuelve a
adquirirlo: las fases internas reutilizan el mismo contexto. El orden es:

1. Una transacción consume el token y publica `deleting`.
2. Aborta las tareas vivas registradas en ese proceso y espera a que terminen.
3. Escribe el paquete de recuperación, cierra Knowledge y revoca los permisos.
4. Borra las credenciales del proyecto en el vault.
5. Borra el almacenamiento propio, avisa al host y, en otra transacción, publica
   la lápida, la generación con limpieza `pending` y el estado `deleted`.

Lo que sí se cierra antes de cada espera es la transacción SQLite de
ApplicationService: ninguna queda abierta durante el drenaje ni el vault.
`reconcilePendingDeletion()` retiene el lock del mismo modo mientras termina un
borrado interrumpido. Si el proceso muere, SQLite libera el lock y el proyecto
queda en `deleting` hasta esa reconciliación.

La consecuencia es que todo el dominio espera al borrado, no solo ese proyecto.
Otra operación protegida, también una de otro proyecto o una tarea que se está
drenando y no heredó el contexto, recibe `project_storage_busy` al agotar su
plazo. El drenaje no tiene plazo propio: una tarea que ignore la señal de
cancelación retiene el lock hasta que termine.

Los usuarios concurrentes de los bindings del servidor se cuentan para cerrar
los handles cuando termina el último consumidor.

## Cierre de la limpieza de una raíz borrada

Los permisos de una raíz viven en dos sitios que no comparten transacción:
`app-service.sqlite` y los registros del host (raíces, Discovery, auth, ejecución
y sesiones QA cifradas). El marcador que los une es `cleanup_status`. Mientras
vale `pending`, `publishRootAuthorization()` rechaza la raíz.

El servidor sigue siempre este orden dentro de una misma sección protegida:

1. Olvida los permisos que tenía en memoria y elimina los de esa raíz en todos los
   registros. Un registro que no se puede leer, descifrar o escribir detiene el
   cierre.
2. Solo entonces publica `completed` en SQLite.

Tras un borrado normal, el paso 2 es `completeRootDeletionCleanup()` y la lápida
se conserva para permitir la recuperación. Tras un reset es
`completeResetDeletion()`, que retira la lápida y publica `completed` en una única
transacción. En el reset, la sección protegida abarca también `confirmDelete()`.

Si algo falla antes del commit, quedan la lápida y `pending`: la raíz sigue
bloqueada y ningún permiso anterior vuelve. La respuesta es
`project_delete_registry_cleanup_failed`. Se reintenta con
`qap_project(action="delete_confirm")`, el mismo `project_id` y
`decision: "confirm_delete"`, también tras reiniciar el servidor. Repetir los dos
pasos es seguro. Después de un reset interrumpido, ese reintento conserva la
lápida, así que el proyecto se recupera o se recrea de forma explícita.

Un registro de sesiones QA presente sin su clave (`QAP_SESSION_KEY` o
`host-session.key`) también detiene el cierre, igual que detiene un reset.

## Verificación y evidencia

La copia aislada `../../enc-stage1a-baseline` conserva el working tree previo,
incluido P1. Ambas versiones usan fuentes y artefactos propios de los paquetes;
las dependencias de terceros instaladas se reutilizan sin instalar paquetes.
El arnés de reproducción de la base está separado de su `dist` de producto.
No se modificaron expectativas de pruebas existentes.

La reproducción IPC pausa un `prepare()` real en su lectura Knowledge mientras
conserva la barrera. En la base la revocación confirma durante la pausa y una
preparación posterior vuelve a conceder acceso. En la versión modificada la
revocación responde `project_storage_busy`, el grant sigue activo durante la
pausa, el reintento revoca después de liberar y el siguiente bootstrap responde
`capability_access_revoked`.

Las nuevas pruebas usan mensajes IPC y la notificación `exit`, sin `sleep` para
probar orden. Comprueban los dos órdenes de adquisición, concesión y revocación
directas, revocación de raíz después de recuperación, reentrada sin deadlock,
contextos inválidos, escritor de generación atrasada, aislamiento A/B, muerte
del propietario y continuidad de B.

La corrida ampliada comparó 110 pruebas de base (65 PASS / 45 FAIL) con 117
pruebas modificadas (72 PASS / 45 FAIL): siete altas aprobadas, ninguna baja y
cero PASS→FAIL. Los 45 nombres fallidos coinciden. Build MCP ESM y DTS aprobado.
TypeScript completo conserva 142 diagnósticos en cada versión, sin diagnósticos
nuevos; su exit code sigue siendo 1 por los diagnósticos heredados.

Artefactos, comandos, resultados por identidad y fallos completos:
`../../enc-stage1a-evidence/`. El informe de entrega contiene los resultados de
la verificación focal final además de la corrida ampliada. Las corridas sin
tests ejecutados por restricciones de temporales se distinguen de los
resultados funcionales. No se investigó `NETWORK_FAILED`.

Se conservaron `.codex-test-temp` (bases, registros y restos de Stdio) y
`triage-p1-baseline` (fuentes, configuraciones y archivo de la comparación
anterior). No se leyó ni modificó `admin-user.json`, ni se hicieron commits,
pushes, merges o rebases.
