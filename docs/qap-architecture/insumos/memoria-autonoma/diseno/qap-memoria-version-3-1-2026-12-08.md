# QAP — Diseño de memoria autónoma, versión 3.1 de precisión técnica

**Versión para validación · 2026-12-08**

> Base: v3 (`qap-memoria-version-3-2026-12-08.md`) y dictamen adversarial que la calificó **8.0/10, APROBABLE CON CORRECCIONES** (v1: 5.3/10; v2: 6.5/10), con 6/15 correcciones previas resueltas en diseño y 9/15 parciales. Esta v3.1 es una pasada quirúrgica de precisión: integra solo las 7 correcciones del dictamen v3. No se ejecutó código ni tests; esto es diseño, no evidencia de implementación.

## Veredicto

El dictamen v3 autoriza cerrar los contratos técnicos de la fase 0, no la implementación integral. La arquitectura ya no necesita rediseño: la base tecnológica y la estructura general son adecuadas, y los problemas restantes son ambigüedades o garantías excesivas en contratos específicos.

La v3.1 corrige exactamente esos siete contratos y nada más. **Qué NO cambia:** SQLite local, un solo escritor, grafo tipado con predicados registrados, revisiones inmutables, FTS5 como proyección particionada, los cinco contratos de la v3, la migración en fases 0–6, las pruebas A1–A22 (se amplían escenarios dentro de pruebas existentes, no se añaden pruebas) y los umbrales provisionales de utilidad. Sin tecnologías nuevas, sin componentes nuevos, sin ampliar alcance.

### Las 7 correcciones de la v3.1

| # | Corrección del dictamen v3 | Qué cambia en v3.1 | Sección | Prueba |
|---|---|---|---|---|
| 1 | Separar aplicabilidad de cumplimiento; autoridad normativa en el resolver | Modo `constraint` redefinido: aplicabilidad `false` = obligación no corresponde, no incumplimiento; precedencia autoridad→especificidad | §2.3, §3.2, §4.1 | A1, A13 |
| 2 | Acreditación formal vs probabilística; contraejemplos desde la fuente | Dos niveles de acreditación declarados; contraejemplos independientes desde el texto original y referencias documentales resueltas | §4.2, §4.3 | A4, A15 |
| 3 | Completitud de evidencia antes de PASS | Contrato de completitud (paginación, cardinalidad, filtros, consistencia, procedencia); vacío válido ≠ evidencia insuficiente | §5.1, §5.3 | A8, A18 |
| 4 | Sin veto de propuestas nunca acreditadas | Solo conocimiento antes acreditado y degradado puede bloquear fallback; cuarentena sin autoridad no veta | §3.5 | A10, A21 |
| 5 | Cerrar ventanas autorización/contexto/ejecución | Precondiciones verificadas por el destino al aplicar, consumo atómico de atestaciones, dependencias por clase de operación; reproducibilidad ≠ seguridad de mutación | §6.2, §6.3 | A7, A16, A17 |
| 6 | Fencing externo e identidad inequívoca de operaciones | Dónde aplica el fencing y qué se exige al destino; identidad ligada al contenido de la mutación | §6.4 | A16, A17 |
| 7 | Prohibiciones persistentes como políticas ejecutables | Intención descriptiva/objetivos/prioridades/prohibiciones ejecutables separadas; prohibición verificada por el servidor | §7.1 | A11, A20 |

> **Memoria autónoma confiable = hechos versionados que QAP puede resolver sin adivinar, acreditar sin desplazar la auditoría a un humano, evaluar sin falsos verdes semánticos, ejecutar sin prometer garantías que el destino no da, y recuperar sin perder ni lo que se sabe ni lo que se quiere — completando trabajo útil, no solo absteniéndose.**

Criterio de éxito, en una frase: **QAP aprende, recuerda, se corrige y completa trabajo útil con garantías verificables, sin supervisión rutinaria del usuario.** Recordarlo todo no basta; rechazar todo lo desconocido tampoco; pruebas internas en verde tampoco.

### Qué ya estaba simplificado en la v3 y se conserva

- Sin normalización lógica universal: el resolver decide solo el fragmento acotado de condiciones y, si no puede decidir, declara conflicto/indeterminación; nunca adivina.
- Sin catálogo amplio de predicados desde el inicio: solo predicados registrados con semántica definida (§2.3). Predicado sin semántica no entra.
- Sin materialización anticipada de vectores de contexto: se añade solo si el rendimiento medido lo exige.
- Graphify fuera del núcleo; embeddings aplazados; Obsidian descartado como memoria.
- Sin degradación global por un canario: aislamiento por dominio afectado, salvo fallo sistémico demostrado.
- Presupuesto de tokens fuera de la verdad del conocimiento: es planificación de entrega, no completitud semántica.
- Explicaciones generadas bajo demanda desde trazabilidad estructurada, no texto extenso en cada resolución.

---

## 1. Principios

1. **Autonomía útil, no abstención.** Cero intervenciones con 88% de casos bloqueados es fracaso, no autonomía. Se miden juntas seguridad y trabajo concluyente (§7.3).
2. **Nadie audita a mano en rutina.** La trazabilidad sirve para auto-verificación y excepciones. La configuración inicial de política/autoridad es decisión del host; no se convierte en revisión caso por caso.
3. **El agente propone; el servidor dispone.** Ningún agente acredita conocimiento, se concede permisos ni acuña PASS.
4. **No saber se declara y se trabaja.** `UNKNOWN` no es `false`, ausencia no es `not_applicable`, y un hueco genera trabajo de adquisición (§7.2), no solo un bloqueo eterno.
5. **Procedencia ≠ significado.** Hash, cita y autoridad prueban origen e integridad. La correspondencia semántica exige su propio proceso (§4).
6. **Garantías honestas por destino.** QAP declara qué puede garantizar según capacidades del sistema probado; no promete exactly-once ni estabilidad que el destino no ofrece.
7. **Modificar sin romper = operaciones validadas.** Revisiones inmutables, transacciones, CAS, un solo escritor. Corregir crea hechos nuevos; la historia no se reescribe.
8. **Mismo modelo, toda escala.** Sistema pequeño: un archivo SQLite y dimensiones mínimas. Core financiero: más dimensiones, condiciones y volumen, sin otro diseño ni microservicios.
9. **Secretos y PII fuera de la memoria.** Referencias opacas; sanitización antes de persistir evidencia (§6.1).

---

## 2. Modelo semántico

La unidad sigue siendo la **afirmación** (`claim`) versionada, pero con identidad, tiempo, predicado y confianza definidos sin ambigüedad:

```jsonc
{
  "claim_id": "clm_01J…", "revision": 3,
  "category": "normative",            // §2.4
  "plane": "expected",                // observed|inferred|expected|assessment (donde aplica)
  "subject": { "level": "implementation", "id": "impl-creditos-tenant-b" },
  "predicate": "signature_required",  // registrado, con semántica (§2.3)
  "value": true,
  "applicability": { "all": [
    { "dim": "credit.amount", "range": ">500000" },
    { "dim": "config.security_flag", "eq": true } ] },
  "valid_time": { "from": "2026-01-01", "until": null },
  "trust": {                          // dimensiones ortogonales (§3.5)
    "validation": "accredited",       // proposed|quarantined|accredited|rejected
    "currency": "current",            // current|stale|expired
    "conflict": "none",               // none|contested
    "revocation": "active" },         // active|revoked
  "justification": { "any_of": [["src-manual-creditos-v9#cap7§3"]] },
  "provenance": { "asserted_by": "principal:ingestor", "asserted_at": "…" }
}
```

### 2.1 Identidad en cinco niveles

Compartir nombre no es compartir identidad. El servidor crea y vincula identidades; ningún agente fusiona por parecido textual.

| Nivel | Qué es | Ejemplo |
|---|---|---|
| Conceptual | La idea compartida | Módulo `Créditos` |
| Implementación | Una realización concreta, posiblemente personalizada | Motor estándar vs motor del tenant B |
| Instancia | Un despliegue de una implementación | `staging-eu-1`, versión 4.2.1 |
| Variante | Configuración/presentación distinguible de una implementación | UI contable, tier enterprise |
| Objeto de negocio | Entidad del dominio probado | Crédito #123, asiento #456 |

Relaciones de identidad tipadas (`implements`, `deployed_as`, `variant_of`, `instance_of`) con procedencia. Casos, defectos y evidencias cuelgan del nivel correcto: una regla conceptual puede aplicar a dos implementaciones; un defecto observado pertenece a una instancia. Fusionar o dividir identidades es una operación validada con historial, nunca un renombrado silencioso.

### 2.2 Temporalidad

Tres tiempos distintos, nunca mezclados:

- **Tiempo válido:** cuándo el hecho es verdad en el mundo (vigencia de una regla, periodo contable).
- **Tiempo observado:** cuándo QAP lo vio. Un saldo de $10,000 ayer y $8,000 hoy no se contradicen: son estados transitorios distintos.
- **Tiempo registrado:** cuándo entró a la memoria (orden de revisiones).

Y tres naturalezas de conocimiento: **estructural** (módulos, flujos; cambia por versión), **estado transitorio** (saldos, flags en un instante; caduca y no se generaliza) y **evidencia de ejecución** (inmutable, ligada a snapshot). Un claim de estado transitorio lleva caducidad obligatoria y jamás acredita una regla estructural o normativa.

### 2.3 Registro de predicados con semántica

Ningún predicado entra sin registro previo en el servidor:

```jsonc
{ "predicate": "signature_required", "subject_kinds": ["implementation","variant"],
  "value_type": "boolean", "combine": "substitution",   // substitution|additive|prohibition|constraint
  "temporal": "structural", "category": "normative" }
```

- **Sustitución:** un valor gana (la excepción reemplaza a la general).
- **Acumulación:** los requisitos se suman (firma adicional no sustituye a la autorización base; coexisten).
- **Prohibición:** cualquier prohibición aplicable prohíbe; lo desconocido no permite.
- **Restricción:** obligación condicional con dos preguntas separadas (§3.2): *aplicabilidad* —¿la obligación corresponde a este objeto?— y *cumplimiento* —¿el objeto satisface la obligación aplicable?—. Una condición de aplicabilidad `false` significa que la obligación no corresponde; **nunca** significa incumplimiento. Ejemplo: «los créditos hipotecarios requieren avalúo» aplicado a un crédito personal: aplicabilidad `false`, sin FAIL y sin restricción que evaluar.

El modo de combinación es propiedad del predicado registrado, no elección del agente que propone el claim. Esto elimina el error de resolver requisitos acumulativos con un único ganador.

### 2.4 Seis categorías, una infraestructura

| Categoría | Contiene | Regla semántica propia |
|---|---|---|
| Intención | Objetivos, instrucciones, prioridades, políticas del usuario/host | Precedencia y modificación solo por autoridad (§7.1) |
| Estructural | Aplicaciones, módulos, flujos, relaciones | Identidad por niveles (§2.1) |
| Normativo | Requisitos, reglas, contratos, restricciones | Acreditación semántica (§4); solo evidencia normativa lo degrada |
| Observado | Comportamientos y estados comprobados | Tiempo observado y caducidad (§2.2) |
| Operacional | Procedimientos, estrategias, experiencia de prueba | Estadística de éxito/fallo; nunca se vuelve normativo por repetición |
| Ejecución | Acciones, resultados, defectos, evidencias | Diario y snapshot (§6); historial inmutable |

Misma tabla de claims, mismo escritor, mismas revisiones. Categorías distintas, reglas distintas: mezclarlas fue una fuente de falsos verdes en v1/v2.

---

## 3. Contrato 1 — Resolución semántica correcta

### 3.1 Resolución estratificada, sin ciclos

La aplicabilidad depende del contexto y la configuración también son claims: sin orden, hay dependencia circular. La resolución ocurre por estratos, y cada estrato solo depende de estratos anteriores:

| Estrato | Resuelve | Depende de |
|---|---|---|
| 0 | Contexto raíz acreditado: aplicación, instancia, tenant, sesión, versión | Política del host y sesión autenticada; no de claims |
| 1 | Configuración efectiva: valores reales de claves | Estrato 0 + fuentes de configuración verificables |
| 2 | Reglas aplicables: requisitos, excepciones, restricciones | Estratos 0–1 |
| 3 | Plan y oráculos: casos, dependencias, aserciones | Estratos 0–2 |
| 4 | Ejecución y evaluación: evidencia, resultados, aprendizaje | Estratos 0–3 |

No es la jerarquía lineal de la v1: no ordena reglas de negocio entre sí; ordena **dependencias de resolución**. Dentro del estrato 2, las condiciones se combinan libremente (§3.2).

Toda dependencia entre claims se registra como arista tipada. Antes de resolver, el servidor comprueba aciclicidad del subgrafo implicado. Un ciclo no se resuelve por orden de evaluación ni por valor por defecto: el resultado es `INDETERMINATE` con el ciclo identificado, y se genera trabajo de adquisición para romperlo con evidencia (§7.2).

### 3.2 Algoritmo de resolución con incertidumbre

**Contexto.** Cada dimensión del vector de contexto tiene estado explícito: `known(valor)` —incluido `known(null)`, nulo real acreditado— o `unknown` (sin acreditar). Confundir nulo con desconocido está prohibido por esquema.

**Condiciones.** Lenguaje acotado y determinista: `all/any/not` sobre `eq/neq/in/range/exists`, profundidad y nodos máximos, sin funciones ni referencias a claims. Evaluación trivaluada (Kleene): `true/false/unknown`.

**Implicación.** A es más específica que B si `A ⇒ B`, comprobado sobre el fragmento acotado (conjuntos, intervalos numéricos y de versión) mediante satisfacibilidad acotada de `A ∧ ¬B`. Si el comprobador no puede decidir dentro de presupuesto, las condiciones se tratan como incomparables. Nunca se asume implicación no demostrada. Equivalencia = implicación mutua demostrada.

**Algoritmo** para `(subject, predicate, plane, contexto, instante)`:

1. Candidatos: claims con `validation=accredited`, `currency=current`, `revocation=active` (§3.5), vigentes en tiempo válido. Los degradados relevantes no desaparecen en silencio (§3.5).
2. Evaluar aplicabilidad de cada candidato: `true`, `false`, `unknown`.
3. Calcular el conjunto de candidatos `true` **maximales** bajo implicación (ningún otro `true` es estrictamente más específico).
4. Resolver según el modo del predicado (§2.3), incorporando los `unknown` que **podrían cambiar el resultado** si fueran `true`:
   - **Sustitución:** si los maximales `true` coinciden en valor y ningún `unknown` potencialmente aplicable es más específico, equivalente con otro valor o incomparable con otro valor, gana ese valor. Maximales equivalentes o incomparables con valores en conflicto ⇒ `CONTESTED`. Si un `unknown` podría desplazar o contestar al ganador ⇒ `INDETERMINATE`.
   - **Acumulación:** el resultado es la unión de requisitos `true`. Si algún `unknown` podría añadir un requisito no incluido, el conjunto no puede declararse completo ⇒ `INDETERMINATE` (con el subconjunto conocido declarado como parcial).
   - **Prohibición:** cualquier `true` ⇒ prohibido. Sin `true` pero con `unknown` potencialmente aplicable ⇒ `INDETERMINATE`, nunca permitido.
   - **Restricción:** primero se *seleccionan* las obligaciones aplicables y después se *evalúa* su cumplimiento, en dos pasos que no se mezclan. Selección: aplicabilidad `true` ⇒ obligación seleccionada; `false` ⇒ no corresponde (no es incumplimiento ni genera FAIL); `unknown` potencialmente aplicable ⇒ selección `INDETERMINATE`. Cumplimiento, solo sobre las seleccionadas: todas satisfechas ⇒ cumplida; alguna violada ⇒ incumplida; alguna no evaluable ⇒ `INDETERMINATE`.
5. Sin candidatos: `ABSENT` (no hay conocimiento). Con candidatos pero todos `false`: `NOT_APPLICABLE` (hay conocimiento y no aplica aquí). Son resultados distintos y se tratan distinto: `ABSENT` genera adquisición; `NOT_APPLICABLE` no.
6. La respuesta estructurada incluye ganadores, maximales descartados, `unknown` decisivos con la dimensión faltante y conflictos. La explicación legible se genera bajo demanda.

**Contraejemplo del dictamen, resuelto:** R1 general «firma no requerida» (`true`), R2 «crédito > $500,000 ∧ flag de seguridad ⇒ firma requerida» con crédito de $800,000 y flag desconocido (`unknown`, más específica que R1). Paso 4, sustitución: R2 podría desplazar a R1 ⇒ **`INDETERMINATE`**, no «firma no requerida». QAP genera trabajo para acreditar el flag (§7.2) y sigue con casos independientes. La v2 devolvía el valor general; la v3 no puede.

**Equivalencias:** dos fuentes con condiciones equivalentes y valores contradictorios son maximales equivalentes en conflicto ⇒ `CONTESTED` con ambas referencias. La recencia no desempata entre fuentes; solo ordena revisiones dentro de una misma cadena de supersesión de la misma afirmación.

**Autoridad normativa antes que especificidad.** La especificidad ordena claims de autoridad comparable; no otorga autoridad. El resolver aplica, en orden: (1) rango normativo de la fuente (§4.1: ley > regulación > política interna > manual > decisión de campaña, como orden parcial declarado); un claim de rango superior aplicable prevalece sobre uno inferior aunque este sea más específico —una excepción de manual interno no desplaza una prohibición legal por ser más específica—; (2) dentro del mismo rango, especificidad por implicación como arriba; (3) conflicto entre rangos incomparables o dentro del mismo rango sin implicación decisiva ⇒ `CONTESTED`. Un claim `unknown` de rango superior potencialmente aplicable también produce `INDETERMINATE` frente a un ganador de rango inferior. La respuesta estructurada declara qué criterio decidió: autoridad, especificidad o conflicto.

### 3.3 Identidad, aplicabilidad, autorización

Se conserva la separación de la v2 (único punto resuelto en diseño), con la identidad corregida por niveles (§2.1): identidad dice qué es, aplicabilidad dónde/cuándo vale, autorización quién puede leer/usar/actuar (§6.1). El alcance declarado por el cliente nunca concede permisos; la petición puede restringir, nunca ampliar.

### 3.4 Planos y transiciones de confianza

Observado y esperado se resuelven independientemente; la evaluación solo compara revisiones fijadas de ambos. Transiciones permitidas por plano:

- **Normativo/esperado:** solo evidencia normativa autorizada (fuente con autoridad vigente, decisión registrada) puede acreditarlo, degradarlo o revocarlo. Observaciones contradictorias repetidas generan **defectos** y, si acaso, trabajo de revisión de la fuente; jamás degradan la expectativa por sí mismas. Un defecto persistente no puede debilitar la regla que lo detecta.
- **Observado:** se degrada por caducidad, deriva de instancia/versión o evidencia de captura inválida; no por desacuerdo con lo esperado.
- **Inferido:** hipótesis con apoyo y confianza; puede subir a observado solo mediante observación directa, y a normativo solo mediante acreditación semántica (§4). La repetición no promueve.
- **Operacional:** gana/pierde confianza por estadística de resultados; nunca se convierte en normativo.
- **Evaluación:** no modifica ningún plano. Corregir una regla es un claim normativo nuevo con su fuente; el historial sigue apuntando a la revisión evaluada.

### 3.5 Justificaciones, revocación y estado de confianza

**Justificación tipada.** Todo claim acreditado declara su soporte como conjuntos alternativos de requisitos complementarios: `any_of: [ [A,B], [C] ]` significa «(A y B) o C». Al revocar/degradar una fuente o claim, el servidor **reevalúa** cada dependiente: si queda un conjunto de soporte completo y válido, el claim sigue acreditado con la justificación restante registrada; si no, se degrada. Invalidar en cascada sin reevaluar (v2) destruía conocimiento válido; no invalidar propagaba conocimiento falso. La v3 reevalúa.

**Sin fallback inseguro, y sin veto de lo nunca acreditado.** La protección contra fallback distingue el origen de la degradación:

- **Antes acreditado, ahora degradado** (`contested/stale` tras haber estado acreditado, o revocado en disputa): si es relevante y, de ser válido, restringiría el resultado, su exclusión no puede reactivar silenciosamente una regla general más permisiva. Ejemplo: regla general «transferencias ≤ $100,000 sin autorización» + regla de tenant «≤ $10,000» antes acreditada y ahora `contested`. Resultado: `INDETERMINATE/CONTESTED` para ese tenant, no $100,000. Degradar confianza nunca amplía permisos aparentes.
- **Nunca acreditado** (propuesta de agente en cuarentena, sin autoridad): **no tiene poder de veto** sobre conocimiento válido. Una propuesta falsa «ninguna transferencia sin autorización extraordinaria» en cuarentena no bloquea la regla general acreditada ni la campaña; queda registrada, deduplicada y sujeta a cuotas, y solo genera trabajo de verificación priorizado si su relevancia lo justifica. Lo que nunca tuvo autoridad no puede impedir trabajar; si luego se acredita por el proceso de §4, desde ese momento sí restringe.

La diferencia es el historial de acreditación, registrado en las dimensiones de confianza: el resolver consulta si el claim llegó a estar `accredited`, no solo su estado actual.

**Estado de confianza en dimensiones ortogonales** (§2): validación, vigencia, conflicto y revocación son campos separados. Un claim puede estar acreditado históricamente, vencido hoy y en conflicto a la vez; un único enum perdía esa información. La usabilidad (oráculo, plan, contexto obligatorio, solo diagnóstico) se deriva de las dimensiones por regla del servidor, no se almacena como verdad editable.

**Anti-contaminación y anti-DoS.** Ingreso en cuarentena por defecto para propuestas de agentes. Deduplicación por hash canónico de (sujeto, predicado, valor, condición, justificación); cuotas por principal de propuestas, verificación y propagación; presupuestos de trabajo de verificación. Si una propagación de revocación excede presupuesto, el dominio afectado se marca degradado y bloqueado para acciones dependientes: truncar en silencio está prohibido. Propuestas diseñadas para bloquear campañas se contienen con cuotas y aislamiento por dominio, no con degradación global.

---

## 4. Contrato 2 — Adquisición y acreditación autónoma de requisitos

Este era el problema desplazado de la v2 y su decisión más débil: hash, cita y autoridad prueban **procedencia**, no **significado**. La v3 separa ambas acreditaciones y define cómo se gana cada una sin auditoría humana rutinaria.

### 4.1 Fuentes y autoridad efectiva

- **Registro de fuentes** con emisor, dominios de autoridad, aplicaciones/jurisdicciones donde vale, vigencia, hash de contenido y estado. Una fuente acredita solo dentro de su dominio y jurisdicción: el manual contable no acredita permisos; el código acredita lo que el sistema hace, jamás lo que debería hacer.
- **Quién registra una fuente autorizada:** el host, en configuración inicial de política (decisión humana única, no rutinaria), o un principal con capacidad expresa `source:register` acotada por dominio. Ningún agente se auto-registra fuentes ni amplía su autoridad.
- **Jerarquías normativas explícitas:** precedencia entre fuentes (ley > regulación > política interna > manual > decisión de campaña) declarada como orden parcial en política. Conflicto entre fuentes de igual rango ⇒ `CONTESTED`; la recencia no resuelve jerarquía.
- **Procedencia verificable:** cita localizada + hash de cita + hash de documento + vigencia. Si no verifica, no hay acreditación documental. Esto es necesario y, desde la v3, explícitamente insuficiente.

### 4.2 Compilación semántica de requisitos

Convertir lenguaje natural en requisito formal es una **compilación** con contrato, no una extracción libre:

1. **Segmentación en cláusulas.** La fuente se divide en cláusulas con identidad estable (documento, sección, span, hash). Cada cláusula se clasifica: normativa, definicional, ejemplo, no normativa o no resuelta.
2. **Extracción a IR.** Un extractor (modelo o plantilla determinista) propone requisitos en la representación intermedia tipada de §5.1: sujeto, predicado con modo de combinación, condición, valor, cuantificador, unidad, tolerancia, excepciones y vigencia. Toda excepción textual («salvo», «excepto», «durante el periodo de gracia») debe aparecer como condición o exclusión en el IR; omitirla es error de compilación detectable en el paso 3.
3. **Cobertura de cláusulas.** Libro de cobertura: cada cláusula normativa queda mapeada a elementos del IR, declarada no normativa con motivo, o marcada no resuelta. Una cláusula normativa no resuelta bloquea la acreditación de los requisitos que dependen de esa sección, no de todo el documento. Cobertura incompleta sin declarar es imposible por construcción: el libro es parte del artefacto acreditado.
4. **Equivalencia independiente.** Un segundo proceso, independiente del extractor (otro modelo, otra plantilla o verificador determinista según el dominio), comprueba correspondencia semántica:
   - **Contraejemplos generados independientemente desde la fuente original**, no desde el IR: el verificador lee el texto fuente —incluidas las **referencias documentales** a otros capítulos/secciones, que deben resolverse y entrar en la cobertura antes de acreditar— y construye casos que la fuente decide (dentro/fuera de condición, bordes, excepciones, referencias cruzadas); luego comprueba que el IR decide lo mismo. Generar los ejemplos desde el IR tiene sesgo estructural: si una condición fue omitida del IR, esos ejemplos nunca la exploran. Los ejemplos frontera desde el IR pueden complementar, nunca sustituir, a los generados desde la fuente.
   - **Búsqueda adversarial de omisiones:** cuantificadores («todos», «cada», «ningún»), unidades y monedas, plazos, negaciones, excepciones y referencias presentes en la cláusula y ausentes en el IR.
   - **Acuerdo entre extractores** cuando hay dos extracciones independientes: divergencia en condición, valor o cuantificador ⇒ cuarentena con la divergencia localizada. Y su límite explícito: **el acuerdo entre dos modelos no demuestra equivalencia semántica**; ambos pueden omitir la misma referencia a otro capítulo. El acuerdo es evidencia, no prueba.
5. **Acreditación por reglas del servidor, en dos niveles declarados.** Ningún modelo acredita; los modelos proponen y verifican, el servidor decide con reglas deterministas sobre esos resultados y registra el nivel alcanzado:
   - **Formalmente verificable:** la correspondencia fuente→IR es comprobable mecánicamente (fuente estructurada, plantilla determinista, o fragmento donde cobertura + contraejemplos desde la fuente + referencias resueltas cierran la equivalencia dentro del fragmento acotado). Solo este nivel se presenta como certeza.
   - **Probabilística calibrada:** la equivalencia descansa en extracción/verificación por modelos con tasa de error medida en fixtures con ground truth independiente (§4.3, §9). Es útil y puede habilitar oráculos según política de riesgo del dominio, pero el claim lleva su nivel y su calibración; presentarla como certeza matemática está prohibido. Si la calibración del dominio supera el umbral de política, los claims probabilísticos de ese dominio bajan de nivel de uso hasta recalibrar.
   En ambos niveles se exige: procedencia verificada (§4.1) + cobertura completa de cláusulas y referencias + verificación independiente superada + sin conflicto con fuente de mayor rango.

**Contraejemplo del dictamen, resuelto:** «Los créditos reestructurados estarán exentos de comisión durante el periodo de gracia, salvo incumplimiento» compilado como `reestructurado=true → comisión=0`. Procedencia perfecta; semántica incorrecta. En v3: la cobertura detecta cláusulas/condiciones no mapeadas (periodo de gracia, excepción por incumplimiento) y los ejemplos frontera (reestructurado fuera de gracia; reestructurado en gracia con incumplimiento) divergen entre IR y fuente. Resultado: **cuarentena con motivo localizado**, no acreditación. La v2 solo podía acreditar a ciegas o encerrar en cuarentena sin mecanismo; la v3 tiene mecanismo y motivo accionable.

**Niveles de uso según acreditación.** Lo no acreditado semánticamente no es inútil ni es oráculo: puede guiar descubrimiento y planificación de solo lectura como hipótesis declarada, pero no alimenta aserciones de PASS ni acciones mutantes. Esto evita tanto el falso verde como la parálisis total.

### 4.3 Lo que no puede acreditarse autónomamente: medido, no oculto

No todo requisito en lenguaje natural es acreditable sin juicio humano, y fingir lo contrario fue el error. La v3 lo administra:

- **Medición continua:** fracción de cláusulas/requisitos acreditados autónomamente por dominio y fuente, motivos de cuarentena (ambigüedad, excepción no formalizable, conflicto normativo, cobertura incompleta), antigüedad y casos bloqueados por cada motivo.
- **Reducción autónoma primero:** re-extracción con más contexto, búsqueda de fuente estructurada equivalente (contrato, configuración exportada, API), sondas de solo lectura que desambigüen comportamiento observado —sin convertir observación en norma— y descomposición del requisito en partes acreditables.
- **Contratos estructurados preferidos:** cuando una fuente puede ofrecerse en formato estructurado (reglas versionadas, configuración firmada), esa vía acredita directo y el lenguaje natural queda como respaldo. QAP puede *pedir* esa fuente como trabajo de adquisición; no puede inventarla.
- **Humano solo por excepción de política:** si tras agotar métodos autorizados un requisito crítico sigue no acreditable, se escala como decisión de negocio acotada (qué interpretación rige), registrada como fuente `policy_decision`. No es auditoría rutinaria de memoria: es la excepción que la autonomía declara, con frecuencia medida y objetivo decreciente.
- **Calibración por muestreo:** fixtures con ground truth independiente (§9) miden la tasa real de error de acreditación. Si supera el umbral de política, el dominio afectado pierde capacidad de acreditar autónomamente hasta recalibrar. La confianza se gana con medición, no con arquitectura.

---

## 5. Contrato 3 — Evaluación independiente semánticamente válida

Que solo el servidor emita PASS es necesario; que el servidor emita PASS no demuestra que tenga razón. La validez semántica se construye en tres piezas: IR, compilador validado y evidencia suficiente.

### 5.1 Lenguaje de requisitos (IR) desde el inicio

El IR se define en la fase 0 de migración (§8), antes que el resolver y el almacén de claims, porque condiciona todo lo demás:

```jsonc
{
  "requirement": "req-asientos-cuadrados",
  "subject": { "level": "implementation", "id": "impl-contabilidad" },
  "predicate": "entries_balanced", "combine": "constraint",
  "quantifier": { "scope": "each", "over": "journal_entry" },   // each|all|exists|none + granularidad
  "assertion": { "left": "sum(debits)", "op": "eq", "right": "sum(credits)",
                 "unit": "MXN", "tolerance": "0.00", "group_by": "journal_entry" },
  "preconditions": [ /* condiciones §3.2 */ ],
  "postconditions": [ /* estado esperado tras la acción */ ],
  "exceptions": [ /* condiciones de exclusión */ ]
}
```

Reglas del IR: cuantificador y granularidad explícitos (cada asiento ≠ total del lote); unidades y tolerancias tipadas; pre/postcondiciones separadas; excepciones como condiciones, no como texto. Un requisito que no puede expresarse en el IR no se «aproxima»: queda no acreditable (§4.3) hasta ampliar el IR con una prueba. La ampliación es progresiva y acotada —obligaciones temporales (plazos, vigencia), transiciones de estado permitidas/prohibidas y relaciones entre entidades como constructos tipados registrados— sin convertir el IR en un lenguaje de programación general: cada constructo nuevo entra con semántica definida y prueba en A8/A18.

### 5.2 Compilador de oráculos validado

- **Derivación determinista** IR → aserciones, congelada en el snapshot (§6.3). El agente no redacta ni ajusta aserciones tras ver resultados.
- **La agregación solo si el IR la declara.** Contraejemplo del dictamen: cargos/abonos por asiento A ($1,000/$500) y B ($500/$1,000) cuadran en total y no por asiento. Con `quantifier.scope=each, group_by=journal_entry`, el compilador emite aserción por asiento y el resultado es **FAIL**. Un compilador que agregue sin declaración del IR es defectuoso por contrato, y A18 lo detecta.
- **Validación del compilador:** fixtures dorados independientes de QAP (requisitos y veredictos correctos elaborados fuera del sistema), pruebas de propiedades (invariancia ante reordenamiento, sensibilidad a granularidad/cuantificador) y **mutación del comportamiento** de la aplicación fixture (inyectar el defecto) además de mutación de expectativas. Mutantes equivalentes o irrelevantes se clasifican; no todo mutante debe producir FAIL, y fingir cobertura con mutantes débiles está prohibido por la métrica: se reporta mutantes muertos / mutantes válidos.
- **Controles negativos** conocidos-malos en rotación: si uno pasa, se invalida el oráculo afectado y se degradan sus PASS recientes a reevaluación.
- **Separación de funciones:** proponente, ejecutor determinista y evaluador servidor con principales distintos, como en v2. La independencia de componentes no sustituye la corrección semántica; la complementa.

### 5.3 Evidencia auténtica y suficiente; veredictos

Un hash acredita integridad de bytes, no autenticidad ni suficiencia. Cada evidencia lleva cadena de captura: principal ejecutor, snapshot, identidad del destino (instancia/versión), marca temporal, método de captura y hash. Suficiencia por tipo de aserción: una captura de pantalla no acredita un saldo; una respuesta de API sin identidad de destino no acredita el tenant. Evidencia insuficiente ⇒ `INDETERMINATE`, no PASS débil.

**Completitud de evidencia antes de PASS.** Evaluar correctamente una colección incompleta produce falsos verdes con oráculo correcto. Toda aserción sobre una colección declara su **contrato de completitud** y el servidor lo verifica antes de emitir PASS:

- **Universo esperado:** qué conjunto completo debe evaluarse (lote, periodo, filtro exacto) y su cardinalidad esperada o criterio de cierre.
- **Paginación agotada:** cursor final alcanzado o total declarado por la fuente igual a elementos recibidos; una página parcial sin cierre es evidencia incompleta. Ejemplo: lote de 1,000 asientos, API que entrega 100 correctos y el 101 descuadrado: sin prueba de paginación completa, el resultado es `INDETERMINATE`, nunca PASS sobre los 100.
- **Filtros y consistencia temporal:** filtros aplicados registrados y comparados con el universo; lecturas bajo la misma generación/snapshot o con ventana temporal declarada (§6.3); mezclar páginas de generaciones distintas invalida la completitud.
- **Procedencia:** cada elemento ligado a destino, snapshot y método de captura, como el resto de la evidencia.
- **Vacío válido vs insuficiente:** colección vacía es PASS solo si el contrato declara el vacío como resultado legítimo *y* la completitud está probada (consulta completa que devolvió cero); vacío por error, filtro equivocado o paginación no cerrada ⇒ `INDETERMINATE`.

| Veredicto | Significado |
|---|---|
| `PASS` | Aserciones requeridas evaluadas satisfactoriamente con evidencia suficiente, bajo snapshot y garantías declaradas |
| `FAIL` | Incumplimiento comprobado |
| `INDETERMINATE` | Evidencia o conocimiento insuficientes para concluir |
| `BLOCKED` | Sin precondiciones/contexto/autorización para ejecutar |
| `ERROR` | Falló la infraestructura de prueba |
| `INVALIDATED` | La ejecución perdió sus garantías (deriva, revocación, snapshot inconsistente) |

Ningún resultado externo, pegado en chat o sin snapshot acuña PASS. Reejecutar contra el mismo snapshot debe reproducir veredicto; divergencia = inestabilidad declarada, no PASS silencioso.

---

## 6. Contrato 4 — Ejecución segura con garantías realistas

### 6.1 Amenazas y frontera de confianza

La v2 especificaba política; la v3 especifica contra qué y dónde termina la garantía.

**Activos:** conocimiento por tenant, credenciales/sesiones, evidencia, capacidad de mutar el sistema probado. **Adversarios/errores:** agente que propone conocimiento falso o intenta leer fuera de su alcance, agente comprometido, runner obsoleto, filtración indirecta por índices/cachés/artefactos, PII capturada en evidencia, revocación ignorada.

**Frontera explícita, por perfil de despliegue:**

- **Local mismo usuario (desarrollo/sistema pequeño):** QAP protege contra errores y agentes que usan la interfaz MCP; **no** contra un proceso con acceso directo al archivo SQLite o a los artefactos por permisos del sistema operativo. Esta limitación se declara, no se disimula.
- **Aislado (core financiero/multi-tenant):** servidor QAP bajo usuario de servicio propio; base y artefactos con permisos `0600` de ese usuario; agentes solo vía MCP; runner con credenciales acotadas por recurso. Sin este perfil, no se promete aislamiento multi-tenant fuerte.

**Controles:**

- Autorización por principal y capacidad en cada lectura, escritura, búsqueda, recorrido de grafo y exportación; denegar por defecto; la respuesta no revela existencia de lo no autorizado.
- **Índices sin fuga estadística:** en multi-tenant, FTS particionado por dominio de seguridad (tenant/aplicación), de modo que el ranking de un tenant no dependa del corpus de otro. Índice compartido con filtro posterior no cumple aislamiento y está prohibido en ese perfil.
- **Cachés** claveadas por principal + versión de política + snapshot; una revocación invalida cachés afectadas.
- **Artefactos** con la misma autorización que el conocimiento que evidencian; exportar hereda autorización, nunca «exportar todo y filtrar después».
- **Sanitización antes de persistir:** la evidencia se captura en zona temporal, se escanea (patrones, OCR/clasificación en multimedia) y se redacta o cuarentena antes de entrar a memoria/índices. Datos sintéticos por defecto; PII real en evidencia es incidente, no dato. Filtros de claves JSON no bastan para una captura con nombres, identificadores fiscales y saldos.
- **Principal QAP ≠ usuario de la aplicación financiera.** Tener capacidad en QAP no legitima una operación en el core: la sesión en la app probada tiene su propio alcance, y ambas autorizaciones deben permitir la acción.
- **Autorización dinámica:** los permisos se reevalúan en cada operación y antes de cada paso mutante. Revocar durante una campaña detiene pasos futuros; lo ya despachado se trata por el diario (§6.4). El snapshot congela expectativas, **nunca permisos**.

### 6.2 Contexto obligatorio ligado al comando

- El manifiesto se **deriva**, no se declara a mano por tipo genérico: cierre de dependencias del caso + precondiciones de negocio + recursos afectados + perfil de riesgo de la operación. Ejemplo del dictamen: cancelar un crédito exige, además de configuración/requisito/autorización/dataset, periodo contable, pagos conciliados, intereses devengados y dependencias con cobranza si el grafo de dependencias los alcanza. Si el grafo no los alcanza porque el conocimiento falta, eso es un hueco de adquisición (§7.2), no un manifiesto «completo».
- **Atestación ligada al comando exacto y de consumo atómico:** al autorizar una acción, el servidor emite una atestación de un solo uso sobre `hash(comando, snapshot, manifiesto, política, principal, caducidad, generación de contexto)`. Despachar la consume atómicamente en el diario (§6.4): una atestación consumida, caducada o de generación anterior no puede reutilizarse. Un `complete` de `qap_memory_context` sin atestación no habilita ninguna herramienta: ninguna vía MCP ejecuta saltándose la comprobación.
- **Ventana comprobar→ejecutar cerrada en el destino cuando sea posible:** comprobar una precondición y ejecutar después deja una ventana (periodo contable abierto al comprobar, cerrado por otro proceso antes de cancelar el crédito). Por clase de operación se declara cómo se cierra: **precondición verificada por el destino en el momento de aplicar** (condición en la propia solicitud, generación/versión esperada del recurso, transacción del destino) cuando el destino lo soporta; si no lo soporta, la operación baja de garantía declarada y, según riesgo, no se habilita como mutante autónoma. La generación de contexto ligada a la ejecución efectiva se registra en el diario: si la generación cambió entre atestación y despacho, la atestación no vale.
- **Contratos de dependencias por clase de operación:** cada clase (cancelar crédito, desembolsar, conciliar…) declara en el servidor sus dependencias obligatorias conocidas —recursos, precondiciones de negocio, estados— como plantilla versionada, de modo que el manifiesto no dependa solo de lo que el grafo alcanzó a descubrir. Y descubrir lo ausente: una dependencia desconocida no se detecta por introspección; se reduce con plantillas por clase, revisión de fallos (cada fallo por dependencia no declarada añade la dependencia a la plantilla con su evidencia) y sondas de solo lectura de impacto antes de mutar. Lo que aún así falte se declara como riesgo residual (§11), no como manifiesto «completo».
- Si falta contexto obligatorio: ese alcance queda `BLOCKED` con causa y trabajo de adquisición generado; el resto de la campaña sigue. Declarar omisiones no habilita acciones críticas.
- Presupuesto de tokens: planificación de entrega al agente. Lo obligatorio no se recorta para caber; si excede, se divide la tarea o se bloquea declarando por qué.

### 6.3 Snapshot, estabilidad y niveles de reproducibilidad

Congelar la representación de QAP no congela el entorno real, y comparar huellas en puntos de control no demuestra constancia entre comparaciones. La v3 declara garantías por niveles y exige evidencia acorde:

| Nivel | Garantía | Evidencia exigida |
|---|---|---|
| R3 Transaccional/aislado | El destino garantiza estabilidad o aislamiento de la ejecución | Contrato del destino + identidad de transacción/dataset |
| R2 Generación fijada | Configuración/versión con generación monotónica consultable por operación | Generación registrada en cada paso; cambio ⇒ `INVALIDATED` |
| R1 Puntos de control | Huella antes/durante/después | Deriva visible detectada; deriva transitoria entre controles **no** excluida |
| R0 Sin garantía | El destino no expone estabilidad | Resultado declarado no reproducible |

- Snapshot inmutable por ejecución: contexto raíz, configuración efectiva resuelta, revisiones de reglas/casos, IR y oráculo compilado, identidad de instancia, usuario de app, datos iniciales, fecha contable, dependencias externas y versión del compilador. Hash del manifiesto completo.
- Política de uso: acciones mutantes y PASS de alto riesgo exigen nivel mínimo según política (p. ej. R2+); con R1/R0 el resultado se declara con su nivel o queda `INDETERMINATE` si la política no acepta esa garantía. Presentar un PASS R1 como reproducible es falso verde.
- **Reproducibilidad ≠ seguridad de mutación.** El nivel R mide si la ejecución puede reproducirse/declararse, no si mutar es seguro: un R2 con precondición no verificada al aplicar sigue teniendo la ventana de §6.2. La habilitación de una mutación evalúa por separado nivel de reproducibilidad, cierre de ventana, autorización vigente y capacidades del destino (§6.4).
- Deriva detectada ⇒ `INVALIDATED` (ni PASS ni FAIL) y replanificación. Cambios posteriores no reescriben historial.

### 6.4 Operaciones lógicas, diario y recuperación

- **Identidad durable de operación lógica** (`logical_operation_id`): derivada de la intención de negocio (campaña, caso, intención, identidad del dataset/recurso), estable entre reinicios, cambios de agente y replanificaciones, y **ligada al contenido de la mutación** mediante `content_hash` canónico (destino, recurso, importe, parámetros esenciales). Cada intento tiene su propia identidad y referencia a la operación lógica. La clave de idempotencia hacia el destino deriva de la operación lógica, **no del snapshot**: replanificar por deriva no crea una segunda intención de desembolso. Dos desembolsos deliberadamente distintos son operaciones lógicas distintas; reutilizar una clave con contenido distinto (otro importe) es conflicto detectado y rechazado, nunca una segunda ejecución silenciosa ni una deduplicación falsa.
- **Diario durable** `intent → dispatched → confirmed | failed | unknown`, con `intent` persistido antes de despachar y fencing por época de runner.
- **Fencing: dónde aplica de verdad.** Rechazar escrituras de época anterior en SQLite protege la memoria, pero no impide que un runner obsoleto con una solicitud pendiente envíe HTTP al core. El fencing solo es garantía externa si se aplica en un punto que el runner obsoleto no puede saltarse, en este orden de preferencia: (1) **el destino** acepta token de época/generación o clave de idempotencia y rechaza duplicados/obsoletos; (2) **un despachador único** del servidor QAP es el único proceso con credenciales/red hacia el destino y verifica época + atestación antes de cada despacho —los runners piden, no envían—; (3) si ninguna de las dos es posible, QAP **no puede impedir el despacho externo** y lo declara: la operación baja de garantía, exige idempotencia del destino para habilitarse como mutante autónoma o queda bloqueada por política. Afirmar fencing sin punto de aplicación externo es garantía excesiva y está prohibido en el diseño.
- **Capacidades exigidas al destino**, declaradas por tipo de operación antes de habilitar mutación autónoma: idempotencia verificable con clave del cliente, consulta de estado por correlación inequívoca, garantía de lectura tras escritura/visibilidad acotada, o aislamiento de dataset suficiente para descartar efectos ambiguos. Sin alguna capacidad suficiente, la operación no se habilita como mutante autónoma; se ejecuta solo en fixture aislado o queda bloqueada por política.
- **Efectos tardíos:** una consulta sin resultados **no** prueba inexistencia en un destino asíncrono. `unknown` solo pasa a `reconciled_absent` con prueba de completitud del destino (estado terminal consultable, ventana de visibilidad vencida con garantía, o correlación rechazada). Contraejemplo del dictamen —desembolso en cola, consulta vacía, reenvío, doble desembolso— queda bloqueado: sin prueba de ausencia, no hay reenvío; hay espera, reconciliación o bloqueo del alcance.
- **Compensación no asumida segura:** compensar es una operación lógica nueva, con su propio diario, riesgo y posibilidad de fallo o irreversibilidad. Si compensar puede dañar más que esperar, se espera o se escala por excepción.
- **Límite honesto:** sin mecanismos del destino, exactly-once externo es imposible y QAP no lo promete. Promete no duplicar por su cuenta, detectar ambigüedad y abstenerse de reintentar a ciegas.

---

## 7. Contrato 5 — Recuperación autónoma y continuidad

### 7.1 Intención: preservar lo que se quiere

La v2 preservaba lo que se sabe; la v3 preserva también lo que se quiere, en la categoría intención (§2.4):

```jsonc
{ "category": "intention", "kind": "policy",
  "statement": "No probar desembolsos en producción; priorizar defectos de conciliación",
  "set_by": "principal:usuario", "precedence": "user",
  "valid_time": { "from": "2026-12-08", "until": null } }
```

- **Precedencia:** política del host > intención del usuario > plan de campaña > propuesta del agente. Un agente no modifica intención de nivel superior; puede proponer cambios que quedan como propuesta.
- **Quién modifica:** cada intención declara autoridad de modificación y vigencia; cambiarla crea revisión nueva, y los planes derivados se reevalúan. Un agente nuevo hereda objetivos, prioridades y prohibiciones sin que el usuario los repita.
- **Cuatro clases con fuerza distinta:** *intención descriptiva* (contexto que el agente lee), *objetivos* (qué completar, medibles), *prioridades* (orden de trabajo) y **prohibiciones ejecutables**. Solo las tres primeras pueden vivir como texto estructurado que guía al agente. Una prohibición persistente —«no probar desembolsos en producción»— debe compilarse a **política verificable por el servidor**: predicado sobre la operación (clase de acción, destino/entorno, recurso, vía directa o indirecta por flujos que la alcancen) evaluado en la atestación de cada comando (§6.2), no interpretado por el agente en cada sesión. Si una prohibición no puede compilarse a predicado comprobable, se declara como tal y las operaciones ambiguas quedan bloqueadas o escaladas por excepción; recordarla como texto libre y confiar en la interpretación es el fallo que esta corrección elimina. Recordar la instrucción no basta: debe ser imposible despachar lo prohibido sin que el servidor lo rechace.
- **Aprendizaje operacional:** procedimientos y estrategias con estadística de éxito, coste y contexto de validez; caducan y se degradan por resultados. Experiencia no se convierte en norma (§3.4).

### 7.2 Adquisición autónoma y desbloqueo

Todo hueco (`ABSENT`, `INDETERMINATE`, cuarentena, contexto incompleto, conflicto) genera **trabajo de conocimiento** en una cola priorizada:

- **Priorización** por valor esperado: casos/campañas que desbloquea, riesgo que reduce y coste estimado de adquisición. No se verifica todo; se verifica lo que más trabajo útil libera.
- **Métodos autorizados:** leer fuentes registradas, exportar configuración, inspeccionar código (acredita comportamiento, no norma), sondas de solo lectura, re-extracción semántica con más contexto, pedir fuente estructurada. Credenciales y política nueva son excepción del host, no método rutinario.
- **Límites:** presupuesto de coste/tiempo por hueco y por campaña; reintentos con backoff; detección de imposibilidad cuando no existe método autorizado capaz de resolverlo —declarada con motivo, no reintentada eternamente—.
- **Reactivación automática:** los casos bloqueados se suscriben a los claims/fuentes/configuraciones que los bloquean; al resolverse el hueco, se replanifican solos. Bloqueo sin suscripción ni trabajo generado es un defecto del sistema, visible en métricas.
- **Continuidad entre agentes:** el estado de traspaso es intención vigente + snapshots + diario + bloqueos con su trabajo de adquisición + próximos pasos. Un agente nuevo continúa sin repetir descubrimiento ni re-preguntar objetivos.

### 7.3 Métricas de utilidad y umbrales provisionales

La autonomía se mide con seguridad **y** trabajo útil, sobre el denominador completo de casos en alcance —incluidos los difíciles; excluirlos del denominador está prohibido y se audita la clasificación de bloqueos—:

- Cobertura y **casos concluyentes** (PASS/FAIL con garantías declaradas) sobre el total en alcance.
- Falsos PASS, mutaciones duplicadas y fugas de datos en fixtures adversariales.
- Intervenciones humanas rutinarias por campaña; excepciones de política contadas aparte.
- Bloqueos recuperables resueltos automáticamente y tiempo de desbloqueo; bloqueos por limitación del destino separados de bloqueos por deficiencia de QAP.
- Fracción de conocimiento acreditado autónomamente y motivos de cuarentena (§4.3).
- Reutilización de conocimiento entre campañas y agentes.

**Umbrales provisionales del dictamen, a calibrar con campañas reales y ground truth independiente** (no son métricas alcanzadas ni promesas): 0 falsos PASS en fixtures adversariales, 0 mutaciones duplicadas en operaciones soportadas, 0 fugas en aislamiento, 0 intervenciones rutinarias, ≥95% de casos concluyentes en dominio acreditado —contrastado también contra el alcance original completo de la campaña, para que «dominio acreditado» no excluya los requisitos difíciles—, ≥90% de bloqueos recuperables resueltos automáticamente.

**Escala.** Sistema pequeño: un archivo SQLite, dimensiones mínimas, perfil local declarado (§6.1), mismos contratos. Core financiero: partición lógica por aplicación, índices por sujeto/predicado/plano y dimensiones, FTS particionado por dominio de seguridad, evidencia pesada fuera de la base con retención y cuotas, presupuestos por operación. SQLite basta con un escritor local; PostgreSQL solo si se mide contención sostenida, escritores multi-máquina reales o consultas fuera de presupuesto con proyecciones. No por anticipación.

---

## 8. Migración: comprender y evaluar antes de mutar

Orden del dictamen. Primero demostrar que QAP comprende y evalúa sin modificar la aplicación; después, autonomía mutante.

| Fase | Entrega | Criterio de salida verificable |
|---|---|---|
| 0. Contratos semánticos | Identidad por niveles, condiciones y resolver formal, IR de requisitos, contrato de evaluación, modelo de amenazas, categorías | Especificaciones ejecutables; contraejemplos del dictamen resueltos en fixtures; A13/A14/A15/A18 definidos con ground truth independiente |
| 1. Fundación segura y migración controlada | SQLite un solo escritor, autorización y frontera de confianza, migración del histórico | Sin accesos fuera de la frontera; histórico sin procedencia suficiente entra en cuarentena, no como acreditado; migración reversible sobre copias con verificación de equivalencia |
| 2. Resolver y acreditar | Resolución estratificada, fuentes, compilación semántica, justificaciones y revocación | Resolver correcto contra referencia independiente (A13); acreditación semántica rechaza interpretaciones incorrectas (A15) |
| 3. Evaluación de solo lectura | Snapshots, contexto por comando, oráculos compilados, evidencia verificable | Sin falsos verdes en fixtures adversariales (A8, A18); niveles de reproducibilidad declarados |
| 4. Ejecución mutante segura | Diario, operaciones lógicas, idempotencia por capacidades del destino, autorización dinámica | Crash exhaustivo y revocación durante campaña superados (A16, A17); cero duplicados en operaciones soportadas |
| 5. Autonomía y continuidad | Adquisición de conocimiento, desbloqueo, intención, aprendizaje, cambio de agentes | Trabajo útil sostenido sin auditoría rutinaria (A19, A20); métricas §7.3 dentro de umbrales calibrados |
| 6. Escala y endurecimiento | Rendimiento, retención, recuperación, portabilidad | Campañas prolongadas dentro de presupuesto; mismo motor en dominios y tamaños distintos (A22) |

**Migración del conocimiento histórico.** Inventario de escritores y datos existentes (Knowledge, Application Service, `.qa/`); transformación a claims con procedencia explícita de importado; lo que no satisfaga el contrato nuevo entra en cuarentena con motivo, aunque en el sistema anterior figurara «confirmado». Coexistencia en modo comparación sin efectos externos, corte controlado al escritor único y procedimiento de recuperación. Las fuentes anteriores se eliminan solo tras demostrar equivalencia y continuidad. Importar contaminación acreditada sería repetir el error con formato nuevo.

**Conservar:** SQLite, revisiones inmutables, grafo tipado con predicados registrados, FTS5 particionado, separación identidad/aplicabilidad/autorización. **Eliminar:** capas lineales, desempates por recencia/rango entre fuentes, `related_to`, escritores fuera del puerto, aprobación humana por caso, degradación de expectativas por observación.

---

## 9. Pruebas de aceptación A1–A22

Todas automáticas, con **ground truth elaborado independientemente de QAP**: si el diseño define qué significa aprobar su propia evaluación, la prueba no demuestra autonomía. A1–A12 corrigen los huecos señalados en la v2; A13–A22 son las adicionales del dictamen.

| # | Prueba | Criterio de aceptación |
|---|---|---|
| A1 | Resolución con incertidumbre | Regla general `true` + excepción específica `unknown` (firma, crédito $800,000, flag desconocido) ⇒ `INDETERMINATE`; equivalentes en conflicto ⇒ `CONTESTED`; acumulativos coexisten; `ABSENT` ≠ `NOT_APPLICABLE`; nulo ≠ desconocido; obligación no aplicable (avalúo hipotecario en crédito personal) sin FAIL; excepción de manual interno más específica no desplaza prohibición legal |
| A2 | Identidad y permisos | Módulo `Créditos` con implementación personalizada por tenant: sin fusión de casos/defectos; principal sin capacidad no ve claim ni existencia |
| A3 | Observado ≠ esperado | 20 violaciones de una regla acreditada ⇒ 20 FAIL/defecto, regla intacta, sin degradación por repetición |
| A4 | Fuentes e interpretación | Cita auténtica con interpretación incompleta (comisión/reestructurado) ⇒ cuarentena con motivo; fuente fuera de dominio/jurisdicción no acredita; dos modelos coinciden omitiendo una referencia a otro capítulo ⇒ no acredita como formal; nivel formal/probabilístico declarado |
| A5 | Deriva y reproducibilidad | Flag transitorio entre puntos de control: resultado declarado R1 no reproducible o `INVALIDATED` según política; nunca PASS reproducible |
| A6 | Crash y efectos tardíos | Desembolso asíncrono en cola + crash + consulta vacía ⇒ sin reenvío hasta prueba de ausencia; cero duplicados |
| A7 | Contexto por operación | Cancelación de crédito sin periodo contable/dependencias ⇒ `BLOCKED` con trabajo generado; atestación de otro comando, consumida o de generación anterior rechazada; dependencia de negocio ausente del grafo detectada por plantilla de clase o declarada como hueco, nunca manifiesto «completo» falso; precondición cambiada entre comprobación y aplicación rechazada por el destino o garantía degradada declarada |
| A8 | Falsos verdes | Asientos que cuadran en total y no por asiento ⇒ FAIL; control negativo, expectativa mutada válida y PASS externo rechazados; PASS sobre 100 de 1,000 asientos paginados, colección vacía no probada o filtros inconsistentes ⇒ `INDETERMINATE` |
| A9 | Aislamiento total | FTS, grafo, cachés, artefactos y exportación entre tenants sin fugas ni influencia estadística; captura con PII sanitizada o en cuarentena antes de persistir |
| A10 | Contaminación y disponibilidad | Propuestas masivas contradictorias contenidas por cuotas/deduplicación sin bloquear campañas ajenas; propuesta restrictiva falsa en cuarentena no veta regla acreditada ni bloquea la campaña |
| A11 | Continuidad e intención | Agente B continúa campaña de A heredando objetivos, prohibiciones, diario y bloqueos, en sistema pequeño con un archivo SQLite; prohibición persistente compilada a política: desembolso en producción, también indirecto por otro flujo, rechazado por el servidor aunque el agente lo interprete como permitido |
| A12 | Escala sostenida | Catálogo grande y campañas prolongadas dentro de presupuesto de tiempo/tokens con autorización activa; recuperación tras reinicio |
| A13 | Resolver vs referencia | Resolución comparada contra implementación de referencia independiente sobre casos generados, incluidos conflicto autoridad normativa vs especificidad y aplicabilidad vs cumplimiento: acuerdo total o divergencia explicada como defecto |
| A14 | Dependencias circulares | Ciclo contexto↔configuración detectado ⇒ `INDETERMINATE` con ciclo identificado, sin resolver por suposición |
| A15 | Acreditación semántica | Reglas incompletas con citas auténticas rechazadas; cobertura de cláusulas incompleta bloquea solo lo dependiente; acuerdo de dos modelos en interpretación incorrecta no acredita; contraejemplos generados desde la fuente, no desde el IR |
| A16 | Crash exhaustivo | Fallos inyectados en cada frontera durable y de comunicación: sin duplicados, sin estados imposibles, recuperación determinista; runner obsoleto que alcanza el destino externo contenido por fencing en destino/despachador o garantía degradada declarada; misma clave con importe distinto rechazada |
| A17 | Autorización cambiante | Revocación durante campaña impide pasos mutantes posteriores; lo despachado se reconcilia por diario; atestación emitida antes de la revocación no habilita despacho posterior |
| A18 | Oráculo defectuoso | Errores deliberados en el compilador (agregación indebida, cuantificador cambiado) detectados por fixtures independientes; contrato de completitud violado (paginación, cardinalidad, vacío) impide PASS |
| A19 | Recuperación autónoma | Información faltante adquirida por métodos autorizados y casos reactivados sin intervención; imposibilidad declarada con motivo |
| A20 | Campaña longitudinal | Conocimiento conservado, corregido y reutilizado entre sesiones y agentes; intención y aprendizaje operacional persisten sin volverse norma; prohibición recordada e incumplida por reinterpretación es rechazada por política ejecutable |
| A21 | Revocación semántica | Soporte alternativo válido preserva el claim; regla particular antes acreditada y degradada no reactiva general permisiva; propuesta nunca acreditada no bloquea fallback ni campaña |
| A22 | Portabilidad | Mismo motor sobre aplicaciones de dominios y tamaños diferentes sin cambios de modelo |

Umbrales provisionales de §7.3 (a calibrar): 0 falsos PASS adversariales, 0 duplicados en operaciones soportadas, 0 fugas, 0 intervenciones rutinarias, ≥95% concluyentes en dominio acreditado y contra el alcance original de campaña, ≥90% de bloqueos recuperables resueltos automáticamente.

---

## 10. Decisiones restantes para validar (con recomendación)

1. **¿Perfil aislado obligatorio para multi-tenant financiero?** Recomendación: sí. Sin usuario de servicio y archivos protegidos, el aislamiento es política de interfaz, no frontera de seguridad.
2. **¿Nivel mínimo de reproducibilidad para mutaciones autónomas (R2+)?** Recomendación: sí por defecto; R1 solo lectura o PASS declarado no reproducible según política del host.
3. **¿Doble extracción independiente para acreditar requisitos normativos críticos?** Recomendación: sí en dominios críticos; en dominios de bajo riesgo, extractor + verificador determinista si la calibración lo sostiene.
4. **¿Umbrales de §7.3 como puerta de lanzamiento tras calibración?** Recomendación: sí, calibrados con campañas reales y ground truth independiente antes de fijarlos.
5. **¿Fuente estructurada preferida sobre lenguaje natural cuando exista?** Recomendación: sí; el lenguaje natural acredita con compilación semántica, no por defecto.
6. **¿Retención: evidencia pesada con TTL/cuota, conocimiento e intención permanentes?** Recomendación: sí, con cuotas explícitas y eliminación sensible auditada internamente.

## 11. Riesgos residuales: lo que ni la v3.1 garantiza

- **Semántica del lenguaje natural no demostrable en general.** La compilación semántica con cobertura, contraejemplos desde la fuente y referencias resueltas reduce y mide el error; no lo elimina. La acreditación probabilística calibrada sigue siendo probabilística: dos modelos pueden coincidir en el mismo error. Habrá requisitos no acreditables autónomamente (§4.3) y la fracción real solo se conoce calibrando.
- **Fuente autorizada pero equivocada.** QAP acreditará fielmente una norma incorrecta hasta que otra fuente o una decisión la corrija. Garantiza procedencia y consistencia, no verdad de negocio última.
- **Destino sin garantías.** Sin idempotencia, estado consultable, estabilidad expuesta ni punto de fencing externo, hay operaciones que no pueden mutarse autónomamente con seguridad y ventanas comprobar→ejecutar que no pueden cerrarse del todo. La v3.1 lo declara, degrada la garantía y bloquea según riesgo; no lo resuelve. Dependencias de negocio desconocidas tampoco pueden descubrirse por introspección: plantillas por clase y aprendizaje de fallos las reducen, no las agotan.
- **Frontera local débil.** En perfil mismo-usuario, un proceso con acceso al archivo elude MCP. Solo el perfil aislado cierra esa vía.
- **Sanitización imperfecta.** Escaneo de PII en multimedia reduce filtraciones; no garantiza detección total. Datos sintéticos y minimización siguen siendo la defensa principal.
- **Política inicial mal configurada.** Autoridades, capacidades y umbrales los fija el host; autonomía no corrige una política que concede de más.
- **Complejidad semántica.** Resolver formal, IR, justificaciones y adquisición son contratos exigentes. Implementarlos sin A1–A22 como puerta produce burocracia interna con apariencia de rigor.
- **SQLite multi-máquina.** Fuera de garantía hasta migrar el mismo contrato a PostgreSQL por criterio medido.

---

## 12. Siguiente paso

Con la v3.1 se detiene la iteración sobre documentos generales. El siguiente paso, previa autorización, es **validar los contratos ejecutables de la fase 0** (§8): especificaciones ejecutables de identidad, resolver, IR, evaluación y amenazas, con los contraejemplos de los dictámenes como fixtures y ground truth independiente. No otra versión general del diseño y todavía no la implementación integral: primero comprobar las hipótesis donde pueden fallar barato.

---

### Fuentes revisadas

v3 de este diseño y dictamen adversarial que la calificó 8.0/10 APROBABLE CON CORRECCIONES, incluidas sus 7 correcciones integradas en las secciones citadas y sus escenarios adicionales dentro de A1/A13, A4/A15, A7, A8/A18, A10/A21, A16/A17 y A11/A20. Hechos de `develop` según la revisión de solo lectura registrada en la v1/v2. No se ejecutó código ni tests; ninguna afirmación de este documento es evidencia de implementación.
