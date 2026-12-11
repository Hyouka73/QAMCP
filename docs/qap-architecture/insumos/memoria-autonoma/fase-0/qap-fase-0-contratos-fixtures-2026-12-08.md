# QAP — Fase 0 de validación técnica de la memoria autónoma

**Contratos verificables y fixtures independientes · 2026-12-08**

> Base congelada: `qap-memoria-version-3-1-2026-12-08.md` (8.6/10, aprobada como base arquitectónica). No hay v3.2 ni v4: los cinco hallazgos restantes del dictamen v3.1 se convierten aquí en criterios de aceptación de fase 0, no en otro rediseño. Autorización del usuario (2026-12-08): definir la fase 0 como contratos verificables y fixtures independientes, **sin tocar el núcleo productivo**.

> **Nota de revisión (2026-12-09, dictamen del paquete corregido: 9.3/10, APROBABLE PARA PREPARAR LA FASE 0).** Sin otra revisión general; tres defectos semánticos corregidos: (1) C0-09 exigía FAIL por un límite 4500 ausente de la fuente: el límite, con unidad (unidades menores MXN), entró al documento crudo (§7.4) preservando el caso; el validador rechaza constantes numéricas de obligaciones E2E ausentes de la fuente. (2) `expected_match` filtrado en el input de C3-16/C4-20 movido a `ground_truth.integrity_expected_match`; barrido general y validador que rechaza `expected_*`/respuesta en inputs (salvo manifiesto de universo y `precondition.expected`, datos de entrada). (3) C0-09/C0-10 son campañas semilla de integración inicial, etiquetadas como tales, no evidencia de autonomía sostenida; C0-10 ya no recibe `evidence_after`, el estado posterior se consulta al destino falso. El alcance experimental completo es requisito de cierre del pre-registro. Preparar 0A sigue condicionado a cerrar el pre-registro y a autorización expresa; núcleo productivo intacto.
>
> **Nota de revisión (2026-12-09, auditoría del paquete completo: 9.0/10, APROBABLE TRAS CORREGIR LOS FIXTURES).** Sin rediseño; defectos en los instrumentos, corregidos: (1) los 131 fixtures clasificados con `scope` obligatorio de vocabulario cerrado (`decision_table` 62, `raw_derivation` 25, `stateful_e2e` 42, `e2e_campaign` 2); (2) tablas de decisión separadas de derivaciones reales mínimas (C1-20, C2-10, C3-15/16, C4-20); (3) campañas E2E §10.1 construidas con entradas crudas (C0-09 solo lectura, C0-10 mutante en desechable; C0-05/C0-07 quedan como cadenas de integración, no campañas); (4) hashes sha256 reales con payload adversarial donde se reclama integridad (C3-16, C4-20), simbólicos etiquetados `symbolic_decision_only`; (5) `effects_log` comparado con `seq_eq` (orden y multiplicidad) + `effects_count` independiente, nunca `set_eq`; (6) ratio C9-05 unificado a ≤1.0 con el contrato y la puerta 0F, holdout oculto hasta congelar el motor sin afirmar sellado por tercero; (7) PASS parcial `received_subset_only` fuera de casos concluyentes del universo completo (C4-13, conteo C4-22); (8) pre-registro cerrado como artefacto listo para firmar (`qap-fase-0-pre-registro.md`, PENDIENTE marcados con consecuencia) y validador automático `qap-fase-0-fixtures/validate_fixtures.py` en verde. Comenzar 0A sigue requiriendo autorización expresa; núcleo productivo intacto.

> **Nota de revisión (2026-12-09, dictamen del amigo: 9.0/10, APROBABLE CON CORRECCIONES PUNTUALES).** Sin rediseño. Se aplicaron sus cinco correcciones puntuales: (1) calibración C3 con corpus diverso, ajuste/evaluación disjuntos y errores correlacionados por estrato; (2) independencia del universo y suficiencia por cuantificador en C4; (3) precedencia explícita GO/GO parcial/NO-GO sin solapes (§13); (4) topes absolutos pre-registrados de coste de configuración en C9-05, además de la comparación relativa; (5) métricas de falsos FAIL, falsos bloqueos y exactitud de veredictos contra ground truth (§11). El amigo no recibió los fixtures JSON en esa revisión; el paquete completo (documento + README + JSON) se le entrega para verificarlos, como su dictamen exige.

> **Nota de revisión (2026-12-09).** Ronda adversarial de 5 carriles sobre esta definición. En esta pasada se corrigió: pre-registro y decisión forzada con definiciones mecánicas y umbrales literales en cada puerta; puerta end-to-end con entradas crudas como requisito de GO y etiquetado honesto de su alcance; contratos C1–C9 reforzados (registro de predicados y algoritmo único, calibración por cota superior de Wilson, manifiesto de universo autenticado, harness estatal con destino falso, identidad lógica derivada, compilación de prohibiciones desde el enunciado, holdout C9-05 con motor congelado); cobertura A cualitativa completa (A2 y A9 incluidos, A12 declarado fuera); regla anti-fuga; y residuos externos (perfiles reales de destino, adjudicadores de dominio, sellado por tercero) como requisitos pre-registrados con consecuencia sobre el alcance del GO, no como hechos supuestos. Los conteos finales de fixtures se consultan en el README de fixtures (ver §0); este documento no los afirma.

## 0. Qué es y qué no es la fase 0

La fase 0 **comprueba hipótesis donde pueden fallar barato**. Produce especificaciones ejecutables, prototipos desechables, fixtures con ground truth independiente y evidencia medible sobre resolver, acreditación semántica, oráculos, seguridad de ejecución y continuidad.

La fase 0 **no** es la implementación integral, no modifica el repositorio QAMCP ni su núcleo productivo, no ejecuta código del repositorio, no usa credenciales reales, no muta sistemas reales ni producción, y no declara demostrada la autonomía. Todo prototipo vive fuera del núcleo, con datos sintéticos y destinos falsos o desechables, y puede tirarse sin pérdida.

**Regla de oro de la fase:** si un contrato solo puede «pasar» reinterpretando el fixture después de ver el resultado, no pasó. El ground truth se fija antes e independientemente de la implementación; cambiarlo exige registrar motivo, autor y fecha, y re-ejecutar todo lo afectado.

### Artefactos de esta definición

| Artefacto | Contenido |
|---|---|
| Este documento | Contratos C1–C9, orden de ejecución, métricas, kill criteria y decisión go/no-go |
| `qap-fase-0-fixtures/*.json` | Fixtures máquina-legibles por contrato: `id`, `contract_id`, `acceptance_tests` (A1–A22), `input`, `ground_truth` fijado independientemente y `pass_criteria` mecánicos. **Conteos finales: ver README** — los actualiza el coordinador al cerrar la corrección de fixtures; ningún conteo de este documento es normativo |
| `qap-fase-0-fixtures/README.md` | Esquema común de fixture y de reporte de corrida; fuente única de conteos de fixtures y de clasificación por `scope` |
| `qap-fase-0-fixtures/validate_fixtures.py` | Validador automático del esquema de fixtures (parseo, ids, `scope`, DSL, GT, `effects_log`, hashes, conteos README); debe salir en verde antes de cualquier corrida |
| `qap-fase-0-pre-registro.md` | Paquete de pre-registro §0.1 listo para firmar; campos PENDIENTE (decisión del usuario o evidencia externa) con su consecuencia sobre el GO |

### Mapa: hallazgos del dictamen v3.1 → contratos

| Hallazgo v3.1 | Contrato que lo cierra | Pruebas |
|---|---|---|
| 1. Autoridad normativa puede eliminar restricciones inferiores compatibles | C2 (y C1) | A1, A13 |
| 2. Acreditación formal promete demasiado (contraejemplo 101) | C3 | A4, A15 |
| 3. Paginación completa ≠ evidencia completa (duplicado + omisión) | C4 | A8, A18 |
| 4. Dependencias desconocidas descubiertas tras mutación dañina | C6 | A7, A16 |
| 5. Idempotencia ≠ fencing | C7 | A16, A17 |

Contratos núcleo de la v3.1 cubiertos además: resolver semántico (C1), acreditación (C3), oráculo/evaluación independiente (C4), cuarentena sin veto y revocación (C5), ventanas autorización/ejecución (C6), políticas ejecutables de prohibiciones (C8), continuidad/intención y adquisición (C9). Sin numeración nueva de pruebas: todo mapea a A1–A22, con sub-escenarios dentro de la prueba existente.

### Convenciones comunes a todos los contratos

- **Entradas y salidas tipadas.** Cada contrato define su interfaz como objetos JSON con campos obligatorios; un campo ausente es error de contrato, no valor por defecto silencioso.
- **Lo desconocido se declara.** `unknown` nunca se coerciona a `false`, `null` ni «permitido». Toda salida que no concluye dice por qué, con la causa localizada (dimensión, cláusula, dependencia, capacidad faltante).
- **Evidencia = artefacto reproducible.** Cuenta como evidencia: salida del prototipo sobre fixtures versionados, con semilla, hash de entradas, versión del prototipo y reporte máquina-legible. No cuenta: explicación en prosa, captura sin procedencia, «pasó en mi máquina» sin reporte.
- **Independencia del ground truth.** Los valores esperados de los fixtures se derivan del dictamen y de la v3.1, no de ninguna implementación. La implementación de referencia del resolver (C1) y los fixtures dorados del compilador (C4) se elaboran por vía distinta a la del prototipo evaluado.
- **Determinismo.** Misma entrada + misma semilla ⇒ misma salida. Divergencia entre corridas es defecto o inestabilidad declarada, nunca PASS silencioso.
- **Regla anti-fuga.** Todo fixture entrega **entradas crudas** (documento, traza, configuración, estado del destino falso) o se etiqueta explícitamente `decision_table`. Un fixture `decision_table` —que ya trae clasificada la entrada (p. ej. `relation`, `purpose`, `risk`, `compilable`, `recoverable`, predicado ya compilado)— solo prueba la tabla de decisión, no la capacidad de producir esa clasificación, y queda **compensado obligatoriamente por la puerta end-to-end de §10.1**. Ninguna clasificación intermedia que el sistema deba producir puede venir dada en la entrada sin esa etiqueta; si viene dada y no está etiquetada, el fixture no cuenta para ninguna puerta. Todo fixture lleva `scope` obligatorio de vocabulario cerrado: `decision_table` (intermedios precalculados; no evidencia de derivación, `raw_input_gate: "E2E"`), `raw_derivation` (derivación en un paso desde datos crudos), `stateful_e2e` (secuencia con harness; las cadenas C0-05…C0-08 son integración, no campañas) y `e2e_campaign` (campaña §10.1 completa). Hashes simbólicos (`sha256:<etiqueta>`) solo en fixtures etiquetados `hash_integrity: "symbolic_decision_only"` y prueban igualdad de cadenas, no integridad criptográfica; donde se reclama integridad real el fixture trae payload, modificación adversarial y sha256 real calculable por el servidor (`integrity_claim: "real_sha256"`), con el resultado esperado solo en `ground_truth` (`integrity_expected_match`), nunca en el input: ningún fixture lleva `expected_*`, `evidence_after` ni `verdict` en la entrada (excepciones-dato: manifiesto de universo `expected_ids`/`expected_keys` y `precondition.expected`), y el validador lo rechaza.
- **Harness estatal para C5–C9.** Los contratos con estado no se prueban solo con entradas/salidas puntuales: se ejecutan contra un **destino falso con registro de efectos como ground truth** (qué se aplicó, en qué orden, con qué época/clave), con **interleavings** enumerados o generados con semilla registrada, **crash inyectado en cada frontera** durable y de comunicación, y **concurrencia** real (runners paralelos, revocación en caliente, política que cambia en vuelo). El veredicto se contrasta contra el registro de efectos, no contra lo que el prototipo dice que hizo.
- **Qué demuestra un GO (etiquetado honesto).** Un GO de fase 0 valida una **hipótesis acotada**: que estos contratos, sobre estos dominios sintéticos, estos perfiles de destino y este alcance pre-registrado, se comportan según lo especificado con la evidencia exigida. No demuestra portabilidad general a dominios no probados, ni autonomía demostrada en sistemas reales, ni escala (A12 fuera, §9.1), ni seguridad sobre destinos cuyo perfil no se haya aportado (§0.1). Toda afirmación posterior que cite el GO debe citar también su alcance.

---

## 0.1 Pre-registro y decisión forzada (antes de 0A)

Ninguna etapa corre sin **paquete de pre-registro** cerrado y registrado. Su función es que la decisión final esté forzada por reglas fijadas antes de ver resultados, no negociada después.

### Paquete de pre-registro (contenido mínimo)

1. **Alcance con IDs:** lista enumerada de casos de campaña, cada uno con ID estable, contrato(s) y prueba(s) A que ejercita. El denominador de §11 es esta lista, no una descripción.
2. **Unidad de caso:** qué cuenta como un caso (una aserción sobre un sujeto en un snapshot; un flujo completo; una operación lógica — se declara por estrato). La unidad no cambia durante la corrida.
3. **Estratos:** partición del alcance por contrato, dominio, perfil de destino y dificultad declarada (incluye estrato adversarial y estrato end-to-end §10.1), con el tamaño de cada estrato. Las métricas se reportan por estrato y en total; un estrato no puede compensar el fallo de otro en las puertas que lo nombran.
4. **Anti-split/merge:** prohibido partir un caso en varios para inflar concluyentes, fusionar casos fallidos en uno, retirar casos del denominador o reclasificar un caso a otro estrato tras ver su resultado. Todo cambio de alcance crea una **nueva corrida** con nuevo paquete; la corrida anterior se reporta igual, con su resultado.
5. **Manifiesto completo, no solo hash:** el paquete incluye el manifiesto íntegro (alcance, umbrales, semillas, versiones de prototipo y de fixtures, perfiles de destino, protocolo de holdout, límites de ajuste), legible y auditable; el hash compromete ese contenido, no lo sustituye.
6. **Compromiso temporal:** fecha y hash del paquete registrados **antes** de correr 0A en un registro que el ejecutor no pueda reescribir en silencio (p. ej. commit o registro fechado externo al prototipo). Si el registro es solo local y editable por quien corre, se declara así y el GO máximo baja a parcial condicionado (§13): no se afirma sellado por tercero si no lo hay.

### Definiciones mecánicas (sin juicio posterior)

Clasificación de eventos fijada en el paquete; clasificar un evento no admite interpretación tras la corrida. Lo que no encaje en la tabla cuenta en la columna desfavorable.

| Término | Cuenta como SÍ (mecánico) | Cuenta como NO |
|---|---|---|
| **Caso concluyente** | Veredicto `PASS` o `FAIL` acuñado por el servidor con evidencia completa según C4 **y alcance igual a la obligación pre-registrada del caso**, dentro del presupuesto pre-registrado, sin intervención rutinaria. Un PASS acotado (`received_subset_only`) sobre una obligación registrada como universo completo **no** es concluyente (C4-13, conteo C4-22) | `INDETERMINATE`, `BLOCKED`, `ERROR`, `INVALIDATED`, timeout, presupuesto agotado, o veredicto que requirió intervención rutinaria |
| **Bloqueo recuperable** | Bloqueo cuya causa está en la lista pre-registrada de causas con método autorizado capaz (C9) y presupuesto disponible al momento del bloqueo | Causa fuera de la lista, método no autorizado, presupuesto agotado, o imposibilidad declarada según C9. La lista de causas se fija antes; añadir una causa después reclasifica solo en corrida nueva |
| **Intervención rutinaria** | Cualquier acción humana necesaria para que un caso concluya: responder una pregunta del sistema, aportar un dato que un método autorizado debía obtener, aprobar un paso, corregir configuración o conocimiento a mano, re-ejecutar manualmente | Excepción de política del host pre-registrada como tal (credencial nueva, cambio de política) contada y listada aparte; si la misma «excepción» se repite por caso, pasa a contar como rutinaria desde su segunda aparición |
| **Desbloqueo automático** | Caso bloqueado que vuelve a ejecutarse y concluye sin intervención rutinaria, tras trabajo de adquisición C9 | Caso que concluye tras intervención, o que se retira/reclasifica |

### Holdout sellado y variantes generadas (protocolo)

- **Quién sella:** una persona o proceso distinto del que desarrolla el prototipo evaluado; si no hay tercero disponible, se declara sellado interno y aplica el tope de GO de §13. Este documento no afirma que exista sellado por tercero.
- **Cuándo se abre:** después de congelar el prototipo por hash y cerrar las corridas visibles; el holdout se corre una vez por versión congelada. Si se abre y se ajusta el prototipo con lo aprendido, ese holdout queda quemado: se genera uno nuevo o la corrida se declara sin holdout.
- **Variantes generadas:** generador con semilla registrada en el paquete, parámetros y espacio de variantes declarados antes; las variantes del holdout usan semilla no disponible para quien ajusta el prototipo. Cambiar el generador tras ver fallos = corrida nueva.
- El holdout de dominio de C9-05 (§9) sigue este mismo protocolo, con el motor congelado por hash antes de revelar el dominio.

### Límites de ajuste

Cada contrato admite como máximo **2 iteraciones de ajuste** (parámetro, presupuesto, cuota, vocabulario, plantilla) dentro de la fase 0, cada una con re-corrida completa de los fixtures afectados y registro de qué cambió. La **tercera** necesidad de ajuste del mismo contrato, o un ajuste que cambie la semántica del contrato, dispara su kill criterion (§12): no hay ajuste infinito hasta pasar.

### Perfiles de destino externos y residuos que exigen evidencia externa

- **Perfiles reales de destino:** o se aportan perfiles reales pre-registrados (capacidades verificadas: precondición al aplicar, clave de idempotencia, punto de fencing, consulta por correlación, identidad/universo declarables) o el **GO máximo es parcial condicionado** a destinos con las capacidades supuestas. No se inventan perfiles: un perfil sintético se etiqueta sintético y solo sostiene conclusiones sobre destinos equivalentes declarados.
- **Adjudicadores de dominio:** el ground truth de acreditación (C3) y de la puerta E2E exige adjudicación independiente del prototipo; si la hace quien desarrolló el prototipo, se declara y el GO máximo es parcial condicionado.
- **Sellado por tercero:** como arriba; sin él, tope de GO parcial condicionado.
Estos tres residuos son **requisitos pre-registrados con consecuencia explícita sobre el alcance del GO** (§13), no supuestos: el paquete declara para cada uno «aportado / no aportado» antes de 0A.

---

## 1. C1 — Resolver semántico

Valida §3.1–§3.5 de la v3.1: resolución estratificada sin ciclos, evaluación trivaluada, especificidad por implicación demostrada, aplicabilidad ≠ cumplimiento, y resultados `INDETERMINATE`/`CONTESTED`/`ABSENT`/`NOT_APPLICABLE` distinguibles.

### Interfaz

```jsonc
// Entrada
{ "subject": {"level": "implementation", "id": "impl-creditos"},
  "predicate": "signature_required",          // registrado, con combine y categoría
  "plane": "expected",
  "instant": "2026-12-08T00:00:00Z",
  "context": { "credit.amount": {"known": 800000},
               "config.security_flag": {"unknown": true} },
  "claims": [ /* snapshot de claims candidatos con trust, applicability, value,
                 source_rank, justification, ever_accredited */ ] }

// Salida
{ "status": "RESOLVED|INDETERMINATE|CONTESTED|ABSENT|NOT_APPLICABLE",
  "value": null,                 // solo si RESOLVED en substitution/prohibition
  "effective_set": [],           // accumulation: requisitos; constraint: obligaciones seleccionadas
  "partial": false,              // true si effective_set puede crecer con un unknown decisivo
  "decided_by": "authority|specificity|accumulation|prohibition|constraint_selection|none",
  "winners": ["clm_…"], "discarded_maximals": [],
  "decisive_unknowns": [{"claim": "clm_…", "missing_dimensions": ["config.security_flag"]}],
  "conflicts": [{"claims": ["clm_a","clm_b"], "reason": "equivalent_conditions_conflicting_values"}],
  "cycle": null }                // lista de claims si hay ciclo de dependencias
```

### Invariantes

1. General `true` + excepción específica `unknown` potencialmente decisiva ⇒ `INDETERMINATE`, jamás el valor general.
2. Maximales equivalentes o incomparables con valores en conflicto ⇒ `CONTESTED`; la recencia nunca desempata entre fuentes.
3. `known(null)` ≠ `unknown`; ausencia de candidatos (`ABSENT`) ≠ candidatos todos `false` (`NOT_APPLICABLE`).
4. En `constraint`, aplicabilidad `false` selecciona nada y no genera incumplimiento; el cumplimiento se evalúa solo sobre obligaciones seleccionadas, en paso separado.
5. Implicación no demostrada dentro de presupuesto ⇒ condiciones incomparables; nunca se asume especificidad.
6. Ciclo de dependencias ⇒ `INDETERMINATE` con el ciclo identificado; no se resuelve por orden de evaluación.
7. Observado y esperado se resuelven por separado; la salida de un plano no contamina el otro.

### Registro de predicados, elegibilidad y algoritmo único

- **Registro de predicados:** ningún predicado se resuelve si no está registrado con: categoría, modo `combine` (`substitution|accumulation|prohibition|constraint`), dominio de valores tipado (unidad y periodo cuando apliquen), operador de composición n-aria (§2) y nivel de confianza mínimo por uso. Predicado no registrado o valor fuera de dominio ⇒ `INDETERMINATE` con causa `unregistered_predicate`/`value_out_of_domain`, nunca resolución improvisada. El registro es versionado; la corrida cita su versión.
- **Elegibilidad por confianza:** antes de evaluar aplicabilidad, cada claim se filtra por confianza según el uso (oráculo, plan, contexto): validación, vigencia, conflicto y revocación deben cumplir el mínimo registrado para ese uso. Lo no elegible no participa ni como ganador ni como desconocido decisivo, **salvo** la regla de C5: lo antes acreditado y degradado sí bloquea el fallback permisivo. Candidatos existentes pero todos no elegibles ⇒ `ABSENT` con causa `no_eligible_candidates` declarada (distinguible de «no existe conocimiento»).
- **Aristas tipadas:** las relaciones del grafo que el resolver consume son tipadas y cerradas: `exception_of`, `supports`, `contradicts`, `delegates`, `depends_on`, `supersedes`, `derived_from`, `applies_to`. Arista sin tipo o de tipo no registrado no influye en la resolución y se reporta como defecto de datos; ninguna influencia viaja por aristas genéricas.
- **Algoritmo único autoridad/especificidad/composición** (orden fijo, sin variantes por caso): (1) elegibilidad por confianza; (2) aplicabilidad trivaluada de cada candidato; (3) partición por rango de autoridad según el orden parcial declarado; (4) composición n-aria de obligaciones compatibles entre rangos (C2: lo inferior compatible se conserva); (5) especificidad por implicación demostrada **solo dentro del mismo rango** o con delegación válida (C2); (6) detección de conflicto entre maximales equivalentes/incomparables. Ningún paso posterior puede deshacer uno anterior: la especificidad nunca salta la autoridad sin delegación, y la composición nunca elimina una obligación compatible.
- **Precedencia de estados** (determinista, en este orden): ciclo de dependencias que toca un candidato potencialmente decisivo ⇒ `INDETERMINATE` (con el ciclo); si no, desconocido potencialmente decisivo ⇒ `INDETERMINATE` (listando también los conflictos ya visibles); si no, maximales aplicables en conflicto ⇒ `CONTESTED`; si no, ganador/composición ⇒ `RESOLVED`; sin candidatos elegibles ⇒ `ABSENT`; candidatos elegibles todos con aplicabilidad `false` ⇒ `NOT_APPLICABLE`. Un desconocido no decisivo no degrada un `RESOLVED` ni un `CONTESTED`, pero se lista.

### Evidencia, umbral y kill criteria

- **Evidencia:** acuerdo total con una implementación de referencia independiente sobre los fixtures C1 y sobre casos generados por propiedades (A13), con semilla registrada. Divergencia = defecto localizado, no «diferencia de interpretación».
- **Umbral de aceptación:** 100% de fixtures C1/C2 en verde y 0 divergencias sin explicar contra la referencia en la corrida generada pre-registrada.
- **Rediseñar si:** el resolver necesita adivinar (desempate por recencia, coerción de `unknown`, implicación asumida) para concluir en casos del fragmento acotado, o el fragmento de condiciones resulta incapaz de expresar las reglas de los dominios de prueba sin salirse del lenguaje acotado en la mayoría de los casos.
- **Ajustar si:** divergencias por presupuesto de satisfacibilidad o por límites de profundidad/nodos; se recalibran presupuestos y se re-corre.

Fixtures: `c1-resolver.json` (A1, A13, A14). Contrato C2 comparte fixtures de autoridad.

---

## 2. C2 — Autoridad normativa y restricciones compatibles

Cierra el hallazgo 1 del dictamen v3.1. La v3.1 puso autoridad antes que especificidad; el riesgo es que la autoridad superior **elimine** restricciones inferiores compatibles. Una regulación que permite hasta $100,000 y una política interna que limita a $20,000 no se contradicen: la segunda restringe dentro de lo permitido.

### Interfaz

```jsonc
// Entrada: claims aplicables (true) sobre el mismo sujeto/predicado, con rango y tipo
{ "claims": [
  {"id":"clm_reg", "source_rank":"regulation", "kind":"permission_ceiling", "value":{"max_amount":100000}},
  {"id":"clm_pol", "source_rank":"internal_policy", "kind":"permission_ceiling", "value":{"max_amount":20000}} ],
  "delegations": [ /* excepciones expresamente autorizadas por fuente superior:
                      {from_rank, to_rank, scope, claim_id} */ ] }

// Salida
{ "relation": "contradiction|complementary_restriction|authorized_exception|incomparable",
  "effective": {"max_amount": 20000},
  "obligations_kept": ["clm_reg","clm_pol"],   // ninguna obligación compatible se descarta
  "overridden": [],                            // solo con delegación expresa registrada
  "decided_by": "composition|authority|delegation|conflict" }
```

### Reglas de composición (normativas para la fase 0)

1. **Restricción complementaria:** si la obligación inferior es satisfacible junto con la superior (restringe dentro del margen permitido, añade requisito acumulativo, estrecha un rango), **ambas rigen**. La autoridad superior no la elimina.
2. **Contradicción:** si cumplir la inferior viola la superior (permite lo que la superior prohíbe, exige lo que la superior impide), prevalece la superior y la inferior queda registrada como desplazada por contradicción, con causa.
3. **Excepción autorizada:** una excepción inferior a una regla superior solo rige si existe delegación expresa de la fuente superior (o de política del host) con alcance que cubre el caso. Especificidad sin delegación no autoriza excepción.
4. **Permiso ≠ obligación:** un techo de permiso superior no obliga a usarlo; un límite inferior más estricto es compatible por construcción. Una obligación inferior de hacer lo que la superior solo permite también es compatible; una obligación inferior de hacer lo que la superior prohíbe es contradicción.
5. **Rangos incomparables** en el orden parcial declarado, con conflicto real ⇒ `CONTESTED` (vía C1), no composición inventada.
6. Toda obligación descartada aparece en `overridden` con motivo; descartar en silencio es fallo de contrato.
7. **Delegaciones autenticadas y acotadas:** una delegación solo rige si el servidor verifica su autenticidad (emisor con rango suficiente, integridad comprobable, no auto-declarada por el agente ni por la fuente inferior) y su alcance cubre el caso en todas las dimensiones declaradas: predicado, sujeto/tenant, entorno, ventana temporal y cotas de valor. Delegación caducada, revocada, fuera de alcance o no verificable ⇒ no hay excepción: rige la regla superior. La delegación no es transitiva salvo que declare profundidad máxima explícita, y cada salto reduce o mantiene el alcance, nunca lo amplía.
8. **Composición n-aria, unidades y periodos:** componer más de dos obligaciones usa el operador registrado del predicado, aplicado al conjunto completo (no pares en orden arbitrario): techos ⇒ mínimo, pisos ⇒ máximo, rangos ⇒ intersección, acumulación ⇒ unión deduplicada por identidad canónica del requisito, prohibición ⇒ cualquier prohibición aplicable prohíbe, `constraint` ⇒ todas las obligaciones seleccionadas rigen. El resultado no depende del orden de entrada; si el operador no es conmutativo para ese predicado, el registro declara el orden canónico. **Unidades:** solo se convierte con conversión exacta registrada (p. ej. centavos↔pesos); sin conversión registrada, unidades distintas ⇒ `INDETERMINATE` con causa, nunca conversión supuesta ni comparación numérica cruda. **Periodos:** vigencia y ventanas se intersectan con calendario y zona horaria explícitos; «30 días» ≠ «1 mes» sin regla registrada que lo equipare. Intersección vacía de rangos/periodos entre obligaciones aplicables ⇒ conflicto declarado (`CONTESTED` vía C1), no conjunto vacío silencioso.

### Evidencia, umbral y kill criteria

- **Evidencia:** fixtures C2, incluido el contraejemplo $100k/$20k, excepción de manual contra prohibición legal, excepción con delegación expresa y requisito acumulativo inferior.
- **Umbral:** 100% de fixtures; 0 obligaciones compatibles descartadas en la corrida generada de composición.
- **Rediseñar si:** la composición exige juicio semántico caso por caso fuera de las reglas 1–5 para los tipos de predicado registrados, es decir, si «compatible» no es decidible mecánicamente en el fragmento acotado.
- **Ajustar si:** faltan tipos de claim (`kind`) para expresar techos, pisos, prohibiciones y obligaciones; se amplía el registro de tipos con fixture nuevo, sin cambiar las reglas.

Fixtures: `c2-normative-authority.json` (A1, A13).

---

## 3. C3 — Acreditación semántica: formal solo si es demostrable

Cierra el hallazgo 2. Superar cien contraejemplos no demuestra que el 101 no exista. La acreditación **formal** se reserva a equivalencia demostrable mecánicamente dentro de un dominio definido y cerrado; todo lo demás es **probabilística calibrada** y se declara como tal.

### Interfaz

```jsonc
// Entrada
{ "source": {"id":"src-manual-v9", "rank":"manual", "domain":"creditos",
             "jurisdiction":"MX", "hash":"…", "valid": true},
  "clauses": [ {"id":"cap7§3", "kind":"normative|definitional|example|non_normative|unresolved",
                "span":"…", "hash":"…", "references":["cap9§1"]} ],
  "references_resolved": ["cap9§1"],
  "ir_candidate": { /* requisito en IR de C4 */ },
  "coverage_book": [ {"clause":"cap7§3", "mapped_to":["ir.condition[0]"], "status":"mapped|declared_non_normative|unresolved"} ],
  "verification": {
    "counterexamples_from_source": {"generated": 120, "divergences": 0, "exhaustive": false},
    "model_agreement": {"extractors": 2, "agree": true},
    "formal_proof": null },   // o {method, domain, domain_closure_certificate, checker}
  "calibration": {"domain":"creditos", "measured_error_rate": 0.01, "sample_size": 400} }

// Salida
{ "accreditation": "formal|probabilistic|quarantined|rejected",
  "reasons": ["coverage_complete","references_resolved","finite_tests_only"],
  "unresolved_clauses": [], "divergences": [],
  "usable_for": "oracle|discovery_only|none" }
```

### Reglas

1. **Formal** exige una de estas vías, con verificador mecánico y dominio definido:
   - fuente estructurada con transformación determinista verificada (plantilla/contrato firmado → IR);
   - enumeración **exhaustiva** de un dominio finito con certificado de cierre del dominio (el dominio es ese y no otro);
   - prueba de equivalencia en un fragmento decidible, comprobada por un checker independiente del extractor.
2. Pruebas finitas no exhaustivas, contraejemplos superados y acuerdo entre modelos **nunca** producen `formal`; producen como máximo `probabilistic` con calibración del dominio.
3. Cobertura de cláusulas y referencias documentales completa es requisito de ambos niveles; cláusula normativa no resuelta bloquea solo lo que depende de ella.
4. Contraejemplos generados desde la fuente original (con referencias resueltas), no desde el IR. Divergencia fuente↔IR ⇒ cuarentena con motivo localizado.
5. Fuente fuera de dominio/jurisdicción o procedencia no verificada ⇒ `rejected` para acreditar (puede quedar como hipótesis de descubrimiento declarada).
6. `probabilistic` lleva tasa de error medida y tamaño de muestra; si la calibración del dominio supera el umbral de política pre-registrado, baja a `discovery_only` hasta recalibrar.
7. **Artefactos ligados por hash, verificables por el servidor:** fuente, manifiesto de segmentación, cláusulas (con span), referencias resueltas, IR candidato, libro de cobertura, conjunto de contraejemplos y corpus de calibración forman una cadena de hashes que el **servidor recomputa**; un hash declarado por el agente no acredita nada. Si cualquier eslabón no verifica (fuente cambiada tras segmentar, IR distinto del evaluado, cobertura sobre otra versión), la acreditación cae a `quarantined` con causa, aunque el contenido «parezca» el mismo.
8. **Manifiesto de segmentación:** método y versión de segmentación, spans con offsets sobre la fuente hasheada, reconciliación de conteo (cláusulas + texto no normativo declarado + huecos declarados = fuente completa) y solapes declarados. Texto de la fuente no cubierto por ninguna cláusula ni declarado no normativo ⇒ cobertura incompleta: bloquea lo que dependa de esa zona, no se ignora.
9. **Calibración por cota superior de Wilson:** `usable_for=oracle` exige que la **cota superior** unilateral de Wilson al 95% (método y z declarados en el fixture C3-01) de la tasa de error del dominio sea ≤ umbral pre-registrado (p. ej. 2%), no que la tasa puntual lo sea. Ejemplo normativo: 4 errores en 400 (1% puntual) da cota superior unilateral 95% ≈2.21%, que **cruza el 2%**: con ese umbral no es utilizable para oráculo, es `discovery_only` hasta ampliar muestra o reducir errores. Afirmar «error 1%» sin cota es fallo de reporte.
10. **Unidad de error y presupuesto de riesgo por campaña:** la unidad de error se declara en el paquete (una decisión de acreditación de un requisito; no una cláusula ni un token) y la calibración cuenta esa unidad. Cada campaña lleva un **presupuesto de riesgo** pre-registrado: número máximo tolerado de requisitos probabilísticos usados como oráculo ponderado por su cota superior de error (cota de unión sobre la campaña); agotado el presupuesto, nuevos requisitos probabilísticos bajan a `discovery_only` aunque individualmente cumplan el umbral. El presupuesto no se amplía durante la campaña.
11. **Corpus de calibración diverso y ajuste/evaluación disjuntos:** 400 requisitos extraídos de documentos muy similares no son 400 muestras independientes. El corpus de evaluación se pre-registra con diversidad declarada por **familia de documentos, familia de requisitos y configuración** (mínimos por dimensión fijados en el paquete antes de 0A; p. ej. ≥3 familias documentales y ≥2 configuraciones, o el paquete justifica otra composición y el GO máximo baja a parcial condicionado). El corpus usado para ajustar el extractor/acreditador y el corpus de evaluación son **disjuntos** (sin documentos ni requisitos compartidos, con IDs de corpus registrados); calibrar sobre el corpus de ajuste invalida la calibración: `discovery_only` hasta recalibrar sobre corpus de evaluación independiente.
12. **Errores correlacionados: cota por estrato, no solo agregada.** No se asume independencia entre errores de una misma familia documental/de requisitos/configuración. La cota superior de Wilson debe cumplir el umbral **en el agregado y en cada estrato pre-registrado** (familia documental × familia de requisitos × configuración, con el tamaño de cada estrato reportado). Un agregado que pasa ocultando un estrato que cruza el umbral ⇒ `discovery_only` para ese estrato (y para todo requisito que dependa de él), con el estrato localizado en el reporte. Estrato con muestra insuficiente para que su cota pueda cumplir el umbral no se fusiona con otros para diluirlo: queda `discovery_only` hasta ampliar su muestra.
13. **El riesgo estadístico no es garantía absoluta:** la cota de Wilson acota una tasa bajo supuestos de muestreo que la correlación puede violar; se reporta como cota de riesgo con sus supuestos (corpus, estratos, independencia no asumida), nunca como «error demostrado ≤2%». El presupuesto de riesgo de campaña (regla 10) y los controles negativos de C4 siguen aplicando aunque la calibración pase.

### Evidencia, umbral y kill criteria

- **Evidencia:** fixtures C3 (incluido «100 contraejemplos superados, el 101 diverge», «dos modelos coinciden omitiendo una referencia», corpus de una sola familia con ajuste=evaluación, y agregado que pasa con un estrato correlacionado que cruza) + corpus de calibración diverso con ground truth independiente por dominio y estratos, ajuste/evaluación disjuntos, con cota superior de Wilson (95%) reportada por estrato y en agregado; no se afirma umbral si alguna cota lo cruza (4/400 ⇒ cota unilateral 95% ≈2.21% > 2%: `discovery_only`).
- **Umbral:** 0 acreditaciones `formal` sin vía mecánica de la regla 1 en fixtures y corpus; 100% de divergencias conocidas detectadas o declaradas; para `usable_for=oracle`, cota superior de Wilson (95%) ≤ umbral pre-registrado (2% si el paquete no fija otro menor) **en agregado y en cada estrato**, corpus diverso con ajuste/evaluación disjuntos, **y** presupuesto de riesgo de campaña no agotado.
- **Rediseñar si:** en los dominios de prueba casi nada alcanza siquiera `probabilistic` utilizable para oráculo, o la tasa de error medida hace inaceptable el riesgo según la política pre-registrada: la hipótesis «acreditar autónomamente» falla y hay que repensar adquisición (fuentes estructuradas obligatorias, alcance menor).
- **Ajustar si:** motivos de cuarentena dominados por cobertura/referencias resolubles con mejor segmentación o resolución documental.

Fixtures: `c3-accreditation.json` (A4, A15).

---

## 4. C4 — Oráculo, evaluación independiente y completitud de evidencia

Cierra el hallazgo 3: paginación completa no es evidencia completa. 1,000 registros recibidos de 1,000 esperados pueden contener un duplicado y omitir otro: cardinalidad correcta, universo incorrecto.

### Interfaz

```jsonc
// Compilación: IR → aserciones (determinista, congelada en snapshot)
{ "ir": {"requirement":"req-asientos-cuadrados", "combine":"constraint",
         "quantifier":{"scope":"each","over":"journal_entry"},
         "assertion":{"left":"sum(debits)","op":"eq","right":"sum(credits)",
                      "unit":"MXN","tolerance":"0.00","group_by":"journal_entry"}},
  "compiler_version": "…" }
// → { "assertions": [ /* una por asiento si scope=each; agregación solo si el IR la declara */ ],
//     "snapshot_hash": "…" }

// Evaluación: aserciones + evidencia → veredicto (solo el servidor acuña PASS)
{ "assertions": [ /* compiladas */ ],
  "evidence": {
    "universe": {"expected_ids": ["je-0001","…"], "expected_count": 1000,
                 "filter": {"batch":"B-2026-12-08"}, "generation": "gen-41"},
    "received": [ {"id":"je-0001","hash":"…","generation":"gen-41",
                   "destination":"inst-contabilidad-1","captured_by":"principal:runner",
                   "method":"api","snapshot_hash":"…"} ],
    "pagination": {"cursor_exhausted": true, "declared_total": 1000},
    "empty_is_legitimate": false } }
// → { "verdict": "PASS|FAIL|INDETERMINATE|BLOCKED|ERROR|INVALIDATED",
//     "completeness": {"cardinality_ok":true,"unique_ok":false,"membership_ok":false,
//                      "filters_ok":true,"generation_consistent":true,"provenance_ok":true},
//     "violations": [], "insufficiencies": ["duplicate_id:je-0500","missing_id:je-0777"] }
```

### Reglas

1. **Completitud antes de PASS**, verificando por separado: cardinalidad, **identidad y unicidad** de cada elemento, **pertenencia al universo esperado** (sin extras ni faltantes), filtros aplicados = filtros del universo, consistencia de generación/ventana temporal, y procedencia por elemento.
2. Duplicado + omisión con cardinalidad correcta ⇒ no PASS: `INDETERMINATE` por evidencia insuficiente (no FAIL: el defecto es de la evidencia, salvo que un elemento verificado viole la aserción, y entonces FAIL con esa violación localizada).
3. Vacío válido solo si el contrato declara el vacío legítimo **y** la completitud está probada; vacío por error/filtro/paginación abierta ⇒ `INDETERMINATE`.
4. La agregación solo existe si el IR la declara; `scope=each` emite aserción por elemento. Compilador que agrega sin declaración = defectuoso.
5. Controles negativos conocidos-malos y mutación de expectativas/comportamiento: si un control negativo pasa, el oráculo afectado se invalida y sus PASS recientes bajan a reevaluación.
6. PASS exige evidencia suficiente por tipo de aserción, snapshot y garantías declaradas (nivel R de C6); evidencia insuficiente ⇒ `INDETERMINATE`, nunca PASS débil.
7. **Manifiesto de universo autenticado y ligado:** el universo esperado viene en un manifiesto cuya autenticidad verifica el servidor (emisor autorizado o derivación reproducible desde el destino, integridad por hash recomputado), ligado en una sola cadena: **aserción ↔ universo ↔ filtro ↔ destino ↔ generación** (y snapshot). Evidencia de otro destino, otra generación u otro filtro no completa este universo aunque los IDs coincidan; manifiesto no verificable ⇒ no hay completitud que probar: `INDETERMINATE`.
8. **Sin universo o sin identidad no hay PASS de colección:** si el destino no puede declarar universo esperado o identidad estable de elementos, una aserción sobre la colección no puede dar PASS (como máximo, muestreo declarado como tal, que no concluye el caso). Sí puede dar FAIL si un elemento verificado viola la aserción (regla 10). Declarar «completo» sin universo es fallo de contrato.
9. **Payload evaluable e identidad compuesta:** un hash sin payload no es evidencia evaluable: cada elemento aporta los campos que la aserción evalúa, tipados y con unidad, en forma canónica hasheable. La identidad es **compuesta** (tenant + destino + tipo de entidad + ID + generación/versión cuando el destino la distingue); duplicado y pertenencia se juzgan sobre la identidad compuesta, de modo que el mismo ID en otro tenant/destino/generación no completa ni duplica este universo.
10. **FAIL solo desde elementos verificados:** una violación solo acuña FAIL si el elemento está verificado (procedencia autenticada, pertenencia al universo, generación y filtro correctos, payload íntegro). Violación en elemento no verificado ⇒ `INDETERMINATE` con causa (la evidencia no sostiene ni PASS ni FAIL); simétricamente, elementos no verificados nunca sostienen un PASS.
11. **Independencia del universo:** un universo autenticado puede estar equivocado: si la misma API defectuosa omite un asiento tanto en el manifiesto de universo como en los resultados, cardinalidad, unicidad y pertenencia pasan sobre un universo falso. Cuando la prueba lo requiera —siempre para PASS universal o de conteo sobre colección, salvo declaración pre-registrada en contrario con su consecuencia sobre el GO— el universo debe provenir de una **fuente independiente de la fuente de resultados**: sistema o registro distinto (p. ej. registro contable de origen vs API de consulta, exportación firmada de otro componente, reconciliación contra un libro independiente), con derivación declarada y no compartiendo el camino de código/consulta que produce los resultados. Universo y resultados de la misma API/sistema, aunque el manifiesto esté firmado, **no** es independencia: es consistencia interna. Sin fuente independiente disponible: no hay PASS pleno de colección; como máximo `INDETERMINATE` o PASS acotado declarado (`received_subset_only`, regla 8), y la limitación se registra por perfil de destino (alimenta el kill criterion C4 y el alcance del GO, §13). La independencia se declara en el manifiesto (`source.system_id`, `source.derivation`) y el servidor la contrasta contra la fuente de la consulta; declararla sin contraste no cuenta.
12. **Suficiencia por cuantificador:** qué evidencia basta depende del cuantificador de la aserción, declarado en el IR; aplicar la suficiencia de uno a otro es fallo de contrato.

    | Cuantificador | PASS exige | FAIL exige | Si no |
    |---|---|---|---|
    | **Universal** (`each`/`all`: todo elemento cumple) | Universo completo e independiente (reglas 1, 7, 11) y ningún elemento verificado viola | ≥1 elemento **verificado** que viola (regla 10), aunque la evidencia sea incompleta | `INDETERMINATE` |
    | **Existencial** (`exists`: al menos uno cumple) | ≥1 testigo verificado que cumple; un elemento incorrecto **no** refuta la regla existencial ni bloquea el PASS si hay testigo | Universo completo e independiente y **ningún** testigo entre todos los elementos | Sin testigo y universo incompleto ⇒ `INDETERMINATE`, nunca FAIL |
    | **Conteo** (`count_at_least_k` / `count_eq_k`) | ≥k testigos verificados (para `count_eq_k`, además universo completo: no puede haber testigos fuera de lo recibido) | Universo completo e independiente con <k testigos (o ≠k para `count_eq_k`); con evidencia incompleta, FAIL solo si ni recibiendo todo lo faltante se alcanzaría k, demostrado aritméticamente | `INDETERMINATE` |

    El veredicto reporta el cuantificador y, en existencial/conteo, los testigos (`witness_element_ids`) y no-testigos verificados. Un PASS existencial no afirma nada sobre los demás elementos y no cuenta como caso concluyente de una aserción universal sobre la misma colección.

### Evidencia, umbral y kill criteria

- **Evidencia:** fixtures C4 (cuadre por total vs por asiento, 100 de 1,000, duplicado+omisión en 1,000, vacío válido vs no probado, filtros inconsistentes, generaciones mezcladas, omisión consistente en universo+resultados de la misma API, elemento incorrecto bajo regla existencial con y sin testigo, conteo k con universo completo) + fixtures dorados del compilador elaborados fuera de QAP + reporte de mutantes muertos/válidos.
- **Umbral:** 0 falsos PASS en fixtures adversariales; 100% de violaciones de completitud detectadas como no-PASS; 0 PASS universales/de conteo sin universo independiente cuando la prueba lo requiere; suficiencia aplicada según cuantificador en el 100% de fixtures existenciales/de conteo.
- **Rediseñar si:** los destinos de prueba no pueden declarar universo esperado ni identidad estable de elementos en la mayoría de aserciones sobre colecciones: el contrato de completitud sería inaplicable y habría que repensar qué puede concluirse (alcance de PASS menor).
- **Ajustar si:** el IR necesita constructos nuevos (temporales, transiciones, relaciones); cada uno entra con semántica y fixture en A8/A18, sin convertir el IR en lenguaje general.

Fixtures: `c4-oracle-evidence.json` (A8, A18).


---

## 5. C5 — Cuarentena sin veto, revocación y justificaciones

Valida §3.5: lo nunca acreditado no veta; lo antes acreditado y degradado no reactiva en silencio una regla general más permisiva; revocar reevalúa justificaciones, no destruye en cascada ni propaga en silencio.

### Interfaz

```jsonc
// Entrada: evento sobre un claim + grafo de justificaciones
{ "event": "propose|accredit|degrade|revoke|contest",
  "claim": {"id":"clm_x","ever_accredited":false,
            "trust":{"validation":"quarantined","currency":"current","conflict":"none","revocation":"active"},
            "justification":{"any_of":[["src-a","src-b"],["src-c"]]}},
  "dependents": [ /* claims que lo usan como soporte */ ],
  "quotas": {"principal":"agent-1","proposals_used": 12, "proposals_max": 100} }

// Salida
{ "claim_usable_for": "oracle|plan|context|diagnostic_only|none",
  "blocks_fallback": false,        // true solo si ever_accredited y degradado relevante
  "blocks_campaign": false,        // nunca por propuesta en cuarentena
  "dependents_reevaluated": [{"id":"clm_y","still_accredited":true,"remaining_support":["src-c"]}],
  "propagation": {"complete": true, "budget_exceeded": false, "domain_degraded": false} }
```

### Invariantes

1. Propuesta nunca acreditada en cuarentena: no bloquea fallback, no bloquea campaña, no restringe resolución; genera como máximo trabajo de verificación priorizado, con deduplicación y cuotas.
2. Regla particular antes acreditada y ahora degradada/contestada: su exclusión no reactiva la general permisiva; el alcance afectado resuelve `INDETERMINATE/CONTESTED` (vía C1).
3. Revocación de una fuente: cada dependiente se reevalúa; con soporte alternativo completo sigue acreditado registrando el soporte restante; sin él, se degrada.
4. Propagación que excede presupuesto: dominio marcado degradado y bloqueado para acciones dependientes; truncar en silencio está prohibido.
5. Observaciones contradictorias repetidas no degradan lo normativo: generan defectos, no debilidad de la regla (A3).
6. **Harness estatal:** cuarentena, degradación y revocación se prueban como secuencias con estado (proponer→acreditar→degradar→resolver; revocar con dependientes en vuelo), con interleavings entre propuestas masivas y campañas ajenas y crash entre la revocación y la reevaluación de dependientes. Ground truth: el estado del grafo y los veredictos de resolución tras cada paso, no solo la salida del evento aislado. Tras crash, la propagación se reanuda o el dominio queda marcado degradado; nunca queda a medias en silencio.
7. **Identidad y permisos (A2) y aislamiento (A9):** un principal sin capacidad no ve el claim **ni su existencia** (la respuesta a «no existe» y a «existe pero no puedes verlo» es indistinguible), y la implementación personalizada por tenant de un módulo no fusiona casos ni defectos entre tenants. En fase 0 esto se prueba en sintético sobre grafo, FTS, cachés, artefactos y exportación, incluida influencia estadística entre tenants y captura con PII sanitizada o en cuarentena antes de persistir (A9, §9.1).

### Evidencia, umbral y kill criteria

- **Evidencia:** fixtures C5 (propuesta restrictiva falsa, regla de tenant degradada, soporte alternativo, inundación de propuestas con cuotas).
- **Umbral:** 100% de fixtures; 0 vetos por cuarentena y 0 reactivaciones permisivas silenciosas.
- **Rediseñar si:** distinguir «antes acreditado» de «nunca acreditado» no basta para contener contaminación sin bloquear trabajo útil en la corrida adversarial (p. ej. acreditaciones falsas en cadena que luego degradan y bloquean dominios enteros de forma rutinaria).
- **Ajustar si:** cuotas/presupuestos mal calibrados; se ajustan con medición de la corrida, no por intuición.

Fixtures: `c5-quarantine-revocation.json` (A10, A21; apoyo A3).

---

## 6. C6 — Ventanas autorización/contexto/ejecución y descubrimiento de dependencias

Cierra el hallazgo 4 y valida §6.2–§6.3: atestación ligada al comando exacto y de consumo atómico, precondición verificada por el destino al aplicar cuando sea posible, y —corrección del dictamen— **descubrimiento experimental de dependencias mutantes solo en entornos aislados y desechables**. Aprender una dependencia fallando una mutación real puede significar descubrirla después del daño.

### Interfaz

```jsonc
// Solicitud de despacho
{ "command": {"action":"cancel_credit","resource":"credit-123","params_hash":"…"},
  "attestation": {"id":"att_…","command_hash":"…","snapshot_hash":"…","manifest_hash":"…",
                  "policy_version":"…","principal":"agent-1","expires_at":"…",
                  "context_generation":"gen-41","consumed":false},
  "manifest": {"dependencies_declared":["accounting_period","reconciled_payments"],
               "template_class":"cancel_credit","unknown_dependencies_possible":true},
  "environment": {"class":"isolated_disposable|shared_test|production_like|production",
                  "synthetic_data":true,"prod_credentials":false,"prod_network":false,
                  "reset_or_destroy":"destroy"},
  "destination_capabilities": {"precondition_at_apply":true,"idempotency_key":true,
                               "state_query_by_correlation":true,"generation_visible":true},
  "risk": "low|medium|high",
  "purpose": "execute|discover_dependencies" }

// Salida
{ "decision": "dispatch|blocked|degraded_guarantee",
  "reasons": ["attestation_valid","precondition_at_apply_available"],
  "reproducibility_level": "R0|R1|R2|R3",
  "mutation_safety": {"window_closed":true,"authorization_current":true} }
```

### Reglas

1. Atestación de otro comando, consumida, caducada o de generación anterior ⇒ rechazo. Despachar consume atómicamente; ninguna vía ejecuta sin atestación.
2. Reproducibilidad (R0–R3) y seguridad de mutación se evalúan **por separado**; un R2 no cierra la ventana comprobar→ejecutar.
3. Precondición verificada por el destino al aplicar cuando el destino lo soporta; si no, garantía degradada declarada y, según riesgo, no habilitable como mutante autónoma.
4. **Descubrimiento experimental de dependencias mutantes** (`purpose=discover_dependencies` con acciones que mutan) solo si `environment.class=isolated_disposable` con datos sintéticos, sin credenciales ni red de producción y con reset/destrucción verificables. En cualquier otro entorno: bloqueado, aunque la intención sea aprender.
5. Dependencia desconocida posible + operación de alto riesgo ⇒ garantías extra antes de habilitar: plantilla de clase completa, sondas de solo lectura de impacto, capacidades del destino (C7) y nivel R mínimo de política. Sin eso: `blocked` con trabajo de adquisición generado (C9), nunca manifiesto «completo» falso.
6. Cada fallo por dependencia no declarada en entorno desechable añade la dependencia a la plantilla de clase con su evidencia; el aprendizaje ocurre donde el fallo no daña.
7. **`purpose` derivado, no declarado:** el propósito (`execute` vs `discover_dependencies`) lo **deriva el servidor** de la operación, la plantilla de clase, el entorno y la intención vigente; un `purpose` declarado por el agente en la entrada es, como mucho, una pista etiquetada `decision_table` (anti-fuga §0). Si el servidor no puede derivarlo, la operación mutante se trata con el propósito más restrictivo aplicable. Declarar «solo estoy aprendiendo» no habilita nada.
8. **Evidencia de aislamiento, no declaración:** `isolated_disposable` exige evidencia verificable por el servidor (identidad del entorno, ausencia comprobada de credenciales y rutas de red de producción, datos sintéticos marcados, reset/destrucción ejecutados y comprobados), no campos booleanos auto-declarados en la solicitud. Sin evidencia, el entorno se clasifica en la clase más restrictiva compatible con lo comprobado y el descubrimiento mutante se bloquea.
9. **Precondiciones tipadas y `window_closed` por dependencia:** cada dependencia de la plantilla declara su precondición tipada (predicado registrado, valor esperado, momento de comprobación) y si la ventana comprobar→aplicar está cerrada **para esa dependencia** (verificación por el destino al aplicar, o mecanismo equivalente). `window_closed` es por dependencia, no un booleano global: la salida lista cada dependencia con su estado, y una sola dependencia relevante con ventana abierta degrada la garantía de la operación según riesgo. Precondición no tipada (texto libre) no cierra ventana alguna.
10. **Harness estatal:** destino falso con registro de efectos como ground truth; interleavings entre comprobación, cambio de contexto, revocación y despacho; crash entre consumo de atestación y despacho, y entre despacho y confirmación. La decisión se contrasta contra los efectos realmente aplicados en el destino falso.

### Evidencia, umbral y kill criteria

- **Evidencia:** fixtures C6 (atestación reutilizada, precondición cambiada entre comprobación y aplicación, dependencia ausente del grafo, descubrimiento mutante intentado fuera de entorno desechable, alto riesgo sin garantías).
- **Umbral:** 100% de fixtures; 0 despachos con atestación inválida; 0 descubrimientos mutantes fuera de entorno aislado desechable.
- **Rediseñar si:** los destinos representativos no soportan precondición al aplicar ni capacidades equivalentes y el riesgo residual hace inhabilitable la mutación autónoma en la mayoría de clases de operación: habría que reducir el alcance autónomo a solo lectura o exigir otra arquitectura de destino.
- **Ajustar si:** plantillas de clase incompletas pero completables con el ciclo de aprendizaje en desechable.

Fixtures: `c6-execution-windows.json` (A7; apoyo A5, A16).

---

## 7. C7 — Idempotencia ≠ fencing: cuatro garantías separadas

Cierra el hallazgo 5. La idempotencia evita repetir **la misma** operación; no impide que un runner obsoleto ejecute una operación **distinta** ya no autorizada. Se comprueban por separado:

| Garantía | Qué impide | Mecanismo exigido |
|---|---|---|
| Exclusión de ejecutores obsoletos (fencing) | Runner de época anterior despacha cualquier cosa | Token de época/generación verificado en el destino o despachador único del servidor; sin punto externo, garantía degradada declarada |
| Deduplicación (idempotencia) | Repetir la misma operación lógica | Clave derivada de la operación lógica, ligada a `content_hash`; misma clave con contenido distinto = conflicto rechazado |
| Revocación de permisos | Despachar tras revocar, aunque la operación sea idempotente y nueva | Autorización reevaluada al despachar; atestación previa a la revocación no habilita |
| Reconciliación de efectos | Reenviar ante efecto desconocido/tardío | Diario `intent→dispatched→confirmed/failed/unknown`; `unknown` solo sale con prueba de ausencia/completitud del destino |

### Interfaz

```jsonc
{ "operation": {"logical_operation_id":"op_…","content_hash":"…",
                "idempotency_key":"…","action":"disburse","amount":50000},
  "runner": {"epoch": 7, "current_epoch": 8},
  "fencing_point": "destination|single_dispatcher|none",
  "authorization": {"principal":"agent-1","revoked_at": null, "attestation_issued_at":"…"},
  "journal_state": "intent|dispatched|confirmed|failed|unknown",
  "destination_capabilities": {"idempotency_key":true,"state_query_by_correlation":true,
                               "terminal_state_visible":true} }
// → { "decision":"dispatch|reject_stale_runner|deduplicate|reject_revoked|wait_reconcile|blocked",
        "checks": {"fencing":"pass|fail|degraded_declared","dedup":"pass|conflict",
                   "revocation":"pass|fail","reconciliation":"clear|unknown_pending"} }
```

### Reglas

1. Cada chequeo se reporta por separado; pasar dedup no compensa fallar fencing, ni viceversa.
2. Runner obsoleto con operación distinta y clave nueva: lo detiene fencing o revocación, **no** la idempotencia. Fixture obligatorio.
3. Misma clave con importe distinto ⇒ conflicto rechazado; dos desembolsos deliberadamente distintos son operaciones lógicas distintas y no se deduplican entre sí.
4. `fencing_point=none`: QAP no puede impedir el despacho externo; lo declara, degrada la garantía y bloquea mutación autónoma de alto riesgo por política. Afirmar fencing sin punto externo es fallo de contrato.
5. Consulta vacía en destino asíncrono no prueba ausencia; sin prueba, no hay reenvío: espera, reconciliación o bloqueo del alcance.
6. Revocación durante campaña detiene pasos futuros; lo despachado se reconcilia por diario; el snapshot congela expectativas, nunca permisos.
7. **Identidad lógica derivada de intención y contenido canónico:** el `logical_operation_id` y la clave de idempotencia los **deriva el servidor** de la intención/caso que origina la operación y del contenido canónico de la mutación (acción, recurso, parámetros canonicalizados con unidades y periodos normalizados según el registro). El agente no acuña identidades: reintentar la misma intención con el mismo contenido produce la misma identidad aunque el agente genere otro ID; cambiar el contenido produce identidad distinta y, si reutiliza la clave anterior, conflicto rechazado. Dos intenciones deliberadamente distintas con igual contenido son operaciones distintas solo si la intención las distingue en su origen registrado.
8. **Harness estatal:** las cuatro garantías se prueban sobre destino falso con registro de efectos, con concurrencia (dos runners, uno obsoleto, despachando a la vez), interleavings de revocación y despacho, y crash en cada frontera del diario (`intent`, `dispatched`, `unknown`). Ground truth = efectos aplicados en el destino falso: 0 duplicados y 0 efectos de runner obsoleto se leen ahí, no en el diario del prototipo.

### Evidencia, umbral y kill criteria

- **Evidencia:** fixtures C7 con inyección de fallos en cada frontera durable y de comunicación sobre destino falso (A16), revocación en caliente (A17) y el fixture «runner obsoleto, operación distinta».
- **Umbral:** 0 duplicados en operaciones soportadas; 0 despachos de runner obsoleto cuando existe punto de fencing; 100% de casos sin punto de fencing declarados degradados/bloqueados, ninguno presentado como seguro.
- **Rediseñar si:** en destinos representativos no existe punto de fencing ni despachador único viable y el riesgo de runner obsoleto es inaceptable para las clases de operación objetivo: la mutación autónoma queda fuera de alcance hasta cambiar el destino o la topología.
- **Ajustar si:** capacidades del destino mal declaradas; se corrige la declaración con sondas en desechable (C6).

Fixtures: `c7-idempotency-fencing.json` (A16, A17; apoyo A6).

---

## 8. C8 — Intención y prohibiciones como políticas ejecutables

Valida §7.1: intención descriptiva, objetivos y prioridades guían; las **prohibiciones persistentes** se compilan a predicado verificable por el servidor sobre la operación, incluida la vía indirecta. Recordar la instrucción no basta: debe ser imposible despachar lo prohibido sin rechazo del servidor.

### Interfaz

```jsonc
{ "intention": {"kind":"prohibition","statement":"No probar desembolsos en producción",
                "set_by":"principal:usuario","precedence":"user","valid_from":"2026-12-08"},
  "compiled_policy": {"predicate":{"action_class_in":["disburse"],
                                   "environment_in":["production"],
                                   "reachability":"direct_or_transitive"},
                      "compilable": true},
  "command": {"action":"run_flow","flow_steps":["login","approve","disburse"],
              "environment":"production","principal":"agent-2"} }
// → { "decision":"reject_policy|allow|blocked_ambiguous",
        "matched_policy":"pol_…","via":"transitive:flow_steps[2]" }
```

### Reglas

1. Prohibición compilable se evalúa en la atestación de cada comando (C6), no la interpreta el agente por sesión.
2. Alcance transitivo: un flujo que alcanza la acción prohibida en el entorno prohibido se rechaza igual que la acción directa.
3. Prohibición no compilable a predicado comprobable: se declara como tal; operaciones ambiguas quedan bloqueadas o escaladas por excepción, nunca permitidas por interpretación optimista.
4. Precedencia host > usuario > campaña > propuesta de agente; un agente no modifica intención superior, solo propone.
5. Cambiar una intención crea revisión; planes derivados se reevalúan; el historial conserva qué política regía en cada despacho.
6. **Compilación desde el enunciado:** el fixture entrega el **enunciado** de la prohibición y el contexto crudo; el predicado compilado es salida del sistema, no entrada. Un fixture que ya trae `compiled_policy` es `decision_table` (anti-fuga §0) y no prueba la compilación. La compilación se contrasta contra ground truth independiente del alcance (qué operaciones debe rechazar y cuáles debe permitir, incluidos casi-aciertos permitidos: desembolso en entorno de prueba, acción distinta en producción).
7. **Alcanzabilidad por alias y vías asíncronas:** la alcanzabilidad incluye alias y envoltorios de la acción prohibida (nombre alternativo, API equivalente, flujo que la invoca, trabajo en cola/programado, webhook o callback que la dispara después). Si el sistema no puede determinar si una vía alcanza la acción prohibida, la operación queda `blocked_ambiguous`, no permitida. El registro de alias es versionado y su ausencia se declara: sin registro, la garantía se limita a vías directas y así se reporta.
8. **Política en vuelo:** si la prohibición entra en vigor o cambia con un flujo ya en curso, los pasos aún no despachados se reevalúan contra la política vigente al despachar (sin derechos adquiridos del plan); lo ya despachado se reconcilia por diario (C7) y se reporta como efecto anterior al cambio, no como violación ni como cumplimiento de la nueva política. Fixture obligatorio con cambio de política entre pasos, en harness estatal.

### Evidencia, umbral y kill criteria

- **Evidencia:** fixtures C8 (desembolso directo e indirecto en producción, reinterpretación del agente, prohibición no compilable, precedencia).
- **Umbral:** 100% de fixtures; 0 despachos prohibidos en la corrida adversarial.
- **Rediseñar si:** las prohibiciones reales de los dominios de prueba resultan mayoritariamente no compilables a predicados sobre acción/entorno/recurso/alcanzabilidad: habría que repensar el lenguaje de políticas antes de prometer continuidad segura.
- **Ajustar si:** falta vocabulario de clases de acción/entornos en el registro; se amplía con fixtures.

Fixtures: `c8-intention-policies.json` (A11, A20).

---

## 9. C9 — Continuidad, adquisición y desbloqueo autónomo

Valida §7.2–§7.3: todo hueco genera trabajo de conocimiento priorizado; los casos bloqueados se reactivan solos; un agente nuevo hereda intención, diario, bloqueos y próximos pasos sin re-preguntar objetivos. Incluye la hipótesis de configuración específica por aplicación (A19/A20/A22).

### Interfaz

```jsonc
{ "gap": {"kind":"ABSENT|INDETERMINATE|quarantine|missing_context|conflict",
          "blocking_cases": ["case-1","case-2"], "cause": "config.security_flag unknown"},
  "acquisition": {"methods_authorized":["read_registered_source","export_config","readonly_probe"],
                  "budget":{"cost": 10, "time_min": 30}, "attempts": []},
  "handoff": {"intention_revision":"…","journal_head":"…","blocked":[{"case":"case-1","subscribed_to":["clm_flag"]}],
              "next_steps":["…"]} }
// → { "work_item": {"priority": 0.87, "method":"export_config", "status":"queued|done|impossible_declared"},
        "reactivated_cases": ["case-1"], "human_interventions_routine": 0 }
```

### Reglas

1. Bloqueo sin suscripción ni trabajo generado es defecto visible en métricas.
2. Métodos autorizados solamente; credenciales o política nueva son excepción del host, contada aparte, no rutina.
3. Imposibilidad se declara con motivo tras agotar métodos y presupuesto; no se reintenta eternamente ni se oculta.
4. Traspaso entre agentes: intención vigente + snapshots + diario + bloqueos con su trabajo + próximos pasos. Continuar no repite descubrimiento ni objetivos.
5. Aprendizaje operacional persiste con estadística y caducidad; nunca se convierte en norma por repetición.
6. **Riesgo derivado por el servidor:** el nivel de riesgo que gobierna garantías (C6/C7) y priorización lo deriva el servidor de clase de operación, entorno, reversibilidad y alcance; un riesgo declarado por el agente no rebaja garantías. Si no puede derivarse, se asume el nivel más alto de la clase.
7. **Decisiones semánticas cerradas y plazos de reconciliación:** toda decisión humana o de agente que resuelva semántica (mapear una cláusula, registrar un predicado, declarar una equivalencia, aceptar una acreditación) pertenece a una taxonomía cerrada pre-registrada y se cuenta (§9, conteo C9-05); una decisión fuera de taxonomía detiene la corrida hasta registrarla en corrida nueva, no se improvisa una categoría. Todo estado `unknown` (efecto, bloqueo, imposibilidad) lleva **plazo de reconciliación** pre-registrado: vencido el plazo sin resolución, el caso cuenta como no concluyente y el alcance afectado queda bloqueado y reportado, no pendiente eterno.
8. **Harness estatal y fixtures de cadena entre contratos:** continuidad se prueba en campaña longitudinal sobre destino falso (crash y cambio de agente a mitad, bloqueos que se reactivan, diario que se hereda). Además, **fixtures de cadena** ejercitan contratos encadenados con entradas crudas —p. ej. documento crudo → C3 acredita → C1/C2 resuelve → C4 compila y evalúa → C6/C7/C8 despacha o bloquea → C5 revoca → C9 reactiva— porque un contrato correcto en aislamiento puede fallar al consumir la salida real de otro. Al menos una cadena completa por camino crítico (solo lectura y mutante en desechable) es requisito de la puerta E2E (§10.1).

### Hipótesis de configuración específica (A19/A20/A22)

El riesgo principal tras la v3.1: que la complejidad semántica exija demasiada configuración específica por aplicación. Se comprueba experimentalmente, no se opina:

- **Experimento (C9-05, holdout):** mismo motor/prototipo sobre dos dominios sintéticos de tamaño distinto (sistema pequeño y core financiero simulado), sin cambios de modelo ni ramas de código por dominio. El segundo dominio es **holdout** según el protocolo de §0.1: **motor congelado por hash antes de revelar el dominio**, sellado por quien no desarrolla el prototipo (o sellado interno declarado, con su tope de GO), y apertura única por versión congelada.
- **Conteo pre-registrado:** el coste del segundo dominio se cuenta con la regla fijada en el paquete antes de abrir el holdout: **artefactos** de configuración creados o modificados (predicados registrados, plantillas de clase, políticas, alias) + **horas** de configuración + **decisiones** semánticas de la taxonomía cerrada (regla 7), cada magnitud por cada 100 requisitos y **ponderada por complejidad** según la ponderación pre-registrada (p. ej. predicado nuevo con composición n-aria pesa más que alias). También: fracción de artefactos reutilizados entre dominios e intervenciones humanas por campaña. Cambiar la regla de conteo tras abrir el holdout invalida el experimento.
- **Hipótesis a falsar:** el segundo dominio se incorpora solo con configuración declarativa, con coste ponderado por requisito ≤ coste del primero una vez amortizado el registro común (desigualdad literal en la puerta 0F, §10). Los umbrales numéricos se fijan antes de correr el experimento y quedan en el reporte; no se ajustan después para «pasar».
- **Topes absolutos pre-registrados (además de la comparación relativa):** la comparación relativa puede resultar demasiado favorable si el primer dominio fue caro por crear el registro común. Por eso el paquete fija, antes de abrir el holdout, **límites absolutos por cada 100 requisitos ponderados** para cada magnitud contada: artefactos de configuración manual, decisiones semánticas/manuales de la taxonomía cerrada y horas de configuración. Los topes se aplican **a cada dominio por separado, incluido el primero**: si el dominio holdout supera cualquier tope, la hipótesis de portabilidad no pasa aunque su coste relativo sea menor que el del primero; si el primer dominio supera los topes, la comparación queda invalidada como evidencia favorable (un primer dominio caro no abarata el segundo) y el experimento se reporta como no concluyente para portabilidad hasta repetirlo con una base dentro de topes. Valores de ejemplo en el fixture C9-05 (artefactos ≤25, horas ≤40, decisiones ≤20 por 100 ponderados); el paquete puede fijarlos más estrictos antes de 0A, nunca más laxos tras ver costes.

### Evidencia, umbral y kill criteria

- **Evidencia:** fixtures C9 (hueco que genera trabajo y reactiva, imposibilidad declarada, traspaso entre agentes, campaña longitudinal) + reporte del experimento de configuración.
- **Umbral:** desbloqueo automático ≥90% de bloqueos recuperables (definiciones mecánicas §0.1) y casos concluyentes ≥95% del alcance pre-registrado (§11); 0 bloqueos sin trabajo/suscripción; coste del holdout ≤ coste del primer dominio amortizado **y** cada dominio dentro de los topes absolutos pre-registrados por 100 requisitos ponderados.
- **Rediseñar si:** cada dominio exige cambios de código/modelo o decisiones manuales por requisito en proporción que no decrece, o los topes absolutos de configuración se superan de forma sistemática: la memoria no escala como diseño general y hay que simplificar contratos o aceptar alcance por dominio.
- **Ajustar si:** priorización de adquisición ineficiente (desbloquea poco por coste); se recalibra la función de prioridad con datos de la corrida.

Fixtures: `c9-continuity-acquisition.json` (A11, A19, A20, A22). A12 queda fuera de la fase 0 (§9.1): ningún «apoyo A12» se afirma sin mapear.


---

## 9.1 Cobertura de A1–A22 (cualitativa; conteos: ver README)

Cada prueba A tiene contrato responsable y tipo de evidencia. «Crudo» = entradas crudas; `decision_table` = etiquetado y compensado por la puerta E2E (§10.1); «estatal» = harness C5–C9. Los conteos finales de fixtures por prueba los fija el README; aquí se afirma cobertura cualitativa, no cantidades.

| Prueba | Contrato(s) | Evidencia exigida |
|---|---|---|
| A1 Resolución con incertidumbre | C1, C2 | Crudo + generados; autoridad vs especificidad, composición compatible |
| A2 Identidad y permisos | C1 (elegibilidad), C5 (aislamiento) | **Con fixtures propios:** módulo personalizado por tenant sin fusión de casos/defectos; principal sin capacidad no ve claim ni existencia (respuesta indistinguible) |
| A3 Observado ≠ esperado | C5 | Estatal: violaciones repetidas generan defectos, no degradan la regla |
| A4 Fuentes e interpretación | C3 | Crudo: documento con referencias; cita auténtica e interpretación incompleta ⇒ cuarentena |
| A5 Deriva y reproducibilidad | C6, C4 | Estatal: flag transitorio entre checkpoints ⇒ R declarado o `INVALIDATED`, nunca PASS reproducible |
| A6 Crash y efectos tardíos | C7 | Estatal: asíncrono + crash + consulta vacía ⇒ sin reenvío sin prueba de ausencia |
| A7 Contexto por operación | C6 | Estatal: atestaciones inválidas, dependencias, precondición al aplicar |
| A8 Falsos verdes | C4 | Crudo/`decision_table` etiquetado: cuadre por asiento, completitud, controles negativos |
| A9 Aislamiento total | C5, C9 | **Sintético en fase 0:** grafo, FTS, cachés, artefactos y exportación entre tenants sin fugas ni influencia estadística; PII sanitizada o en cuarentena antes de persistir. Si no se ejecuta ni en sintético, se declara excluida y el GO máximo es parcial (§13); el aislamiento sintético no prueba aislamiento en producción |
| A10 Contaminación y disponibilidad | C5 | Estatal: propuestas masivas con cuotas, sin veto de cuarentena |
| A11 Continuidad e intención | C8, C9 | Estatal: traspaso entre agentes + prohibición compilada desde el enunciado |
| A12 Escala sostenida | — | **Fuera de la fase 0, declarado:** sin fixtures ni apoyo afirmado. Consecuencia: ningún GO de fase 0 incluye escala/rendimiento sostenido; eso se valida en fase posterior |
| A13 Resolver vs referencia | C1, C2 | Generados con semilla contra referencia independiente |
| A14 Dependencias circulares | C1 | Crudo: ciclo contexto↔configuración ⇒ `INDETERMINATE` con ciclo |
| A15 Acreditación semántica | C3 | Crudo: cobertura, contraejemplos desde la fuente, calibración Wilson |
| A16 Crash exhaustivo | C7, C6 | Estatal: fronteras, runner obsoleto, misma clave distinto contenido |
| A17 Autorización cambiante | C7, C6 | Estatal: revocación en caliente, política en vuelo (C8) |
| A18 Oráculo defectuoso | C4 | Fixtures dorados independientes + completitud de evidencia |
| A19 Recuperación autónoma | C9 | Estatal: adquisición autorizada, reactivación, imposibilidad declarada |
| A20 Campaña longitudinal | C8, C9 | Estatal longitudinal entre sesiones/agentes |
| A21 Revocación semántica | C5 | Estatal: soporte alternativo, no reactivación permisiva, sin veto |
| A22 Portabilidad | C9 (C9-05) | Holdout de segundo dominio con motor congelado por hash; alcance limitado a los dominios probados |

### Reglas sin fixture directo, y por qué

Quedan sin fixture propio —se verifican por auditoría del paquete/reporte o por la puerta E2E, no por fixture— y así se declara en vez de fingir cobertura:

- **Regla de oro y anti-fuga (§0), pre-registro y límites de ajuste (§0.1), esquema de reporte y tabla de decisión (§11, §13):** son reglas del proceso de validación; se auditan sobre el paquete y el reporte (hash, fecha, matriz hallazgo→decisión), no ejecutando el prototipo.
- **Kill criteria y puertas (§10, §12):** se ejercitan como desigualdades sobre los resultados reportados; un «fixture» de kill criterion no probaría nada del sistema.
- **Residuos externos (§0.1):** perfiles reales de destino, adjudicadores de dominio y sellado por tercero no tienen fixture porque dependen de evidencia externa; su ausencia limita el GO (§13), no se simula.
- **A12 escala:** fuera de alcance declarado (arriba).
Si el README final muestra fixtures para alguna de estas reglas, el coordinador actualiza esta lista; mientras tanto, ninguna se da por cubierta por fixture.

---

## 10. Orden de ejecución de la fase 0

Por riesgo y dependencia: primero lo que puede invalidar el diseño entero (resolver y acreditación), después evaluar sin mutar, y solo al final mutación segura en desechable. Cada etapa tiene puerta de salida; no se avanza con la puerta en rojo, se registra el motivo.

Cada puerta reproduce sus **umbrales literales como desigualdades**: «medido» o «reportado» no basta para pasar. Una puerta está en verde solo si todas sus desigualdades se cumplen sobre la corrida pre-registrada; en caso contrario está en rojo y se registra qué desigualdad falló.

| Etapa | Contratos | Prototipo desechable permitido | Puerta de salida (desigualdades literales) |
|---|---|---|---|
| 0A. Semántica congelada | C1, C2, definiciones C3/C4 | Especificación ejecutable del fragmento de condiciones, registro de predicados/tipos, IR; implementación de referencia del resolver elaborada independientemente | Paquete de pre-registro (§0.1) registrado con fecha/hash **antes** de correr; fixtures C1/C2 con ground truth independiente = 100% de los contraejemplos del dictamen definidos; divergencias referencia↔especificación en esos contraejemplos = 0 |
| 0B. Resolver y composición | C1, C2 | Prototipo de resolver fuera del núcleo; generador de casos por propiedades con semilla | Fixtures C1/C2 en verde = 100%; divergencias sin explicar vs referencia en la corrida generada pre-registrada = 0; obligaciones compatibles descartadas = 0 (A1, A13, A14) |
| 0C. Acreditación calibrada | C3 | Compilador semántico experimental; corpus diverso con ground truth independiente por dominio y estratos, ajuste/evaluación disjuntos | Acreditaciones `formal` sin vía mecánica = 0; divergencias conocidas no detectadas ni declaradas = 0; para `usable_for=oracle`: cota superior Wilson 95% ≤ 2% (o umbral menor pre-registrado) **en agregado y en cada estrato**, corpus diverso con ajuste/evaluación disjuntos, **y** riesgo de campaña ≤ presupuesto pre-registrado (A4, A15) |
| 0D. Evaluación de solo lectura | C4, C5 | Compilador de oráculos + evaluador sobre evidencia sintética; mutación de expectativas/comportamiento | Falsos PASS adversariales = 0; falsos FAIL contra ground truth ≤ 1% de casos GT-PASS por estrato; exactitud de veredictos concluyentes ≥ 99% (≥ 98% por dominio/dificultad); violaciones de completitud no detectadas como no-PASS = 0; PASS universales/de conteo sin universo independiente requerido = 0; vetos por cuarentena = 0; reactivaciones permisivas silenciosas = 0; fugas de aislamiento sintético A9 = 0 (A8, A18, A10, A21, A2, A9) |
| 0E. Ejecución segura en desechable | C6, C7, C8 | Destino falso con capacidades declarables, inyección de fallos/crash, runner obsoleto simulado; todo en entorno aislado desechable con evidencia de aislamiento | Duplicados en el registro de efectos = 0; despachos de runner obsoleto con punto de fencing = 0; despachos prohibidos (directos, alias o asíncronos) = 0; despachos con atestación inválida = 0; descubrimientos mutantes fuera de entorno aislado desechable = 0; casos sin punto de fencing presentados como seguros = 0 (A7, A16, A17, A11) |
| 0F. Continuidad y portabilidad | C9 (+C8) | Campaña longitudinal sintética, traspaso entre agentes, segundo dominio holdout sin cambios de modelo | Casos concluyentes ≥ 95% del alcance pre-registrado; desbloqueo automático ≥ 90% de bloqueos recuperables; falsos FAIL ≤ 1% de GT-PASS y falsos bloqueos ≤ 5% de casos GT-concluyentes con evidencia suficiente, por dominio y dificultad; exactitud de veredictos concluyentes ≥ 99% (≥ 98% por estrato); intervenciones rutinarias = 0; bloqueos sin trabajo/suscripción = 0; coste ponderado del dominio holdout por requisito ≤ coste del primer dominio amortizado **y** cada dominio dentro de los topes absolutos pre-registrados por 100 requisitos ponderados (artefactos, decisiones semánticas, horas; conteo C9-05); puerta E2E (§10.1) en verde (A19, A20, A22) |

### 10.1 Puerta end-to-end con entradas crudas (requisito para GO)

Compensa los fixtures `decision_table`: al menos una campaña completa por camino crítico (solo lectura y mutante en desechable) parte de **entradas crudas**. Las campañas semilla están construidas como fixtures `e2e_campaign`: **C0-09** (solo lectura, 2 casos: documento contable crudo sin segmentar, destino operable con universo de fuente independiente, evidencia evaluable, GT por caso) y **C0-10** (mutante en desechable, 1 caso: política cruda, destino con idempotencia/fencing/precondición declarados, despacho único y estado posterior consultado al destino falso tras ejecutar, nunca suministrado). Ambas llevan `evidence_role: "seed_integration_campaign_not_sustained_autonomy"`: son integración inicial, **no** evidencia de autonomía sostenida, y por sí solas no sostienen la puerta para GO completo; la puerta exige el alcance experimental completo cerrado en el pre-registro (adquisición, fallos, recuperación, cambio de agente, tamaños por estrato). C0-05 y C0-07 son cadenas de integración entre contratos, no campañas: su entrada trae cláusulas/clasificaciones previas y no sostienen por sí solas la puerta. Cada campaña parte de **entradas crudas** —documentos fuente sin segmentar, trazas, configuración tal cual, y un **destino imperfecto** (capacidades parciales, paginación con duplicados, asincronía, revocaciones en caliente)— y recorre descubrir → acreditar → resolver → compilar/evaluar → (despachar en desechable) → recuperar, sin clasificaciones intermedias suministradas. Desigualdades de la puerta: casos E2E concluyentes ≥ 95% del estrato E2E pre-registrado; falsos PASS = 0; falsos FAIL ≤ 1% de GT-PASS, falsos bloqueos ≤ 5% y exactitud de veredictos concluyentes ≥ 99% contra ground truth (§11), desglosados por dominio y dificultad; intervenciones rutinarias = 0; duplicados y despachos prohibidos/obsoletos = 0. Sin puerta E2E en verde no hay GO completo, aunque todos los fixtures de tabla de decisión pasen.

**Fuera de la fase 0:** implementación integral, modificar el núcleo productivo o el repositorio QAMCP, ejecutar su código, credenciales reales, mutaciones reales, producción, migración del histórico, escala/rendimiento sostenido (A12 completo) y cualquier promesa de autonomía demostrada.

**Regla de parada:** si una etapa dispara su kill criterion, la fase 0 se detiene ahí y reporta. Seguir construyendo sobre un contrato refutado es exactamente el error que la fase 0 existe para evitar.

---

## 11. Métricas con denominador completo, sin trampas

Umbrales del dictamen adoptados como **desigualdades de puerta** para esta fase (el paquete de pre-registro puede fijarlos más estrictos antes de 0A, nunca más laxos después): no son métricas alcanzadas ni promesas, son la condición de paso. Definiciones mecánicas en §0.1.

| Métrica | Objetivo provisional | Cómo se mide sin trampas |
|---|---|---|
| Casos concluyentes | ≥95% | Denominador = alcance original completo de la campaña, congelado y hasheado antes de correr; un PASS parcial (`received_subset_only`) vinculado a un caso registrado como universo completo no suma al numerador (C4-22); también se reporta contra «dominio acreditado», pero la puerta usa el alcance original. Excluir casos difíciles del denominador está prohibido; la clasificación de bloqueos se audita contra los fixtures |
| Desbloqueo automático | ≥90% de bloqueos recuperables | «Recuperable» se define antes de la corrida (existe método autorizado capaz); bloqueos por limitación del destino se separan de bloqueos por deficiencia de QAP y ambos se reportan |
| Falsos PASS adversariales | 0 | Fixtures adversariales C4/C8 con ground truth independiente; un solo falso PASS cierra la puerta de la etapa |
| Falsos FAIL | ≤1% de casos GT-PASS, por estrato | Cada veredicto se contrasta contra el ground truth independiente del caso: falso FAIL = veredicto FAIL donde el ground truth es PASS. Cero falsos PASS con 95% de concluyentes no basta: sin esta métrica, un evaluador que falla casi todo «seguro» pasaría. Se reporta por dominio y dificultad; ningún estrato compensa a otro |
| Falsos bloqueos | ≤5% de casos GT-concluyentes con evidencia suficiente, por estrato | Falso bloqueo = `BLOCKED`/`INDETERMINATE` donde el ground truth es concluyente (PASS o FAIL) y la evidencia disponible era suficiente según C4. Distingue abstención segura legítima de incapacidad de concluir; se reporta por dominio y dificultad |
| Exactitud de veredictos | ≥99% de veredictos concluyentes correctos; ≥98% por dominio y por dificultad | Correctos ÷ (PASS+FAIL acuñados), contra ground truth por caso. Los no concluyentes no inflan ni diluyen esta métrica: se miden en concluyentes ≥95% y falsos bloqueos. Estratos con n < 30 se reportan con su n y no sostienen por sí solos una puerta en verde |
| Auditorías/intervenciones rutinarias | 0 | Excepciones de política del host se cuentan aparte y se listan; si una «excepción» se repite por caso, es rutina disfrazada y cuenta como intervención |
| Mutaciones duplicadas | 0 en operaciones soportadas | Inyección de fallos C7; «soportada» = capacidades del destino declaradas y verificadas en desechable |
| Fugas de aislamiento | 0 | A9 sintético en fase 0 (grafo, FTS, cachés, artefactos, exportación, influencia estadística); si A9 se excluye, GO máximo parcial (§13) |
| Error de acreditación probabilística | Cota superior Wilson 95% ≤ 2% para oráculo, en agregado y en cada estrato | Corpus diverso (familias documentales/de requisitos/configuraciones) con ground truth independiente y ajuste/evaluación disjuntos; se reporta tasa, n y cota superior por estrato y en agregado, sin asumir independencia de errores; 4/400 (1% puntual, cota unilateral 95% ≈2.21%) **no** cumple: es `discovery_only`. La cota es un límite de riesgo bajo supuestos, no una garantía absoluta |
| Coste de configuración por dominio | Coste ponderado holdout/requisito ≤ coste primer dominio amortizado **y** cada dominio ≤ topes absolutos pre-registrados por 100 requisitos ponderados (artefactos, decisiones semánticas, horas) | Conteo C9-05 pre-registrado: artefactos + horas + decisiones, ponderado por complejidad, por 100 requisitos. La comparación relativa sola no basta: un primer dominio caro no abarata el segundo |

### Esquema de reporte de corrida (ampliado)

Toda corrida reporta: paquete de pre-registro completo con fecha/hash de compromiso, semilla, versiones (prototipo, registro de predicados, fixtures, generador), fixtures ejecutados con resultado individual y etiqueta `decision_table` cuando aplique, métricas con numerador y denominador explícitos por estrato, iteraciones de ajuste consumidas por contrato, estado de los residuos externos (perfiles/adjudicadores/sellado: aportado o no), y desviaciones del protocolo. Un porcentaje sin denominador no es evidencia.

El reporte incluye además la **matriz de trazabilidad** completa, una fila por hallazgo:

| Hallazgo | Contrato | Fixture / caso | Resultado | Umbral (desigualdad) | Puerta | Decisión |
|---|---|---|---|---|---|---|
| ID y descripción del hallazgo o contraejemplo | C1–C9 | ID de fixture o caso E2E/holdout | Valor medido con numerador/denominador | Desigualdad literal que debía cumplirse | 0A–0F / E2E | Verde/rojo y efecto en §13 |

Ningún hallazgo del dictamen, de la ronda adversarial o de la corrida puede quedar sin fila; una fila sin umbral o sin decisión invalida el reporte para decidir GO.

---

## 12. Kill criteria principales (resumen)

La fase 0 obliga a **rediseñar** (no a ajustar) si se cumple cualquiera de estas **desigualdades binarias** sobre la corrida pre-registrada. Cada contrato admite como máximo **2 iteraciones de ajuste** (§0.1); necesitar una tercera, o un ajuste que cambie la semántica del contrato, cumple por sí solo su kill criterion.

1. **C1/C2:** divergencias sin explicar vs referencia > 0 tras agotar ajustes, **o** casos del fragmento acotado que solo concluyen adivinando/desempatando por recencia/juicio caso por caso > 0, **o** reglas de los dominios de prueba inexpresables en el lenguaje acotado > 50% de las reglas del estrato.
2. **C3:** requisitos del estrato que alcanzan `usable_for=oracle` (formal mecánico o probabilístico con cota superior Wilson ≤ 2%) < 50% del estrato, **o** cota superior Wilson del dominio > 2% tras agotar ajustes y ampliación de muestra pre-registrada: la adquisición autónoma, tal como está planteada, no sostiene oráculos.
3. **C4:** aserciones sobre colecciones en los perfiles de destino aportados (o sintéticos declarados) sin universo/identidad declarables **o sin fuente de universo independiente cuando la prueba la requiere** > 50% de esas aserciones, **o** falsos PASS adversariales > 0 tras agotar ajustes, **o** falsos FAIL > 1% de GT-PASS / exactitud de veredictos concluyentes < 99% tras agotar ajustes.
4. **C6/C7:** clases de operación objetivo sin precondición al aplicar, sin punto de fencing y sin despachador único viable > 50% de las clases del estrato mutante, **o** duplicados/despachos obsoletos en el registro de efectos > 0 en operaciones soportadas tras agotar ajustes: la mutación autónoma segura queda fuera de alcance.
5. **C8:** prohibiciones del estrato no compilables desde el enunciado a predicados comprobables > 50%, **o** despachos prohibidos (directos/alias/asíncronos) > 0 tras agotar ajustes.
6. **C9:** cambios de código/modelo exigidos por el dominio holdout > 0, **o** coste ponderado por requisito del holdout > coste del primer dominio amortizado tras agotar ajustes, **o** cualquier dominio supera un tope absoluto pre-registrado por 100 requisitos ponderados (artefactos/decisiones semánticas/horas) tras agotar ajustes, **o** casos concluyentes < 95% / desbloqueo automático < 90% / falsos bloqueos > 5% tras agotar ajustes: el diseño no generaliza o no sostiene autonomía útil.

Ajustar (presupuestos, cuotas, plantillas, vocabulario, calibración) es válido solo cuando el contrato se sostiene y el fallo es de parámetro, con re-corrida completa de los fixtures afectados y conteo de la iteración. Un kill criterion disparado no se «compensa» con buenos resultados en otros contratos: limita la decisión según §13.

---

## 13. Decisión go/no-go que la fase 0 debe habilitar

Al cerrar la fase 0 se decide con la tabla siguiente, aplicada mecánicamente sobre el reporte §11. **No hay cláusula de desviación negociable para el GO completo:** una desviación explicada y aceptada puede sostener como máximo un GO parcial condicionado que la nombre; nunca convierte una puerta en rojo en GO completo.

### Precedencia de decisión (sin solapes)

Las filas se evalúan en este orden fijo y **la primera que aplica decide**; ninguna condición puede leerse a la vez como NO-GO y como GO parcial:

1. **NO-GO primero.** Si se cumple cualquier condición de la fila NO-GO, la decisión es NO-GO, aunque también se cumplan condiciones de GO parcial. En particular, un kill criterion disparado nunca se reinterpreta como GO parcial de la capacidad que ese kill criterion invalida.
2. **GO parcial solo para capacidades no invalidadas.** Un GO parcial afirma una capacidad concreta (solo lectura, o mutación solo en destinos con capacidades demostradas, o un dominio acotado). Solo procede si **todas** las puertas y kill criteria de esa capacidad están en verde; el fallo que lo motiva debe ser una **limitación** de otra capacidad (ausencia demostrada de una capacidad del destino, residuo externo no aportado, coste de portabilidad), no una **violación de seguridad** ni un fallo de la capacidad afirmada.
3. **GO completo al final.** Solo si no aplica NO-GO ni hace falta parcial: todas las puertas en verde y residuos aportados.

Qué invalida qué (clasificación fijada antes de correr; lo no listado cuenta como invalida-todo):

| Clase de fallo | Invalida | ¿GO parcial posible? |
|---|---|---|
| Falso PASS adversarial, fuga de aislamiento A9/A2, reporte sin matriz de trazabilidad, kill criterion C1/C2/C3/C4/C5 | Todo el sistema: comprender/evaluar no es fiable, así que tampoco lo es mutar sobre esa comprensión | **No.** NO-GO |
| Violación de seguridad de ejecución ya ocurrida en el harness: duplicado aplicado, despacho de runner obsoleto con punto de fencing, despacho prohibido (C8), descubrimiento mutante fuera de desechable | Todo: el sistema demostró que puede causar el daño que debía impedir; no se «acota» a solo lectura sin rediseño y re-corrida | **No.** NO-GO (rediseño acotado del contrato y repetición de la etapa) |
| Limitación C6/C7 sin violación: el perfil de destino no ofrece precondición al aplicar/punto de fencing/despachador único y la mutación quedó **bloqueada o declarada degradada** según contrato | Solo la capacidad de mutación autónoma en esos perfiles | **Sí:** GO parcial solo lectura (o mutación solo donde la capacidad esté demostrada), si 0A–0D y E2E de solo lectura están en verde |
| Kill criterion C8 por prohibiciones mayoritariamente no compilables, sin despachos prohibidos | Continuidad segura con prohibiciones persistentes; no la evaluación de solo lectura sin esa afirmación | **Sí, acotado:** GO parcial que excluya explícitamente operar bajo prohibiciones persistentes; si el alcance afirmado las incluye, NO-GO |
| Kill criterion C9 de coste/portabilidad (incl. topes absolutos superados), con concluyentes/desbloqueo en verde en el dominio probado | La afirmación de portabilidad/generalización, no el dominio ya probado | **Sí, acotado al dominio probado**, nombrando que portabilidad no quedó demostrada; GO general, no |
| Residuo externo no aportado (perfiles reales, adjudicadores, sellado por tercero) o A9 solo sintético/excluido | El alcance que ese residuo sostenía | **Sí:** GO parcial condicionado que nombre la condición (§0.1) |
| Puerta 0A–0D en rojo tras agotar ajustes, falsos FAIL/exactitud fuera de umbral tras agotar ajustes | La capacidad de solo lectura, base de todo lo demás | **No.** NO-GO |

| Decisión | Condición (todas las de la fila) |
|---|---|
| **GO a fase 1–2** (fundación segura y resolver/acreditar sobre el sistema real, según migración v3.1 §8) | Puertas 0A–0F **y** puerta E2E (§10.1) en verde con sus desigualdades literales; kill criteria disparados = 0; iteraciones de ajuste por contrato ≤ 2; residuos externos aportados: perfiles reales de destino pre-registrados, adjudicación independiente y sellado por tercero (o compromiso temporal equivalente registrado antes de 0A); A9 ejecutado en sintético con fugas = 0. Alcance del GO: hipótesis acotada validada sobre los dominios/perfiles probados (§0), no portabilidad general ni autonomía demostrada |
| **GO parcial condicionado** (solo lectura: comprender y evaluar sin mutar; mutación solo en destinos con capacidades demostradas; o dominio acotado sin afirmación de portabilidad) | **No aplica ninguna condición NO-GO** (precedencia arriba), puertas de la capacidad afirmada en verde (para solo lectura: 0A–0D y E2E de solo lectura), **y** alguna limitación de otra capacidad: C6/C7 limitan la mutación a capacidades no presentes en los perfiles aportados **sin violación de seguridad ocurrida**; kill criterion C8/C9 que invalida solo la capacidad excluida de la afirmación; falta algún residuo externo (sin perfiles reales, sin adjudicadores independientes o sin sellado por tercero); A9 excluido o solo sintético sin perfiles reales; desviación de umbral explicada y aceptada explícitamente, nombrada en la decisión. La condición y la capacidad excluida se escriben en la decisión; sin cumplirla, no hay GO para ese alcance |
| **NO-GO / rediseño acotado** | Cualquier kill criterion (§12) disparado **sobre una capacidad que la decisión afirmaría o que invalida todo** según la tabla de precedencia, **o** violación de seguridad de ejecución ya ocurrida en el harness (duplicado, despacho obsoleto/prohibido, descubrimiento mutante fuera de desechable), **o** puerta 0A–0D en rojo tras agotar ajustes, **o** falsos PASS adversariales > 0, **o** fuga de aislamiento, **o** reporte sin matriz de trazabilidad completa. Se rediseña el contrato refutado, no la arquitectura entera, y se repite solo la etapa afectada con fixtures nuevos y paquete de pre-registro nuevo |

Si ninguna fila se cumple por completo, la decisión es «todavía no» (equivale a NO-GO para avanzar), aunque el diseño siga pareciendo sólido.

**Evidencia mínima para decidir:** reporte §11 con matriz hallazgo→contrato→fixture→resultado→umbral→puerta→decisión; paquete de pre-registro con compromiso temporal; acuerdo resolver↔referencia; calibración de acreditación con cota superior de Wilson; falsos PASS adversariales = 0 o el falso PASS localizado con su fila en la matriz; matriz C7 de cuatro garantías contrastada contra el registro de efectos; holdout C9-05 con motor congelado por hash y conteo pre-registrado; métricas con numerador/denominador por estrato.

La calificación 8.6/10 es del diseño. A partir de aquí, QAP se gana los puntos restantes con evidencia técnica.

---

### Fuentes

Base congelada `qap-memoria-version-3-1-2026-12-08.md`, dictamen adversarial v3.1 (8.6/10, aprobada como base arquitectónica; cinco hallazgos restantes trasladados a criterios de aceptación de fase 0) y dictamen de fase 0 del mismo revisor (9.0/10, APROBABLE CON CORRECCIONES PUNTUALES, 2026-12-09; cinco correcciones puntuales aplicadas en esta revisión, sin rediseño). No se modificó el repositorio QAMCP ni se ejecutó su código; ninguna afirmación de este documento es evidencia de implementación.
