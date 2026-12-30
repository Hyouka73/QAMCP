# Pagar algo creado en la misma prueba

Fecha: 2026-12-28. Programado sobre las acciones con efecto, pendiente de su propia auditoría. Primera versión: crear **un** crédito y hacerle **un** pago. Sigue limitado a un sistema en este equipo.

## El problema

Hoy, donde hay dinero, todo es fijo. No se puede pagar a algo recién creado, porque su identificador no existe cuando la persona acepta la lista. Si se leyera de la página, la página decidiría a quién se paga.

La solución: el identificador sale de la respuesta del sistema a la petición autorizada que lo creó, QAP lo comprueba en su ficha y solo entonces paga.

## Recorrido

1. La persona acepta una sola lista con las dos acciones.
2. QAP crea el crédito y lee el identificador en la respuesta.
3. Comprueba que la creación quedó confirmada y que la respuesta trae su referencia.
4. Llega a la pantalla de pago y compara importe, moneda y destino, como ahora.
5. Abre la ficha del crédito en un navegador aparte, solo de lectura, y comprueba identificador, referencia y titular.
6. Mira otra vez la pantalla y el permiso, pulsa, y deja salir la petición solo si lleva ese identificador.

## Qué declara el caso

En la acción que crea:

```json
{ "type": "effect", "effect": "crear", "label": "Crear crédito",
  "object": { "selector": "#titular", "value": "Ana Prueba" },
  "reference": "#referencia",
  "requests": [{ "method": "POST", "path": "/api/creditos", "referenceField": "referencia",
                 "fields": { "titular": "Ana Prueba", "plazo": "12" } }],
  "creates": { "name": "credito", "what": "crédito", "idField": "id", "referenceField": "referencia", "format": "CR-#####",
               "record": { "url": "/creditos/{id}", "id": "#folio", "reference": "#ref", "holder": "#titular",
                           "payments": { "selector": "#movimientos", "value": "Sin pagos" } } } }
```

En la que paga, `created` sustituye a `value`:

```json
{ "type": "effect", "effect": "pagar",
  "destination": { "selector": "#credito", "created": "credito" },
  "requests": [{ "method": "POST", "path": "/api/pagos", "amountField": "importe",
                 "destinationField": "credito_id", "referenceField": "referencia" }] }
```

- `created` es distinto de `{{nombre}}`. Lo leído de una página sigue sin poder llegar a un pago.
- `format` es texto fijo y `#` por cada cifra, no una expresión libre. Con menos de cuatro cifras se rechaza antes de preguntar y se explica por qué.
- `{id}` solo vale en `record.url`, como tramo completo de la dirección.
- `record.payments` dice dónde se ve que no tiene pagos, con un texto que lo afirme («Sin pagos», «0»). `record.balance` sirve en su lugar solo si es igual al importe principal del alta, el mayor de los declarados, y no habla de algo ya pagado. Uno de los dos es obligatorio, y tiene que verse exacto. «No disponible» o «Sin pagos pendientes» no prueban nada.
- `{{credito}}` solo vale para llegar a la pantalla de pago: abrir una dirección, escribir o elegir. En una acción, lo creado solo va en `destination`.

## Los siete puntos

| Punto | Cómo se cumple |
|---|---|
| 1. Sale de la respuesta del sistema | La petición la manda QAP, así que lee la respuesta antes que la página. Tiene que ser 2xx, JSON y con `idField` una sola vez. Un campo repetido, otro formato o una respuesta de más de 256 KB la invalidan |
| 2. Creación confirmada, mismo permiso, sistema y cuenta | Estado `confirmada` al terminar la acción. Si quedó dudosa y se aclara después, no sirve para pagar. El identificador vive solo en la memoria de esa ejecución: otro flujo, otra cuenta o un reinicio no lo tienen |
| 3. No existía antes | La respuesta debe traer, en `creates.referenceField`, la referencia al azar que QAP puso en esa petición. Además, el identificador no puede constar en el registro de operaciones de ese sistema |
| 4. Ficha comprobada antes de pagar | Identificador, referencia, titular y ausencia de pagos se leen en elementos únicos y visibles y deben ser exactos. La ficha no puede redirigir. El pago lleva ese mismo identificador |
| 5. La lista lo dice todo | Ver «Qué lee la persona». Importe, moneda, tipo y número de pagos son fijos |
| 6. Una cuenta bancaria es siempre fija y visible | `created` se rechaza en un campo que suene a cuenta, CLABE, IBAN o tarjeta, y con «dispersar». Si el pago lleva además una cuenta, va como valor fijo y sale en la lista |
| 7. Una vez, anotado, y ante cualquier diferencia se para | El identificador se gasta al reservar el permiso del pago, salga como salga. El registro enlaza el pago con la creación |

El titular es el `object` de la creación: QAP ya lo lee en pantalla antes de pulsar, así que la persona, la creación y la ficha hablan del mismo.

### Por qué una referencia y no una consulta previa

El identificador se conoce después de crear, así que antes solo se podría copiar el listado entero, que puede tener páginas. La referencia es única y une la respuesta con nuestra petición. Un sistema que no la devuelva queda fuera de la primera versión.

Queda un caso: un sistema que, en vez de crear, reutilice un crédito y le ponga nuestra referencia. Por eso se miran también el titular y el registro. QAP no puede descartarlo del todo.

### Por qué un navegador aparte para la ficha

Abrirla en la misma pestaña perdería el formulario de pago. El navegador aparte usa la sesión del momento y no puede cambiar nada, como ya se hace al buscar operaciones dudosas. Si el sistema guarda la sesión de forma que no se puede copiar, la ficha no abre y no se paga.

## Qué lee la persona

> 1. CREAR · botón «Crear crédito» · sobre «Ana Prueba»
>    Envía POST /api/creditos: referencia = la referencia que pone QAP; titular = «Ana Prueba»; plazo = «12»
>    El sistema dará el identificador en «id», con la forma CR-#####, y tiene que devolver la referencia en «referencia».
> 2. PAGAR · botón «Registrar pago» · 500.00 MXN · a lo creado en la acción 1 (crédito), a nombre de «Ana Prueba» · 1 pago
>    Envía POST /api/pagos: importe = 500.00; credito_id = lo creado en la acción 1 (crédito); referencia = la referencia que pone QAP
>    Antes de pagar, QAP abre su ficha y comprueba identificador, referencia y titular. También tiene que decir «Sin pagos», para saber que no tiene pagos. Si algo no coincide, no paga.
>
> Suma de los importes: 500.00 MXN.

## Cuándo no paga

| Qué pasa | Creación | Pago |
|---|---|---|
| La creación queda dudosa, falla o se frena | Su estado | No se intenta |
| La respuesta no trae el identificador, o trae otro formato | Confirmada | `created_id_invalid` |
| No trae la referencia, o trae otra | Confirmada | `created_reference_mismatch` |
| El identificador ya constaba en el registro | Confirmada | `created_id_known` |
| La ficha no abre, redirige o no coincide | Confirmada | `created_record_mismatch` |
| La ficha no dice que esté sin pagos | Confirmada | `created_has_payments` |
| La pantalla de pago muestra otro crédito, antes o después de abrir la ficha | Confirmada | `destination_changed`, como ahora |
| La petición lleva otro identificador | Confirmada | Frenada, con el nombre del campo |
| El programa se corta entre las dos acciones | Confirmada | No se intenta al volver |

En todos, el caso queda «sin comprobar» y el crédito creado sale en el informe con su identificador, para que nadie lo pierda de vista. QAP no lo borra.

## Cambios en lo que ya hay

- **Destino fijo:** la única excepción nueva es `created`, y solo en `destination` de `pagar`.
- **Aviso de repetición:** al preparar, se compara la creación. El pago no, porque un crédito nuevo no tiene pagos anteriores. Antes de pulsar, ya con el identificador, se compara como cualquier pago.
- **Registro:** la creación anota `creado`, y el pago, `paga_lo_creado_en`. El formato no cambia, porque el registro ya guarda esos detalles.
- **Informe:** el pago dice «a CR-30012, creado en la acción 1», y la creación, «Creado CR-30012».

## Dónde se programa

| Archivo de `packages/mcp/src/effects/` | Cambio |
|---|---|
| `flow-plan.ts` | `creates` y `created`, sus reglas y el texto de la lista |
| `browser-gate.ts` | Leer la respuesta y comparar el identificador al pagar |
| `flow-runner.ts` | Guardar lo creado, abrir la ficha y gastarlo |
| `flow-record.ts`, `operation-log.ts` | Enlace entre operaciones y motivos nuevos |

El banco de ejemplo necesita alta de créditos, ficha y pago a un crédito.

## Pruebas que debe pasar

El resultado se cuenta en el banco, no en QAP.

- Crea, comprueba y paga con una sola pregunta. El banco recibe un crédito y un pago a ese crédito.
- La página muestra un identificador distinto del de la respuesta.
- La respuesta trae: ningún identificador, dos, otro formato, un campo repetido, otra referencia, o el de un crédito ya usado.
- La creación queda dudosa y se aclara después: no paga.
- La ficha dice otro titular, otra referencia u otro identificador; redirige; o repite el dato en dos sitios.
- La petición de pago lleva otro crédito, o el correcto y además otro destino.
- `created` en una cuenta, CLABE, tarjeta, dirección, campo suelto o dispersión: no llega a preguntar.
- Dos pagos al mismo crédito creado: no llega a preguntar.
- `{{nombre}}` en el destino sigue rechazado.
- Retirar el permiso, cancelar o matar el proceso entre crear y pagar: ningún pago, tampoco al volver.
- Repetir la orden no crea ni paga otra vez.

## Enviar lo creado a aprobación

Un botón «Enviar solicitud» suele llamar a `/api/solicitudes/{número}/enviar`. El número no existe al aceptar la lista, así que se usa el identificador comprobado:

```json
{ "type": "effect", "effect": "enviar", "label": "Enviar a aprobación",
  "object": { "selector": "#folio", "created": "solicitud" },
  "requests": [{ "method": "POST", "path": "/api/solicitudes/{{solicitud}}/enviar" }] }
```

- Antes de enviar pasa por lo mismo que un pago: ficha, segunda mirada a la pantalla y una sola vez. No mira los pagos, así que el alta no necesita `payments` si no se paga.
- El identificador ocupa un tramo entero, y lo que va delante tiene que ser la dirección del alta o la de su ficha, completa. Solo se ignora un prefijo técnico (`/api`, `/app`, `/rest`, `/v1`). El mismo número puede ser un crédito y una persona, así que `/clientes/`, `/asesores/` o cualquier otra se rechaza. Tampoco valen tramos vacíos, codificados o con `..`.
- También puede ir en un campo como `folio` o `referencia`. En `id`, `numero`, `correo` y parecidos, no.
- La lista avisa: «OJO: quién lo recibe lo decide el sistema, no esta lista».
- Quien recibe el envío, si la petición lo nombra, sigue siendo fijo y visible.

## Fuera de la primera versión

- Dispersar a varios creados. Cada destinatario tendría que cumplir los siete puntos.
- Varios pagos al mismo crédito.
- Desembolsar: el dinero sale a una cuenta guardada en el sistema, que la petición quizá no muestra.
- Un alta que lleve a la vez un importe y una cuenta. Hoy se reconoce como pago y se rechaza.
- Un sistema que contesta con una página o una redirección en vez de JSON.

## Qué hay que saber del sistema real

La exploración puede responderlo sin crear nada, salvo la primera:

1. ¿La respuesta del alta trae el identificador y una referencia escrita por quien la pide? Exige un alta autorizada.
2. ¿Hay en el alta un campo libre para esa referencia, y la ficha lo muestra?
3. ¿El alta pide una cuenta bancaria?

Si la respuesta a la 2 es no, este diseño no sirve allí tal como está, y habría que decidir otra forma de cumplir el punto 3.
