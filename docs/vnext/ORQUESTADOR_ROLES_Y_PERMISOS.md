# Orquestador, roles y permisos

Fecha: 2026-12-27. Rama: `sprint-j-orquestador/wip`. Estado: esqueleto probado en local. La auditoría de `19f86c38` fue NO-GO; aquí está la ronda 1, pendiente de repetirla.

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

El hook es la segunda barrera: impide que la conversación use la conexión de un subagente o al revés. Hace falta porque los subagentes de un plugin no admiten `mcpServers` propios y las cuatro conexiones existen a la vez.

Alternativas descartadas: rol como argumento (falsificable) y vale por encargo emitido por el orquestador (más piezas, y el subagente podría omitirlo).

Coste: cuatro procesos en vez de uno. Cada conexión debe elegir proyecto (`qap_project`, `select`, con `project_id`) antes de trabajar.

## Cómo da permiso la persona

`qap_permisos` tiene `consultar`, `pedir` y `revocar`. Solo el orquestador pide. El servidor muestra un formulario en el chat con sistema, cuenta, carpeta y una casilla por efecto pedido (crear, modificar, borrar, enviar), todas sin marcar, y la duración (8 horas, 30 días o hasta que lo quite). El formulario no incluye texto de la IA.

Carpeta, sistema y cuenta salen del registro de QAP. Lo que escriba la IA solo sirve para elegir entre lo registrado; si no coincide, no hay formulario. El formulario dice también qué está ya autorizado y desde cuándo, y que vale en otras conversaciones hasta que caduque o se retire.

El permiso va ligado al proyecto y se elimina con él. Cubre todo lo que haya en la dirección del sistema, no una parte. Se guarda firmado con la clave del host y se lee en cada consulta, así que quitarlo vale al instante; además cierra los formularios abiertos y anula sus respuestas. Rechazar, cancelar, no marcar nada, un archivo alterado o una copia antigua equivalen a no conceder.

Borrar un proyecto de QAP pide siempre un formulario, sea cual sea el rol. Un programa que no pueda preguntar en el chat solo puede mirar el estado y retirar permisos.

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
2. **Otro servidor sin rol.** El registro antiguo `qap` no aplica estos límites. Hay que quitarlo al instalar el plugin.
3. **Mismo usuario del equipo.** Un programa con los permisos del usuario puede leer la clave del host. También podría reponer a la vez los dos archivos de permisos con QAP parado. Esto protege de errores y desvíos de la IA, no de un programa malicioso.
4. **Sin formularios en `claude -p`:** se cancelan, así que no se concede nada.
5. Los formularios antiguos (carpeta, exploración, reglas) no fijan límite y caducan al minuto por defecto del SDK. Los nuevos esperan 30 minutos.
6. **Versión.** El servidor rechaza Claude Code anterior a 2.1.295, porque ahí un fallo del hook dejaría pasar la llamada.
7. **Contraseñas nuevas.** Hasta que exista la vía del chat, el plugin no puede guardar una contraseña ni entrar a mano: solo usar una ya guardada.

## Qué se probó

`node plugins/qap/pruebas/recorrido-roles.mjs` arranca las cuatro conexiones del plugin contra una aplicación local y simula las respuestas de la persona. Impide abrir ventanas y cuenta los intentos: ninguno. Pasan el reparto por roles, la ejecución de una comprobación, conceder, rechazar y retirar permisos, los intentos de colar texto en el formulario, el borrado del proyecto y un programa sin formularios. `packages/mcp/src/__tests__/roles.test.ts` cubre el resto.

Sin probar: la conversación real dentro de Claude Code (que la skill se active, que los subagentes se lancen y cómo se ve el formulario). Un proceso lanzado desde la aplicación no puede usar su inicio de sesión.

El recorrido explora primero y después documenta y prueba:

- Lo que el documentador aprende se guarda como «observado, por confirmar». No es una regla ni sirve como resultado esperado. Se lee con `qap_rules_set` y `rule_resolution.action = list`, en `observed_knowledge`.
- Con lo explorado en un módulo, QAP propone comprobar que un control visto sigue visible. Si el módulo ya tiene reglas confirmadas, los casos salen de ellas.
- El resultado de esa prueba es estructural; el veredicto funcional sale `indeterminate`.
- Si se confirma un selector equivocado para un caso, ese caso ya no puede aprobarse: hay que proponer otro.

## Instalación

Hoy, desde el repositorio: `claude --plugin-dir ./plugins/qap`, o añadiendo esta carpeta como marketplace e indicando `qap_cli`. Para instalarlo de una vez falta que el plugin incluya el paquete de QAP; depende de publicar la 3.0.0, que no está autorizado.

## Fuentes

[Plugins](https://code.claude.com/docs/en/plugins-reference), [subagentes](https://code.claude.com/docs/en/sub-agents), [hooks](https://code.claude.com/docs/en/hooks), [MCP en Claude Code](https://code.claude.com/docs/en/mcp), [elicitation en MCP](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation). Consultadas el 2026-12-27.
