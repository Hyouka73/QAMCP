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

El permiso va ligado al proyecto y se elimina con él. Cubre todo lo que haya en la dirección del sistema, no una parte. Solo vale el archivo cuya huella está en el almacén de credenciales del sistema, y se lee en cada consulta, así que quitarlo vale al instante; además cierra los formularios abiertos y anula sus respuestas. Rechazar, cancelar, no marcar nada, un archivo alterado o una copia antigua equivalen a no conceder.

Borrar un proyecto de QAP pide siempre un formulario. Lo pregunta el servidor, con rol o sin él. `qap_prune` también pregunta, con la cantidad de archivos; no lo hace cuando la persona escribe `qap prune` en su terminal. Con rol, un programa que no pueda preguntar en el chat solo puede mirar el estado y retirar permisos. Sin rol, no puede borrar proyectos ni limpiar archivos.

### Contrato para quien actúe sobre el sistema

```ts
const known = registeredScope(projectDirectory(service), folder, url, account); // { problem } => bloquear
const decision = await authorizeEffect(server, store, role, known.scope, { effect, object, count }, signal);
```

- Llamar justo antes de **cada** acción con efecto. `effect` es uno de `EFFECTS` o `'unknown'`.
- Un efecto que no se reconoce es `'unknown'` y exige todos los permisos.
- Borrar, enviar, pagar, revertir, dispersar y `'unknown'` preguntan cada vez, con el objeto exacto y la cantidad. Una respuesta vale para una sola acción. `PermissionStore.decide` por sí solo nunca las permite.
- `object` y `count` los lee QAP de la pantalla justo antes. Nunca vienen de la IA.
- `account` es la cuenta con la que se inició sesión de verdad.
- Sin `QAP_ROLE` no hay rol: no ejecutar acciones con efecto.

**Condición firme:** la puerta de un flujo aceptado es `PermissionStore.reserve`, que gasta la acción justo antes de pulsar. Para una acción suelta sigue siendo `authorizeEffect`; hoy nadie la llama, porque QAP no hace acciones sueltas. Nada de esto se activa sin el visto bueno de su auditoría.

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

## Acciones con efecto (programadas, sin activar)

Fecha: 2026-12-28. Está programado y probado contra un banco de ejemplo local. No funciona en una instalación normal: la herramienta `qap_flujo` solo existe si el servidor arranca con `QAP_EFECTOS_LOCAL=1`, y aun así solo acepta un sistema en `127.0.0.1` o `localhost`. Para otro sistema hay un segundo interruptor, también apagado, y un permiso propio: [EFECTOS_EN_OTRO_SISTEMA.md](EFECTOS_EN_OTRO_SISTEMA.md). Falta la auditoría antes de activarlo. Código en `packages/mcp/src/effects/` y `roles/permission-store.ts`.

### Cómo se usa

1. El orquestador propone un caso con pasos `effect` y la persona lo aprueba, como cualquier otro. Cada paso dice el tipo, el botón, el importe, el destino, las peticiones que hará y cómo se reconoce el resultado. Un caso así no se escribe entre las pruebas normales: `qap_test` no lo ejecuta.
2. El orquestador llama a `qap_flujo` con `preparar`. La persona ve la lista exacta y contesta una vez.
3. El ejecutor llama a `ejecutar`. Después, `consultar` enseña el registro y `comprobar` busca lo que quedó en duda. `retirar` anula el permiso.

Nadie autoriza lo que no ve: un caso con texto tapado (`[REDACTED]`) no se puede aprobar ni preparar. Las cuentas salen con sus 4 últimos dígitos y cuántas cifras tienen; si dos destinos distintos se vieran iguales, la prueba no se prepara.

### Solo sale lo que se enseñó

La lista enseña cada petición con todos sus campos, y todos los destinatarios de una dispersión. Si no cabe entera en el formulario, no se puede aceptar.

| En `requests` | Qué se comprueba |
|---|---|
| `amountField`, `destinationField`, `currencyField` | El importe, el destino y la moneda autorizados |
| `referenceField` | La referencia que pone QAP |
| `listField`, `itemAmountField`, `itemDestinationField` | Las cuentas e importes de la dispersión, sin nada más en cada una |
| `fields` | Los demás campos, con su valor exacto |
| `tokenFields` | Códigos contra envíos falsos (`csrf`, `token`…). Su valor tiene que ser el que la página o una cookie ya tenía antes de pulsar, y el nombre no puede sonar a cuenta, importe o moneda. Igual con la cabecera `x-csrf-token` |

- Un campo de más, de menos o con otro valor frena la petición, y también una cabecera poco común. QAP dice cuál en `cambios_impedidos` y en el informe, sin copiar el valor.
- Una petición con importe y destino solo se acepta en una acción que mueve dinero, y con los valores autorizados.
- «$» no dice la moneda. Hace falta el código en pantalla, o `currencyField`, que es el único campo que puede nombrarla y tiene que coincidir (`MXN` o `484`).
- Las acciones solo se hacen con el navegador reducido de Playwright (`chrome-headless-shell`). Si falta, QAP para y lo dice; no abre Chrome ni Edge.
- Un destino es siempre fijo, sea cual sea la acción. La única excepción es `created`: lo que creó otra acción de la misma prueba. En un envío, de otra acción solo puede venir un folio o una referencia, en un campo que lo nombre (`id` o `numero` no valen), y el identificador ya comprobado de lo creado, en la dirección. La lista avisa de que quién lo recibe lo decide el sistema. En toda petición con dinero, además, lo es todo. En una reversa solo puede venir de otra acción el folio que se revierte, en la dirección o en un campo que nombre esa operación.
- Una lectura (`GET`) pasa por la protección de enlaces. Si su nombre es una acción y lleva datos, o hay algo más que una sección y la acción (`/pagos/7/ejecutar`, `/clientes/ana/eliminar`), no se abre nunca. Si solo es eso (`/pagar`, `/creditos/pagar`), se abre si la persona la vio en la lista.
- Si no salió la petición esperada pero sí alguna lectura, aunque se llame como una imagen, la operación queda dudosa. Solo se dice «se impidió» si no salió nada.
- Antes de repetir una acción igual, hecha o dudosa, avisa en la misma pregunta, venga del caso que venga. Con dinero compara tipo, importe, moneda y destino, e ignora lo demás. Si otra prueba la hizo después de aceptar, no se hace y hay que volver a preguntar.
- Una operación dudosa solo pasa a hecha si, en la fila con su referencia, la celda `lookup.status` entera es exactamente `lookup.success` y ninguna otra la contradice («Reversado», «No aplicado»). El informe enseña la fila entera, porque una lista de palabras nunca está completa. La lista enseña ese texto. En una dispersión, igual con `result.rowStatus`.
- El permiso se mira otra vez justo antes de pulsar. Retirar un flujo retira los tipos de acción que se dieron para él.

### En el informe de la prueba

Hay un solo registro de ejecuciones. Un flujo se guarda como una ejecución más de `qap_test` (`.qa/executions/<id>.json`, mismo esquema, un archivo por módulo) y `qap_report` la enseña igual. `qap_flujo` devuelve los identificadores en `informes`.

Cada operación es un paso del caso:

| Campo | Contenido |
|---|---|
| `action` | Tipo: pagar, revertir, dispersar… |
| `expected` | Botón, importe y destino autorizados, enmascarados |
| `observed` | `Folio P-1001 · hecha`, o `Sin folio · …` |
| `status` | `passed` si se hizo, `failed` si el sistema la rechazó, `dudosa` o `no autorizada` |
| `message` | Estado, referencia, motivo y, en una dispersión, a quién no llegó |
| `screenshot` | Pantalla después de la acción, o la que había si no se pulsó |

Los estados son hecha, revertida, dudosa, no autorizada y rechazada por el sistema. Un caso sin veredicto que movió algo, o pudo moverlo, sale aparte como «Ejecutado sin comprobar». Arriba del informe se cuentan las operaciones hechas, las revertidas después, las dudosas y las no hechas, con un aviso si algo quedó en duda o sin comprobar.

En el archivo, ese caso conserva `not_run` y cuenta en `summary.not_run`: los estados y los conteos del formato no cambian. El dato nuevo es el campo opcional `operations`, con el recuento y `unverified_cases`. Quien lea solo `summary`, el resumen por módulo de `qap_status` o el visor sigue viendo `not_run`. Una ejecución guardada no se cambia: si el programa se corta, la siguiente llamada guarda una con lo que quedó en duda, y si después se aclara, guarda otra.

### Al unir con la rama de integración

Hecho el 2026-12-28 con `99e11c98`. Los informes conservan el aviso de alcance estructural (`scope`) y el recuento de operaciones (`operations`); en JUnit, `skipped` sigue sumando los casos estructurales. `link-safety.ts` es el de `sprint-j/wip` y hay un solo detector de secretos, el de `@qap/shared`.

Ese detector revisa también los formularios al salir, así que un texto que en QAP está entero puede llegarle tapado a la persona. Por eso no se pregunta por un caso, un flujo o una acción suelta si alguna parte llegaría tapada (`case_text_hidden` y `effect_object_unclear`). El formulario de aprobación pone «(versión 1)» y un paso por línea, y un código técnico sale como «el campo técnico «_token»», porque con el formato anterior se tapaban sin llevar ningún secreto.

También se puede sumar `refusesAddress`, que conoce las direcciones que la exploración anotó como acciones.

Falta que el visor (`qap report --serve`) y el recuento por módulo distingan «Ejecutado sin comprobar».

### Diferencias con el diseño

El resto de esta sección es el diseño aceptado. Al programarlo cambió esto:

| Diseño | Hecho | Motivo |
|---|---|---|
| Clave nueva en el almacén del sistema con cada retirada | El almacén guarda la huella del único archivo de permisos válido, la marca de retirada y la última hora vista | Cubre también las acciones gastadas, no solo las retiradas |
| «Hasta 500.00» | Importe exacto por acción | Con el caso aprobado se sabe el importe; un máximo solo añadía margen |
| Número de destinatarios | Lista exacta de cuentas e importes. Se compara en pantalla y en la petición, que debe ser JSON | Con el número y el total, una cuenta cambiada pasaría |
| Buscar por referencia, o por importe, destino y hora | Solo por referencia | Dos pagos iguales a la misma hora no se distinguen |
| Tabla en la base de QAP | Base aparte, `effect-operations.sqlite`, que rechaza cambiar lo escrito | Se escribe en el disco antes de pulsar, sin esperar a otra operación de QAP |
| Seis estados | Uno más: `parcial` | Una dispersión puede llegar a unos y a otros no |
| El navegador manda la petición | La manda QAP, una vez, y entrega la respuesta a la página | Chrome repite solo un POST si se corta una conexión que ya había usado. En la prueba, el banco recibió dos pagos por un clic |
| Se lee la cuenta en pantalla | La cuenta es la de la sesión que QAP abrió | No todos los sistemas la muestran |

### Límites de esta versión

- Una lectura (`GET`) que cambia datos con un nombre inocente no se puede detener. Si ocurre al hacer una acción, la operación queda dudosa; si ocurre al abrir una pantalla, no se nota.
- «Aplicar» solo no se reconoce como tipo de acción, así que ese botón está bloqueado. «Aplicar pago» sí se reconoce.
- A algo creado en la misma prueba se le puede hacer un solo pago, si el sistema devuelve su identificador y la referencia de QAP. No se le puede dispersar ni desembolsar. Está en [PAGAR_LO_CREADO.md](PAGAR_LO_CREADO.md).
- Un valor que la página calcula cada vez, como una fecha con hora, no se puede declarar y frena la petición.
- Una cookie puede llevar datos que QAP no mira.
- Un código técnico que la página guarda solo en su programa, y no en un campo, una etiqueta `meta` o una cookie, frena la petición.
- Un campo cuyo valor es el número de otra moneda (`840`) frena el pago aunque sea otra cosa.
- Una pantalla de pago dentro de dos secciones (`/app/creditos/pagar`) no se abre por su dirección.
- El túnel de `localhost` hacia otro sistema pasaría el límite a este equipo. No debe usarse.
- Un sistema en varios dominios no funciona: solo se habla con el sistema registrado.
- Un formulario que envía el dinero en un formato que QAP no lee (un archivo, varias partes) no sale.

Objetivo: probar un flujo completo de un sistema financiero de pruebas (alta, pago, reversa, dispersión) con un solo permiso, sin parar en cada paso y con todo anotado.

### Tipos de acción

A los cuatro actuales se añaden tres: `pagar`, `revertir` y `dispersar` (pagar a varios destinatarios de una vez). Pagar no queda cubierto por «modificar» ni por «enviar»: se marca aparte.

El tipo lo decide QAP, no la IA, con la etiqueta real del botón, el formulario que lo contiene y la petición que sale. Si las señales no coinciden, cuenta el tipo más delicado. Si no lo reconoce, es `unknown`: no se hace.

### Dos permisos distintos

| | Permiso general | Permiso de flujo |
|---|---|---|
| Dice | Qué tipos de acción se pueden pedir en este sistema, con esta cuenta y durante cuánto | Qué acciones exactas se harán en esta prueba |
| Se marca | Una casilla por tipo y la duración, como hoy | Una sola respuesta para toda la lista |
| Termina | Al caducar o al retirarlo | Al acabar el flujo, a las 2 horas o al retirarlo |

Hacen falta los dos. El general nunca basta para borrar, enviar, pagar, revertir o dispersar. Si falta, ambos se piden en el mismo formulario, para preguntar una vez.

El formulario de flujo lo escribe QAP a partir de los casos aprobados. Ejemplo:

> Prueba: «Alta y pago de un crédito». Sistema: https://ejemplo.test. Cuenta: caja.
> 1. Crear 1 crédito
> 2. Pagar 1 vez, hasta 500.00 MXN, al crédito creado en el paso 1
> 3. Revertir el pago del paso 2
>
> Lo que no esté en esta lista no se hará.

Para `pagar` y `dispersar` se muestran además el importe máximo por operación, el total y el número de destinatarios. Hay una casilla obligatoria: «Es un sistema de pruebas y no mueve dinero real ni avisa a personas reales». QAP no puede comprobarlo por su cuenta.

El permiso de flujo queda ligado a: proyecto, sistema, cuenta con la que se entró de verdad, rol, huella de los casos y sus pasos, y límites. Si un caso cambia después, el permiso deja de valer. Un paso que no mueva dinero puede apuntar a algo creado antes en el mismo flujo; QAP lo identifica por el dato que leyó en pantalla al crearlo.

**Cambio respecto al contrato actual:** hoy `authorizeEffect` pregunta cada vez para borrar, enviar y lo desconocido. Con un permiso de flujo, la lista aceptada sustituye a esa pregunta solo para las acciones que contiene. Fuera de un flujo se mantiene la pregunta.

### Antes de cada acción

`authorizeEffect` sigue siendo la única puerta. Justo antes de pulsar:

1. Lee de la pantalla el tipo, el objeto, el importe, la moneda, el destino y la cuenta.
2. Los compara con la acción que toca en la lista. Tienen que coincidir todos y caber en los límites.
3. En una misma transacción, vuelve a mirar que el permiso siga vigente, descuenta la cantidad y el importe, y anota la operación como `preparada`.
4. Abre el paso a una sola petición de cambio, hacia el mismo sistema, y pulsa. Después lo cierra.

El paso 4 es una segunda barrera en la red. Todo el flujo se ejecuta con las peticiones de cambio bloqueadas, como ya hace el modo de solo lectura, y se abre solo durante la acción autorizada. Así, una pantalla que guarde sola o un botón mal clasificado no cambia nada. Límite: un sistema que cambie datos con una petición de lectura (`GET`) no se detiene aquí; lo frena la protección de enlaces.

Algunos sistemas hacen varias peticiones de cambio por acción. Se enumeran al preparar el caso y salen en el registro; no se aceptan sobre la marcha.

### Lo que queda fuera de la lista

No se hace, no se pregunta a mitad del flujo y se anota como `rechazada` con el motivo. Los pasos que dependían de ella quedan `sin ejecutar`; los independientes siguen. Al final, el orquestador cuenta en una sola tanda qué quedó fuera y ofrece pedir permiso para una segunda prueba.

Un paso rechazado no es un fallo del sistema probado: el caso termina `indeterminado`, nunca aprobado ni fallido.

### Registro de operaciones

Tabla nueva `effect_operations`, en la base de QAP. Cada operación se escribe **antes** de pulsar y se completa después.

| Dato | Contenido |
|---|---|
| Qué | tipo, caso, paso, etiqueta del botón, elemento |
| Dónde | proyecto, sistema, pantalla, cuenta |
| Con qué datos | importe, moneda, referencia, campos enviados; cuentas bancarias y tarjetas solo con los últimos 4 dígitos |
| Con qué permiso | permiso de flujo y número de acción en la lista |
| Resultado | estado, respuesta, folio que dio el sistema, imágenes de antes y después |
| Relación | operación que revierte o que la revirtió |

Nunca se guardan contraseñas, códigos ni el contenido completo de la petición. Las imágenes pasan por el mismo tapado que las actuales. El registro solo crece: una corrección es una línea nueva. Se consulta por conversación y sale en el informe si se pide.

Estados: `preparada`, `enviada`, `confirmada`, `rechazada`, `fallida` e `incierta`. `Fallida` exige que el sistema haya dicho que no la hizo.

### Si no se sabe si un pago llegó

Una operación `enviada` sin respuesta clara pasa a `incierta`: se agotó el tiempo, se cortó la conexión, se cerró el navegador, se apagó el equipo o la pantalla mostró un error genérico. Al arrancar, QAP pasa a `incierta` toda operación que quedó `enviada`; una `preparada` se trata igual, porque pudo llegar a pulsarse.

- **No se repite sola.** Cada operación tiene un identificador único por flujo, caso y paso. La base impide registrar una segunda mientras exista la primera, también desde otro proceso u otra conversación.
- **Descuenta del límite** como si se hubiera hecho.
- **QAP la busca sin cambiar nada:** en la lista de movimientos, por la referencia que puso (`QAP-` y un código, si el sistema tiene un campo para ello), o por importe, destino y hora. Si aparece una sola coincidencia, pasa a `confirmada`.
- **Si no aparece, sigue `incierta`.** No encontrarla no prueba que no llegara. Se detienen los pasos que dependen de ella y se cuenta a la persona, que decide. Repetirla exige un permiso de flujo nuevo, que avisa: «Puede que este pago ya se hiciera».

### Revertir

Una reversa es otra acción con efecto: necesita estar en la lista y deja su propia operación, enlazada con la original. QAP no revierte por su cuenta, tampoco si la prueba falla. Al final muestra lo que quedó hecho y qué se puede revertir. No todo se puede: un correo enviado o una dispersión aceptada pueden ser definitivos, y el formulario lo dice antes.

En una dispersión se anota el resultado de cada destinatario. Si unos llegan y otros no, no se reenvía el lote.

### Retirar un permiso

Vale entre una acción y la siguiente, en todos los procesos, y anula los formularios abiertos y el permiso de flujo. Una acción ya enviada no se puede detener: se espera su resultado y se anota.

### Que una copia antigua no devuelva un permiso retirado

Hoy, un proceso nuevo acepta los dos archivos de permisos si alguien repone a la vez una copia antigua. Los dos viven en la misma carpeta y con la misma clave.

Propuesta: una clave propia para los permisos, guardada en el almacén de credenciales del sistema operativo y no en un archivo. Cada retirada:

1. Genera una clave nueva y la guarda en el almacén. En ese momento, todas las copias anteriores dejan de tener una firma válida.
2. Vuelve a firmar los permisos que siguen vigentes.

Si el proceso se corta entre los dos pasos, no queda ningún permiso y se vuelven a pedir. Es el lado seguro. Los permisos de flujo y sus límites gastados llevan la misma firma, para que reponer la base tampoco devuelva saldo.

La caducidad, por sí sola, no cambia la clave: la fecha va firmada dentro del permiso. Para que atrasar el reloj del equipo no lo reviva, se guarda en el almacén la última hora vista y nunca se acepta una anterior.

Sin almacén del sistema disponible no hay acciones con efecto. No se recurre a un archivo.

**Lo que no resuelve:** un programa malicioso con el usuario de la persona puede leer y escribir también ese almacén. Esto cubre copias de seguridad, sincronizaciones y restauraciones, y a una IA que solo reponga archivos.

### Orden de trabajo (cumplido hasta el 5)

1. Clave de permisos en el almacén del sistema.
2. Tabla de operaciones, estados y recuperación al arrancar.
3. Tipos nuevos, lectura de la pantalla y permiso de flujo.
4. Barrera de red de una sola petición.
5. Ejecución contra una aplicación local de ejemplo con pagos, reversas y dispersión.
6. Auditoría. Solo con su GO se conecta el ejecutor a un sistema de pruebas real.

### Pruebas que debe pasar antes de activarse

- Lo que no está en la lista no llega al servidor de ejemplo. Se cuenta en el servidor, no en QAP. Incluye: un importe un céntimo mayor, otro destino, otra cuenta, una acción de más, y un botón que cambia de texto o de destino entre la lectura y el clic.
- Un permiso retirado no vuelve al reponer los archivos, la base o ambos, con QAP abierto y cerrado.
- Retirar a mitad del flujo impide la acción siguiente.
- El servidor recibe el pago y corta la respuesta: queda `incierta` y el servidor cuenta un solo pago, también tras reiniciar QAP, repetir la petición y lanzarla desde dos procesos a la vez.
- Cortar el proceso antes de pulsar, justo después y antes de anotar el resultado.
- Una dispersión con parte de los destinatarios rechazados.
- El registro no contiene contraseñas ni números completos de cuenta o tarjeta.
- Un flujo completo pregunta una sola vez.

### Decisiones que son de la persona

1. **Un solo permiso para pagos.** Este diseño cambia la regla actual de preguntar cada vez al borrar y enviar. Recomendación: aceptarlo solo con la lista exacta y sus límites.
2. **Importe máximo.** Recomendación: que lo escriba la persona en el formulario, sin un valor puesto por QAP.
3. **Avisos a personas reales.** Antes de la primera prueba, el sistema de pruebas debe desviar o apagar correos, mensajes y transferencias reales. QAP no puede garantizarlo.

## Límites conocidos

1. **Hooks que contestan solos.** Claude Code permite que un hook `Elicitation` acepte formularios sin la persona. El servidor no puede distinguir esa respuesta de la suya. Lo que hay:
   - `qap_permisos` y el propio formulario avisan si encuentran uno en la configuración o en otro plugin.
   - El plugin bloquea la recarga de la configuración si el cambio añade uno, o si apaga todos los hooks (`ConfigChange`). Claude Code no muestra ese bloqueo.
   - Los permisos vigentes se ven siempre con su fecha.

   **Lo que queda:** un hook que ya estuviera antes de abrir la sesión, uno definido dentro de una skill o un subagente, o uno que se cargue al reiniciar, puede contestar también las confirmaciones de borrar y enviar. Quien tenga acceso a los archivos del usuario puede hacerlo. El riesgo es medio hoy, y será alto cuando QAP cambie datos: para eso, usar una cuenta del sistema que no pueda más de lo necesario.
2. **Otro servidor sin rol.** El registro antiguo `qap` no aplica el reparto por roles. El servidor pregunta antes de borrar también ahí, y el plugin rechaza sus herramientas. Aun así hay que quitarlo: sin el plugin activo sigue disponible, con todas las herramientas. Una orden de terminal (`qap …`) tampoco pasa por el plugin: la controla el permiso de terminal de Claude Code.
3. **Mismo usuario del equipo.** Un programa con los permisos del usuario puede leer y escribir el almacén de credenciales, y con él los permisos. Reponer archivos ya no basta. Esto protege de copias antiguas y de errores y desvíos de la IA, no de un programa malicioso. Sin almacén de credenciales no se concede ningún permiso. Los permisos dados con una versión anterior dejan de valer y se vuelven a pedir.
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

`node plugins/qap/pruebas/recorrido-efectos.mjs` hace lo mismo con las acciones con efecto: propone y aprueba un caso, paga y revierte en el banco de ejemplo, mata al ejecutor a mitad de un pago y repone archivos antiguos. El banco cuenta lo que le llega. La prueba `effects-flow` cubre los demás casos: importes, destinos, cuentas, peticiones de más, redirecciones, cortes, dispersión parcial y retiradas a mitad.
