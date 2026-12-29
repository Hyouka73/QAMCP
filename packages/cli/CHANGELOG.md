# Cambios de @hyouka73/qap-cli

## 3.0.0 (sin publicar)

La versión anterior en npm es la 2.1.2. La 2.1.3 existió en el repositorio, pero no se publicó. La [guía de migración](docs/migracion-3.0.0.md) explica qué hacer en cada caso.

### Cambios incompatibles

- Requiere Node.js 22.16.0 o posterior.
- El servidor MCP solo trabaja en carpetas autorizadas en el equipo. `status` y `prune` también lo exigen: si la carpeta no está autorizada, terminan con código 69.
- `clean` y `reset` ya no admiten `--yes` ni `--force`. Exigen confirmar en un diálogo de Windows; en otros sistemas solo funciona `--preview`.
- `auth set-secret` ya no recibe el secreto por argumento ni con `--secret`. Lo pide en un diálogo de Windows y no funciona en otros sistemas.
- Las contraseñas guardadas con la 2.1.2 no se encuentran: hay que volver a guardarlas.
- `auth add` exige `--username` en los perfiles nuevos. Antes ponía `user`.
- `discover --phase navigate` está deshabilitado. `--phase repo-map` y `--amend` exigen un módulo descubierto con la herramienta MCP `qap_discover`.
- `run` ejecuta el plan vigente mediante el servidor MCP, imprime una línea JSON por módulo y termina con los códigos 0 y 10 a 18. Una comprobación de estructura termina con 16 si pasa y con 10 si falla; el 0 queda reservado a un veredicto funcional.
- `serve` y `report --serve` exigen `QAP_VIEWER_ACCESS_TOKEN`, escuchan en `127.0.0.1` y son de solo lectura.
- `prune --older-than-days` también elimina ejecuciones de `.qa/executions/`. `0` ya no equivale a 30 días y un valor no válido es un error.
- `prune --max-bytes` solo elimina videos y trazas. `0` ya no equivale a no indicar cuota.
- Los archivos del proyecto y su procesamiento tienen topes de tamaño, tiempo y memoria.
- La herramienta MCP `qap_clean` ya no está en el catálogo. La sustituye `qap_project_reset`.
- La herramienta MCP `qap_auth_add` ya no acepta `secret`: responde `invalid_auth_arguments` y no guarda nada. La contraseña se da en el chat con `qap_start` o se escribe en un diálogo de Windows, con `qap_auth_provision` o `qap auth set-secret`.
- Las herramientas MCP `qap_validate`, con su argumento `path`, y `qap_server` están deshabilitadas. Las sustituyen los comandos `qap validate [ruta]` y `qap serve`.

### Novedades

- El servidor MCP, los reportes y el visor ocultan las frases que llevan un secreto. Los datos guardados en `.qa` no se cifran.
- En Windows, `mcp`, `run` y `test` avisan por stderr si la versión de Node puede cerrarse de golpe al abrir conexiones de red. Se recomienda la 24.16.0 o posterior.
- `qap_start` acepta `username` y `password` junto con `base_url`. QAP pregunta en el chat, una sola vez, si puede entrar en ese sistema con esa cuenta desde esa carpeta; guarda la contraseña cifrada en el equipo y la reutiliza en otras conversaciones y al caducar la sesión. No abre ventanas. Si el cliente MCP no puede mostrar la pregunta, no guarda nada. La contraseña también queda en el historial del chat.
- Al iniciar sesión, QAP espera a que se cierre un aviso que tape el formulario. Si sigue ahí o pide algo, se detiene y muestra su texto. También se detiene ante una verificación humana o si no está claro qué botón entra, y la contraseña sale una sola vez.
- `qap_session_plan` acepta `desde_inventario` con la petición de la persona. Arma el plan con lo ya explorado, sin preguntar por el objetivo, los roles ni los flujos. Lo que la persona no dijo queda como supuesto en `por_confirmar`, para contarlo junto al final, y no cuenta como confirmado.
- La exploración carga los archivos de código y estilo que llevan la versión en la dirección, como `app.js?1.3.8`. Antes los descartaba sin decirlo y la sección quedaba sin datos. Cualquier otro archivo que no se cargue aparece ahora entre las peticiones que no recibieron datos, con su nombre.
- Al explorar varias secciones juntas, cada una tiene su propio límite de archivos de código, y la visita entera tiene otro. Antes una sección pesada dejaba a las siguientes sin su código.
- De los envíos bloqueados que viajan como formulario por partes, QAP anota los nombres y tipos de los campos, sin valores ni nombres de archivo.
- En las imágenes de la exploración solo se ve texto que QAP reconoce como propio de la pantalla y sin cifras; el resto se tapa con bloques de largo fijo, y de los dibujos solo quedan iconos pequeños. `.qa/discovery/` y `.qa/observaciones/` quedan fuera de git, también en los proyectos ya creados cuando se vuelven a explorar. `qap prune --only-discovery-images`, o `onlyDiscoveryImages` en `qap_prune`, borra solo esas imágenes.
- Un caso puede empezar donde termina otro ya aprobado: `qap_plan` acepta `casos_previos`. QAP recorre los pasos guardados de ese caso como preparación, sin explorarlos otra vez ni contarlos como prueba, y vuelve a comprobar lo mismo que ese caso comprobaba; el informe los marca como paso previo. Si uno no se completa, el caso queda bloqueado, no fallido. Si el caso previo cambia, hay que proponer y aprobar otra vez el que se apoya en él. Una conversación nueva recibe la lista en `casos_para_apoyarse`.
- Después de entrar, QAP comprueba la sesión con su propio tiempo y repite una vez una carga que falla, sin volver a enviar la contraseña. Si no puede comprobarla, `session_check` dice en qué paso se detuvo. También admite sistemas que guardan la sesión solo en la pestaña, portadas lentas, contenido flotante y páginas que cancelan sus propias peticiones.
- Al explorar, QAP también ofrece las secciones de un submenú plegado cuando solo la clase del bloque dice que es un menú. El filtro de acciones no cambia.
- Al explorar, QAP deja sin abrir las secciones que mueven dinero (traspasos, condonaciones, dispersiones, reversas, desembolsos, castigos, bonificaciones, refinanciamientos y cortes de caja), en singular y plural.
- Una pantalla que dice «Permisos insuficientes» ya no cuenta como sección vista.
- Al explorar, arrancan las páginas que generan código al abrirse, salvo que el propio sistema lo prohíba: su política se aplica junto a la de QAP. Si lo prohíbe, la sección queda como no vista. Los envíos, los formularios y los demás dominios siguen bloqueados.
- De cada envío que QAP bloquea al explorar se anota la sección y la forma, con nombres de campo y tipos y sin valores. Un nombre solo se escribe si está en el código del propio sistema o en una lista corta; si no, sale `{…}`.
- Al explorar tampoco se abren liquidaciones, reestructuraciones, transferencias, retiros, devoluciones, reembolsos, autorizaciones, timbrado, ajustes, cobros, abonos, cargos, conciliaciones, bloqueos, asignaciones, reactivaciones ni ventas de cartera. «Cuentas por cobrar» sí se ofrece.
- El registro de la exploración muestra cómo es cada sección: títulos, columnas, campos y botones, con una imagen en la que QAP tapa los registros, los valores y las fotos. Si no puede comprobar que quedaron tapados, no guarda la imagen.
- Los enlaces de fuera del menú que llevan a una ficha, como `/clientes/anabel`, se cuentan sin escribir su dirección ni su nombre. En las direcciones de los envíos bloqueados, una parte solo se escribe si está en el código o en el menú del sistema.
- `qap_session_plan` arma el plan con una petición y lo ya explorado (`desde_inventario`). No guarda ni repite las palabras de la petición: solo secciones y acciones que QAP reconoce.
- `qap_test` con `observar` vuelve a mirar las secciones de los casos sin regla de negocio y las compara con lo ya explorado. Quedan como «observado, por confirmar» en `.qa/observaciones/`, sin contar como aprobados ni fallidos.
- Después de armar el plan, QAP no vuelve a explorar las secciones ya vistas ni repite sin fin una que dejó de abrir.
- El navegador que inicia sesión no usa HTTP/2 ni HTTP/3. Con ellos, si la conexión se cortaba, el propio navegador podía enviar la contraseña dos o más veces.
- `plan`, `test`, `update` y `context`, que en la 2.1.2 respondían que no estaban implementados.
- `search`, `rollback`, `mcp register`, `mcp --project`, `status <módulo>`, `auth import` y `auth token-variable`.
- `flow list`, `flow validate` y `flow debug`. La ejecución de flujos está deshabilitada.
- `prune` admite `--max-entries`, `--include-screenshots` e `--include-hashes`.
- Herramientas MCP `qap_utcp` y `qap_mobile`, que requieren configuración del host, y `qap_document_validate`.

### Seguridad

- Al explorar una aplicación, `qap_discover` y `qap_start` abrían enlaces de acción en español, como `/borrar-todo`, `/correo/enviar` o `/salir`. Ahora revisan la dirección, el texto, `title`, `aria-label` y los iconos, en español y en inglés, y ante la duda no abren el enlace: lo anotan sin visitar con su motivo. Pedir una de esas direcciones a `qap_discover` o abrirla desde un caso confirmado se niega con `action_address_not_opened`. Un enlace que actúa al abrirse y tiene un nombre neutro no se puede reconocer.
- La exploración reconoce las acciones por reglas generales y no solo por una lista: cualquier infinitivo en español, los verbos ingleses por su terminación y lo masivo, automático o recordatorio quedan sin abrir. "Cuentas por cobrar" y "Cuentas por pagar" se abren cuando el nombre completo y la dirección son esa sección.
- QAP usa el navegador de Playwright. Antes abría primero el Chrome o el Edge instalado, y en Windows cada apertura podía contar como un fallo de contraseña: con diez, la cuenta queda bloqueada unos minutos. Si falta o no arranca, QAP se detiene, dice con qué comando instalarlo y solo usa el instalado si la persona lo acepta en el chat. Tampoco abre una ventana visible sin preguntar antes; en la terminal, `--headed` muestra un aviso.
- Si una página abre por su cuenta otra dirección o una descarga, QAP lo impide y anota esa sección como «sin ver». Antes podía dar por vista la página de error del navegador.
- La exploración va en dos pasos. `qap_start` lee solo la página de entrada y anota sus enlaces con nombre, dirección y lugar, sin abrirlos. `qap_discover` abre después solo las secciones elegidas con `visit`, cada una con su motivo, y anota los enlaces nuevos antes de abrirlos. Elegir un enlace que el filtro descarta, o uno que no está anotado, no lo abre.
- Con una sesión guardada, `qap_discover` podía abrir una dirección no elegida si la llamada no indicaba el perfil o usaba otro nombre. Ahora, en cualquier fase, solo abre la entrada, lo elegido con `visit`, lo ya visitado o lo que está en el plan, y responde `address_not_noted` con lo demás.
- QAP recuerda todas las contraseñas de una cuenta que el sistema rechazó o que quedaron sin confirmar, y pregunta en el chat antes de repetir cualquiera. Guarda solo una huella con clave, y la clave está en el almacén cifrado.
- La exploración anota también los elementos del menú que no puede abrir por su dirección, como los que solo funcionan con JavaScript, y avisa de cuántos son en la respuesta y en el expediente. No los pulsa.
- Al explorar, la página puede leer los datos de su propio sistema (GET y HEAD), así que se ven los menús y las tablas que carga aparte. Siguen bloqueadas las peticiones que pueden cambiar datos, las que parecen una acción, las de otro dominio, los envíos en segundo plano y los WebSocket. La cobertura y el expediente dicen cuántas se bloquearon y a qué dirección, sin parámetros. Lo que la página recibe no se guarda.
- Una autorización de sesión revocada en un servidor podía seguir valiendo en otro. Ahora la revocación vale en todos los servidores de esta versión que estén abiertos. Al actualizar, cierra todos los servidores QAP abiertos antes de usar la nueva versión. Un servidor de una versión anterior que siga abierto puede volver a activar una autorización de sesión ya revocada.

### Correcciones

- Una contraseña que el sistema rechaza se borra del equipo y no se vuelve a probar. El rechazo se reconoce también cuando el sistema responde 401 o 403 con una página simple, o muestra otra vez el formulario en otra dirección.
- Si QAP envía la contraseña y no sabe si entró (error del sistema, corte de red o una página inesperada), la conserva y no la repite: solo la envía otra vez si la persona lo acepta en el chat o da una contraseña distinta. El navegador tampoco la repite por su cuenta cuando se corta la conexión.
- Cuando la cuenta es igual a la contraseña, el nombre de la cuenta también se guarda cifrado y no aparece en respuestas, preguntas ni documentos. Lo que una página muestre de una contraseña guardada se oculta antes de escribirlo.
- Las preguntas de permiso en el chat esperan 30 minutos. Antes caducaban al minuto.
- Al cambiar el elemento o el resultado esperado de un caso, la comprobación nueva sustituye a la anterior. Antes se conservaba la primera y el caso ya no se podía aprobar.
- El resultado de `qap_test` y `run` ya se guarda en `.qa/executions/` y aparece en `report` y en el visor. Se marca como comprobación de estructura, sin veredicto funcional y sin imágenes, video ni texto de la página. En JUnit, una comprobación que pasa figura como omitida (`STRUCTURAL_ONLY`).
- `report <módulo>` genera el reporte HTML de su última ejecución. Antes decía que lo había generado sin crear ningún archivo.
- El servidor MCP ya no se cae al arrancar si otro proceso de QAP termina de golpe en ese instante, ni cuando dos se abren a la vez por primera vez.
- La base de conocimiento ya se abre en esas mismas situaciones. Antes la operación fallaba con `UNAVAILABLE`.
- Dos primeros arranques simultáneos ya no crean claves de sesión distintas, lo que podía dejar ilegibles las autorizaciones guardadas. Ahora comparten la misma clave, y las que ya existían se conservan.
- Un archivo de autorizaciones de sesión ilegible ya no se sobrescribe. La [guía de migración](docs/migracion-3.0.0.md#autorizaciones-de-sesión) explica cómo recuperarse.

### Sin cambios

- `prune` sin opciones aplica los mismos plazos que la 2.1.2 (corridas, 30 días; videos, 7; trazas, 14), no limita por cantidad, no elimina ejecuciones de `.qa/executions/` y no pide confirmación.
