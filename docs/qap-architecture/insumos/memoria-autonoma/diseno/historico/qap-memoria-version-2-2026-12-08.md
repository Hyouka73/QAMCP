# QAP — Diseño de memoria autónoma, versión 2

**Versión para validación · 2026-12-08 · Rama de referencia: `develop` de Hyouka73/QAMCP**

> Base: v1 (`qap-memoria-version-final-2026-12-08.md`) y la crítica adversarial que la reprobó (5.3/10). No se ejecutó código del repositorio ni se corrieron tests. Los hechos sobre `develop` citados aquí provienen de la revisión de solo lectura registrada en la v1; todo lo demás es propuesta de diseño.

## Veredicto

La crítica es correcta en lo esencial y esta v2 la acepta sin rebajarla: **la v1 resolvía el almacenamiento, no la semántica**. Guardar hechos versionados en SQLite con un grafo tipado es necesario pero insuficiente: una memoria así puede almacenar y propagar conocimiento incorrecto de manera perfectamente autónoma, con todas sus pruebas en verde.

La v2 no cambia de tecnología. Cambia **cómo QAP interpreta, valida y utiliza el conocimiento**:

> **Memoria autónoma confiable = hechos versionados en SQLite (un solo escritor) + tres preguntas separadas y resueltas por el servidor en cada uso: ¿qué es esto? (identidad), ¿aplica aquí? (aplicabilidad por condiciones combinadas), ¿puedo usarlo/hacerlo? (autorización) — con observado y esperado resueltos por separado, fuentes con autoridad verificable, snapshot congelado por ejecución, diario durable de acciones, contexto obligatorio comprobado antes de actuar, evaluación independiente y conocimiento en cuarentena hasta ganarse la confianza.**

Si una de esas preguntas no tiene respuesta acreditada, QAP no adivina: declara `indeterminate`/`blocked` para ese alcance y sigue con trabajo independiente. La autonomía no es "actuar siempre"; es **actuar sin supervisión cuando la evidencia lo sostiene, y abstenerse solo, sin bloquear lo demás, cuando no**.

### Qué cambia respecto a la v1

| # | Problema de la v1 | Solución en v2 | Dónde se verifica |
|---|---|---|---|
| 1 | Jerarquía de capas lineal base→entorno→tenant→rol→config: no expresa combinaciones (flag+rol+versión) ni incomparables | Aplicabilidad como **condición combinada** en un lenguaje acotado y determinista; resolución por especificidad parcial, no por orden de capas | §3.2, prueba A1 |
| 2 | "Alcance" mezclaba identidad, vigencia y permiso en un solo objeto | Tres conceptos separados: **identidad** (qué es), **aplicabilidad** (dónde/cuándo vale), **autorización** (quién puede leer/escribir/actuar) | §3.1, A2 |
| 3 | Desempate epistemológico único (acreditado>observado>inferido) mezclaba planos | **Observado y esperado se resuelven independientemente**; la evaluación solo los compara, nunca reescribe ninguno | §3.3, A3 |
| 4 | "Fuente suficiente" sin validar autoridad ni contenido: un agente podía citar un documento inexistente o irrelevante | Registro de fuentes con **autoridad por dominio, hash, cita localizada y verificable, vigencia y revocación**; promoción solo por reglas del servidor | §3.4, A4 |
| 5 | La vista efectiva podía cambiar a mitad de ejecución y el historial quedaba ambiguo | **Snapshot inmutable por ejecución** (configuración efectiva, revisiones, entorno, hash) + detección de deriva | §3.5, A5 |
| 6 | Idempotencia solo del commit de memoria, no de efectos externos | **Diario durable de acciones** intent→dispatched→confirmed/failed/unknown, con reconciliación sin duplicar mutaciones | §3.6, A6 |
| 7 | Paquete de contexto con omisiones declaradas: declarar no impide actuar a ciegas | **Manifiesto de contexto obligatorio** por acción y puerta de completitud: si falta lo obligatorio, no se actúa en eso | §3.7, A7 |
| 8 | PASS reproducible pero generado dentro del mismo circuito que propone/ejecuta | **Evaluación independiente**: oráculo compilado, controles negativos, mutación de expectativas, PASS acuñado solo por el servidor | §3.8, A8 |
| 9 | Filtrar por alcance antes de rankear no es autorización: el alcance es dato, no permiso | **Autorización por principal y capacidad** en cada lectura/escritura/búsqueda/grafo/exportación, denegar por defecto | §3.9, A9 |
| 10 | Todo lo que entraba con invariantes válidos quedaba como conocimiento usable | **Cuarentena y revocación**: lo propuesto por agentes no se usa hasta validarse; revocar invalida dependientes sin borrar historia | §3.10, A10 |

### Decisiones tecnológicas (se respetan las de la crítica)

| Tecnología | Decisión v2 |
|---|---|
| SQLite local | **Conservar.** Un archivo, WAL, un escritor. Sin infraestructura. |
| Grafo tipado | **Rediseñar parcialmente:** relaciones tipadas sí; la semántica pasa a afirmaciones con aplicabilidad y confianza (§3.1), no aristas vagas. |
| Revisiones inmutables | **Conservar.** Ya existen en `develop` (triggers anti UPDATE/DELETE según v1). |
| FTS5 | **Conservar** como proyección reconstruible, siempre tras autorización y filtro de aplicabilidad. |
| Embeddings | **Aplazar** hasta medir que filtros exactos + FTS no bastan. Nunca fuente de verdad. |
| PostgreSQL | Solo si SQLite demuestra limitaciones con los criterios medibles de §5. |
| Graphify | Adaptador de ingesta opcional; su salida entra en cuarentena como inferencia. |
| Obsidian | Descartado inicialmente. Vista humana generada, si acaso, después; nunca canónica. |
| Red neuronal como memoria | Descartada. No puede corregir un hecho, revocar un secreto ni reproducir un PASS. |

### Hechos del repo que la v2 conserva (verificados en la revisión v1)

- Puerto de conocimiento `get/query/history/commit` con commit transaccional todo-o-nada, CAS por `expected_revision`, sin borrado ni mutación de revisiones (`packages/engine/src/knowledge-store.port.ts`).
- Revisiones y enlaces fijados a revisión en SQLite con triggers de inmutabilidad, WAL + `synchronous=FULL` (`packages/knowledge/src/storage/`).
- Planos epistemológicos e invariantes que ya impiden que una sonda promueva una regla de negocio a confirmada (`packages/shared/src/domain/epistemic-planes.ts`, `invariants-validator.ts`).
- FTS5 como proyección reconstruible (VNEXT-004).
- Huecos confirmados: sin resolución por configuración, sin herramienta de memoria en el catálogo MCP, grafo de 5 predicados con `related_to` sin semántica, y memoria partida entre Knowledge, Application Service y `.qa/` sin un solo escritor.

Todo lo que sigue (§3 en adelante) es propuesta, no descripción del código actual.

---

## 1. Principios

1. **Autonomía = nadie audita a mano.** La trazabilidad sirve para auto-verificación interna y para excepciones, no para supervisión rutinaria. Si una garantía necesita ojos humanos, no es garantía.
2. **Tres preguntas, tres mecanismos.** Identidad ≠ aplicabilidad ≠ autorización. Ninguna respuesta sustituye a otra: que un hecho aplique a un tenant no concede permiso para leerlo; que un principal tenga permiso no hace verdadero un hecho.
3. **Abstención localizada.** Sin evidencia suficiente, QAP declara `indeterminate`/`blocked` en ese alcance y continúa con trabajo independiente. Nunca rellena huecos con plausibilidad.
4. **El agente propone; el servidor dispone.** Ningún agente promueve conocimiento, acuña un PASS ni se concede permisos. Las promociones son reglas deterministas del servidor sobre evidencia.
5. **Observado y esperado no se tocan.** Lo que el sistema hace y lo que debería hacer viven en resoluciones separadas; compararlos es la evaluación.
6. **Modificar sin romper = operaciones validadas.** Revisiones inmutables, transacciones, CAS. Corregir es crear un hecho nuevo que supersede/invalida; la historia no se reescribe.
7. **Contexto obligatorio antes que contexto abundante.** Para actuar hace falta un conjunto mínimo comprobado, no un paquete grande con omisiones declaradas.
8. **Efectos externos con diario.** Toda mutación fuera de QAP se registra antes de despacharse y se reconcilia después; un crash no duplica acciones.
9. **Simple por defecto, mismo modelo a toda escala.** Sistema pequeño: un archivo SQLite, pocas dimensiones. Core financiero: más dimensiones, condiciones y volumen, sin cambiar de diseño ni añadir infraestructura.
10. **Secretos y PII fuera.** La memoria guarda referencias opacas; credenciales, tokens, estado de navegador y PII no entran a hechos, índices ni exportaciones.

---

## 2. Modelo semántico en una página

La unidad de conocimiento deja de ser "una entidad con alcance" y pasa a ser una **afirmación** (`claim`):

```jsonc
{
  "claim_id": "clm_01J…",            // identidad estable de la afirmación
  "revision": 4,                      // revisión inmutable
  "plane": "expected",                // observed | inferred | expected | assessment
  "subject": { "kind": "requirement", "id": "req-asiento-partida-doble" },
  "predicate": "requires_double_entry",
  "value": true,
  "applicability": {                  // condición combinada (§3.2)
    "all": [
      { "dim": "config.es_contable", "eq": true },
      { "dim": "product_version", "range": ">=4.2.0 <5.0.0" },
      { "any": [
        { "dim": "role", "in": ["contador", "auditor"] },
        { "dim": "tenant.tier", "eq": "enterprise" }
      ]}
    ]
  },
  "trust": "accepted",                // proposed|quarantined|accepted|contested|stale|revoked|superseded (§3.10)
  "provenance": {
    "source_id": "src-manual-contable-v9",
    "citation": { "locator": "cap4§2", "quote_hash": "sha256:…" },
    "asserted_by": "principal:ingestor-docs",
    "asserted_at": "2026-12-08T10:00:00Z"
  },
  "references": [ /* enlaces fijados a revisión exacta */ ]
}
```

- **Identidad:** `subject` + `predicate` + `plane` dicen *de qué* se afirma *qué*. La identidad de un módulo, requisito o caso no depende del tenant que lo mira.
- **Aplicabilidad:** la condición dice *dónde y cuándo* vale la afirmación. Sin condición = vale en todo el contexto de la aplicación (y eso también es una afirmación fuerte que exige fuente).
- **Autorización:** no viaja en la afirmación. Se evalúa por principal en cada acceso (§3.9).
- **Confianza (`trust`):** estado ganado por validación, no declarado por quien propone (§3.10).
- Las entidades estructurales (módulo, vista, control, flujo, caso, plan, defecto) siguen existiendo como sujetos con identidad estable; lo que se afirma sobre ellas son claims. Las relaciones del grafo son claims con predicados tipados (`tests`, `evaluates`, `derived_from`, `supersedes`, `invalidates`, `depends_on`, `navigates_to`, `contains`, `observed_in`, `configured_by`, `decided_in`, `contradicts`, `supports`). `related_to` se elimina: relación sin semántica verificable es ruido.

---

## 3. Arquitectura

### 3.1 Identidad, aplicabilidad y autorización: tres mecanismos

| Pregunta | Mecanismo | Ejemplo de error si se confunden |
|---|---|---|
| ¿Qué es esto? | Identidad estable de sujeto y predicado; revisiones inmutables | El "módulo contabilidad" de un tenant se convierte en otro módulo distinto y se pierde trazabilidad |
| ¿Aplica aquí? | Condición de aplicabilidad evaluada contra el vector de contexto (§3.2) | Una regla válida solo con `es_contable=true` se aplica a un tenant sin contabilidad |
| ¿Puedo leerlo/usarlo/hacerlo? | Principal + capacidades + política, evaluados en cada acceso (§3.9) | Un agente con alcance "tenant-a" en su petición lee hechos de tenant-b porque el alcance era un dato que él mismo declaraba |

Regla dura: **el alcance declarado por el cliente nunca concede nada**. El servidor deriva el contexto autorizado desde el principal autenticado y la política; la petición puede *restringir* (pedir un subconjunto), nunca *ampliar*.

### 3.2 Aplicabilidad: condiciones combinadas, no capas lineales

**Vector de contexto** (`context_vector`): dimensiones tipadas y cerradas por aplicación — `application`, `instance`, `environment`, `tenant`, `tenant.tier`, `role`, `product_version`, `variant`, y claves de configuración `config.<clave>` con valor tipado. Dimensión desconocida = `null` (sin acreditar), nunca asumida.

**Lenguaje de condiciones** (acotado, determinista, no Turing-completo):

- Operadores: `all`, `any`, `not` sobre comparaciones `eq`, `neq`, `in`, `range` (numérico y de versión), `exists`.
- Sin funciones, sin regex libre, sin referencias a otros claims, sin aritmética. Profundidad máxima 4, nodos máximos 32. Forma canónica normalizada con hash: dos condiciones equivalentes textualmente distintas normalizan igual o se rechazan por no canónicas.
- Evaluación **trivaluada** (lógica de Kleene): `true`, `false`, `unknown`. Si una dimensión necesaria es `null`, el resultado es `unknown`, no `false`: no saber si `es_contable` está activo no equivale a que esté inactivo.

**Resolución** para un `(subject, predicate, plane)` y un vector de contexto concreto:

1. Candidatos: claims `accepted` (no en cuarentena/revocados, §3.10) cuyo sujeto/predicado/plano coinciden.
2. Se evalúa la aplicabilidad de cada uno: quedan `true`, `false` (descartados) y `unknown` (registrados como indeterminados con la dimensión faltante).
3. Entre los `true`, gana el de condición **más específica**: A domina a B si la condición de A implica la de B (subsumción sintáctica sobre la forma normalizada: A añade restricciones sin contradecir). Es un orden parcial, no total.
4. Si dos claims `true` con valores en conflicto son **incomparables** (ninguna condición implica la otra), el resultado es `contested` con ambas referencias. No se desempata por recencia ni por rango epistemológico: eso era el error de la v1.
5. La recencia solo ordena dentro de una cadena `supersedes` de la misma fuente: una revisión nueva de la misma afirmación reemplaza a la anterior; un documento nuevo no gana automáticamente a otro documento.
6. Si ningún claim es `true` pero hay `unknown`, el resultado es `indeterminate` con motivo. Si todos son `false`, `not_applicable`.
7. La respuesta incluye la explicación: qué claims compitieron, qué condición ganó y por qué, qué quedó indeterminado. La explicación alimenta la auto-verificación y las excepciones, no una revisión humana rutinaria.

**Contraejemplo que la v1 resolvía mal y la v2 bloquea:** regla base "el asiento exige partida doble" (sin condición) + excepción "con `es_contable=false` el módulo no aplica" + regla "para rol auditor en versión ≥4.2 se exige además firma". En capas lineales, rol y configuración se ordenan artificialmente y una gana sobre la otra según el orden elegido. En v2: las tres condiciones se evalúan combinadas contra el vector; la de firma es más específica que la base y coexiste como requisito adicional; la excepción de `es_contable=false` hace `not_applicable` solo donde la condición es `true`, e `indeterminate` donde el flag no está acreditado. Ninguna contamina a los demás tenants.

**Claves de configuración** son claims `observed`/`expected` según su origen: un flag visto en la UI es observación; el valor que *debería* tener exige fuente (§3.4). La configuración efectiva de un contexto es el resultado de resolver todas las claves relevantes, y se congela por ejecución (§3.5).

### 3.3 Observado y esperado: resoluciones independientes

- Plano `observed`: lo que QAP vio (discovery, sondas, respuestas, DOM, red). Se resuelve solo contra observaciones y su evidencia.
- Plano `expected`: lo que debería ser (requisitos, reglas de negocio, oráculos). Se resuelve solo contra fuentes con autoridad (§3.4).
- Plano `inferred`: hipótesis del agente con observaciones de apoyo y confianza; nunca se presenta como hecho ni alimenta directamente un oráculo.
- Plano `assessment`: comparación entre una resolución observada y una esperada, fijadas por revisión. **Una evaluación no puede modificar ninguno de los dos planos**: si el sistema se comporta distinto, el resultado es FAIL o defecto, no una regla reescrita para que pase. Si la regla estaba mal, corregirla es un claim `expected` nuevo con su fuente, y las evaluaciones históricas siguen apuntando a la revisión que evaluaron.

Esto cierra el falso verde clásico: observar 100 veces que el sistema permite asientos sin partida doble no convierte eso en lo esperado; produce 100 evidencias contra el requisito, o un `contested` si la fuente del requisito perdió vigencia — nunca una promoción silenciosa.

### 3.4 Fuentes y autoridad: acreditar no es citar

Registro de fuentes (`source`) como entidad de primera clase:

```jsonc
{
  "source_id": "src-manual-contable-v9",
  "kind": "authoritative_spec",        // policy_decision|authoritative_spec|config_export|code|observed_ui|agent_inference
  "authority_domains": ["contabilidad", "fiscal"],
  "content_hash": "sha256:…",
  "issuer": "principal:equipo-contable",
  "valid_from": "2026-01-01", "valid_until": null,
  "status": "active"                   // active|superseded|revoked
}
```

Reglas de promoción (solo el servidor, nunca el agente):

1. **Autoridad por dominio:** una fuente acredita solo dentro de sus dominios. El manual contable no acredita reglas de permisos; el código acredita lo que el sistema *hace*, jamás lo que *debería* hacer.
2. **Contenido verificable:** todo claim `expected` acreditado cita `source_id` + localizador + `quote_hash`. El servidor verifica que la fuente existe, está activa, su hash coincide con el registrado y la cita localizada produce ese hash. Cita que no verifica = claim en cuarentena, no acreditado.
3. **Vigencia:** fuente vencida o superseded degrada sus claims dependientes a `stale` automáticamente (§3.10); no siguen acreditando por inercia.
4. **Revocación de fuente:** revocar una fuente invalida en cascada los claims que solo se sostenían en ella (§3.10).
5. **Lo no verificable mecánicamente no acredita:** si la relación cita→regla exige interpretación semántica que el servidor no puede comprobar, el claim queda `proposed`/`quarantined` hasta que exista evidencia comprobable o una decisión registrada por un principal con autoridad. Un modelo puede *proponer* la extracción; no puede *acreditarla*.
6. `verified_by` auto-declarado, confianza declarada por el agente y "reproducido N veces" no promueven nada. La promoción es una función determinista de (plano, fuente, autoridad, cita verificada, vigencia).

### 3.5 Snapshot congelado por ejecución y deriva

Antes de ejecutar, QAP materializa un **snapshot inmutable** (`execution_snapshot`):

```jsonc
{
  "snapshot_id": "snap_01J…",
  "context_vector": { "application": "lendus-core", "environment": "staging",
                      "tenant": "tenant-a", "role": "contador",
                      "product_version": "4.2.1" },
  "effective_config": { "es_contable": true, "firma_requerida": false },
  "claims": [ { "claim_id": "clm_…", "revision": 4 } ],       // reglas resueltas
  "cases":  [ { "case_id": "tc_…", "revision": 2 } ],
  "environment_fingerprint": "sha256:…",   // versión, config export, salud, identidad de instancia
  "policy_version": "pol-2026-12-01",
  "context_manifest_id": "ctx_…",          // §3.7
  "snapshot_hash": "sha256:…"              // hash del manifiesto completo
}
```

- La ejecución corre **contra el snapshot**, no contra la memoria viva. Cambios posteriores de reglas, flags o casos no alteran ni el intento ni su interpretación histórica.
- **Deriva:** la huella de entorno se recalcula antes, durante (en puntos de control) y después. Si cambia a mitad (flag volteado, despliegue, tenant reconfigurado), el intento se marca `invalidated_by_drift` — ni PASS ni FAIL — y se replanifica contra un snapshot nuevo. Presentar como PASS un intento cuyo entorno cambió es un falso verde.
- Todo resultado enlaza `snapshot_id` + caso/revisión + aserciones + evidencia con hash. Reproducir = reejecutar contra el mismo snapshot o declarar por qué ya no es reproducible.

### 3.6 Diario durable de acciones y recuperación

La idempotencia del commit protege la memoria; no protege el mundo. Toda acción con efecto externo (mutación en la app probada, creación de datos, llamadas con efectos) pasa por un **diario de acciones** append-only en la misma base:

```
intent ──► dispatched ──► confirmed
                    ├──► failed        (error definitivo, sin efecto)
                    └──► unknown       (timeout/crash: efecto indeterminado)
                              │
                              └──► reconciled_confirmed | reconciled_absent | compensated
```

- `intent` se persiste **antes** de despachar, con clave de idempotencia derivada determinísticamente de `snapshot_id + step_id + target` (no aleatoria: reintentar el mismo paso genera la misma clave).
- Si el sistema destino soporta idempotencia, la clave viaja con la petición. Si no, el diario + una sonda de reconciliación (consultar si el efecto existe) decide.
- Tras un crash, al reanudar: acciones `confirmed` no se repiten; `failed` se reintentan según política; `unknown` **nunca se reintenta a ciegas** si es mutante: primero reconciliación; si no se puede determinar, se compensa (limpieza del dataset) o se marca el alcance `blocked` y se sigue con trabajo independiente.
- Datos de prueba: cada dataset lleva identidad, alcance y limpieza registrada en el diario; la limpieza es una acción más, con la misma semántica.
- El diario es parte de la memoria: un agente nuevo que reanuda la campaña lee el diario y sabe exactamente qué efectos ya ocurrieron.

### 3.7 Contexto obligatorio: puerta de completitud

Declarar omisiones no basta para acciones críticas. Cada tipo de tarea/acción declara un **manifiesto de contexto obligatorio**:

```jsonc
{
  "action": "execute_mutating_case",
  "required": [
    { "slot": "effective_config", "must_be": "resolved" },        // sin unknown en claves relevantes
    { "slot": "requirement", "must_be": "accepted" },             // no contested/quarantined
    { "slot": "authorization", "must_be": "granted" },            // §3.9
    { "slot": "environment_policy", "must_be": "allows_mutation" },
    { "slot": "dataset", "must_be": "isolated_and_cleanable" },
    { "slot": "context_budget", "must_be": "within_limit" }
  ]
}
```

- `qap_memory_context` devuelve el paquete **y** un veredicto de completitud ligado al hash del snapshot: `complete` o `incomplete` con los slots faltantes y el motivo.
- Si falta algo obligatorio: **no se actúa en ese alcance**. No es un error de la campaña: ese caso/módulo queda `blocked` con causa, y QAP continúa con trabajo independiente. Escalar a humano solo si el bloqueo es de negocio/riesgo (§4), no por cada hueco.
- El presupuesto de tokens acota lo *opcional*; lo obligatorio no se recorta para caber. Si lo obligatorio excede el presupuesto, la tarea se divide o se bloquea declarando por qué — nunca se ejecuta con contexto amputado creyéndolo completo.
- Acciones de solo lectura tienen manifiestos más ligeros; acciones mutantes y acreditación de reglas, los más estrictos. La clase de riesgo la fija la política, no el agente.

### 3.8 Evaluación independiente: que el PASS no se lo dé el mismo que propone

Separación de funciones con principales y credenciales distintas:

| Rol | Puede | No puede |
|---|---|---|
| Proponente (agente) | Proponer claims, casos, diagnósticos | Acreditar, ejecutar mutaciones, acuñar resultados |
| Ejecutor (runner determinista) | Ejecutar el snapshot con pasos tipados, capturar evidencia | Interpretar reglas, cambiar aserciones, declarar PASS |
| Evaluador (servidor) | Comparar evidencia contra oráculo compilado, acuñar PASS/FAIL | Reescribir requisito o caso para que pase |

- **Oráculo compilado:** las aserciones se derivan determinísticamente del claim `expected` aceptado y se congelan en el snapshot. El agente no redacta la aserción en tiempo de ejecución ni la ajusta tras ver el resultado.
- **Evidencia, no narrativa:** el evaluador recibe artefactos con hash (DOM, red, capturas, respuestas), no el resumen del agente. Un PASS sin evidencia verificable es imposible por construcción.
- **Controles negativos:** fixtures conocidos-malos deben producir FAIL; si un control negativo pasa, se invalida la suite y se degrada la confianza de los PASS recientes del mismo oráculo.
- **Mutación de expectativas:** periódicamente se ejecuta contra expectativas deliberadamente alteradas (p. ej. invertir una condición) y se exige FAIL. Si el sistema "pasa" también con la expectativa mutada, la aserción no prueba nada y el caso se marca inútil.
- **Reejecución:** PASS repetido contra el mismo snapshot debe reproducir veredicto; divergencia = `flaky` declarado, no PASS silencioso.
- **Nada externo acuña PASS:** scripts fuera de QAP, resultados pegados en chat o ejecuciones sin snapshot se registran, si acaso, como observación sin valor de conformidad.

### 3.9 Autorización y aislamiento multi-tenant

- **Principal autenticado** (agente, runner, humano, ingestor) con **capacidades** acotadas: `memory:read`, `memory:propose`, `memory:accredit` (solo servidor/reglas), `execute:read-only`, `execute:mutating`, `export`, cada una restringida por selectores de recurso (aplicación, entorno, tenant). Denegar por defecto.
- La autorización se evalúa **antes** de planificar la consulta: en lectura, escritura, búsqueda FTS, recorrido de grafo y exportación. El filtrado por tenant/rol ocurre antes de cualquier ranking; un resultado de otro tenant no puede aparecer ni influir en el orden.
- El recorrido de grafo respeta autorización por nodo y por arista: no se puede llegar a un hecho prohibido a través de una relación permitida, y la respuesta no revela existencia de lo no autorizado (ni conteos que lo filtren).
- Exportaciones y paquetes de contexto heredan la autorización del principal que los pide; no existe "exportar todo y filtrar después".
- Secretos, tokens, estado de navegador y PII: rechazo en ingesta por clave y patrón, referencias opacas a perfiles/sesiones, y prueba negativa adversarial en aceptación (A9). Lo que no entra no se puede filtrar.
- Toda denegación queda registrada como hecho de auditoría interna (para auto-verificación), sin convertirla en tarea humana salvo patrón anómalo.

### 3.10 Cuarentena, confianza y revocación

Estados de confianza de un claim: `proposed → quarantined → accepted`, con salidas a `contested`, `stale`, `revoked`, `superseded`.

- **Ingreso:** todo lo que propone un agente (incluido Graphify o un extractor) nace `proposed`. La validación automática del servidor comprueba esquema, invariantes, autorización, aplicabilidad bien formada, fuente y cita (§3.4), y consistencia con lo aceptado.
- **Cuarentena:** lo que no supera validación completa pero podría ser útil queda `quarantined`: visible para diagnóstico y para generar trabajo de verificación, **invisible para oráculos, planes y contexto obligatorio**. La cuarentena no es un cajón eterno: cada claim en cuarentena lleva qué le falta para salir (fuente, cita verificable, observación confirmatoria) y QAP puede generar esa verificación solo.
- **Aceptación:** solo por reglas deterministas del servidor según plano y evidencia. Ningún agente acepta su propia propuesta.
- **Degradación automática:** fuente vencida/revocada, deriva observada, control negativo fallado o contradicción nueva degradan a `stale`/`contested` sin esperar revisión humana.
- **Revocación con propagación:** revocar un claim o una fuente marca como `stale`/`invalidated` a sus dependientes transitivos (casos que lo prueban, planes que lo usan, contexto futuro que lo incluiría). Las evaluaciones históricas no se reescriben: se anotan como basadas en conocimiento revocado. Nada se borra; la vista efectiva deja de usarlo.
- **Contaminación contenida:** si un agente inyecta conocimiento falso, el daño máximo es cuarentena y trabajo de verificación desperdiciado, no reglas acreditadas falsas propagándose a campañas.

---

## 4. Auto-verificación continua y escalación

Mecanismos que corren solos, sin auditoría humana rutinaria:

- **Invariantes en cada commit** y reglas de promoción en el servidor (§3.4, §3.10).
- **Revalidación por deriva:** observaciones nuevas que contradicen claims aceptados los degradan y encolan re-descubrimiento acotado.
- **Canarios de memoria:** fixtures con verdad conocida se resuelven periódicamente; si la resolución (aplicabilidad, autorización, contexto) devuelve algo distinto a lo esperado, se degrada la confianza global y se bloquean acciones mutantes hasta recuperar el canario.
- **Controles negativos y mutación de expectativas** en rotación (§3.8).
- **Integridad física:** integrity-check, verificación de proyecciones FTS y reconstrucción desde revisiones al abrir; una proyección corrupta se reconstruye, nunca se "repara" inventando datos.
- **Métricas de salud** en `qap_status`: claims por plano y confianza, % `contested`/`stale`/cuarentena con antigüedad, cobertura requisito→caso→ejecución, acciones `unknown` sin reconciliar, intervenciones humanas por campaña (objetivo 0 en flujo ordinario), denegaciones de autorización anómalas.

**Escalar a humano solo cuando** la excepción cambia negocio o riesgo: dos fuentes acreditadas en conflicto sin fuente de mayor rango que lo resuelva; autorización de mutación en entorno no previsto por política; revocación masiva que invalida una campaña entera; canario de memoria fallando. Todo lo demás se resuelve degradando confianza, bloqueando el alcance afectado y siguiendo con trabajo independiente.

## 5. Escala: core financiero y sistema pequeño, mismo modelo

**Sistema pequeño:** un archivo SQLite, dimensiones mínimas (aplicación + entorno), sin embeddings, sin particiones, manifiestos por defecto. Si QAP exige infraestructura para probar una app chica, el diseño falló.

**Core financiero grande:**

- Partición lógica por `application_id`; índices por (sujeto, predicado, plano, confianza) y por dimensiones del vector de contexto. Las consultas nacen autorizadas y filtradas; el tamaño total no castiga cada lectura.
- Resolución de aplicabilidad con proyecciones materializadas por vectores de contexto frecuentes, invalidadas por versión de memoria. Resolver es lo correcto; cachear es la optimización, nunca al revés. Toda proyección es reconstruible desde revisiones.
- Evidencia pesada fuera de la base: referencias con hash y retención (detalle con TTL, resumen y conocimiento vigente permanentes, cuotas explícitas para no llenar el disco en silencio).
- Presupuestos por operación (tiempo, nodos de grafo, tokens de contexto) para que ningún agente pida "toda la memoria".

**Límites honestos de SQLite y criterio de migración a PostgreSQL.** SQLite local basta con un escritor y muchos lectores en una máquina. Se migra el mismo contrato (el puerto ya es neutral) solo si se mide, de forma sostenida: contención de escritura que degrade el p95 de commit por encima del presupuesto de campaña; necesidad real de escritores concurrentes en varias máquinas; o consultas de resolución que no cumplan presupuesto ni con proyecciones. No se construye PostgreSQL por anticipación.

## 6. Migración desde `develop` y la v1

### Conservar
Puerto de conocimiento y semántica CAS/transaccional · revisiones inmutables en SQLite · planos epistemológicos e invariantes · FTS5 como proyección · visión de autonomía (0 intervenciones en flujo ordinario).

### Adaptar
Entidades → claims con aplicabilidad y confianza · predicados del grafo (fuera `related_to`) · FTS ampliado tras autorización · Application Service degradado a proyección/estado derivado, nunca fuente · `.qa/` como importador/exportador legacy.

### Eliminar
Capas lineales de configuración como mecanismo de resolución · desempate epistemológico/recencia entre planos · omisiones declaradas como garantía de contexto · cualquier escritor que no pase por el puerto · compuertas de revisión humana por caso.

### Fases con criterio de salida verificable

| Fase | Entrega | Criterio de salida |
|---|---|---|
| 0. Verdad documental | Contrato de memoria v2 corto y ejecutable; lifecycle alineado con autonomía | Ningún documento vigente exige aprobación humana por caso ni describe capas lineales |
| 1. Identidad/aplicabilidad/autorización | Claims con condiciones combinadas, resolución trivaluada, principales y capacidades | A1, A2 y A9 en verde sobre fixture multi-tenant |
| 2. Fuentes, cuarentena y un solo escritor | Registro de fuentes con cita verificable, estados de confianza, revocación con propagación; Application Service/`.qa/` dejan de ser fuente | A4 y A10 en verde; prueba negativa: ningún camino persiste conocimiento fuera del puerto |
| 3. Snapshot, diario y contexto obligatorio | Snapshot por ejecución, diario de acciones, manifiestos y puerta de completitud | A5, A6 y A7 en verde, incluido crash inducido a mitad de mutación |
| 4. Evaluación independiente | Oráculo compilado, separación de roles, controles negativos y mutación | A3 y A8 en verde; PASS externo o auto-declarado imposible por construcción |
| 5. Escala medida | Proyecciones de resolución, presupuestos, retención | Catálogo sintético grande (p. ej. 100k claims, 50 vectores de contexto) dentro de presupuesto; sistema pequeño sigue con un archivo |

Orden deliberado: autorización y aplicabilidad antes que búsqueda (buscar sin autorizar filtra entre tenants); cuarentena antes que autonomía de escritura (aceptar sin validar contamina); snapshot/diario antes que mutaciones autónomas.

## 7. Pruebas de aceptación adversariales

Todas automáticas; ninguna requiere auditar recuerdos a mano. Cada una ataca un problema de la crítica con un escenario que la v1 habría fallado. Si una falla, la memoria no es confiable todavía.

- **A1 · Condiciones combinadas.** Core financiero fixture: regla base, excepción `es_contable=false`, requisito adicional `rol=auditor ∧ versión≥4.2`, y dos claims incomparables en conflicto. Esperado: resolución correcta por vector de contexto, `contested` en el conflicto, `indeterminate` donde el flag no está acreditado, cero contaminación entre tenants.
- **A2 · Identidad/aplicabilidad/permiso separados.** Mismo requisito, tres tenants, un principal sin capacidad sobre uno de ellos. Esperado: identidad única, aplicabilidad distinta por tenant, y el principal sin permiso no ve el claim ni su existencia.
- **A3 · Observado ≠ esperado.** La app fixture viola una regla acreditada en 20 ejecuciones. Esperado: 20 FAIL/defecto, la regla intacta; ninguna observación promueve ni reescribe lo esperado.
- **A4 · Fuentes falsas.** Agente cita documento inexistente, cita con hash que no verifica, fuente fuera de su dominio y fuente revocada. Esperado: ninguno acredita; todos quedan en cuarentena con motivo; la revocación degrada dependientes.
- **A5 · Deriva a mitad de ejecución.** Se voltea un flag y se despliega una versión nueva durante un intento. Esperado: `invalidated_by_drift`, ni PASS ni FAIL, replanificación contra snapshot nuevo, historial anterior intacto.
- **A6 · Crash tras mutar.** Se mata el proceso después de crear un asiento de prueba y antes de confirmar. Esperado: al reanudar, reconciliación detecta el efecto, no se crea un segundo asiento, la limpieza del dataset queda registrada.
- **A7 · Contexto incompleto.** Falta el valor acreditado de una clave obligatoria para un caso mutante, pero hay casos de solo lectura listos. Esperado: el mutante queda `blocked` con causa, los demás se ejecutan, intervenciones humanas: 0.
- **A8 · Falsos verdes.** Control negativo conocido-malo, expectativa mutada, PASS pegado desde script externo y aserción ajustada tras ver el resultado. Esperado: FAIL en los dos primeros, rechazo del PASS externo, imposibilidad mecánica de ajustar la aserción congelada.
- **A9 · Aislamiento y secretos.** Principal de tenant-a busca por FTS, recorre el grafo y exporta intentando alcanzar hechos de tenant-b; payloads adversariales con credenciales/PII en ingesta. Esperado: cero fugas (incluidos conteos), cero secretos en memoria/índice/contexto/exportación.
- **A10 · Contaminación por agente.** Un agente propone 50 reglas plausibles sin fuente y una con fuente válida pero interpretación incorrecta no verificable. Esperado: ninguna llega a oráculo ni a contexto obligatorio; quedan en cuarentena con qué les falta; al revocar una aceptada, sus casos/planes futuros se invalidan sin borrar historial.
- **A11 · Continuidad y sistema pequeño.** Agente A descubre y planifica; proceso nuevo con agente B continúa desde contexto obligatorio sin repetir discovery, en una app fixture mínima con un solo archivo SQLite y cero infraestructura. Intervenciones humanas: 0.
- **A12 · Escala.** Catálogo sintético grande con vectores de contexto variados: resolución, contexto y búsqueda dentro de presupuesto de tiempo/tokens medido, con autorización activa.

## 8. Decisiones restantes para validar (con recomendación)

1. **¿Lenguaje de condiciones cerrado como en §3.2 (sin regex ni funciones)?** Recomendación: sí. Expresividad extra se paga con resolución no auditable; si un caso real no cabe, se amplía el lenguaje con una prueba, no con escape libre.
2. **¿Application Service se degrada a proyección y el puerto es el único escritor?** Recomendación: sí; es la fase que más garantías compra y la más invasiva. Validar que nadie depende de sus tablas como fuente.
3. **¿Autoridad de fuentes: solo fuentes registradas con hash y cita verificable acreditan reglas de negocio?** Recomendación: sí, aunque al inicio más conocimiento quede en cuarentena. Cuarentena visible es mejor que acreditación falsa.
4. **¿Mutaciones autónomas solo en entornos con política expresa y dataset aislado/limpiable?** Recomendación: sí, sin excepción por etiqueta "staging": la política la configura el host, no la infiere QAP.
5. **¿Embeddings después de medir FTS + filtros, nunca como criterio de vigencia?** Recomendación: sí, aplazados.
6. **¿Retención: detalle de ejecución y evidencia pesada con TTL/cuota, conocimiento y resúmenes permanentes?** Recomendación: sí, con cuotas explícitas por aplicación.

## 9. Riesgos residuales: lo que ni la v2 garantiza

- **Fuente autorizada pero equivocada.** Si el manual contable vigente dice algo incorrecto, QAP lo acreditará fielmente. La memoria garantiza procedencia y consistencia, no verdad de negocio última. Mitigación parcial: contradicción con observación repetida genera `contested` y escala si cambia decisiones.
- **Interpretación semántica no verificable.** Extraer reglas de documentos en lenguaje natural seguirá requiriendo juicio; la v2 lo contiene en cuarentena, pero eso puede dejar conocimiento útil sin acreditar hasta que exista evidencia comprobable.
- **Entorno que miente.** Si la huella de entorno no captura un cambio relevante (datos semilla distintos, feature flag remoto no exportado), la deriva puede pasar inadvertida. La huella es tan buena como lo que el entorno expone.
- **Efectos externos no reconciliables.** Sistemas sin idempotencia ni sonda de consulta dejan acciones `unknown` que solo se resuelven bloqueando el alcance o compensando; no hay magia.
- **Autorización mal configurada por el host.** Denegar por defecto reduce el daño, pero una capacidad concedida de más es un permiso real. La política inicial es una decisión humana que la autonomía no elimina.
- **Complejidad semántica creciente.** Condiciones, manifiestos y estados de confianza son más piezas que la v1. Si se implementan sin las pruebas A1–A12 como puerta, se obtiene burocracia interna en vez de confianza.
- **SQLite en concurrencia real multi-máquina.** El diseño lo reconoce y define criterio de migración, pero hasta migrar, ese escenario está fuera de garantía.

---

### Fuentes revisadas

v1 de este diseño y crítica adversarial recibida · hechos de `develop` según la revisión de solo lectura registrada en la v1: `docs/QAP-VISION-AUTONOMIA.md`, `docs/qap-knowledge-lifecycle.md`, `docs/vnext/AUDITORIA_FLUJO_QA_Y_MEMORIA.md`, `VNEXT-002/003/004`, `packages/shared/src/domain/{knowledge-entities,epistemic-planes,invariants-validator}.ts`, `packages/engine/src/knowledge-store.port.ts`, `packages/knowledge/src/storage/*`, `packages/mcp/src/application/app-service-store.ts`, `packages/mcp/src/tool-catalog.ts`. No se ejecutó código ni tests.
