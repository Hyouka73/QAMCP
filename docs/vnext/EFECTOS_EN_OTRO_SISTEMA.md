# Acciones con efecto en un sistema que no está en este equipo

Fecha: 2026-12-28. Estado: **programado y apagado por defecto**, pendiente de auditar. Sin `QAP_EFECTOS_EXTERNOS=1`, QAP sigue rechazando cualquier sistema que no esté en este equipo. Solo se ha probado contra un banco de ejemplo con `https` en este mismo equipo. No debe encenderse hasta que se audite y se confirme.

Los ejemplos usan direcciones inventadas. Ningún cliente, dirección ni importe va escrito en el código.

## Resumen

Para cambiar algo en otro sistema hacen falta cuatro cosas a la vez. Si falta una, no se hace nada:

1. La instalación admite sistemas externos: `QAP_EFECTOS_EXTERNOS=1`, además de `QAP_EFECTOS_LOCAL=1`, que por sí solo abre únicamente este equipo.
2. **Permiso del sitio:** la persona escribió la dirección exacta y puso los topes.
3. Hay una señal comprobable de que es una instancia de pruebas, y ninguna en contra.
4. **Permiso de la prueba:** la persona aceptó la lista exacta, como hoy.

El primero lo pone quien instala; no se pide en el chat ni lo puede cambiar la IA con una herramienta.

## 1. Permiso del sitio

### Cómo se pide

La acción `permitir_sitio` de `qap_flujo`, solo para el orquestador. QAP muestra un formulario en el chat:

> QAP pide permiso para cambiar datos en un sistema que no está en este equipo.
> Proyecto: créditos. Cuenta: caja. Sistema registrado: `https://pruebas.ejemplo.test`
> Esto no autoriza ninguna acción. Antes de cada prueba verás su lista y tendrás que aceptarla.

| Campo | Regla |
|---|---|
| Escribe la dirección del sistema de pruebas | Tiene que ser igual a la registrada |
| Escribe la dirección del sistema real, o «no existe» | No puede ser la misma. «No lo sé» o vacío: no se concede |
| Máximo por operación | Sin valor puesto por QAP. `0`: sin dinero |
| Máximo por prueba | Igual o mayor que el anterior |
| Moneda | Código de tres letras |
| «Los pagos, correos y mensajes de este sistema no llegan a bancos ni a personas reales» | Obligatoria |
| Duración | 8 horas o 7 días. No existe «hasta que lo quite» |

La dirección se **escribe**, no se marca. La registrada pudo ponerla la IA al empezar el proyecto, y una casilla se acepta sin leer. Ningún campo viene relleno. Lo que proponga la IA no aparece en el formulario.

Si la configuración tiene un programa que contesta formularios, o no se puede comprobar, el permiso **no se pide**. Hoy solo se avisa; con dinero fuera de este equipo no basta.

### Qué dirección vale

- Solo `https`, con certificado válido. Un error de certificado para la prueba; no hay opción para saltarlo. Si el entorno desactiva esa comprobación (`NODE_TLS_REJECT_UNAUTHORIZED=0`), tampoco se trabaja.
- Dirección exacta: mismo nombre y mismo puerto. Sin comodines, sin subdominios y sin usuario en la dirección.
- Un nombre, no un número de IP. Los nombres con letras de otros alfabetos se rechazan, porque pueden imitar a otro.
- Una redirección a otra dirección se bloquea, como hoy.

### A qué queda atado

A proyecto, sistema y cuenta, igual que los permisos actuales. Otra carpeta, otra cuenta u otra dirección necesitan el suyo. Cambiar la dirección registrada lo deja sin efecto.

Se guarda en el mismo archivo que los demás permisos, con su huella en el almacén de credenciales del sistema. Reponer una copia antigua no lo devuelve y atrasar el reloj no lo alarga. Sin ese almacén no se concede.

## 2. Los dos permisos

| | Permiso del sitio | Permiso de la prueba |
|---|---|---|
| Dice | Dónde se puede probar y hasta cuánto | Qué acciones exactas se harán |
| Autoriza alguna acción | No | Solo las de su lista |
| Termina | A las 8 horas o 7 días, o al retirarlo | Al gastarse, a las 2 horas o al retirarlo |

Se piden en dos formularios separados. Unirlos llevaría a aceptar los topes sin leerlos. El segundo repite los topes y añade el total de la prueba.

El permiso de la prueba guarda el identificador del permiso del sitio con el que se preparó. Si ese se retira, caduca o se sustituye por otro, la prueba deja de valer y hay que prepararla de nuevo.

Se comprueban al preparar la lista, al gastar cada acción (en la misma escritura que la descuenta) y justo antes de pulsar. Al aprobar el caso se miran solo los interruptores, la dirección y que no sea producción, porque ahí aún no hay permiso del sitio.

## 3. Topes de importe

- **Por operación:** el importe de la acción. En una dispersión, la suma de todos sus destinatarios. Si una acción manda el importe en varias peticiones, se multiplica, como ya hace la suma de la lista.
- **Por prueba:** la suma de todo lo gastado en esa lista. Lo dudoso cuenta como hecho.
- **Otros importes:** `monto` en un alta también cuenta. Hoy solo se avisa. De varios importes en una petición, vale el mayor. Uno que QAP no entiende frena la prueba.
- **Moneda:** otra distinta de la del permiso se rechaza. QAP no convierte.
- **Reversas:** no suman si revierten una acción de la misma lista por el mismo importe. No devuelven saldo al tope. Cualquier otra reversa suma.
- Con tope `0` no se acepta ninguna acción con importe.

Superar un tope se dice **antes** de preguntar, al preparar. Volver a comprobarlo al gastar es la segunda barrera.

Hay un tercer tope, **entre todas las pruebas mientras dure el permiso**, porque varias listas aceptadas podrían sumar más que el tope por prueba. Se compara con lo gastado en ese sistema desde cualquier carpeta, con los permisos que sigan vigentes. Lo gastado se anota en la misma escritura que gasta la acción, salga como salga. Un permiso nuevo empieza su cuenta en cero.

## 4. Producción queda cerrada

**QAP no puede saber con certeza si un sistema es de pruebas.** Uno llamado «pruebas» puede estar conectado al banco real. Por eso no decide por una sola señal, y la duda siempre cierra.

### Señales

| Señal | Efecto |
|---|---|
| La dirección es la que la persona dijo que es la real | Cerrado |
| La dirección está registrada en QAP como producción, en este proyecto o en cualquier otro | Cerrado en todas las carpetas |
| El nombre lleva `prod`, `produccion`, `live` o `www` como parte entera | Cerrado |
| El nombre lleva una parte entera como `pruebas`, `test`, `qa`, `uat`, `staging`, `sandbox` o `dev` | A favor |
| El nombre lleva `preprod` | No cuenta: suele estar conectado a servicios reales |
| La pantalla enseña un aviso de pruebas («Ambiente de pruebas»). La IA solo dice dónde está; QAP lo lee y lo enseña en el formulario. La frase entera tiene que decir que el ambiente o el sistema es de pruebas: «Prueba gratis», «Cliente Prueba» o «Ambiente de prueba con datos productivos» no valen | A favor |
| Ni el nombre ni un aviso | **No se sabe: cerrado** |

- Hace falta la declaración de la persona **y** al menos una señal a favor. Una en contra gana siempre.
- Solo cuentan las partes delante del dominio propio. En `ejemplo.dev`, `.dev` no dice nada; en `qa.ejemplo.dev`, `qa` sí. Si QAP no sabe dónde empieza el dominio propio (`qa.com.mx`), el nombre no cuenta.
- Si la señal es el aviso en pantalla, se comprueba al empezar y antes de cada acción con dinero. Si desaparece, la prueba para.
- La palabra «producción» en una pantalla no cierra nada: es normal en muchos negocios.

### Cuando no se puede saber

QAP no pregunta «¿seguro?» ni deja un botón para seguir. Dice qué falta:

> No puedo comprobar que `https://sistema.ejemplo.test` sea de pruebas: su nombre no lo dice y no hay ningún aviso en pantalla. No haré cambios ahí. Puedes seguir explorando sin cambios, o pedir a quien lo administra que ponga un aviso visible de pruebas.

### Lo que no se puede detectar

Una instancia de pruebas con datos copiados de producción, conectada a un banco, o que envía correos reales. Solo lo sabe la persona o quien la administra. Se reduce con la declaración, el tope mínimo y una cuenta que no pueda más de lo necesario.

## 5. Si se corta la conexión a mitad de un pago

### Antes de pagar: que se pueda averiguar

En un sistema externo, `pagar`, `dispersar` y `revertir` solo se preparan si el caso declara dónde va la referencia de QAP (`reference` y `referenceField`) y dónde se busca después:

```json
"lookup": { "url": "/pagos", "rows": "tr.pago", "status": ".estado", "success": "Aplicado",
  "amount": ".importe", "target": ".destino", "known": "P-2000" }
```

`known` es un movimiento que **ya está** en esa lista, como el pago que se hizo a mano el primer día. Se enseña en la lista que acepta la persona.

Justo antes de pulsar, QAP abre los movimientos y exige que aparezca `known` en una celda entera, con su estado, su importe y su destino legibles, y que la referencia nueva no esté. Que la lista cargue no basta: puede estar vacía por un filtro. Si algo falla, **no paga**, porque tampoco podría averiguar el resultado.

Una reversa puede no tener campo para la referencia. Si revierte un pago de la misma lista, se busca en la fila de ese pago, que además sirve de movimiento conocido. Antes de revertir, esa fila no puede decir ya «Revertido».

Si el sistema no admite una referencia, en esta versión no se paga. Buscar por importe y hora no distingue dos pagos iguales. Eso se verá en la primera exploración.

### Durante

- La operación consta como «enviada» en el disco antes de pulsar. La petición sale una vez, sin reintentos ni redirecciones.
- **La manda QAP, nunca el navegador.** Si se corta una conexión, el navegador reenvía solo un POST y llegan dos. Por eso toda petición que cambia algo sale por `route.fetch` con `maxRetries: 0` y `maxRedirects: 0` (`browser-gate.ts`). Cambiar ese camino exige otra auditoría. Una prueba con `https` corta la conexión y cuenta en el banco las peticiones recibidas.
- La espera de la respuesta es de 60 segundos en sistemas externos y de 15 en este equipo.
- Cualquier corte deja la operación **dudosa**, aunque parezca que no salió. Distinguir «no llegó a conectar» ahorraría algunas dudas, pero un error ahí repetiría un pago.

### Después: averiguar sin repetir

1. QAP abre un navegador nuevo, de solo lectura, y busca la referencia en los movimientos: al momento, a los 30 segundos y a los 2 minutos.
2. Si hay **una** fila con esa referencia, su estado es exactamente el declarado y coinciden el importe y el crédito, pasa a hecha.
   Si el importe o el crédito son otros, sigue dudosa y lo dice.
3. Si la fila dice «En proceso» u otra cosa, sigue dudosa y se enseña la fila entera.
4. Si no aparece, sigue dudosa. No encontrarla no prueba que no llegara.
5. Si la sesión caducó, QAP lo dice. Tras dar acceso otra vez, `comprobar` repite la búsqueda.

Lo mismo vale si se cierra Claude Code o se apaga el equipo: al volver, lo enviado sin respuesta se trata como dudoso.

### Mientras haya una duda

- La prueba **para entera**. En este equipo siguen los demás casos de la lista.
- No se prepara ni se ejecuta otra acción con dinero en ese sistema, desde ninguna carpeta. En este equipo solo se avisa, y solo dentro del mismo proyecto.
- Solo la cierran la búsqueda por referencia o la persona. Para esto está `aclarar`: un formulario con la operación entera y dos opciones, «La vi hecha en el sistema» y «Comprobé que no se hizo».
- Lo que diga la persona se anota como suyo («hecha, según la persona»). Nunca se mezcla con lo que QAP comprobó. Repetir el pago exige después una lista nueva, con su aviso.

## 6. Retirar el permiso

- `retirar` con `sitio: true` anula el permiso, todas sus pruebas pendientes, los tipos de acción concedidos para ellas y los formularios abiertos. No pregunta nada y no necesita formularios.
- **Retirar vale aunque el archivo de permisos esté ocupado.** Gastar y conceder fallan si no se puede leer. Retirar, al contrario, deja entonces **todo** sin permisos, también lo de otros proyectos: no se puede saber qué había que conservar. Si ni siquiera se puede cambiar el almacén de credenciales, queda una marca en `role-permissions-withdrawn`, que se mira antes de gastar y justo antes de pulsar. Vale para el sitio, una prueba, los tipos de acción y el borrado del proyecto.
- Vale desde otra conversación, aunque haya una prueba en marcha. Se vuelve a mirar pegado al clic.
- Interrumpir la tarea en el chat también cancela la prueba.
- **Una petición ya enviada no se puede detener.** Se espera su resultado, se anota y se dice: «El permiso está retirado. Una operación ya había salido: …».
- Después de retirar se puede seguir buscando una operación dudosa, porque solo se lee.

## 7. Qué se ve en el chat

**Antes**, la lista de siempre con tres líneas nuevas:

> Sistema: `https://pruebas.ejemplo.test`, **fuera de este equipo**
> Se reconoce como pruebas por: su nombre (`pruebas`) y tu confirmación del 28 de diciembre
> Topes: 1.00 MXN por operación y 1.00 MXN por prueba. Esta lista suma 1.00 MXN
>
> 1. PAGAR · botón «Pagar» · 1.00 MXN · a «CR-1001»
> 2. REVERTIR · botón «Revertir» · 1.00 MXN · revierte la acción 1

**Al terminar**, primero lo que quedó cambiado y luego lo demás:

> 1 pago hecho y revertido. Folio P-2001, referencia QAP-1A2B3C4D. No queda nada pendiente.

**Con una duda**, antes que cualquier otra cosa:

> No sé si el pago de 1.00 MXN a CR-1001 se hizo: se cortó la conexión. No lo he repetido ni lo haré. Lo busqué 3 veces por la referencia QAP-1A2B3C4D y no aparece. Búscala en Movimientos y dime qué ves.

## 8. Qué queda registrado

| Qué | Contenido |
|---|---|
| Permiso del sitio | Cuándo se dio, dirección, cuenta, topes, duración, señales y dirección real declarada. Y cuándo se retiró o caducó. `consultar` lo enseña |
| Lista aceptada | El texto que vio la persona, ya enmascarado |
| Cada operación | Lo de hoy, más el permiso del sitio usado y la señal comprobada |
| Cada búsqueda | Hora, si cargó la lista y qué fila había |
| Aclaración | Qué dijo la persona y cuándo |

Va en la base que solo crece (`effect-operations.sqlite`) y sale en el informe. Nunca se guardan contraseñas, códigos ni la petición completa.

**Borrar el proyecto** borra las operaciones hechas en este equipo y conserva las externas: son la única prueba de lo que se cambió, y el aviso de un pago en duda. El formulario de borrado lo dice, sin contarlas. Borrar sigue preguntando siempre.

## 9. Dos huecos que fuera de este equipo importan más

1. **Dos carpetas con el mismo sistema.** El cerrojo y el aviso de repetición son por proyecto. Para sistemas externos, los dos son también por dirección, así que dos proyectos no pueden pagar a la vez sin verse. Dos equipos distintos siguen sin verse.
2. **Un túnel de `localhost` hacia otro sistema** pasa como «este equipo» y se salta todo lo anterior. QAP no puede detectarlo siempre. Sigue prohibido, y quien use un túnel debe registrar la dirección verdadera.

## 10. Camino al pago mínimo y su reversa

Los siete pasos son los del auditor (17:06 UTC del 28 de diciembre).

| Paso | Situación | Qué añade este diseño |
|---|---|---|
| 1. Los dos ajustes de efectos | Hechos, con GO local | Nada |
| 2. Pantalla de acceso y primera exploración | Lo lleva otro hilo | La exploración tiene que responder a las preguntas de abajo |
| 3. Unir con la exploración y auditar la unión | Lo lleva el hilo de integración | Se programa sobre esa unión |
| 4. Permitir solo la dirección exacta, con `https` | **Este bloque**, por auditar | Secciones 1 a 6 |
| 5. Ensayo en Claude Code con el banco de ejemplo | Pendiente | Incluye los dos formularios, una retirada a mitad y un corte de conexión |
| 6. Crédito de prueba, importe mínimo y reversa conocida | Lo elige la persona | Los topes se ponen iguales a ese importe |
| 7. Permiso con la lista delante | Lo da la persona | Pago y reversa van en la misma lista |

**Qué debe averiguar la exploración, sin cambiar nada**
- ¿La pantalla enseña que es un sistema de pruebas?
- ¿El pago tiene un campo libre para la referencia, y sale en la lista de movimientos?
- ¿Cómo se llaman los estados de un pago hecho y de uno revertido?
- ¿Cómo se revierte, y quién puede?
- ¿La página usa otros dominios? QAP bloquea todos, también para leer, y podría no cargar. Si pasa, se diseña aparte.

**Orden de la primera vez**
1. Alguien hace un pago y su reversa a mano, para saber que la reversa funciona.
2. La persona da el permiso del sitio, con los tres topes iguales al importe mínimo.
3. Se prepara una lista con dos acciones: pagar y revertir.
4. Si el pago queda en duda, la reversa **no** se intenta y todo para.
5. Si el pago sale y la reversa no, QAP dice primero que el pago sigue hecho, con su folio, para revertirlo a mano.
6. Al terminar, se retira el permiso del sitio.

## 11. Dónde está

| Archivo | Cambio |
|---|---|
| `effects/site.ts` | Dirección válida, interruptor y señales |
| `roles/permission-store.ts` | Permisos de sitio, su enlace con las pruebas y los topes dentro de `reserve` |
| `effects/flow-tool.ts` | `permitir_sitio`, `aclarar`, `retirar` con sitio, textos y bloqueo por dudas |
| `effects/flow-plan.ts` | Referencia y búsqueda obligatorias, e importes que cuentan para el tope |
| `effects/flow-runner.ts` | Consulta previa, parada total ante una duda, búsquedas espaciadas y señal en pantalla |
| `effects/operation-log.ts` | Historial de permisos, lista aceptada, aclaraciones y consulta por dirección |
| `handlers/conversational-case-workflow.ts` | Admitir casos de un sistema externo válido y que no sea producción |
| `roles/policy.ts` | `permitir_sitio` y `aclarar`, solo para el orquestador |

## 12. Pruebas que debe pasar

Todas contra un banco de ejemplo en este equipo, con `https` y un nombre externo simulado. El nombre y el certificado de prueba se dan solo desde el código de las pruebas; ninguna variable de entorno ni herramienta llega a esa opción. Están en `effects-site.test.ts`.

- Sin cada una de las cuatro condiciones, el banco no recibe ningún cambio. Se cuenta en el banco, no en QAP.
- Direcciones rechazadas: `http`, otra IP, otro puerto, un subdominio, un nombre que imita a otro, certificado vencido y redirección.
- Señales: la dirección real, `prod` en el nombre, ninguna señal, `.dev` solo como terminación, y un aviso que desaparece a mitad.
- Topes: un céntimo de más por operación y por prueba, una dispersión, un `monto` en un alta, un importe ilegible y otra moneda.
- El permiso del sitio solo, o el de la prueba solo, no bastan.
- Retirar entre dos acciones, con la lista abierta, justo antes del clic y con la petición ya enviada.
- Reponer una copia antigua o atrasar el reloj no devuelve el permiso.
- Cortes: antes de responder, después de cobrar, con el proceso cerrado y con la sesión caducada. Siempre un solo pago, también al repetir la orden.
- La lista de movimientos no carga: no se paga.
- Con una duda abierta, otra carpeta hacia el mismo sistema no puede pagar.
- Dos carpetas a la vez hacia el mismo sistema: solo una trabaja.
- Un programa que contesta formularios impide pedir el permiso.
- En este equipo todo sigue funcionando como hoy.

## 13. Decisiones de la persona

Ninguna frena la programación. Se propone un valor y se puede cambiar.

1. **Duración máxima del permiso del sitio.** Propuesta: 7 días.
2. **Conservar las operaciones externas al borrar un proyecto.** Propuesta: sí.
3. **Sin señal de pruebas, cerrado sin excepción.** Propuesta: sí. Tiene un coste: un sistema de pruebas sin nombre ni aviso necesita que alguien le ponga uno.

## 14. Lo que queda sin resolver

- Una lectura con un nombre inocente que cambie datos no se detecta.
- Un sistema intermedio puede repetir la petición por su cuenta. QAP solo garantiza que la manda una vez.
- Un programa malicioso con el usuario de la persona puede alterar permisos y registro.
- Los límites de [ORQUESTADOR_ROLES_Y_PERMISOS.md](ORQUESTADOR_ROLES_Y_PERMISOS.md) siguen vigentes.
