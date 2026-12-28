# Consultas que viajan como envío

Propuesta para revisar. No hay código todavía.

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
- Contenido que QAP no sabe leer entero. Solo se admiten JSON y formularios simples, sin campos repetidos.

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

## Preguntas para la revisión

1. ¿Es suficiente dejar libres solo la paginación y el testigo de la página?
2. ¿Debe caducar el permiso, además de poder retirarse?
3. ¿Se ofrece una petición cuyo nombre no aclara qué hace, o se deja siempre fuera? Propongo dejarla fuera y decirlo.
