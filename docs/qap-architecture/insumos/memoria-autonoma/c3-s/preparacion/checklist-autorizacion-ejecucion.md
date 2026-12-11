# C3-S — Checklist de autorización: preparación vs ejecución

Fecha: 2026-12-10. Estado: **preparación autorizada; ejecución pendiente
de autorización expresa separada**. No se ha construido ninguna aplicación,
no se ha ejecutado el experimento, no se inicia 0D y no se toca el núcleo
productivo.

Umbrales congelados en todo lo que sigue: Wilson ≤0.02 por aplicación y
por familia afirmada, cobertura ≥0.75, derivación ≥0.95, coste
≤25/40/20, falsas S2 = 0, intervenciones = 0. Contadores C1/C2/C3 = 2/2
agotados y memoria v3.1 congelada; máximo 2 ajustes C3-S solo sobre
desarrollo.

## 1. Separación de autorizaciones

| Autorización | Estado | Alcance |
|---|---|---|
| Preparación verificable (esta especificación, manifiesto plantilla, plan de medición, este checklist) | **Autorizada y ejecutada como preparación** | Documentos y plantilla máquina-legible; sin apps, sin corrida, sin GT real |
| Firma del pre-registro/contrato C3-S | Pendiente del usuario | Aprueba contrato y umbrales; **no** autoriza ejecución automática |
| Ejecución (construir apps desechables y correr el experimento) | **Pendiente expresa separada** | Solo tras completar §2 y firmar §3; sin ella no se construye ni se corre nada |
| 0D, núcleo productivo, publicación, datos/credenciales reales | **No autorizado** por ninguna de las anteriores | Requeriría autorización propia, fuera de este paquete |

Ninguna autorización se infiere de otra: preparar no es firmar, firmar el
pre-registro no es autorizar la corrida, y autorizar la corrida no
autoriza 0D ni tocar producción.

## 2. Checklist verificable previo a la ejecución

Cada ítem debe poder comprobarse con un artefacto o hash concreto; un
«sí» sin evidencia no marca el ítem. Los pendientes externos se declaran
como tales: bloquean la corrida, no esta preparación.

### Aplicaciones y denominador

- [ ] ID de la aplicación empresarial (desarrollo controlado) seleccionado
      y registrado — **pendiente externo: aún no existe**.
- [ ] ID de la aplicación financiera (destino independiente sellado)
      seleccionado y registrado, construida/seleccionada sin acceso a las
      decisiones del transpilador — **pendiente externo: aún no existe**.
- [ ] Enumeración independiente del denominador completo de cada
      aplicación (elegibles + inelegibles con motivo, mapeo
      nodo↔obligación, criticidad, indispensables por proceso, familia
      principal y dependientes, clústeres, dependencias entre familias,
      pesos) conforme a `manifiesto-denominador-unificado.json`.
- [ ] Verificación aritmética por aplicación: **E ≥ 160** y
      **N ≤ ⌊4E/15⌋**; si no cumple, la aplicación se sustituye antes de
      correr, nunca se recorta el denominador después.
- [ ] Dimensionado Wilson por familia candidata: n efectivo planificado
      por clúster frente a 133/222/300 según presupuesto de errores
      pre-registrado; familia sin n suficiente declarada no afirmable
      (`discovery_only`) **antes** de ver resultados. Declarado que
      afirmar dos familias disjuntas con 0 errores exige ≥266 unidades
      independientes acreditadas.
- [ ] Hash SHA-256 del denominador de cada aplicación registrado en el
      manifiesto (campos hoy `null`/`pendiente`).

### GT, referencia y mutaciones

- [ ] Especificación de referencia independiente congelada **antes** de
      construir destino y transpilador, con hash registrado; GT no
      construido desde la fuente implementada.
- [ ] Mutaciones adversariales instanciadas con resultado esperado
      congelado y hasheado, incluida la del límite de transferencia 10×,
      fuente obsoleta, conflicto con precedencia, alteración tras
      acreditación, observado que contradice la fuente, ruta de bypass y
      aplicabilidad fuera de alcance.
- [ ] Separación de carriles registrada: carril GT no ve salidas del
      transpilador; carril transpilador no ve el GT; independencia de
      evidencia, no solo de agentes.

### Motor, semillas y coste

- [ ] Versión y hash de cada transpilador por familia candidata
      (OpenAPI/JSON Schema y DDL en empresarial; DDL y políticas como
      código en financiera), con fragmento soportado declarado.
- [ ] Versión y hash del evaluador IR; identidad compuesta definida
      (fuente + autoridad + despliegue + configuración + transpilador +
      evaluador + alcance) con grafo de dependencias transitivo.
- [ ] Semillas registradas y separadas: generación diferencial, sondas de
      vinculación, desarrollo y evaluación (hoy `null` en el manifiesto).
- [ ] Definiciones de coste congeladas (hora, artefacto, decisión
      semántica, pesos 1/2/3, reparto de coste compartido solo para la
      puerta normalizada) y registro de coste absoluto + normalizado listo.

### Independencia, sellado y compromiso temporal

- [ ] Adjudicadores independientes identificados, con independencia del
      sistema de agentes declarada — **pendiente externo**; sin ellos, GO
      máximo parcial acotado.
- [ ] Sellado por tercero del denominador/GT y del destino independiente
      — **pendiente externo**; sin sellado, GO máximo parcial acotado.
- [ ] Compromiso temporal del pre-registro registrado: externo, o local
      declarado con GO topado a parcial acotado — **pendiente externo**.
- [ ] Re-hash del inventario previo al firmar y verificación de que el
      artefacto entregado para firma es la versión vigente del contrato
      (ninguna versión anterior supersedida).
- [ ] Familias afirmadas iniciales fijadas (máx. 2 por aplicación según
      `especificacion-apps-desechables.md` §2) y resto declarado
      `discovery_only` dentro del denominador.

## 3. Qué firma el usuario para autorizar la ejecución

La autorización de ejecución es una firma expresa y separada, posterior a
completar §2, con un texto equivalente a:

> Autorizo construir las dos aplicaciones desechables identificadas en el
> manifiesto (empresarial de desarrollo controlado y financiera
> independiente sellada), con datos sintéticos y entornos aislados, y
> correr el experimento C3-S según el contrato/pre-registro firmado, el
> denominador hasheado, el GT/referencia congelada, las semillas, hashes
> de transpiladores/evaluador y el plan de medición de este paquete, con
> los umbrales literales Wilson ≤0.02, cobertura ≥0.75, derivación ≥0.95,
> coste ≤25/40/20, falsas S2 = 0 e intervenciones = 0, y máximo 2 ajustes
> C3-S solo sobre desarrollo. La decisión se dictaminará por la precedencia
> mecánica y los kill criteria del plan de medición, conservando la
> evidencia también si el resultado es NO-GO.

Firma: ____________________  Fecha: __________

## 4. Qué NO autoriza esa firma

- No autoriza 0D ni ninguna fase posterior; un GO acotado C3-S no valida
  texto crudo, autonomía general, portabilidad a sistemas no probados ni
  seguridad de mutaciones.
- No autoriza tocar el núcleo productivo, sistemas reales de destino,
  datos reales ni credenciales reales; las aplicaciones son desechables
  y aisladas.
- No autoriza bajar umbrales, recortar el denominador, reclasificar
  obligaciones o elegibilidad tras ver resultados, ni ampliar familias
  afirmadas durante la corrida.
- No autoriza ajustes sobre la evaluación sellada: un ajuste tras observar
  sus errores exige una evaluación nueva no vista para dictaminar.
- No reinicia los contadores C1/C2/C3 = 2/2, no reabre la hipótesis de
  texto crudo ni modifica la memoria v3.1 congelada.
- No autoriza publicar entregables ni comprometer gasto fuera del coste
  de incorporación medido en el propio experimento.
- No convierte una familia `discovery_only`, un fragmento S1 o un estrato
  S1 no calibrado en oráculo: siguen sin contar como obligación completa
  cubierta y sin emitir veredictos concluyentes.
