# Pre-registro fase 0 QAP — listo para firmar

Paquete de pre-registro según §0.1 de `qap-fase-0-contratos-fixtures-2026-12-08.md`.
Estado: **cerrado como artefacto; no firmado**. Ninguna etapa (0A–0F) corre sin
firma y compromiso temporal. Los campos `PENDIENTE` exigen decisión del usuario
o evidencia externa: no están inventados y cada uno declara su consecuencia.

## 1. Alcance con IDs (denominador)

- Fixtures: los 131 IDs de `qap-fase-0-fixtures/*.json` (C0-01…C0-10,
  C1-01…C1-20, C2-01…C2-10, C3-01…C3-16, C4-01…C4-22, C5-01…C5-08,
  C6-01…C6-14, C7-01…C7-15, C8-01…C8-10, C9-01…C9-07), clasificados por
  `scope`: decision_table 62, raw_derivation 25, stateful_e2e 42,
  e2e_campaign 2. A12 fuera de alcance declarado.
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
  de intención. Estado: PENDIENTE de aprobación en la firma.
  Consecuencia: sin alcance completo cerrado, las métricas ≥95%/≥90% solo se
  miden sobre fixtures y campañas semilla; no sostienen GO completo ni
  afirmaciones de autonomía sostenida.
- Tamaños mínimos por estrato — **PROPUESTA a aprobar en la firma** (no
  aprobada; el usuario puede endurecerla, no aflojarla tras ver resultados):
  ≥100 casos E2E en total; ≥30 por camino crítico (solo lectura y mutante en
  desechable); ≥20 de adquisición/acreditación desde fuente cruda; ≥20 de
  fallo/crash/recuperación; ≥10 de cambio de agente/traspaso; ≥10 de
  revocación o cambio de política en vuelo; ≥15 por nivel de dificultad
  declarado (los estratos se solapan: un caso puede contar en varios, pero el
  denominador total cuenta casos únicos). Estratos con n < 30 se reportan con
  su n y no sostienen solos una puerta (§11).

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
  requisitos ponderados en cada dominio (artefactos ≤ 25, horas ≤ 40,
  decisiones semánticas ≤ 20; valores del fixture).
  Confirmación de topes por el usuario: PENDIENTE. Consecuencia: pueden
  endurecerse antes de 0A, nunca aflojarse tras ver costes. Son techos
  experimentales iniciales, no objetivos aceptables del producto: 40 h de
  configuración manual por 100 requisitos seguiría lejos de la visión de
  autonomía (dictamen 9.3/10).
- Puerta E2E §10.1 en verde para GO completo; precedencia de decisión §13.

## 5. Semillas, versiones, generadores

- Semilla de variantes generadas: PENDIENTE (fijar antes de 0A; la del holdout
  no disponible para quien ajusta el prototipo).
- Versión de fixtures: este paquete (131 fixtures, validador
  `qap-fase-0-fixtures/validate_fixtures.py` en verde al firmar).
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
| Alcance experimental completo (adquisición, fallos, recuperación, cambio de agente, tamaños por estrato) | PENDIENTE aprobación en firma; mínimos propuestos en §1 | Sin él no hay GO completo ni autonomía sostenida; solo fixtures y campañas semilla |

## 8. Límites de ajuste

Máximo 2 iteraciones de ajuste por contrato, con re-corrida completa de lo
afectado y registro; la tercera o un cambio de semántica dispara kill
criterion (§12).

## 9. Compromiso temporal y firma

- Hash de este paquete + fixtures: PENDIENTE (calcular al firmar sobre el zip).
- Fecha y registro externo no reescribible en silencio: PENDIENTE.
  Consecuencia: registro solo local/editable ⇒ GO máximo parcial condicionado.
- Firma/autorización expresa para comenzar 0A (sin tocar núcleo productivo):
  PENDIENTE del usuario. Sin ella no se corre ningún prototipo.
