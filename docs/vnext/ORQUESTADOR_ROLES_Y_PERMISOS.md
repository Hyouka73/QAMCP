# Orquestador, roles y permisos

Fecha: 2026-12-28. Rama: `sprint-j-orquestador/wip`. Estado: esqueleto probado en local. Las auditorías de `19f86c38` y `af0ae7c9` (ronda 1) fueron NO-GO; aquí está la ronda 2, pendiente de auditar.

## Qué se busca

La persona habla con un orquestador. Él decide qué subagentes lanzar y con qué rol. Solo se cambia un sistema si lo permiten tres cosas a la vez: la cuenta dentro del sistema, el rol dentro de QAP y la persona. Todo se pregunta en el chat.

## Qué había

| Pieza | Decisión |
|---|---|
| 22 herramientas `qap_*` | Se reutilizan. Cada rol ve entre 5 y 15. |
| Instrucciones del servidor (14 directivas) y prompt `qap_start` | Con rol, se sustituyen por unas cortas. El reparto del trabajo pasa a la skill. Sin rol siguen igual, para otros programas. |
| Skill `qap-memory` y paquete `@qap/memory` | No se conectan todavía: el servidor actual no usa ese paquete. Es el candidato para guardar reglas, configuraciones y datos. |
| Preguntas en el chat (elicitation) | Ya existían para carpeta, exploración y reglas, pero en Windows se preferían las ventanas. El plugin activa las del chat. |
| Ventanas de Windows | Con rol no se abre ninguna, tampoco un navegador visible. Lo que las necesitaba (guardar una contraseña, entrar a mano) se detiene y lo explica. |
| Diseño «orquestador + chalán» (2026-12-09) | Se mantiene su regla principal: los permisos los impone el servidor, no la skill. |

## Piezas

`plugins/qap` lleva una skill (`qa`), tres subagentes, cuatro conexiones al servidor y un hook.

| Rol | Modelo | Hace | Por qué separado |
|---|---|---|---|
| Orquestador (la conversación) | el de la sesión | Habla, decide, planifica, pide permisos | Planificar depende de lo que quiere la persona; un subagente aparte obligaría a contarle todo otra vez |
| Explorador | Sonnet | Recorre y anota | Lee mucho texto de pantallas; así no llena la conversación. Nunca puede cambiar nada |
| Ejecutor | Haiku | Ejecuta casos cerrados | Trabajo mecánico y barato. Único que puede cambiar datos |
| Documentador | Sonnet | Guarda lo aprendido como propuesta | Quien escribe la memoria no toca el sistema, y quien ejecuta no puede cambiar lo esperado para que pase |

No hay subagente de planificación. Se añadirá si se mide que planificar llena la conversación.

## Cómo se liga una llamada a un rol

Los subagentes comparten la conexión del principal, y la documentación de Claude Code no describe ningún dato que diga al servidor qué subagente llama. Por eso el rol no puede ser un argumento: la IA podría escribir el que quisiera.

**Decisión: una conexión por rol.** `.mcp.json` arranca QAP cuatro veces, cada una con su `QAP_ROLE`. El servidor lo lee al arrancar y filtra toda la conexión (`packages/mcp/src/roles/role-transport.ts`). Lo que no está en la lista del rol se rechaza, también las herramientas futuras. Un rol mal escrito impide arrancar.

El hook es la segunda barrera: impide que la conversación use la conexión de un subagente o al revés, y rechaza cualquier otra conexión de QAP explicando cómo quitarla. Hace falta porque los subagentes de un plugin no admiten `mcpServers` propios y las cuatro conexiones existen a la vez.

Alternativas descartadas: rol como argumento (falsificable) y vale por encargo emitido por el orquestador (más piezas, y el subagente podría omitirlo).

Coste: cuatro procesos en vez de uno. Cada conexión debe elegir proyecto (`qap_project`, `select`, con `project_id`) antes de trabajar.

## Cómo da permiso la persona

`qap_permisos` tiene `consultar`, `pedir` y `revocar`. Solo el orquestador pide. El servidor muestra un formulario en el chat con sistema, cuenta, carpeta y una casilla por efecto pedido (crear, modificar, borrar, enviar), todas sin marcar, y la duración (8 horas, 30 días o hasta que lo quite). El formulario no incluye texto de la IA.

Carpeta, sistema y cuenta salen del registro de QAP. Lo que escriba la IA solo sirve para elegir entre lo registrado; si no coincide, no hay formulario. El formulario dice también qué está ya autorizado y desde cuándo, y que vale en otras conversaciones hasta que caduque o se retire.

El permiso va ligado al proyecto y se elimina con él. Cubre todo lo que haya en la dirección del sistema, no una parte. Se guarda firmado con la clave del host y se lee en cada consulta, así que quitarlo vale al instante; además cierra los formularios abiertos y anula sus respuestas. Rechazar, cancelar, no marcar nada, un archivo alterado o una copia antigua equivalen a no conceder.

Borrar un proyecto de QAP pide siempre un formulario. Lo pregunta el servidor, con rol o sin él. `qap_prune` también pregunta, con la cantidad de archivos; no lo hace cuando la persona escribe `qap prune` en su terminal. Con rol, un programa que no pueda preguntar en el chat solo puede mirar el estado y retirar permisos. Sin rol, no puede borrar proyectos ni limpiar archivos.

### Contrato para quien actúe sobre el sistema

```ts
const known = registeredScope(projectDirectory(service), folder, url, account); // { problem } => bloquear
const decision = await authorizeEffect(server, store, role, known.scope, { effect, object, count }, signal);
```

- Llamar justo antes de **cada** acción con efecto. `effect` es `'crear' | 'modificar' | 'borrar' | 'enviar' | 'unknown'`.
- Un efecto que no se reconoce es `'unknown'` y exige los cuatro permisos.
- Borrar, enviar y `'unknown'` preguntan cada vez, con el objeto exacto y la cantidad. Una respuesta vale para una sola acción. `PermissionStore.decide` por sí solo nunca las permite.
- `object` y `count` los lee QAP de la pantalla justo antes. Nunca vienen de la IA.
- `account` es la cuenta con la que se inició sesión de verdad.
- Sin `QAP_ROLE` no hay rol: no ejecutar acciones con efecto.

**Condición firme:** hoy nadie llama a `authorizeEffect`, porque QAP todavía no pulsa ni guarda nada. Ninguna acción con efecto se activa hasta que el ejecutor la llame antes de cada una, con pruebas que demuestren que lo no marcado no se hace.

## Secretos en la memoria

Hay un solo paso, a la entrada del servidor: ninguna herramienta recibe un texto sin revisar, lo guarde o no (`handlers/memory-guard.ts`, `application/credential-text.ts`). Lo único que no se lee como una frase son rutas, identificadores y selectores, en una lista cerrada. `memory-guard.test.ts` recorre todos los argumentos de todas las herramientas: uno nuevo queda revisado, y para excluirlo hay que declararlo ahí. El README que QAP lee solo pasa por el mismo filtro.

- Si habla de contraseñas, NIP, CVV, códigos o accesos y contiene un valor, no se guarda. Ante la duda, se rechaza.
- También se rechaza lo que contenga una contraseña de las cuentas del proyecto. La respuesta no dice cuál fue el motivo.
- En un lote de reglas, las demás se guardan. La respuesta trae `omitido` y `aviso`, y no es un error: el trabajo sigue. En las demás herramientas se rechaza la llamada entera y se dice en qué campo.
- Las claves y los códigos de catálogo de un negocio (sucursal, producto, rastreo, SAT, unidad, moneda…), los números de cuenta, los folios y los importes no son secretos.
- Un texto larguísimo se revisa por trozos, para que no bloquee el servidor.
- En un documento se tapa solo la frase o la fila afectada con `[REDACTED]`. Ahí el criterio es algo más estrecho, para no romper textos largos: la palabra desconocida tiene que estar en el sitio del secreto («la clave girasol», «girasol como contraseña»), bajo un título o en una columna de contraseñas.

Límites: la revisión se basa en un vocabulario en español e inglés. Puede rechazar una regla legítima con palabras poco comunes; basta con reescribirla. Y no reconoce una contraseña que sea una palabra corriente, en una frase que no hable de accesos, si QAP no la conoce.

## Comprobaciones de pantalla

«El control sigue visible» se confirma y se guarda como comprobación de pantalla (requisito de categoría `ui`), no como regla de negocio.

## Contraseñas

La especificación de MCP prohíbe pedir contraseñas con un formulario (`form`) y exige el modo `url`, que abre una página fuera del chat. Por tanto:

- Si la persona escribe la contraseña en el chat, QAP la guarda cifrada y no la repite. Queda en el historial y la ve la IA: hay que avisar una vez.
- La forma alternativa sin pasar por el chat es una página local en `127.0.0.1` abierta con el modo `url`.
- `userConfig` con `sensitive` sirve para una clave fija del plugin, no para una cuenta por sistema.

## Límites conocidos

1. **Hooks que contestan solos.** Claude Code permite que un hook `Elicitation` acepte formularios sin la persona. El servidor no puede distinguir esa respuesta de la suya. Lo que hay:
   - `qap_permisos` y el propio formulario avisan si encuentran uno en la configuración o en otro plugin.
   - El plugin bloquea la recarga de la configuración si el cambio añade uno, o si apaga todos los hooks (`ConfigChange`). Claude Code no muestra ese bloqueo.
   - Los permisos vigentes se ven siempre con su fecha.

   **Lo que queda:** un hook que ya estuviera antes de abrir la sesión, uno definido dentro de una skill o un subagente, o uno que se cargue al reiniciar, puede contestar también las confirmaciones de borrar y enviar. Quien tenga acceso a los archivos del usuario puede hacerlo. El riesgo es medio hoy, y será alto cuando QAP cambie datos: para eso, usar una cuenta del sistema que no pueda más de lo necesario.
2. **Otro servidor sin rol.** El registro antiguo `qap` no aplica el reparto por roles. El servidor pregunta antes de borrar también ahí, y el plugin rechaza sus herramientas. Aun así hay que quitarlo: sin el plugin activo sigue disponible, con todas las herramientas. Una orden de terminal (`qap …`) tampoco pasa por el plugin: la controla el permiso de terminal de Claude Code.
3. **Mismo usuario del equipo.** Un programa con los permisos del usuario puede leer la clave del host. También puede reponer a la vez una copia antigua de los dos archivos de permisos. Un proceso de QAP que ya los haya leído la rechaza; uno nuevo la acepta, aunque haya otros abiertos. No hace falta que QAP esté parado. Borrar y enviar seguirían preguntando cada vez. Hay que resolverlo antes de activar acciones con efecto. Esto protege de errores y desvíos de la IA, no de un programa malicioso.
4. **Sin formularios en `claude -p`:** se cancelan, así que no se concede nada.
5. Los formularios antiguos (carpeta, exploración, reglas) no fijan límite y caducan al minuto por defecto del SDK. Los nuevos esperan 30 minutos.
6. **Versión.** El servidor rechaza Claude Code anterior a 2.1.295, porque ahí un fallo del hook dejaría pasar la llamada.
7. **Contraseñas nuevas.** La vía del chat (`qap_start` con `username` y `password`) está en `sprint-j/wip`. Las instrucciones del orquestador ya la usan, así que esta rama debe integrarse junto con aquella. Por separado, el plugin solo usa contraseñas ya guardadas.

## Qué se probó

`node plugins/qap/pruebas/recorrido-roles.mjs` arranca las cuatro conexiones del plugin contra una aplicación local y simula las respuestas de la persona. Impide abrir ventanas y cuenta los intentos: ninguno. Pasan el reparto por roles, la ejecución de una comprobación, conceder, rechazar y retirar permisos, los intentos de colar texto en el formulario, las frases con secretos, el borrado del proyecto con rol y sin él, y un programa sin formularios. Las pruebas `roles`, `person-confirmation`, `credential-text`, `memory-guard`, `explore-remember-test` y `plugin-guard` de `packages/mcp` cubren el resto.

Sin probar: la conversación real dentro de Claude Code (que la skill se active, que los subagentes se lancen y cómo se ve el formulario). Un proceso lanzado desde la aplicación no puede usar su inicio de sesión.

El recorrido explora primero y después documenta y prueba:

- Lo que el documentador aprende se guarda como «observado, por confirmar». No es una regla ni sirve como resultado esperado. Se lee con `qap_rules_set` y `rule_resolution.action = list`, en `observed_knowledge`.
- Con lo explorado en un módulo, QAP propone comprobar que un control visto sigue visible. Si el módulo ya tiene reglas confirmadas, los casos salen de ellas.
- El resultado de esa prueba es estructural; el veredicto funcional sale `indeterminate`.
- Si se confirma un selector equivocado para un caso, ese caso ya no puede aprobarse: hay que proponer otro.

## Instalación

Hoy, desde el repositorio: `claude --plugin-dir ./plugins/qap`, o añadiendo esta carpeta como marketplace e indicando `qap_cli`. Para pasar del registro antiguo al plugin, `plugins/qap/instalacion/cambiar-conexion.mjs`. Sin `--aplicar` solo enseña los pasos. Con `--aplicar` copia la configuración, instala el plugin y retira la conexión antigua; si algo falla, la antigua se queda. **No aplicarlo hasta el GO de la auditoría.** Ensayado con una configuración temporal, salvo la vuelta atrás (`--deshacer`): Claude Code exige hacerla en una terminal fuera de sus conversaciones.

Para instalarlo de una vez falta que el plugin incluya el paquete de QAP; depende de publicar la 3.0.0, que no está autorizado.

## Fuentes

[Plugins](https://code.claude.com/docs/en/plugins-reference), [subagentes](https://code.claude.com/docs/en/sub-agents), [hooks](https://code.claude.com/docs/en/hooks), [MCP en Claude Code](https://code.claude.com/docs/en/mcp), [elicitation en MCP](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation). Consultadas el 2026-12-27.
