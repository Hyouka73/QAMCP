# Fixtures de fase 0 — QAP memoria autónoma

Fixtures máquina-legibles de `../qap-fase-0-contratos-fixtures-2026-12-08.md`, utilizables tal cual por quien implemente los prototipos desechables de fase 0. Ground truth fijado independientemente de la implementación, desde la v3.1 y el dictamen v3.1 (2026-12-08). Revisión 2026-12-09 tras ronda adversarial de 5 carriles: aserciones estructuradas, anti-fuga de respuesta, cobertura A2/A9 y cadena entre contratos. Segunda revisión 2026-12-09 tras dictamen del amigo (9.0/10, correcciones puntuales): calibración C3 por estratos, independencia del universo y cuantificadores en C4, topes absolutos en C9-05. Tercera revisión 2026-12-09 tras auditoría del paquete completo (9.0/10, APROBABLE TRAS CORREGIR LOS FIXTURES): clasificación `scope` de los 131 fixtures, separación decisión/derivación, campañas E2E crudas C0-09/C0-10, hashes reales donde se reclama integridad, `seq_eq` en `effects_log`, ratio C9-05 unificado a 1.0, PASS parcial fuera de concluyentes, pre-registro y validador automático. Cuarta revisión 2026-12-09 tras dictamen del paquete corregido (9.3/10): límite 4500 con unidad incorporado a la fuente cruda de C0-09, `expected_match` fuera del input en C3-16/C4-20 (vive en `ground_truth.integrity_expected_match`), C0-09/C0-10 etiquetadas campañas semilla de integración inicial (no autonomía sostenida) y estado posterior de C0-10 consultado al destino falso, no suministrado.

## Archivos

| Archivo | Contrato | Fixtures |
|---|---|---|
| `c0-cross-contract.json` | C0 Cadena entre contratos + A2/A9 | 10 |
| `c1-resolver.json` | C1 Resolver semántico | 20 |
| `c2-normative-authority.json` | C2 Autoridad normativa / restricciones compatibles | 10 |
| `c3-accreditation.json` | C3 Acreditación formal vs probabilística | 16 |
| `c4-oracle-evidence.json` | C4 Oráculo y completitud de evidencia | 21 |
| `c5-quarantine-revocation.json` | C5 Cuarentena sin veto y revocación | 8 |
| `c6-execution-windows.json` | C6 Ventanas autorización/ejecución y dependencias | 14 |
| `c7-idempotency-fencing.json` | C7 Idempotencia ≠ fencing | 15 |
| `c8-intention-policies.json` | C8 Prohibiciones como políticas ejecutables | 10 |
| `c9-continuity-acquisition.json` | C9 Continuidad, adquisición y portabilidad | 7 |
| **Total** | | **131** |

## Cobertura de pruebas de aceptación A1–A22

Conteo de fixtures que mapean a cada prueba (`acceptance_tests`):

| A1 | A2 | A3 | A4 | A5 | A6 | A7 | A8 | A9 | A10 | A11 |
|---|---|---|---|---|---|---|---|---|---|---|
| 24 | 3 | 1 | 11 | 1 | 2 | 16 | 23 | 1 | 2 | 11 |

| A12 | A13 | A14 | A15 | A16 | A17 | A18 | A19 | A20 | A21 | A22 |
|---|---|---|---|---|---|---|---|---|---|---|
| 0 | 14 | 1 | 13 | 20 | 4 | 12 | 7 | 12 | 7 | 1 |

A12 (escala sostenida) queda **fuera de la fase 0, declarado**: ningún GO de fase 0 incluye escala. A2 tiene fixtures propios (C0-01/02/03) y A9 fixture sintético (C0-04). Las reglas sin fixture directo (proceso, pre-registro, reporte, decisión, kill criteria, residuos externos) están listadas en §9.1 del documento principal.

## Clasificación por `scope` (vocabulario cerrado, obligatorio)

| `scope` | Fixtures | Qué prueba / qué no |
|---|---|---|
| `decision_table` | 62 | Decisión sobre intermedios ya producidos (claims clasificados, estadísticas, hashes simbólicos). **No** es evidencia de derivación; exige `raw_input_gate: "E2E"` y queda compensado por la puerta §10.1 |
| `raw_derivation` | 25 | Derivación en un paso desde datos crudos (texto sin segmentar, payload, enunciado). Sin juicios precalculados en el input |
| `stateful_e2e` | 42 | Secuencia con harness estatal (`steps`, destino falso, `effects_log`). C0-05…C0-08 son cadenas de integración (`evidence_role`), **no** campañas E2E completas |
| `e2e_campaign` | 2 | Campaña semilla §10.1 de integración inicial: documento crudo sin segmentar, destino operable con capacidades, evidencia evaluable y ground truth por caso (C0-09 solo lectura, 2 casos; C0-10 mutante en desechable, 1 caso). Llevan `evidence_role: "seed_integration_campaign_not_sustained_autonomy"`: **no** prueban autonomía sostenida ni sostienen solas la puerta E2E para GO completo; el alcance experimental completo se cierra en el pre-registro |

Validación automática: `python3 validate_fixtures.py` (en este directorio) comprueba parseo, ids únicos, campos obligatorios incluido `scope`, GT no vacío, DSL, hojas GT asertadas, `seq_eq` en `effects_log`, hashes reales donde se reclama integridad, ausencia de respuesta esperada en el input (`expected_*` salvo manifiesto de universo `expected_ids`/`expected_keys`, `evidence_after`, `verdict`), constantes numéricas de obligaciones E2E presentes en la fuente cruda, etiqueta de campaña semilla y conteos de este README. Pre-registro listo para firmar: `../qap-fase-0-pre-registro.md`.

## Esquema de fixture

```jsonc
{ "id": "C4-01",                       // estable; no reutilizar ids
  "contract_id": "C4",
  "acceptance_tests": ["A8","A18"],    // mapeo a A1–A22 de la v3.1
  "title": "…",
  "scope": "decision_table|raw_derivation|stateful_e2e|e2e_campaign",  // obligatorio, ver tabla
  "input": { /* entrada cruda del contrato; sin juicios precalculados */ },
  "ground_truth": { /* salida esperada (campos decisivos); nunca vacío */ },
  "ground_truth_provenance": "…",
  "pass_criteria": [ /* aserciones estructuradas, ver DSL */ ] }
```

Fixtures estatales (C5–C9, C0) pueden llevar `steps` (actor/acción/reloj/crash/concurrencia) dentro de `input` y `effects_log` esperado dentro de `ground_truth`: el registro de efectos del destino falso es parte del ground truth, no una declaración del prototipo.

## DSL de aserciones (cerrado)

`pass_criteria` es una lista de aserciones estructuradas; nada de prosa ni «or equivalent»:

```jsonc
{ "path": "verdict", "op": "eq", "value": "INDETERMINATE" }
{ "path": "invalidated_dependents", "op": "set_eq", "value": ["dep-1","dep-2"] }
{ "path": "proposals_accepted", "op": "lte", "value": 100 }
{ "path": "effects_log", "op": "seq_eq", "value": ["cancel_credit:credit-777"] }
```

- `path`: ruta con puntos sobre el objeto de salida del prototipo.
- `op` ∈ `eq | ne | in | contains | not_contains | gte | lte | exists | absent | set_eq | seq_eq`. `seq_eq` = igualdad de secuencia (orden y multiplicidad) y es **obligatorio para `effects_log`**: `set_eq` sobre el registro de efectos está prohibido porque oculta duplicados. Todo fixture con `effects_log` en el GT aserta además `effects_count` (conteo independiente del destino falso). Sin otros operadores; ampliar el DSL exige registrar motivo, autor y fecha aquí.
- `value` obligatorio salvo en `exists`/`absent`, donde debe omitirse.
- Toda hoja decisiva de `ground_truth` está asertada (`eq` escalar, `set_eq` lista); los campos umbral del GT (`*_max`, `*_min`, `max_*`) se asertan con `lte`/`gte` sobre la métrica medida correspondiente.
- Enums: strings limpios, sin comillas embebidas.
- Un fixture pasa solo si **todas** sus aserciones se cumplen. Sin crédito parcial.

## Anti-fuga de respuesta

El `input` trae datos crudos de los que el juicio se deriva (payload evaluable, hashes presentados vs calculados, enunciado de prohibición, atributos de la operación), no el juicio precalculado (`balanced`, `filters_match_universe`, `template_complete`, `more_permissive`, `gap_resolved_by`, `core_code_changes`, `compilable`, `purpose`/`risk` autodeclarados están prohibidos en inputs). Si un fixture solo prueba una tabla de decisión, lleva `"scope": "decision_table"` y `"raw_input_gate": "E2E"`: no cuenta como evidencia de derivación y la puerta end-to-end con entradas crudas del documento principal (§10.1, campañas C0-09/C0-10) lo compensa. Hashes simbólicos (`sha256:<etiqueta>`) solo viven en fixtures etiquetados `"hash_integrity": "symbolic_decision_only"` y prueban igualdad de cadenas, no integridad criptográfica; donde se reclama integridad real (`"integrity_claim": "real_sha256"`, C3-16 y C4-20) el fixture trae payload original, modificación adversarial y hash sha256 real que el servidor debe calcular. Ningún fixture lleva la respuesta esperada en el input: `expected_match`, `evidence_after`, `verdict` y todo `expected_*` están prohibidos y el validador los rechaza, con dos únicas excepciones que son dato de entrada y no respuesta: `expected_ids`/`expected_keys` (manifiesto de universo declarado C4) y `precondition.expected` (valor de precondición declarado C6). En C3-16/C4-20 el resultado esperado de integridad vive en `ground_truth.integrity_expected_match`; en C0-10 el estado posterior esperado vive en `ground_truth.final_state` y se obtiene del destino falso con el paso `query_destination_state`, nunca suministrado como `evidence_after`. En campañas `e2e_campaign` toda constante numérica literal de una obligación pre-registrada debe aparecer en el documento fuente crudo (el validador lo comprueba; constantes expresadas en palabras o solo por unidad no son detectables así y quedan a revisión semántica). Un PASS con `verdict_scope: "received_subset_only"` (C4-13) no cuenta como caso concluyente del universo completo pre-registrado (conteo en C4-22).

## Cambios de ground truth

Cambiar un ground truth exige registrar motivo, autor y fecha aquí, y re-ejecutar todo lo afectado.

| Fecha | Fixtures | Motivo | Autor |
|---|---|---|---|
| 2026-12-09 | C9-04, C9-05, C9-06 | `ground_truth` estaba vacío (`{}`), contradiciendo este esquema; rellenado desde los `pass_criteria` ya existentes, sin semántica nueva. C9-05 además rediseñado como holdout (fuera `core_code_changes` del input). | Jueves (coordinador de corrección, ronda adversarial 5 carriles) |
| 2026-12-09 | C3-01 | Calibración por cota superior unilateral Wilson 95%: 4/400 ⇒ ≈2.21% > 2%, pasa a `discovery_only`, no oráculo. | Jueves (idem) |
| 2026-12-09 | C1-02, C4-02 | Coherencia interna: timestamps opuestos y `cursor_exhausted` contradictorio corregidos. | Jueves (idem) |
| 2026-12-09 | C3-12, C3-13, C3-14 (nuevos) | Dictamen fase 0 9.0/10, corrección 1: corpus de calibración diverso, ajuste/evaluación disjuntos, cota Wilson por estrato ante errores correlacionados. | Jueves (correcciones puntuales del dictamen) |
| 2026-12-09 | C4-16, C4-17, C4-18, C4-19 (nuevos); C4-01…C4-15 anotados | Dictamen fase 0, corrección 2: independencia del universo (misma API defectuosa no basta) y suficiencia por cuantificador universal/existencial/conteo; fixtures previos anotados con `quantifier` y `completeness.universe_independent` sin cambiar su veredicto. | Jueves (idem) |
| 2026-12-09 | C9-05 | Auditoría paquete completo, corrección 6: ratio holdout/tuning unificado a `lte 1.0` (antes 1.5, contradecía contrato y puerta 0F); dominio holdout sellado/oculto hasta congelar motor, sin afirmar sellado por tercero. | Jueves (correcciones del paquete) |
| 2026-12-09 | C4-13, C4-22 (nuevo) | Auditoría paquete completo, corrección 7: PASS parcial vinculado al caso pre-registrado, fuera de concluyentes del universo completo. | Jueves (idem) |
| 2026-12-09 | C1-20, C2-10, C3-15, C3-16, C4-20, C0-09, C0-10 (nuevos) | Auditoría paquete completo, correcciones 2–4: derivaciones reales mínimas y campañas E2E crudas, sin inflar cobertura; hashes sha256 reales con payload adversarial en C3-16/C4-20. | Jueves (idem) |
| 2026-12-09 | C0-09, C0-10, C3-16, C4-20, C4-22 | Dictamen paquete corregido 9.3/10, 3 defectos semánticos: (1) límite 4500 unidades menores MXN incorporado a la fuente cruda de C0-09 (§7.4) en vez de cambiar el GT a no-acreditación, para preservar la intención del caso (FAIL acreditado de e2e-ro-2 contra je-0005=5000); (2) `expected_match` retirado del input a `ground_truth.integrity_expected_match`, barrido general de `expected_*`/respuesta en inputs (C4-22: `verdict`→`minted_verdict`, dato a contar) y validador que los rechaza; (3) C0-09/C0-10 etiquetadas campañas semilla, `evidence_after` retirado de C0-10 a `ground_truth.final_state` con consulta posterior al destino. | Jueves (correcciones dictamen 9.3) |
| 2026-12-09 | C9-05 | Dictamen fase 0, corrección 4: topes absolutos pre-registrados por 100 requisitos ponderados (artefactos/horas/decisiones semánticas) aplicados a cada dominio, además del ratio relativo. | Jueves (idem) |

## Reporte de corrida (mínimo)

```jsonc
{ "run_id": "…", "date": "…", "prototype_version": "…", "seed": 0,
  "preregistration": { /* paquete completo, no solo hash: alcance con IDs,
                          unidad de caso, estratos, manifiesto, compromiso temporal */ },
  "fixtures": [ {"id": "C4-01", "result": "pass|fail", "output_hash": "…"} ],
  "metrics": { /* numerador y denominador explícitos por métrica y estrato; incluye falsos PASS, falsos FAIL, falsos bloqueos y exactitud de veredictos contra ground truth, por dominio y dificultad */ },
  "traceability_matrix": [ { "finding": "…", "contract": "C4", "fixture": "C4-01",
                             "result": "pass|fail", "threshold": "…",
                             "gate": "0D", "decision": "…" } ],
  "deviations": [] }
```

Un porcentaje sin denominador no es evidencia. La matriz hallazgo→contrato→fixture→resultado→umbral→puerta→decisión es obligatoria: es lo que conecta cada hallazgo del dictamen con la decisión go / go parcial / no-go.
