# Orquestador, roles y permisos

Fecha: 2026-12-27. Rama: `sprint-j-orquestador/wip`. Estado: esqueleto probado en local, sin auditar.

## Qué se busca

La persona habla con un orquestador. Él decide qué subagentes lanzar y con qué rol. Solo se cambia un sistema si lo permiten tres cosas a la vez: la cuenta dentro del sistema, el rol dentro de QAP y la persona. Todo se pregunta en el chat.

## Qué había

| Pieza | Decisión |
|---|---|
| 22 herramientas `qap_*` | Se reutilizan. Cada rol ve entre 5 y 15. |
| Instrucciones del servidor (14 directivas) y prompt `qap_start` | Con rol, se sustituyen por unas cortas. El reparto del trabajo pasa a la skill. Sin rol siguen igual, para otros programas. |
| Skill `qap-memory` y paquete `@qap/memory` | No se conectan todavía: el servidor actual no usa ese paquete. Es el candidato para guardar reglas, configuraciones y datos. |
| Preguntas en el chat (elicitation) | Ya existían para carpeta, exploración y reglas, pero en Windows se preferían las ventanas. El plugin activa las del chat. |
| Ventanas de Windows | Con rol, la de ejecutar pruebas ya sale en el chat. Queda la de la contraseña. |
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

El permiso vale para una carpeta, un sistema y una cuenta. Se guarda firmado con la clave del host y se lee en cada consulta, así que quitarlo vale al instante. Rechazar, cancelar, no marcar nada o un programa sin formularios equivale a no conceder. Un archivo alterado, también.

### Contrato para quien actúe sobre el sistema

```ts
const scope = permissionScope(folder, url, account);      // undefined => bloquear
const decision = PermissionStore.fromEnv(process.env).decide(role, scope, effect); // 'crear' | 'modificar' | 'borrar' | 'enviar' | 'unknown'
```

- Llamar justo antes de cada acción con efecto, no solo al empezar.
- Un efecto que no se reconoce es `'unknown'` y exige los cuatro permisos.
- Sin `QAP_ROLE` no hay rol: no ejecutar acciones con efecto.
- `account` debe ser la cuenta con la que se inició sesión de verdad, no la que diga la IA.

**Hoy nadie llama a `decide`**, porque QAP todavía no pulsa ni guarda nada: solo comprueba lo visible. Conectarlo es condición para activar cualquier acción con efecto.

## Contraseñas

La especificación de MCP prohíbe pedir contraseñas con un formulario (`form`) y exige el modo `url`, que abre una página fuera del chat. Por tanto:

- Si la persona escribe la contraseña en el chat, QAP la guarda cifrada y no la repite. Queda en el historial y la ve la IA: hay que avisar una vez.
- La forma alternativa sin pasar por el chat es una página local en `127.0.0.1` abierta con el modo `url`.
- `userConfig` con `sensitive` sirve para una clave fija del plugin, no para una cuenta por sistema.

## Límites conocidos

1. **Hooks que contestan solos.** Claude Code permite un hook `Elicitation` que acepta formularios sin la persona, y recarga los hooks en caliente. Una IA con permiso para editar la configuración del equipo podría crear uno. El servidor no puede distinguirlo. Los subagentes no tienen herramientas de archivos; la conversación principal sí, y ahí protege el permiso de Claude Code para editar su configuración.
2. **Otro servidor sin rol.** El registro antiguo `qap` no aplica estos límites. Hay que quitarlo al instalar el plugin.
3. **Mismo usuario del equipo.** Un programa con los permisos del usuario puede leer la clave del host. Esto protege de errores y desvíos de la IA, no de un programa malicioso.
4. **Sin formularios en `claude -p`:** se cancelan, así que no se concede nada.
5. Los formularios antiguos (carpeta, exploración, reglas) no fijan límite y caducan al minuto por defecto del SDK. Los nuevos esperan 30 minutos.

## Qué se probó

`node plugins/qap/pruebas/recorrido-roles.mjs` arranca las cuatro conexiones del plugin contra una aplicación local y simula las respuestas de la persona. Impide abrir ventanas y cuenta los intentos: ninguno. Pasan el reparto por roles, la ejecución de una comprobación, y conceder, rechazar y retirar permisos.

Sin probar: la conversación real dentro de Claude Code (que la skill se active, que los subagentes se lancen y cómo se ve el formulario). Un proceso lanzado desde la aplicación no puede usar su inicio de sesión.

Lo que el recorrido mostró del motor actual, y no resuelve esta fase:

- Tras `qap_discover` de un módulo, la ficha nueva sale sin controles y ya no se puede proponer ni aprobar la comprobación. Rompe «explora y luego prueba».
- Guardar reglas de un módulo recién explorado se bloquea (`legacy_interview_unavailable`, `unbound`). El documentador solo puede guardar texto con `qap_context_ingest`.
- El resultado de una prueba es estructural; el veredicto funcional sale `indeterminate`.

## Instalación

Hoy, desde el repositorio: `claude --plugin-dir ./plugins/qap`, o añadiendo esta carpeta como marketplace e indicando `qap_cli`. Para instalarlo de una vez falta que el plugin incluya el paquete de QAP; depende de publicar la 3.0.0, que no está autorizado.

## Fuentes

[Plugins](https://code.claude.com/docs/en/plugins-reference), [subagentes](https://code.claude.com/docs/en/sub-agents), [hooks](https://code.claude.com/docs/en/hooks), [MCP en Claude Code](https://code.claude.com/docs/en/mcp), [elicitation en MCP](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation). Consultadas el 2026-12-27.
