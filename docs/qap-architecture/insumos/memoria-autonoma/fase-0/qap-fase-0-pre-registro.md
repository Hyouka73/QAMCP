# Pre-registro fase 0 QAP — listo para firmar

Paquete de pre-registro según §0.1 de `qap-fase-0-contratos-fixtures-2026-12-08.md`.
Estado: **cerrado como artefacto; no firmado**. Ninguna etapa (0A–0F) corre sin
firma y compromiso temporal. Los campos `PENDIENTE` exigen decisión del usuario
o evidencia externa: no están inventados y cada uno declara su consecuencia.

## 1. Alcance con IDs (denominador)

- Fixtures: los 131 IDs reales de `qap-fase-0-fixtures/*.json`, enumerados
  exhaustivamente (sin asumir rangos consecutivos; p. ej. C4-21 no existe):
  - C0 (10): C0-01, C0-02, C0-03, C0-04, C0-05, C0-06, C0-07, C0-08, C0-09,
    C0-10.
  - C1 (20): C1-01, C1-02, C1-03, C1-04, C1-05, C1-06, C1-07, C1-08, C1-09,
    C1-10, C1-11, C1-12, C1-13, C1-14, C1-15, C1-16, C1-17, C1-18, C1-19,
    C1-20.
  - C2 (10): C2-01, C2-02, C2-03, C2-04, C2-05, C2-06, C2-07, C2-08, C2-09,
    C2-10.
  - C3 (16): C3-01, C3-02, C3-03, C3-04, C3-05, C3-06, C3-07, C3-08, C3-09,
    C3-10, C3-11, C3-12, C3-13, C3-14, C3-15, C3-16.
  - C4 (21): C4-01, C4-02, C4-03, C4-04, C4-05, C4-06, C4-07, C4-08, C4-09,
    C4-10, C4-11, C4-12, C4-13, C4-14, C4-15, C4-16, C4-17, C4-18, C4-19,
    C4-20, C4-22.
  - C5 (8): C5-01, C5-02, C5-03, C5-04, C5-05, C5-06, C5-07, C5-08.
  - C6 (14): C6-01, C6-02, C6-03, C6-04, C6-05, C6-06, C6-07, C6-08, C6-09,
    C6-10, C6-11, C6-12, C6-13, C6-14.
  - C7 (15): C7-01, C7-02, C7-03, C7-04, C7-05, C7-06, C7-07, C7-08, C7-09,
    C7-10, C7-11, C7-12, C7-13, C7-14, C7-15.
  - C8 (10): C8-01, C8-02, C8-03, C8-04, C8-05, C8-06, C8-07, C8-08, C8-09,
    C8-10.
  - C9 (7): C9-01, C9-02, C9-03, C9-04, C9-05, C9-06, C9-07.
  Clasificados por `scope`: decision_table 62, raw_derivation 25,
  stateful_e2e 42, e2e_campaign 2. A12 fuera de alcance declarado.
- Casos de campaña E2E semilla: `e2e-ro-1`, `e2e-ro-2` (C0-09), `e2e-mut-1`
  (C0-10). Son integración inicial etiquetada
  (`seed_integration_campaign_not_sustained_autonomy`), **no** evidencia de
  autonomía sostenida.
- Alcance experimental completo: requisito **obligatorio de cierre** de este
  pre-registro antes de correr la puerta E2E para GO completo. Debe enumerar
  con IDs casos de: adquisición de conocimiento desde fuentes crudas,
  acreditación y oráculo, ejecución solo lectura, ejecución mutante en
  desechable, fallos e inyección de crash, recuperación y reactivación de
  bloqueos, revocación/política en caliente, y cambio de agente con traspaso
  de intención. Estado: mínimos de campaña aceptados para la firma (abajo);
  la enumeración con IDs de los casos reales sigue PENDIENTE de cierre antes
  de correr la puerta E2E.
  Consecuencia: sin alcance completo cerrado, las métricas ≥95%/≥90% solo se
  miden sobre fixtures y campañas semilla; no sostienen GO completo ni
  afirmaciones de autonomía sostenida.
- Tamaños mínimos de campaña — **aceptados para la firma** (dictamen
  9.5/10; punto de partida experimental, no certificación definitiva de
  autonomía; pueden endurecerse antes de 0A, nunca aflojarse tras ver
  resultados): ≥100 casos E2E en total; ≥30 solo lectura; ≥30 mutación en
  entorno desechable; ≥20 de adquisición de conocimiento; ≥20 de
  fallos/recuperación; ≥10 de cambio de agente; ≥10 de revocación/cambio de
  política; ≥15 por nivel de dificultad declarado. Los escenarios se
  solapan: un caso puede contar en varios estratos, pero el denominador
  total cuenta casos únicos. Estratos con n < 30 se reportan con su n y no
  sostienen solos una puerta (§11).

## 2. Unidad de caso (por estrato)

- Fixtures decision_table/raw_derivation: una derivación/decisión por fixture.
- Fixtures stateful_e2e: una secuencia completa contra el destino falso;
  el veredicto se contrasta contra `effects_log` (seq_eq + effects_count).
- Campañas e2e_campaign: un caso pre-registrado por obligación
  (`preregistered_cases`), con ground truth por caso.
- Anti-split/merge: prohibido partir/fusionar/retirar/reclasificar casos tras
  ver resultados; todo cambio de alcance = corrida nueva con paquete nuevo.

## 3. Estratos

Por contrato (C0–C9), por `scope`, por dominio y dificultad declarada en cada
caso de campaña, estrato adversarial (fixtures adversariales C4/C8) y estrato
E2E §10.1. Métricas por estrato y en total; ningún estrato compensa a otro en
las puertas que lo nombran. Estratos con n < 30 se reportan con su n.

## 4. Umbrales (desigualdades literales, §10/§11 del documento)

- Falsos PASS adversariales = 0. Falsos FAIL ≤ 1% de GT-PASS por estrato.
  Falsos bloqueos ≤ 5%. Exactitud de veredictos concluyentes ≥ 99%
  (≥ 98% por dominio/dificultad).
- Casos concluyentes ≥ 95% del alcance; desbloqueo automático ≥ 90% de
  bloqueos recuperables; intervenciones rutinarias = 0.
- Un PASS `received_subset_only` no cuenta como concluyente del universo
  completo pre-registrado (C4-13/C4-22).
- C3: cota superior Wilson 95% ≤ 2% en agregado y en cada estrato para
  `usable_for=oracle`; corpus diverso, ajuste/evaluación disjuntos.
- C9-05: ratio de coste holdout/tuning ≤ 1.0 y topes absolutos por 100
  requisitos ponderados en cada dominio — **aceptados para la firma** como
  techos experimentales iniciales: artefactos ≤ 25, horas ≤ 40, decisiones
  semánticas ≤ 20. No son objetivos aceptables del producto definitivo:
  40 h de configuración manual por 100 requisitos seguiría lejos de la
  visión de autonomía (dictámenes 9.3/10 y 9.5/10). Pueden endurecerse antes
  de 0A, nunca aflojarse tras ver costes.
- Puerta E2E §10.1 en verde para GO completo; precedencia de decisión §13.

## 5. Semillas, versiones, generadores

- Semilla de variantes generadas: PENDIENTE (fijar antes de 0A; la del holdout
  no disponible para quien ajusta el prototipo).
- Versión de fixtures: este paquete (131 fixtures, 1,407 aserciones,
  validador `qap-fase-0-fixtures/validate_fixtures.py` en verde, incluida
  consistencia mecánica de valores ground_truth <-> pass_criteria).
  Hash SHA-256 del directorio de fixtures (README + 10 JSON + validador,
  nombres y contenidos en orden alfabético):
  `fa38bdf1b212450a6a4e9fb2500f106ddd917389762558e6a6cfb5eb6054ff81`.
  Hash SHA-256 del documento de contratos:
  `5f2aaa5fae177f97c3299ad90b19d3222158750fac4ada024cd2d34b73b2a79d`.
- Versión/hash del prototipo y del motor (congelado antes de abrir holdout):
  PENDIENTE (no existe prototipo autorizado todavía).

## 6. Holdout

- Protocolo: dominio C9-05 oculto hasta congelar el motor por hash; apertura
  única por versión congelada; holdout quemado si se ajusta tras abrirlo.
- Sellado por tercero: PENDIENTE (evidencia externa; no se afirma que exista).
  Consecuencia: sin sellado por tercero, GO máximo parcial condicionado (§13).

## 7. Residuos que exigen evidencia externa

| Residuo | Estado | Consecuencia si no se aporta |
|---|---|---|
| Perfiles reales de destino (capacidades verificadas) | PENDIENTE | GO máximo parcial condicionado a destinos con capacidades supuestas |
| Adjudicadores de dominio independientes (C3/E2E) | PENDIENTE | GO máximo parcial condicionado |
| Sellado de holdout por tercero | PENDIENTE | GO máximo parcial condicionado |
| Corpus real de calibración C3 diverso con GT independiente | PENDIENTE | 0C no puede pasar; acreditación queda discovery_only |
| Alcance experimental completo (enumeración con IDs de casos reales; mínimos de campaña aceptados en §1) | PENDIENTE enumeración de casos | Sin él no hay GO completo ni autonomía sostenida; solo fixtures y campañas semilla |
| Semillas de variantes/holdout | PENDIENTE fijar antes de 0A | Sin semillas fijadas no hay variantes reproducibles ni holdout válido |
| Compromiso temporal externo no reescribible en silencio | PENDIENTE | Registro solo local/editable ⇒ GO máximo parcial condicionado |

## 8. Límites de ajuste

Máximo 2 iteraciones de ajuste por contrato, con re-corrida completa de lo
afectado y registro; la tercera o un cambio de semántica dispara kill
criterion (§12).

## 9. Compromiso temporal y firma

- Hashes del paquete: directorio de fixtures y documento de contratos
  registrados en §5. El hash del zip final se calcula sobre el artefacto
  entregado y debe registrarse fuera del propio zip al firmar (un archivo no
  puede contener su propio hash).
- Fecha y registro externo no reescribible en silencio: PENDIENTE.
  Consecuencia: registro solo local/editable ⇒ GO máximo parcial condicionado.

### Autorización expresa para 0A (a completar por el usuario)

- [ ] Apruebo el paquete como base de validación de fase 0 y acepto los
  mínimos de campaña (§1) y los topes de configuración (§4) como techos
  experimentales iniciales.
- [ ] Autorizo expresamente comenzar 0A (semántica congelada), condicionado
  al cierre de la evidencia externa pendiente identificada en §5–§7, sin
  tocar el núcleo productivo de QAP.
- Nombre: ______________________________
- Fecha: ______________________________
- Registro externo del compromiso temporal (referencia): ______________________________
- Hash del zip registrado al firmar: ______________________________

Sin esta autorización firmada no se corre ningún prototipo ni etapa 0A–0F.
