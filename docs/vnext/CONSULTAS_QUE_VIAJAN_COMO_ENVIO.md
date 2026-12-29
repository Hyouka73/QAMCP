# Consultas que viajan como envío

Programado en `packages/mcp/src/queries`, apagado y probado solo contra un sistema de ejemplo en este equipo. Pendiente de auditar. Donde la propuesta original y «Cómo quedó» difieren, manda «Cómo quedó».

## Problema

Muchos sistemas piden sus listas con POST. QAP bloquea todo lo que no sea GET o HEAD al explorar, porque desde fuera no puede saber si un envío cambia algo. La pantalla abre y su lista sale vacía.

## Propuesta

1. QAP sigue bloqueando todos los envíos. Al bloquear uno, anota su dirección y su forma: nombres de campo y tipos, sin valores.
2. Al terminar la exploración, presenta una sola lista cerrada: «estas parecen consultas». La persona acepta o rechaza en el chat, una vez.
3. En la siguiente visita solo pasa lo aceptado. Lo demás sigue bloqueado y anotado.

QAP no afirma que una petición sea inofensiva. Lo decide la persona, y el mensaje lo dice.

## La forma no basta

`{ "accion": "listar" }` y `{ "accion": "borrar" }` tienen los mismos campos y tipos. Por eso cada permiso guarda dos cosas:

- **La forma:** método, dirección exacta, tipo de contenido, nombres de campo y tipos.
- **Una huella de los valores**, calculada con una clave que solo existe en el almacén privado del equipo. No permite leerlos y no sale en respuestas, registros ni documentos.

Por defecto, un valor distinto del aceptado se bloquea. Quedan libres únicamente:

- la paginación, si es un número entero y el campo está en una lista fija (`page`, `per_page`, `limit`, `offset` y sus equivalentes en español);
- el testigo contra falsificación de la propia página (`_token`, `csrf_token` y similares), que cambia en cada carga y no se guarda.

Consecuencia aceptada: una lista que envía la fecha de hoy pedirá permiso otra vez al día siguiente. Es preferible a dejar libre un campo que decide la operación.

## Qué no se ofrece nunca

- PUT, PATCH, DELETE y cualquier cabecera o campo que cambie el método.
- Otro dominio, formularios que navegan, avisos en segundo plano (`sendBeacon`), archivos y conexiones permanentes.
- Direcciones que el filtro de acciones ya descarta, y direcciones con una parte que parezca un registro o una persona.
- Peticiones con una contraseña conocida o descrita, con nombres de campo que no sean palabras corrientes, o de más de 64 KB.
- Contenido que QAP no sabe leer entero. Solo se admiten JSON, formularios simples y formularios por partes (`multipart/form-data`) sin archivos, y sin campos repetidos.

**Varias operaciones en una dirección (GraphQL y parecidos).** Cuenta la operación, no la dirección. Se analiza el documento completo: solo se ofrece si contiene una única operación de tipo `query`. Una `mutation`, una `subscription`, un lote o una consulta guardada de la que solo viaja el identificador se bloquean siempre, también si la persona las acepta.

## Alcance del permiso

- Vale para un proyecto, un sistema y una cuenta. No se hereda.
- Dura hasta que se retire. Se puede ver y retirar desde el chat.
- Se guarda en el almacén privado del equipo, no en la carpeta del proyecto: un archivo copiado o editado ahí no concede nada.
- Solo cubre peticiones que la propia página hace mientras QAP explora. QAP nunca las fabrica ni las repite.
- Cada una pasa como mucho cinco veces por página, sin reintentos y sin seguir redirecciones.

## Lo que ve la persona

> Estas peticiones parecen consultas. No puedo asegurar que no cambien nada. ¿Las dejo pasar al explorar este sistema?
>
> - Préstamos: `/contratos/lista` (página, filtros)
>
> No ofrezco otras 2, porque no me queda claro qué hacen.

Una respuesta que no llegue de la persona cuenta como «no».

## Riesgos que quedan

- Un sistema puede cambiar algo al recibir una consulta, por ejemplo anotar quién la hizo. QAP no lo puede ver.
- La persona puede aceptar algo que no era una consulta. Lo limitan la huella de valores, los nombres descartados y la lista corta.

## Dependencia

Algunas páginas generan código al abrirse, y la política que QAP les pone lo impide. Esas páginas no llegan a pedir sus datos, así que QAP tampoco puede anotar la forma de sus peticiones. Esa decisión va aparte y antes que esta.

## Pruebas previstas

Con un sistema local que registra lo que recibe:

1. Sin permiso no llega ningún envío.
2. Con permiso llega solo el aceptado; cambiar un campo, un tipo, un valor o la dirección lo bloquea.
3. `listar` aceptado no deja pasar `borrar`.
4. GraphQL: pasa la `query` aceptada; se bloquean `mutation`, lotes, consultas guardadas y otra `query` en la misma dirección.
5. Otra cuenta, otro proyecto y un permiso retirado bloquean.
6. Los valores no aparecen en disco, registros, respuestas ni errores.
7. Un archivo editado en la carpeta del proyecto no concede nada.

## Cómo quedó

Incluye los ocho cambios y los dos límites de la auditoría del diseño.

**Interruptores.** Sin `QAP_CONSULTAS_LOCAL=1` no existe. Para un sistema que no está en este equipo hace falta además `QAP_CONSULTAS_EXTERNAS=1`, y que QAP pueda comprobar que es de pruebas: por su nombre o por el permiso del sitio. En producción, nunca.

**Quién hace qué.** El explorador ve los envíos, calcula sus huellas y las guarda solo en memoria. Deja en el almacén de permisos una propuesta sin huellas ni valores. El orquestador la enseña con `qap_permisos`, acción `permitir_consultas`, y la persona marca cada una. En la exploración siguiente, el mismo proceso del explorador guarda las huellas de lo aceptado. Si ese proceso se cerró antes, lo aceptado no deja pasar nada y hay que explorar y preguntar otra vez.

**Los ocho cambios.**

1. Una sola huella de toda la petición: proyecto, sistema, cuenta, método, dirección, formato, cabeceras `x-…` y contenido. La clave está en el almacén de credenciales de Windows.
2. Un campo o una cabecera `x-…` que elige la operación (`accion`, `method`, `tipo`, `op`…) solo se admite con un valor de lectura conocido, y ese valor se enseña. Vacío o numérico, no se ofrece.
3. Las fechas varían solo en los campos de una lista fija, con la misma forma que la aceptada y si existen de verdad. El formulario lo avisa.
4. La página es un entero de hasta seis cifras. El tamaño no supera el aceptado. Solo cuentan en la raíz o en un grupo de paginación: el `limite` de un crédito es un dato. El testigo debe tener forma de testigo.
5. GraphQL se lee con `graphql`, el analizador de referencia. Se miran todos los niveles: datos, argumentos, listas, fragmentos, tipos y valores por defecto. El formulario enseña todo lo que pide. JSON se lee con un lector propio que rechaza nombres repetidos, también con códigos o con otras mayúsculas.
6. Hace falta una señal de lectura en la dirección o en la operación. Un verbo como «buscar» basta. «Lista», «filtro», «consulta» y «catálogo» también son cosas que se crean, así que además piden campos de búsqueda; si el envío lleva nombre o la dirección habla de filtros, tienen que ser de recorrer una lista, como la página.
7. Las cabeceras `x-…` entran en la huella y se enseñan, salvo el testigo. Si el envío lleva una cabecera que QAP no reenvía, como `soapaction`, no se ofrece.
8. Con cualquier respuesta correcta que no sea 200 («creado», «lo haré después», «hecho, sin contenido»), una dirección de lo creado, una redirección, un fallo del sistema o sin respuesta, el permiso se retira, no se repite y se avisa. Si QAP se cierra a medias, ocurre lo mismo la próxima vez. Cada envío queda anotado con su dirección y su respuesta.

**Lo que QAP no entiende no se ofrece.** No depende de reconocer órdenes malas. Un valor de texto solo pasa si son palabras sueltas, un número, una fecha o una lista de ellos. Los espacios solo se admiten donde la persona escribe lo que busca (`buscar`, `search`, `q`…), sin signos de programación y sin palabras de orden. `query` no está entre esos campos. Tampoco pasan nombres como `$out`, `where` o `pipeline`, textos largos, en clave o que mezclen letras y números, como un identificador largo, ni descripciones o marcas de compartido.

**Propuestas pendientes.** Explorar otra sección no borra lo que la anterior dejó por preguntar. Hay un tope de 20.

**Formularios por partes.** Se leen solo si están escritos como los escribe un navegador: cada parte, un nombre y un texto de una línea. Un archivo, otra cabecera en una parte o algo fuera de ellas y el envío no se ofrece. Sus campos pasan las mismas reglas que el JSON. El separador cambia en cada envío y no cuenta para reconocerlo.

**Filtros que parecen órdenes.** `sorter_by` o `typefilter` se leen como lo que ordena o filtra. Un estado seguido de una cosa, como `confirmedContract`, solo se admite si la dirección acaba en «lista» y hay página. Vacío, se admite sin más. Con sí o no podría confirmar el registro que diga otro campo: solo se ofrece si todo lo demás que lleva valor, también en la dirección, es página, tamaño, orden, fecha o texto de búsqueda sin números, y el formulario enseña su valor. Un número en el nombre de otro campo (`ids[7]`) también señala un registro. Y si algo puede señalarlo, el formulario enseña el número de cualquier estado, como `status`.

**Imágenes.** Lo que trae una consulta aceptada se trata como lo que trae una lectura: sale tapado en la imagen de la sección. Si QAP no sabe leer la respuesta, solo deja ver las palabras fijas de una pantalla.

**Retirar.** `retirar_consultas` quita una o todas; `revocar` sin efectos, el resto también. Se mira en la misma escritura que anota el envío, justo antes de que salga. Un envío que ya salió no se puede detener.

**Nombres.** Una página puede usar un dato como nombre de campo. Solo se enseñan y guardan palabras que están en los archivos de código del propio sistema o en una lista corta fija. Si una no lo está, el envío no se ofrece.

**Más estricto que la propuesta.** Tampoco se ofrecen las consultas a burós y registros oficiales, que pueden costar dinero o dejar constancia; los folios y consecutivos, que se gastan al pedirlos; los envíos sin contenido, porque el navegador no siempre lo enseña; ni un importe junto a un destino.

**Estados con un registro señalado.** Si el envío puede señalar un registro, el formulario enseña el valor de cualquier campo de estado: `autorizado=1`, `aprobado=1`, `status=liquidado`. Si el valor es una palabra que no está en el código del sistema, la consulta no se ofrece, porque podría ser un dato.

**Motivo de una visita.** Si el motivo parece llevar una contraseña, se cambia por «motivo tapado» y la sección se visita. El texto original no llega al disco, a los registros ni a la respuesta. Si lo que parece secreto está en la dirección o en otro campo que se usa, se rechaza la llamada entera.

## Límites conocidos

- Un sistema que genera su página en el servidor y no tiene archivos de código verá casi todo como nombre no reconocido.
- Un campo que cambia en cada carga (un número de sesión de pantalla, la hora) impide reconocer el envío. No se deja libre.
- Una lista de textos sin nombre (`["A","B"]`) o un objeto vacío no se ofrecen: no hay campos que enseñar a la persona. Algún desplegable puede quedar vacío.
- Las fechas pueden abarcar cualquier periodo.
- Un sistema que cambia algo y contesta 200 no se distingue de una consulta. Por eso decide la persona.

## Nombres que llegan con los datos

Lo que el sistema manda como datos no se anota, venga de una lectura o de una consulta aceptada. Vale para el nombre de un enlace o de un menú, para cada parte de una dirección y para las direcciones de las peticiones bloqueadas. También cuenta como dato lo que la página ya traía en sus filas, en textos JSON o en lo que la sesión guarda en el navegador.

- Basta una palabra en común. Si no se puede comparar, el elemento se cuenta sin nombre.
- Se conservan las palabras fijas de una pantalla («Clientes») y las direcciones que el sistema lleva escritas en su código. Una sección cuyo nombre y dirección solo llegan como datos puede quedar sin anotar.
- **Límites.** No se reconoce un nombre que el servidor escribe directamente en un enlace, sin que aparezca además como dato, ni uno que llega dentro de un archivo de código, cifrado o cambiado por la página más allá de mayúsculas, acentos, separadores o recortes con puntos suspensivos. Lo que ya estaba anotado de una exploración anterior no se borra.
