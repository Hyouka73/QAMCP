# Cierre fase 0 original (NO-GO acotado) y nueva hipótesis C3-S

Fecha: 2026-12-09. Estado: **diseño y pre-registro; experimento no ejecutado.**
No se modifica el núcleo productivo de QAP. No se inicia 0D.

## 1. Cierre formal de la fase 0 original

**Dictamen: NO-GO para la hipótesis de acreditación semántica desde texto
crudo.** Es decir: queda refutada, bajo el pre-registro original y con sus
umbrales intactos, la afirmación «QAP puede extraer requisitos de documentos
narrativos y acreditarlos como oráculo con error ≤2% (cota superior Wilson
95%) sin adjudicación humana rutinaria». No habrá más ajustes bajo ese
pre-registro. Los contadores quedan agotados y no se reinician:
C1=2/2, C2=2/2, C3=2/2.

### Evidencia del fracaso (conservada, no reinterpretada)

| Intento | Método | Resultado | Umbral |
|---|---|---|---|
| 0C | Extractor determinista por reglas, corpus real, evaluación n=66 | 48/66 errores (72.7%), Wilson UB 0.8072 | ≤0.02 |
| 0C-2 | Extractor modelo + servidor verificador, piloto ajuste n=36 | Completo 69.4%, críticos 72.2%, Wilson UB 0.4417 | ≥85% / ≥95% / ≤0.02 |
| 0C-3 | IR v2 + evidencia literal por componente, piloto inédito n=36 | Completo 55.6%, críticos 83.3%, Wilson UB 0.5798; servidor aceptó 12/16 casos discrepantes | ≥85% / ≥95% / ≤0.02 |

Causa raíz medida: la interpretación semántica de texto narrativo no es
determinista entre carriles independientes (granularidad, modalidad,
convenciones), y la verificación mecánica de evidencia literal no detecta
esa divergencia. Todo conocimiento derivado de texto narrativo queda
`discovery_only`; nada de ello es usable como oráculo.

### Qué quedó probado y qué no

Probado (puertas verdes, reproducibles):
- **0A**: especificación ejecutable + resolver de referencia independiente,
  fixtures C1/C2 30/30, divergencias 0.
- **0B**: prototipo de resolver independiente, fixtures 30/30, 600 casos
  generados con semilla registrada, divergencias sin explicar 0,
  obligaciones compatibles descartadas 0. C2-03/C1-20 clasificados como
  defectos de cobertura de aserciones y serialización, no semánticos.

No probado / no ejecutado:
- C3 (acreditación desde texto crudo): **refutado** según arriba.
- C4–C9 y etapas 0D–0F: no ejecutadas; sus contratos y fixtures quedan
  como definición sin evidencia. La autonomía no está demostrada.
- La arquitectura v3.1 se conserva como base; este NO-GO es de una
  hipótesis de adquisición de conocimiento, no de la arquitectura de
  memoria/resolución.

### Inventario de artefactos conservados

Hash de árbol: SHA-256 sobre rutas relativas y hash de contenido de cada
archivo (excluido `__pycache__`), calculado 2026-12-09.

| Artefacto | Archivos | SHA-256 |
|---|---:|---|
| `qap-fase-0-0a/` | 6 | `c8ed993d8d46de653a3a72a314099b19b12ec3a63a458a80317e40162aa75a35` |
| `qap-fase-0-0b/` | 8 | `9566313ee370c9a27b7a801a30327e5a93ce9fa9f9bccbec743c33cfebc8d99e` |
| `qap-fase-0-0c/` | 27 | `6843a0f8c92c9d345dbef02b4f386665b34ffe86f8fb7e3545b87d6df9532149` |
| `qap-fase-0-0c2/` | 8 | `bc959b6c5245645306326444fa16d2be5d833df44ae05be7b1a8ad525e2a5dd3` |
| `qap-fase-0-0c3/` | 14 | `6161988d44d7a47d22f5436adc3c8cf935cac2451d2db33167e27de50fe50afa` |
| `qap-fase-0-fixtures/` | 12 | `e75b2e929361759bcce6a5fd80547c87e9028442d4168809383aebe8fb7d032b` |
| `qap-fase-0-contratos-fixtures-2026-12-08.md` | 1 | `5f2aaa5fae177f97c3299ad90b19d3222158750fac4ada024cd2d34b73b2a79d` |
| `qap-fase-0-pre-registro.md` | 1 | `106e53e65ff982844bf727c5562b24dffad76cb0d1f400fe9c9a4b029d224dca` |
| `qap-fase-0-paquete-revision.zip` | 1 | `d4d830ee533594c45aab57c4223702c0a72a8254dcea4423381ef9ca33966814` |
| `qap-memoria-version-3-1-2026-12-08.md` | 1 | `93097fee0995e8c14c0e15b0bfcaec4b6fc3cb793fdd10cfe9612b4283e2d873` |
| `qap-plugin-orquestador-chalan-2026-12-09.md` | 1 | `27b4a0ede1fa9eefa31966bf2b8ac13563d53be29f39b664c94119e7f2972f1e` |

El inventario se re-hashea al firmar el nuevo pre-registro (§5).

## 2. Contrato C3-S — acreditación desde fuentes estructuradas

**Hipótesis C3-S (falsable):** para aplicaciones que exponen fuentes
estructuradas normativas, QAP puede derivar requisitos acreditables como
oráculo por transpilación mecánica verificable, con tasa de falsa
acreditación cuya cota superior Wilson 95% es ≤2% por aplicación, cobertura
≥75% del denominador completo de requisitos (incluidos los que solo existen
en texto narrativo), cero intervenciones rutinarias del usuario y coste de
incorporación dentro de los topes previos.

### 2.1 Fuente estructurada elegible

Una fuente es elegible solo si cumple todo:
1. **Máquina-legible con gramática definida**: OpenAPI/JSON Schema,
   DDL y constraints de BD, reglas de validación en código o configuración
   declarativa, feature flags con definición tipada, catálogos/tablas
   paramétricas versionadas, contratos de eventos (schema registry),
   políticas como código (p. ej. reglas declarativas evaluables).
2. **Normativa, no descriptiva**: la fuente gobierna el comportamiento del
   destino (la validación la ejecuta, la constraint la impone, la política
   la evalúa), no solo lo describe. Una fuente que el destino puede violar
   sin consecuencia no acredita esperado; degrada a `discovery_only`.
3. **Versionada y hasheable**, con procedencia y propietario identificables.
4. **Vinculable a la versión desplegada** del destino (build/entorno): sin
   vínculo verificable, la acreditación queda condicionada y declarada.

No elegibles como esperado: texto narrativo, comentarios, textos de UI,
logs, y **comportamiento observado**. Todo ello es conocimiento de
descubrimiento (`discovery_only`) mientras no exista fuente elegible que lo
respalde.

### 2.2 Adquisición automática

El orquestador descubre y adquiere fuentes sin intervención rutinaria del
usuario: manifiestos del proyecto, endpoints de schema/OpenAPI, introspección
de BD en entorno autorizado, registries de eventos/políticas, configuración
versionada. Cada fuente adquirida se registra con hash, versión, procedencia,
vínculo a despliegue y momento de adquisición. Credenciales y permisos los
garantiza el servidor según política; el usuario solo autoriza el alcance
inicial, no acredita caso por caso. Fuente no adquirible o no vinculable se
reporta como hueco de cobertura, no se sustituye por inferencia narrativa.

### 2.3 Derivación mecánica requisito ← fuente

- Cada requisito derivado lo produce un **transpilador determinista** por
  tipo de fuente, versionado y hasheado; el modelo puede proponer qué fuente
  mirar, nunca redacta el requisito acreditado.
- Cada requisito lleva puntero exacto al nodo fuente (JSON Pointer, objeto
  DDL, regla de política) y la versión del transpilador: la equivalencia es
  **verificable por construcción** donde el transpilador es total sobre ese
  tipo de nodo.
- Verificación diferencial obligatoria: casos generados con semilla
  registrada se evalúan contra el validador/constraint original y contra el
  evaluador IR del requisito; cualquier divergencia degrada el requisito y
  cuenta como error del transpilador.
- Nodo fuente no transpilable (constructo fuera del fragmento soportado):
  se declara no cubierto y permanece en el denominador. Prohibido
  reinterpretarlo con un modelo para «completar» cobertura.

### 2.4 Niveles de acreditación

| Nivel | Condición | Uso como oráculo |
|---|---|---|
| `S2 formal_structured` | Transpilación total del nodo + equivalencia diferencial sin divergencias en la corrida registrada + vínculo a despliegue verificado | Sí |
| `S1 verified_structured` | Transpilación parcial declarada o vínculo a despliegue condicionado; sin divergencias diferenciales en lo derivado | Sí, con alcance declarado |
| `S0 discovery_only` | Texto narrativo, observado, fuente no normativa/no vinculable, nodo no transpilable | **No** |

Ningún nivel se otorga por declaración del modelo; lo acuña el servidor a
partir de las comprobaciones anteriores.

### 2.5 Observado ≠ esperado

Planos separados estrictamente. El comportamiento observado de la aplicación
nunca se promueve a esperado, ni por repetición ni por ausencia de fuente.
Una discrepancia observado vs esperado acreditado es un hallazgo (posible
defecto de la aplicación o de la fuente), no una actualización automática
del esperado. Solo un cambio en la fuente normativa, adquirido y hasheado,
modifica el esperado.

### 2.6 Revocación y cambio de fuente

Cambio de hash de una fuente ⇒ requisitos dependientes invalidados a
cuarentena, re-derivación automática y diff registrado (añadidos, retirados,
modificados). Ningún requisito sobrevive a la versión de fuente que lo
acreditó. La revocación propaga a casos y oráculos dependientes según v3.1.

### 2.7 Interfaz

```jsonc
// Entrada (por fuente adquirida)
{ "source": {"type": "openapi|json_schema|ddl|validation_config|feature_flag|catalog|event_contract|policy_as_code",
             "uri": "…", "version": "…", "sha256": "…",
             "deployment_binding": {"app_build": "…", "verified": true}},
  "transpiler": {"id": "…", "version": "…", "sha256": "…"} }
// Salida (por requisito derivado)
{ "requirement_id": "…", "level": "S2|S1|S0",
  "source_pointer": "/paths/~1transfers/post/requestBody/…",
  "ir": { /* requisito tipado v3.1 */ },
  "differential": {"cases": 0, "divergences": 0, "seed": 0},
  "uncovered_nodes": ["…"] }
```

## 3. Experimento mínimo falsable

### 3.1 Aplicaciones

Dos aplicaciones desechables representativas, entornos aislados, sin datos
reales ni credenciales reales:
- **Empresarial**: gestión (inventario/pedidos o CRM) con OpenAPI + JSON
  Schema, DDL con constraints, feature flags tipados y catálogos
  paramétricos.
- **Financiera**: transferencias/límites con DDL constraints, políticas como
  código (límites por rol/tenant/periodo), contratos de eventos y reglas de
  validación declarativas.

Cada aplicación debe exponer ≥160 nodos normativos en fuentes elegibles y
documentación narrativa que contenga requisitos adicionales solo narrativos
(para que el denominador completo sea honesto y la cobertura tenga techo
real <100%).

### 3.2 Denominador y ground truth

- **Denominador completo pre-registrado**: enumeración con IDs de todos los
  requisitos normativos de cada aplicación — nodos de fuentes elegibles
  **más** requisitos que solo existen en texto narrativo — elaborada por un
  carril independiente del que desarrolla transpiladores, antes de ver
  salidas. Hash de la enumeración registrado antes de correr.
- Prohibido partir/fusionar/retirar/reclasificar requisitos tras ver
  resultados; todo cambio = corrida nueva.
- GT por requisito: valor esperado según la fuente normativa (o «solo
  narrativo» si no hay fuente), adjudicado independientemente; el carril
  transpilador no ve el GT.
- Estratos: aplicación (principal, puerta por aplicación) y tipo de fuente
  (reportado con su n; estrato con n<30 no sostiene puerta propia).

### 3.3 Métricas y desigualdades literales (puerta)

Por aplicación, todas deben cumplirse:
1. **Confiabilidad**: falsa acreditación (requisito S1/S2 cuyo GT difiere)
   con cota superior Wilson unilateral 95% **≤0.02**. Con 0 errores exige
   n≥133 requisitos acreditados por aplicación; si se acredita menos, la
   puerta no puede pasar aunque no haya errores.
2. **Falsas acreditaciones formales S2 = 0.** Una sola cierra la puerta.
3. **Cobertura real**: requisitos S1/S2 / denominador completo **≥0.75**.
4. **Completitud de derivación**: nodos elegibles transpilados / nodos
   elegibles totales **≥0.95** (lo no transpilado se declara, no se oculta).
5. **Autonomía**: intervenciones rutinarias del usuario **= 0**;
   acreditaciones manuales **= 0**.
6. **Coste de incorporación** por 100 requisitos ponderados, medido por
   aplicación: artefactos de configuración ≤25, horas ≤40, decisiones
   semánticas ≤20 (topes previos como techo experimental; se reporta el
   valor real, no solo el cumplimiento).
7. **Separación observado/esperado**: promociones de observado a esperado
   **= 0**, verificado inyectando comportamiento observado que contradice
   la fuente.

### 3.4 Kill criteria

Detener y dictaminar NO-GO de C3-S si ocurre cualquiera:
- Una falsa acreditación S2, o Wilson UB >0.02 tras agotar ajustes.
- Cobertura <0.50 del denominador completo (la vía estructurada no cubre
  lo suficiente para ser útil como oráculo principal).
- Coste de incorporación sobre cualquier tope en cualquiera de las dos
  aplicaciones.
- Necesidad de acreditación manual rutinaria o de interpretar texto
  narrativo para alcanzar cobertura.
- Fuente declarada normativa que el destino viola sin consecuencia y el
  sistema la acreditó igual (fallo de elegibilidad/autoridad).

### 3.5 Límites de ajuste

C3-S es un contrato nuevo con su propio pre-registro: máximo **2 ajustes**
de transpilador/fragmento soportado, registrados, con re-corrida completa.
Esto **no** reinicia ni borra los contadores agotados C1/C2/C3=2/2 ni
reabre la hipótesis de texto crudo. Un ajuste no puede cambiar denominador,
umbrales ni GT; cambiar la semántica del contrato = kill criterion y nuevo
pre-registro.

## 4. Criterios de aceptación y decisión forzada

| Resultado | Decisión |
|---|---|
| Todas las desigualdades §3.3 en ambas aplicaciones, kill criteria = 0 | **GO acotado C3-S**: acreditación desde fuentes estructuradas validada para aplicaciones/perfiles equivalentes a los probados. No valida texto crudo ni autonomía general |
| Confiabilidad y S2 en verde, pero cobertura 0.50–0.75 o coste sobre tope en una aplicación | **GO parcial condicionado**: oráculo estructurado válido donde hay fuente; el hueco narrativo/coste se declara como límite del alcance |
| Cualquier kill criterion §3.4 | **NO-GO C3-S**; se conserva la evidencia y no se ajusta fuera de §3.5 |

Residuos externos (declaran tope de GO si faltan): aplicaciones reales de
destino con perfiles verificados (las desechables solo sostienen equivalencia
declarada), adjudicadores de dominio independientes del sistema de agentes,
sellado por tercero del denominador/GT, compromiso temporal externo del
pre-registro. Sin ellos, GO máximo parcial condicionado.

## 5. Nuevo pre-registro (listo para autorización; no ejecutado)

- Hipótesis: C3-S según §2–§3. Umbrales: §3.3 literales, sin reducción.
- Pendiente antes de correr (bloquea la corrida, no esta definición):
  selección con IDs de las dos aplicaciones desechables; enumeración del
  denominador completo con hash; semillas de generación diferencial;
  versiones/hashes de transpiladores; re-hash del inventario §1 al firmar;
  compromiso temporal (local declarado o externo).
- Autorización expresa del usuario: ____________________ Fecha: __________
- Sin esa autorización no se construyen aplicaciones ni se corre el
  experimento. No se inicia 0D bajo este pre-registro.
