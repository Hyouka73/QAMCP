# QAP — Diseño final de memoria autónoma

**Versión para validación · 2026-12-08 · Rama revisada: `develop` de Hyouka73/QAMCP**

> Alcance de esta revisión: lectura de documentación y código de `develop`. No se ejecutó código del repositorio ni se corrieron tests; las afirmaciones sobre lo existente citan archivos. Todo lo demás es propuesta.

## La idea en una frase

La memoria de QAP debe ser un **grafo tipado de hechos versionados, guardado transaccionalmente en SQLite (local) con un puerto portable, que resuelve una vista efectiva por alcance/configuración y entrega paquetes de contexto pequeños y exactos a cada agente** — sin que ningún humano tenga que auditarla en la operación normal.

No es una carpeta de notas, no es una red neuronal y no es un buscador semántico. Esas tres cosas pueden existir encima como vistas o índices, pero ninguna puede ser la fuente de verdad.

---

## 1. Veredicto: qué hay hoy

### Lo que ya sirve (verificado en código)

La base es mejor de lo que sugiere el estado general del proyecto. En `develop` ya existe el esqueleto correcto:

- **Puerto de conocimiento con semántica seria.** `packages/engine/src/knowledge-store.port.ts` define `get / query / history / commit`, con commit transaccional todo-o-nada (1–100 escrituras), concurrencia optimista por `expected_revision` (CAS), sin upsert ciego, sin borrado, sin mutar revisiones anteriores. Observaciones y evaluaciones son hechos append-only: corregir es crear un hecho nuevo y relacionarlo.
- **Revisiones inmutables en SQLite.** `packages/knowledge/src/storage/knowledge-sqlite-schema.ts` guarda `knowledge_revisions` (JSON de entidad + procedencia) y `knowledge_links` (enlaces fijados a revisión exacta, con FKs compuestas), con triggers que prohíben `UPDATE`/`DELETE`, exigen revisiones consecutivas y sellan los enlaces al commit. El adaptador (`sqlite-knowledge-adapter.ts`) usa WAL + `synchronous=FULL` y `BEGIN IMMEDIATE`.
- **Planos epistemológicos.** `packages/shared/src/domain/epistemic-planes.ts` separa observación, inferencia, requisito esperado y evaluación de conformidad, con procedencia tipada. El validador de invariantes (`invariants-validator.ts`) ya prohíbe que una sonda o el crawler promueva una regla de negocio a `confirmed`, y que `legacy_manual_edit` tenga certeza absoluta. Esto es exactamente la defensa contra falsos verdes.
- **Entidades de dominio razonables.** Módulo, vista, objetivo de acción, flujo, defecto, evidencia multimodal (`knowledge-entities.ts`, `contextual-dimensions.ts`), con `superseded_by` e historial.
- **FTS5 funcionando como proyección.** El esquema v2 añade búsqueda léxica sobre objetivos de acción con proyección reconstruible e integrity-check al reabrir (`VNEXT-004_FTS5_SEARCH.md`). El patrón "índice desechable derivado de revisiones" es el correcto.
- **La visión y las decisiones ya apuntan bien.** `docs/QAP-VISION-AUTONOMIA.md` exige 0 intervenciones humanas en el flujo ordinario y distinguir observado/inferido/acreditado/indeterminado/evaluado. El acta D05 (`docs/qap-architecture/acta-decisiones.md`) pide continuidad entre agentes sin cargar todo el contexto. La especificación consolidada ya nombra `ScopeIdentity` y `ContextSnapshot` acotado con procedencia y omisiones.

### Lo que falta (verificado)

1. **No hay resolución por alcance ni por configuración.** El puerto solo conoce `application_id` como frontera; el trace lleva `environment_id`/`role_id` opcionales. No existen como ciudadanos de primera clase instancia, tenant, versión, variante ni revisión de configuración, y no hay ninguna regla de precedencia base → capas → excepciones. Para un core financiero configurable, este es *el* hueco central: hoy la misma funcionalidad bajo dos configuraciones no tiene representación.
2. **No hay consulta de memoria ni paquete de contexto.** `query` solo filtra por tipo y por referencia saliente. El catálogo MCP (`packages/mcp/src/tool-catalog.ts`, 20 herramientas) no tiene ninguna herramienta de búsqueda de memoria. La propia auditoría interna lo reconoce: falta reunir decisiones, fuentes, casos, resultados y pendientes (`docs/vnext/AUDITORIA_FLUJO_QA_Y_MEMORIA.md`). Un agente nuevo no puede preguntar "¿qué sé de este módulo en este alcance?" sin recorrer stores a mano.
3. **El grafo es casi decorativo.** `KnowledgeRelation` solo admite 5 predicados (`depends_on`, `supports`, `contradicts`, `navigates_to`, `related_to`), y `related_to` no significa nada verificable. Faltan los predicados que hacen útil la memoria: `tests`, `evaluates`, `derived_from`, `supersedes`, `invalidates`, `applies_in`, `configured_by`, `observed_in`. El `DependencyGraphResolver` existente ordena ejecución de casos; no es un grafo de conocimiento consultable. `IndexManager`/`HistoryManager` son legacy basados en archivos.
4. **La memoria está partida en varios stores sin un solo escritor.** Knowledge SQLite, Application Service SQLite (`packages/mcp/src/application/app-service-store.ts`: proyectos, campañas, casos, ejecuciones, reglas con alcance, decisiones de confirmación…), `FileSystemStorage` con YAML en `.qa/`, más stores de reporter/runner. La auditoría documenta las consecuencias: aprobaciones persistidas antes de materializar artefactos, resultados asociados a la revisión actual en vez de la congelada, `plan.json` calculado distinto en CLI y MCP. Mientras haya varios escritores, ninguna garantía de la memoria es real.
5. **Entidades incompletas y con alias.** El puerto no incluye caso de prueba, plan, ejecución ni defecto como entidades de conocimiento (viven en Application Service), así que la trazabilidad regla → caso → ejecución → evidencia cruza stores. Y el modelo arrastra campos duplicados (`confidence`/`confidence_score`, `status`/`validation_status`, `source`/`provenance`) que obligan a cada lector a adivinar cuál manda.
6. **FTS solo cubre selectores.** Reglas, decisiones, fuentes y defectos no son buscables léxicamente.
7. **Contradicción documental viva.** `qap-knowledge-lifecycle.md` conserva compuertas de revisión humana por caso que la visión de autonomía ya derogó. Si un agente lee ese documento, aprende el comportamiento equivocado.

### Lo que sobra

- `related_to` como predicado (relación sin semántica = ruido).
- Los alias duplicados de campos.
- `IndexManager`/`HistoryManager`/`FileSystemStorage` como memoria (pueden quedar como importador/exportador legacy, no como fuente).
- La gobernanza documental desproporcionada alrededor de la memoria: cientos de documentos de actas y contravalidaciones para un contrato que debería caber en pocas páginas ejecutables. La memoria no necesita más documentos; necesita un contrato de consulta y pruebas de aceptación.

**Veredicto:** no hay que tirar la base ni inventar una tecnología nueva. Hay que completar tres cosas —alcance/configuración, consulta/paquete de contexto, un solo escritor— y borrar lo que compite con ellas.

---

## 2. Principios de diseño

Derivados directamente de lo que se pidió:

1. **Autonomía = nadie audita a mano.** La trazabilidad existe para que QAP se auto-verifique y para investigar excepciones, no para que una persona revise recuerdos. Si una garantía requiere ojos humanos rutinarios, no es una garantía: es una tarea.
2. **Memoria nativa de máquina.** No necesita ser legible por humanos. Debe ser trivial de leer y modificar *para QAP*: entidades tipadas, IDs estables, operaciones validadas. La vista humana se genera; nunca manda.
3. **Modificar sin romper = operaciones, no edición.** Nadie edita la memoria; se aplican transacciones que crean revisiones nuevas. Si una operación viola un invariante, se rechaza entera. No existe estado intermedio corrupto.
4. **Nunca inventar verdad.** Observado ≠ inferido ≠ acreditado ≠ evaluado. Ninguna promoción epistemológica automática sin la evidencia que la clase exige. Lo indeterminado se declara y el trabajo sigue por otro lado.
5. **Configuración como capas, no como copias.** Una base común + diferencias por alcance. Consultar es resolver la vista efectiva, no elegir entre duplicados divergentes.
6. **Leer poco y exacto.** Ningún agente carga "la memoria"; recibe un paquete de contexto acotado, con omisiones declaradas. El coste de contexto es un presupuesto, no un accidente.
7. **Un solo escritor, una sola verdad.** Todo lo que es conocimiento entra por el mismo puerto transaccional. Índices, vistas y exportaciones son proyecciones reconstruibles.
8. **Simple por defecto, escala sin cambiar de modelo.** Un sistema pequeño usa el mismo esquema con una sola capa de alcance. Un core financiero añade capas, particiones e índices, no otro diseño.
9. **Secretos fuera.** La memoria guarda referencias opacas a perfiles/sesiones, jamás credenciales, tokens ni estado de navegador.
10. **Confianza medida, no declarada.** La autonomía se gana con pruebas de aceptación automáticas (sección 6), no con afirmaciones en documentos.

---

## 3. Arquitectura propuesta

### 3.1 Modelo de datos

Se conserva el patrón actual —entidad tipada + revisión inmutable + trace de procedencia + enlaces fijados a revisión— y se completa el catálogo. Todo registro tiene: `application_id`, `kind`, `id` estable, `revision`, `entity` (JSON tipado por kind), `trace` (fuente, autor, fecha, motivo, evidencia), `references` (enlaces resueltos y fijados al commit) y un **alcance** (sección 3.2).

**Entidades (kinds):**

| Grupo | Kinds |
|---|---|
| Alcance | `application`, `instance`, `environment`, `tenant`, `role`, `config_revision` |
| Estructura observada | `module`, `view`, `action_target`, `flow` |
| Conocimiento | `observation`, `inference`, `requirement` (reglas de negocio incluidas), `source` (documento/fuente acreditada), `decision` |
| QA | `test_case`, `plan`, `execution_attempt`, `assessment`, `defect`, `evidence` |
| Grafo | `relation` |

Cambios respecto a hoy: entran `instance`, `tenant`, `config_revision`, `source`, `decision`, `test_case`, `plan`, `execution_attempt` al puerto de conocimiento (hoy repartidos en Application Service); salen los alias duplicados (un solo nombre por concepto: `validation_status`, `provenance`, `confidence`).

**Relaciones tipadas** (sustituyen a los 5 predicados actuales; sin `related_to`):

`depends_on` · `navigates_to` · `contains` · `observed_in` · `derived_from` · `supports` · `contradicts` · `supersedes` · `invalidates` · `tests` (caso → requisito) · `evaluates` (evaluación → requisito) · `produced` (ejecución → evidencia/defecto) · `applies_in` (entidad → alcance/configuración) · `configured_by` (comportamiento → clave de configuración) · `decided_in` (decisión → fuente/sesión)

Cada relación es una entidad versionada con su propio trace: quién la afirmó, con qué evidencia y en qué alcance vale. Una relación inferida por un agente y una acreditada por fuente no pesan igual, y el modelo lo sabe.

**Epistemología (se conserva y se endurece):** cuatro planos —observación, inferencia, requisito, evaluación— más dos estados transversales: `contested` (hay evidencia en contra sin resolver) y `stale` (la evidencia que lo sostenía cambió). Reglas duras, ya parcialmente en el validador:

- Una observación nunca promueve un requisito a acreditado.
- Una inferencia nunca se presenta como hecho; lleva confianza calibrada y observaciones de apoyo.
- Un requisito acreditado exige fuente suficiente (documento autoritativo, especificación, decisión registrada). `verified_by` declarado por el agente no acredita nada.
- Una evaluación apunta a la revisión exacta del requisito y del caso que evaluó, para siempre.

### 3.2 Alcance y resolución de múltiples configuraciones

Este es el corazón del diseño para un core financiero.

**Alcance (ScopeIdentity):** toda entidad y relación declara en qué alcance vale:

```json
{
  "application_id": "lendus-core",
  "instance_id": "mx-prod-qa",
  "environment_id": "staging",
  "tenant_id": "tenant-a",
  "role_id": "contador",
  "product_version": "4.2.x",
  "config_revision": "cfg-2026-11-30",
  "variant": "ui-nueva"
}
```

Dimensiones desconocidas se declaran `null` = "sin acreditar", nunca se asumen. Una observación hecha como rol A no acredita nada sobre el rol B.

**Capas de configuración:** el conocimiento no se duplica por variante; se declara en la capa más general donde es verdad y se exceptúa donde difiere:

```
base de aplicación
  └─ instancia / entorno
       └─ tenant
            └─ rol / perfil
                 └─ revisión de configuración / variante
```

Cada hecho lleva su capa. Una excepción es un hecho nuevo en una capa más específica que `supersedes`/`contradicts` al de la capa general **solo dentro de ese alcance**, sin tocar la base.

**Resolución de vista efectiva** — al consultar con un alcance concreto, QAP resuelve determinísticamente:

1. Se reúnen los hechos cuyo alcance es compatible (igual o más general que el consultado).
2. Gana el hecho de la capa más específica. A igual capa, gana el de mayor rango epistemológico (acreditado > observado > inferido) y, persistiendo el empate, el más reciente.
3. Si dos hechos acreditados de la misma capa se contradicen, el resultado es `contested` con ambas referencias: no se elige en silencio.
4. Si una clave de configuración necesaria no tiene valor acreditado en ninguna capa, la aplicabilidad es `indeterminate` con el motivo, y los casos que dependen de ella se excluyen sin bloquear los demás.
5. La respuesta incluye **por qué** ganó cada hecho (capa, revisión, fuente): la explicación es para la auto-verificación y la excepción, no para revisión rutinaria.

Ejemplo: la regla "el asiento exige partida doble" vive en base; con `es_contable=false` en un tenant, una excepción en capa tenant marca el módulo contable `not_applicable` solo ahí. El resto de tenants ni se entera. Nada se copió.

**Claves de configuración** son entidades (`config_revision` contiene clave, valor tipado, fuente, alcance efectivo, fecha, evidencia). Un flag observado en la UI es una observación; el valor acreditado exige fuente. Ausencia de una vista no acredita módulo desactivado; un 403 acredita denegación para esa sesión, no la política completa.

### 3.3 Escritura segura: modificar sin romper nada

Se conserva el commit actual y se le añaden tres operaciones de alto nivel para que el agente nunca manipule revisiones a mano:

```jsonc
// Proponer conocimiento (el agente propone; el servidor valida y clasifica)
qap_memory_commit({
  "scope": { "application_id": "lendus-core", "tenant_id": "tenant-a", "role_id": "contador" },
  "writes": [
    { "kind": "requirement", "id": "req-asiento-partida-doble",
      "expected_revision": 3,
      "entity": { "title": "...", "category": "business_rule",
                  "validation_status": "draft", "provenance": "authoritative_doc" },
      "trace": { "source": "doc:manual-contable-v9#cap4", "reason": "ingesta" } }
  ]
})
// → { "committed": true, "scope_version": 128, "records": [ ... ] }
// o rechazo tipado: CONFLICT | INVALID_DATA | REFERENCE_NOT_FOUND | INVARIANT_VIOLATION
```

Garantías:

- **Transacción total:** 1–100 escrituras, todas o ninguna, validadas contra el estado final del lote (padres e hijos pueden nacer juntos).
- **CAS siempre:** crear exige `expected_revision: 0`; actualizar exige la revisión exacta. Dos agentes en paralelo no se pisan: uno gana, el otro recibe `CONFLICT` y reintenta sobre el estado nuevo. Sin locks largos ni merges silenciosos.
- **Invariantes en el servidor, no en el prompt:** referencias resuelven dentro del alcance; `depends_on` acíclico; ninguna promoción epistemológica sin evidencia de su clase; secretos rechazados por clave y patrón; una excepción de configuración no puede reescribir la base.
- **Obsoletos y contradicciones como hechos, no como borrado:** retirar = nueva revisión `archived`/`superseded_by`. Contradecir = relación `contradicts` + estado `contested`. La historia nunca se reescribe; la vista efectiva decide qué está vigente.
- **Idempotencia:** cada commit lleva clave de idempotencia del cliente; reintentar tras un corte no duplica hechos ni reejecuta efectos.
- **Un solo escritor:** Application Service y `.qa/` dejan de ser fuentes; pasan a ser proyecciones o importadores. CLI, MCP y CI escriben por el mismo puerto o no escriben.

### 3.4 Lectura y recuperación: paquetes de contexto

El agente no consulta tablas; pide contexto para una tarea:

```jsonc
qap_memory_context({
  "scope": { "application_id": "lendus-core", "environment_id": "staging",
             "tenant_id": "tenant-a", "role_id": "contador" },
  "intent": "planificar casos del módulo contabilidad",
  "module_key": "contabilidad",
  "budget_tokens": 6000,
  "include": ["requirements", "views", "action_targets", "open_defects", "pending"]
})
// → {
//     "scope_version": 128,
//     "effective": [ /* hechos vigentes ya resueltos por capa, con revisión y fuente */ ],
//     "contested": [ /* contradicciones que afectan a la tarea */ ],
//     "indeterminate": [ { "key": "es_contable", "reason": "sin valor acreditado" } ],
//     "omitted": { "count": 412, "reason": "presupuesto", "cursor": "..." },
//     "next_action": { "kind": "work", "tool": "qap_plan", "arguments": { } }
//   }
```

Orden de recuperación, de más a menos confiable:

1. **Filtros exactos por alcance/tipo/estado** sobre la vista efectiva. Esto resuelve la mayoría de consultas reales de QA.
2. **Recorrido de grafo acotado** (1–2 saltos por predicados concretos: requisitos del módulo, casos que los prueban, defectos abiertos, dependencias).
3. **FTS5** sobre texto de requisitos, decisiones, fuentes y defectos (ampliar la proyección actual, hoy solo selectores), siempre filtrado por alcance antes de rankear: el ranking nunca debe filtrar hechos de otro tenant/rol.
4. **Embeddings solo si miden falta:** índice semántico auxiliar para "encuentra reglas parecidas a esta descripción" cuando FTS no baste, evaluado con consultas reales. Es un índice desechable más; jamás fuente de verdad ni criterio de vigencia.

Toda respuesta declara omisiones y versión de alcance. Un paquete sin omisiones declaradas que en realidad recortó es un falso verde de contexto.

### 3.5 Auto-verificación sin auditoría humana

La confianza viene de mecanismos que corren solos:

- **Invariantes en cada commit** (sección 3.3): lo inválido no entra.
- **Revalidación por drift:** cuando una nueva observación contradice un hecho vigente (selector cambió, vista desapareció, respuesta distinta), el hecho pasa a `stale`/`contested` automáticamente y se encola re-descubrimiento acotado. Nadie revisa listas: el sistema degrada su propia confianza.
- **Evaluaciones reproducibles:** todo PASS enlaza caso+revisión, requisito+revisión, intento y evidencia con hash. Reejecutar el comando registrado debe reproducir el veredicto; si no, el hecho se degrada solo.
- **Contradicción explícita:** dos fuentes acreditadas en conflicto no se promedian: quedan `contested`, los casos dependientes se marcan indeterminados y el resto de la campaña sigue. Solo escala a humano si el conflicto cambia una decisión de negocio y no hay fuente de mayor rango.
- **Integridad física:** checksums de esquema, integrity-check y verificación de proyecciones al abrir (ya existe); una proyección corrupta se reconstruye desde revisiones, nunca se "repara" inventando datos.
- **Métricas de salud de memoria** visibles en `qap_status`: hechos por plano epistemológico, % `stale`/`contested`, cobertura regla→caso→ejecución, intervenciones humanas por campaña (objetivo: 0 en flujo ordinario).

### 3.6 Escala: core financiero y sistema pequeño

**Sistema pequeño:** un archivo SQLite, una capa de alcance (aplicación + entorno), sin embeddings, sin particiones. Mismo esquema, mismos contratos. Si QAP exige infraestructura para probar una app chica, el diseño falló.

**Core financiero grande:**

- Partición lógica por `application_id` (ya es la frontera del puerto) y, dentro, índices por alcance/tipo/estado; las consultas siempre nacen filtradas por alcance, así que el tamaño total no castiga cada lectura.
- Proyecciones materializadas de vista efectiva por alcance frecuente, invalidadas por `scope_version` (contador por aplicación que ya existe). Resolver capas en cada consulta es correcto; cachear la resolución es la optimización, nunca al revés.
- Evidencia pesada fuera de la base: la memoria guarda referencias con hash y política de retención (detalle 90 días, resumen permanente, según acta D19); los binarios viven en almacén de artefactos.
- SQLite local con WAL basta para un escritor y muchos lectores. El puerto ya es neutral: si algún día hace falta concurrencia multiusuario real, el mismo contrato se implementa sobre PostgreSQL sin cambiar el modelo. No construir eso antes de necesitarlo.
- Presupuestos por operación (tiempo, páginas, tokens de contexto) para que ningún agente pueda pedir "toda la memoria" ni recorrer el grafo sin cota.

---

## 4. Grafo, Obsidian/Graphify y red neuronal: qué sí y qué no

**Grafo: sí, como modelo de datos.** Entidades + relaciones tipadas con alcance y procedencia *es* un grafo, y es la forma correcta de representar dependencias, trazabilidad e impacto ("si cambia esta regla, ¿qué casos y ejecuciones quedan afectados?"). No hace falta una base de grafos dedicada: tablas de revisiones + enlaces con índices resuelven recorridos acotados, y el puerto permite cambiar el motor después. Lo que no debe ser: un grafo de relaciones vagas (`related_to`) o una visualización bonita sin semántica verificable.

**Obsidian: no como memoria; sí como vista opcional.** Markdown es ambiguo para una máquina: enlaces sin tipo, sin transacciones, sin invariantes, sin resolución por alcance. A escala de core financiero, que QAP "edite notas" es una fábrica de corrupción silenciosa. Si alguien quiere leer la memoria, se genera un `INDEX.md`/páginas por módulo desde la base (regenerable, desechable). La información que aporte una persona entra como `source` versionada por el puerto, no editando archivos generados.

**Graphify (o extractores de grafo de código): como adaptador de ingesta, si acaso.** Puede proponer estructura (módulos, dependencias) desde el código fuente, pero todo lo que produzca entra como `inference` con su evidencia, sujeto a los mismos invariantes. Nunca escribe directo ni acredita reglas de negocio: el código dice lo que el sistema hace, no lo que debería hacer.

**Red neuronal como memoria: no.** Una red entrenada no puede decir qué recuerda, no admite corregir un hecho concreto, no borra un secreto, no distingue tenants con garantía, no reproduce un PASS ni explica por qué una regla está vigente. Es exactamente lo contrario de lo que la autonomía necesita: la confianza no viene de que el sistema "sepa", viene de que pueda demostrarlo y corregirse solo. Donde sí entra aprendizaje automático:

- **Embeddings** como índice de recuperación auxiliar (sección 3.4), medidos contra FTS antes de adoptarlos.
- **Modelos del agente (HOST)** para interpretar evidencia, proponer inferencias, clasificar defectos y redactar: proponen, el servidor valida y decide qué entra y con qué rango epistemológico.
- Nada de entrenar un modelo propio con la memoria: coste alto, beneficio no demostrado, riesgo de fuga entre alcances.

---

## 5. Migración desde `develop`

### Conservar
Puerto `IKnowledgeStore` y su semántica CAS/transaccional · esquema SQLite de revisiones/enlaces con triggers · planos epistemológicos y validador de invariantes · proyección FTS5 como patrón · visión de autonomía y D05 como requisitos.

### Adaptar
Entidades: añadir alcance completo y kinds faltantes, eliminar alias · relaciones: nuevo catálogo de predicados · FTS: ampliar a requisitos/decisiones/fuentes/defectos con filtro de alcance previo al ranking · Application Service: degradar a proyección/estado operativo derivado, no fuente de conocimiento.

### Eliminar
`related_to` · `IndexManager`/`HistoryManager` como memoria · `FileSystemStorage`/YAML como fuente (queda importador legacy) · compuertas de revisión humana por caso en documentos y código · cualquier escritor que no pase por el puerto.

### Fases con criterio de salida verificable

| Fase | Entrega | Criterio de salida |
|---|---|---|
| 0. Verdad documental | Un contrato de memoria corto y ejecutable sustituye las referencias contradictorias; lifecycle alineado con autonomía | Ningún documento vigente exige aprobación humana por caso; un agente nuevo no puede aprender el flujo equivocado |
| 1. Alcance y configuración | `ScopeIdentity` completo, capas y resolución de vista efectiva con explicación | Fixture con 2 tenants × 2 roles × 1 flag: la vista efectiva de cada alcance es correcta y ninguna excepción contamina la base ni al otro tenant |
| 2. Un solo escritor | Casos/planes/ejecuciones/defectos entran al puerto; Application Service y `.qa/` dejan de ser fuente | Prueba negativa: ningún camino de CLI/MCP/CI persiste conocimiento fuera del puerto; un fallo a mitad de materialización no deja aprobaciones huérfanas |
| 3. Consulta y contexto | `qap_memory_context` + búsqueda con filtros exactos, grafo acotado y FTS ampliado | Un agente en chat nuevo recupera módulo, regla, fuente, caso y último resultado sin repetir Discovery y dentro del presupuesto de tokens |
| 4. Auto-verificación | Drift → `stale`/`contested` automático, revalidación acotada, métricas de salud en `qap_status` | Cambio inducido en fixture: el hecho afectado se degrada solo, los casos dependientes se marcan y la campaña sigue sin intervención |
| 5. Escala medida | Proyecciones de vista efectiva, presupuestos, retención de evidencia | Catálogo sintético grande (p. ej. 100k hechos, 50 alcances): consultas de contexto dentro de presupuesto de tiempo/tokens; sistema pequeño sigue funcionando con un solo archivo |

Orden deliberado: alcance antes que búsqueda (buscar sin alcance filtra entre tenants), un solo escritor antes que auto-verificación (no se puede verificar lo que se escribe por tres caminos).

---

## 6. Pruebas de aceptación de autonomía confiable

Todas automáticas; ninguna requiere que una persona audite recuerdos. Si una falla, la memoria no es confiable todavía, digan lo que digan los documentos.

1. **Continuidad entre agentes:** agente A descubre y planifica; proceso nuevo con agente B continúa desde `qap_memory_context` sin repetir Discovery ni cargar contexto completo. Intervenciones humanas: 0.
2. **Aislamiento de alcance:** hechos de tenant/rol/entorno A jamás aparecen en la vista efectiva de B, ni vía FTS ni vía grafo. Prueba negativa explícita por dimensión.
3. **Configuración:** cambiar un flag en un tenant altera solo su vista efectiva; la base y los demás tenants quedan bit a bit iguales. Flag sin valor acreditado → `indeterminate` declarado, casos dependientes excluidos, resto de la campaña ejecutada.
4. **No falsos verdes de memoria:** una propuesta del agente sin fuente válida no puede quedar acreditada; `verified_by` auto-declarado no promueve nada; una observación reproducible no confirma una regla de negocio.
5. **Concurrencia:** dos agentes escribiendo sobre la misma entidad: uno gana, el otro recibe `CONFLICT` y reintenta; cero revisiones perdidas o mezcladas. Commit interrumpido a mitad: todo o nada.
6. **Drift:** se induce un cambio en la app fixture; los hechos afectados pasan a `stale`/`contested` solos, los casos dependientes se marcan, y ningún PASS anterior se presenta como vigente.
7. **Reproducibilidad:** todo PASS enlaza caso+revisión, requisito+revisión, intento y evidencia con hash; reejecutar lo registrado reproduce el veredicto. Un resultado histórico no cambia cuando la regla cambia después.
8. **Contradicción:** dos fuentes acreditadas en conflicto → `contested` con ambas referencias, sin elección silenciosa y sin bloquear trabajo independiente.
9. **Secretos:** ninguna credencial/token/estado de navegador entra a la memoria, al índice FTS, a paquetes de contexto ni a exportaciones. Prueba negativa con payloads adversariales.
10. **Presupuesto:** paquetes de contexto respetan límite de tokens y declaran omisiones; consultas sobre catálogo grande cumplen presupuesto de tiempo medido.
11. **Recuperación:** matar el proceso a mitad de campaña y reanudar sin perder checkpoint ni repetir mutaciones; proyección corrupta se reconstruye desde revisiones y se detecta, no se disimula.
12. **Sistema pequeño:** el mismo flujo completo funciona en una app fixture mínima con un solo archivo SQLite y cero configuración de infraestructura.

---

## 7. Decisiones para validar (con recomendación)

1. **¿SQLite local como único motor inicial, puerto portable a PostgreSQL después?** Recomendación: sí. Concurrencia multiusuario real todavía no existe; construirla ahora es complejidad sin cliente.
2. **¿Application Service se degrada a proyección y el puerto de conocimiento es el único escritor?** Recomendación: sí, es la fase que más garantías compra. Es también la más invasiva: validar que nadie depende de sus tablas como fuente.
3. **¿Precedencia de capas: base → instancia/entorno → tenant → rol → config/variante, con empate acreditado = `contested`?** Recomendación: sí, pero confirmar el orden tenant vs rol con un caso real de Lendus antes de congelarlo.
4. **¿Embeddings desde el inicio o solo si FTS + filtros exactos se quedan cortos medidos con consultas reales?** Recomendación: después y medidos. Hoy no hay evidencia de que hagan falta.
5. **¿Vista humana generada tipo Obsidian (`INDEX.md` por módulo) en el alcance inicial?** Recomendación: no bloqueante; generarla es barato una vez exista la consulta de contexto, pero no debe competir con las fases 1–3.
6. **¿Retención: detalle de ejecución 90 días, resumen y conocimiento vigente permanentes, evidencia pesada con TTL por tipo?** Recomendación: sí (ya está en el acta D19), confirmando cuotas para que un core grande no llene el disco en silencio.

---

## 8. Riesgos principales

- **Seguir añadiendo capas sobre stores partidos.** Cada feature nueva sobre Application Service o `.qa/` encarece la fase 2. Es el riesgo número uno y ya está ocurriendo.
- **Fuga entre alcances por búsqueda.** FTS/embeddings sin filtro de alcance previo al ranking filtran conocimiento entre tenants/roles aunque el modelo de datos sea correcto.
- **Promoción epistemológica silenciosa.** Si cualquier camino permite que una inferencia se presente como hecho acreditado, la autonomía se convierte en falsos verdes a escala. Los invariantes deben vivir en el servidor, no en prompts ni documentos.
- **Contexto que miente por omisión.** Paquetes recortados sin declarar omisiones hacen que el agente razone sobre una memoria incompleta creyéndola completa.
- **Gobernanza documental que sustituye a las pruebas.** Cientos de documentos de actas no han producido la consulta de memoria. El contrato debe ser corto, ejecutable y medido por la sección 6.
- **Sobre-ingeniería prematura:** base de grafos dedicada, PostgreSQL, embeddings o red neuronal antes de demostrar necesidad con mediciones. El diseño de arriba funciona sin nada de eso.
- **Congelar el formato equivocado:** si el `.qa/` actual o las tablas de Application Service se vuelven "la memoria" por uso antes de unificar, la migración pasa de refactor a arqueología.

---

### Fuentes revisadas

`docs/QAP-VISION-AUTONOMIA.md` · `docs/qap-knowledge-lifecycle.md` · `docs/vnext/AUDITORIA_FLUJO_QA_Y_MEMORIA.md` · `docs/vnext/VNEXT-002_KNOWLEDGE_STORE.md` · `VNEXT-003_SQLITE_ADAPTER.md` · `VNEXT-004_FTS5_SEARCH.md` · `docs/qap-architecture/especificacion-consolidada.md` · `docs/qap-architecture/acta-decisiones.md` (D02, D04, D05, D19, D20) · `packages/shared/src/domain/{knowledge-entities,epistemic-planes,contextual-dimensions,invariants-validator}.ts` · `packages/engine/src/knowledge-store.port.ts` · `packages/knowledge/src/storage/{knowledge-sqlite-schema,sqlite-knowledge-adapter,file-storage}.ts` · `packages/knowledge/src/{graph,index,history,impact}/*` · `packages/mcp/src/application/app-service-store.ts` · `packages/mcp/src/tool-catalog.ts`
