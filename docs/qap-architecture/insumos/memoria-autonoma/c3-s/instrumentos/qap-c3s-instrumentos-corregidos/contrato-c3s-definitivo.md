# Cierre fase 0 original (NO-GO acotado) y nueva hipótesis C3-S

Fecha: 2026-12-09. Estado: **diseño y pre-registro; experimento no ejecutado.**
No se modifica el núcleo productivo de QAP. No se inicia 0D.

> **Nota de revisión (2026-12-09, antes de firma).** Dos rondas de
> corrección puntual a C3-S; no se reescribe el cierre NO-GO (§1), no se
> reinterpretan los fracasos y no se baja ningún umbral ni denominador.
> Ronda 1: factibilidad de cobertura (razón elegibles:narrativos ≥3.75:1),
> definición de S1 parcial, sonda de aplicación y ponderación de coste.
> Ronda 2: revisión adversarial externa 6.8/10 «no aprobado para firma»
> (el revisor leyó una versión anterior de 271 líneas, sin las correcciones
> de la ronda 1; sus objeciones de fondo se incorporan igualmente):
> separación autoridad normativa / vinculación / fidelidad (la sonda prueba
> vinculación y cumplimiento, nunca otorga autoridad; un defecto de la app
> no invalida la obligación), niveles S2/S1/S0 cerrados sin oráculo
> condicionado ni fragmentos como obligaciones completas, GT desde
> especificación de referencia independiente con mutaciones adversariales,
> decisión con precedencia mecánica, unidad canónica obligación con mapeo
> nodo↔obligación y cobertura por criticidad, puerta Wilson por familia de
> fuente con dependencia estadística, sondas con rutas alternativas,
> contabilidad de coste congelada con absolutos, desarrollo vs evaluación
> inédita con destino independiente sellado, e identidad compuesta de
> acreditación. Estado tras ronda 2: listo para re-revisión; no firmado ni aprobado.
> Ronda 3 (2026-12-10): dictamen externo **8.7/10, aprobable con
> correcciones puntuales**; la dirección C3-S queda aprobada. Se cierran
> exclusivamente los seis hallazgos residuales: (1) aplicabilidad normativa
> independiente del mecanismo de enforcement (§2.1); (2) calibración y
> límites de uso de S1, incluidos fragmentos (§2.4); (3) unidad estadística,
> clústeres y familias no validadas, con alcance inicial limitado a una o
> dos familias suficientemente evaluadas (§3.1–§3.3.1); (4) denominador
> completo e invariantes críticas indispensables (§3.2–§3.3.3); (5)
> separación de resultados de desarrollo y evaluación independiente
> (§3.5); (6) identidad transitiva, sondas según obligación y autoridad
> accesible para QAP en runtime (§2.3, §2.6). No se reabre v3.1, no se
> reinician contadores C1/C2/C3=2/2, no se reduce ningún umbral. Estado
> tras ronda 3: pre-registro definitivo listo para firma (§5); experimento
> no ejecutado, 0D no iniciado.
> Ronda 4 (2026-12-10): dictamen final externo **9.0/10, C3-S aprobado
> condicionado a cinco enmiendas vinculantes**, incorporadas aquí de forma
> mínima: (1) ausencia de enforcement no invalida una obligación con
> autoridad, aplicabilidad y vinculación de fuente demostradas (§2.1,
> §2.3, §2.4); (2) cobertura del 100% de las invariantes indispensables
> para afirmar cobertura funcional del proceso correspondiente (§3.3.3,
> §4); (3) denominador unificado con todas las obligaciones inelegibles
> (§3.1, §3.2, §3.3); (4) aplicación empresarial = desarrollo y financiera
> independiente inédita = dictamen, sin mezclar evidencias (§3.3, §3.5,
> §4); (5) cálculo congelado de errores por clúster, dependencias entre
> familias y exclusión de acreditaciones no calibradas (§2.4, §3.2,
> §3.3.1). El usuario autoriza incorporar las enmiendas y preparar
> artefactos desechables; **no** autoriza ejecutar C3-S ni iniciar 0D ni
> tocar el núcleo productivo. Umbrales intactos y contadores
> C1/C2/C3=2/2 y v3.1 congelados. Estado: enmiendas incorporadas;
> preparación autorizada y ejecución pendiente de autorización expresa
> separada (§5); experimento no ejecutado.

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
estructuradas con autoridad normativa independiente, QAP puede derivar
requisitos acreditables como oráculo por transpilación mecánica verificable,
con tasa de falsa acreditación cuya cota superior Wilson 95% es ≤2% en la
aplicación financiera independiente de dictamen y por familia de fuente
validada, cobertura ≥75% del denominador unificado de obligaciones
(`D_unificado`, §3.2, incluidas todas las inelegibles),
cero intervenciones rutinarias del usuario y coste de incorporación dentro
de los topes previos. Sin evidencia de autoridad independiente, la
afirmación se limita a **fidelidad respecto de una fuente**, no a corrección
normativa del negocio, y no sostiene GO.

### 2.1 Tres afirmaciones separadas: autoridad, vinculación, fidelidad

Acreditar un requisito exige demostrar cuatro afirmaciones independientes.
Ninguna sustituye a otra y ninguna se infiere del cumplimiento operacional:

1. **Autoridad normativa**: la fuente expresa lo que la aplicación *debe*
   hacer, con independencia de lo que hace. Se acredita por procedencia:
   propietario/autoridad que la otorga identificable e independiente de la
   implementación evaluada, registro de aprobación/versionado, y designación
   como fuente de verdad frente a fuentes en conflicto (precedencia
   declarada antes de correr). Una fuente generada desde el propio código
   evaluado, o sin autoridad identificable, no tiene autoridad normativa
   demostrada: a lo sumo sostiene una afirmación de fidelidad.
2. **Vinculación al despliegue**: la fuente corresponde al destino,
   configuración, tenant/rol, versión y rutas efectivamente probados.
   La sonda de aplicación (§2.3) aporta evidencia de vinculación y de
   cumplimiento; **nunca otorga autoridad**.
3. **Fidelidad de transpilación**: el IR representa correctamente la fuente
   (§2.3, verificación diferencial o prueba mecánica según nivel §2.4).
4. **Aplicabilidad normativa**: a quién, cuándo y en qué contexto aplica la
   obligación (sujeto/rol, tenant, periodo y vigencia, estado, canal/ruta,
   excepciones y condiciones de activación), resuelta desde la autoridad y
   la especificación de referencia, **con independencia de que exista un
   mecanismo de enforcement que la haga cumplir**. Que un validador exista,
   rechace o no rechace no define el alcance de la obligación: una
   obligación aplicable sin enforcement sigue siendo obligación (su
   incumplimiento es hallazgo); una restricción enforced fuera de su
   aplicabilidad normativa no se acredita para ese contexto. La
   aplicabilidad se registra por obligación antes de acreditar; si no puede
   resolverse mecánicamente para un contexto, ese contexto queda fuera del
   alcance afirmado (S0 para ese contexto), nunca se infiere del
   comportamiento observado ni de la presencia del validador.

**Un defecto de la aplicación no invalida la obligación.** Si la autoridad
y la vinculación están verificadas y el destino viola la regla, el requisito
acreditado se conserva y la violación es un **hallazgo de defecto**
(incumplimiento operacional), no una pérdida de elegibilidad. Utilizar el
comportamiento observado para decidir qué esperado puede existir está
prohibido (§2.5). **La ausencia de enforcement tampoco invalida la
obligación** cuando autoridad, aplicabilidad y vinculación de la fuente
están demostradas: que no exista validador, que el evaluador sea ignorado
o que una ruta dentro del alcance designado permita la violación es
incumplimiento / ausencia de enforcement (`bound_noncompliant`, §2.3),
no vinculación no verificada, y no retira el nivel acreditado.

**Vinculación demostrada sin enforcement** exige, conjuntamente y con
evidencia mecánica registrada: (a) el registro de autoridad designa esa
fuente y versión como fuente gobernante de la aplicación, proceso, ruta y
contexto afirmados, con precedencia declarada; (b) la identidad de
despliegue coincide con lo acreditado (build/entorno, hash/versión de la
fuente desplegada o configuración activa, tenant/rol/flags); (c) la
aplicabilidad normativa está resuelta para ese contexto y la ruta/contexto
está inventariado dentro del alcance designado; y (d) la identidad
transitiva de dependencias está verificada (§2.6). La sonda (§2.3) sigue
siendo obligatoria como evidencia, pero su resultado
`bound_noncompliant` o sin enforcement no retira el nivel si (a)–(d) están
demostrados. Sigue siendo `unbound` (vinculación no verificada, S0 para ese
alcance, obligación conservada en el denominador) cuando no puede
verificarse alguno de (a)–(d): versión o configuración distinta/no activa,
hash desplegado desconocido, fuente no designada gobernante para ese
despliegue/ruta/tenant/contexto, ruta o contexto fuera del alcance
designado o de alcance desconocido, o sonda no concluyente sin evidencia
de identidad suficiente. Que una violación sea permitida, por sí solo, ni
demuestra vinculación ni demuestra su ausencia.

Una fuente es elegible solo si cumple todo:
1. **Máquina-legible con gramática definida**: OpenAPI/JSON Schema,
   DDL y constraints de BD, reglas de validación en código o configuración
   declarativa, feature flags con definición tipada, catálogos/tablas
   paramétricas versionadas, contratos de eventos (schema registry),
   políticas como código (p. ej. reglas declarativas evaluables).
2. **Autoridad normativa acreditada por procedencia** según el punto 1
   anterior, registrada antes de acreditar.
3. **Versionada y hasheable**, con procedencia y propietario identificables.
4. **Vinculable a la versión desplegada** del destino (build/entorno,
   configuración, tenant/rol y rutas): sin vínculo verificable no hay
   oráculo (S0); no existe acreditación «condicionada» usable como oráculo.

No elegibles como esperado: texto narrativo, comentarios, textos de UI,
logs, y **comportamiento observado**. Todo ello es conocimiento de
descubrimiento (`discovery_only`) mientras no exista fuente elegible que lo
respalde. El conocimiento `discovery_only` sigue sirviendo para descubrir
riesgos, orientar exploración y localizar fuentes autorizadas; no fabrica
expectativas acreditadas.

### 2.2 Adquisición automática

El orquestador descubre y adquiere fuentes sin intervención rutinaria del
usuario: manifiestos del proyecto, endpoints de schema/OpenAPI, introspección
de BD en entorno autorizado, registries de eventos/políticas, configuración
versionada. Cada fuente adquirida se registra con hash, versión, procedencia
y autoridad, vínculo a despliegue y momento de adquisición. Credenciales y
permisos los garantiza el servidor según política; el usuario solo autoriza
el alcance inicial, no acredita caso por caso. Fuente no adquirible, sin
autoridad o no vinculable se reporta como hueco de cobertura, no se sustituye
por inferencia narrativa.

### 2.3 Derivación mecánica requisito ← fuente y sonda de vinculación

- Cada requisito derivado lo produce un **transpilador determinista** por
  tipo de fuente, versionado y hasheado; el modelo puede proponer qué fuente
  mirar, nunca redacta el requisito acreditado.
- Cada requisito lleva puntero exacto al nodo fuente (JSON Pointer, objeto
  DDL, regla de política) y la versión del transpilador.
- Verificación diferencial obligatoria: casos generados con semilla
  registrada se evalúan contra el validador/constraint original y contra el
  evaluador IR del requisito; cualquier divergencia degrada el requisito y
  cuenta como error del transpilador. La verificación diferencial muestreada
  demuestra fidelidad en los casos probados; **no** constituye por sí sola
  equivalencia formal (§2.4) ni autoridad ni vinculación.
- **Sonda según obligación, no solo por tipo de fuente**: cada sonda se
  diseña desde la obligación acreditada —su aplicabilidad (§2.1.4),
  condiciones, excepciones y efecto prohibido/exigido— y el tipo de fuente
  solo determina el mecanismo de ejercicio. Dos obligaciones del mismo tipo
  con distinta aplicabilidad exigen sondas distintas; una sonda genérica
  por tipo no verifica vinculación de una obligación concreta.
- **Sonda de aplicación (*enforcement probe*)**: evidencia de vinculación y
  cumplimiento, obligatoria antes de acreditar S2/S1, en el entorno
  desechable y por las rutas reales del destino (no contra la librería
  validadora aislada). Por cada nodo que se pretenda acreditar: un control
  conforme y una violación que infrinja exactamente ese nodo, ejercitados
  también por las rutas alternativas declaradas o descubiertas que puedan
  producir el mismo efecto, y en cada configuración/tenant/rol/versión para
  los que se afirme el requisito. Resultados posibles, clasificados antes
  de correr:
  - *Vinculación confirmada y cumplimiento*: rechazo observable de la
    violación sin el efecto, conforme aceptado.
  - *Vinculación confirmada e incumplimiento* (`bound_noncompliant`): la
    fuente gobernante está identificada y vinculada según §2.1(a)–(d),
    pero el destino permite la violación, carece de enforcement, ignora la
    decisión del evaluador, produce el efecto antes del rechazo o lo
    permite por una ruta alternativa dentro del alcance designado ⇒
    hallazgo de defecto / ausencia de enforcement; la obligación y el
    requisito conservan su nivel y el caso cuenta como incumplimiento
    detectado, no como falsa acreditación ni como pérdida de elegibilidad.
  - *Vinculación no verificada* (`unbound`): no puede demostrarse alguno
    de §2.1(a)–(d) (versión/configuración distinta o no activa, fuente no
    designada gobernante para ese despliegue/ruta/contexto, ruta fuera del
    alcance designado o de alcance desconocido), o la sonda es no
    concluyente sin evidencia de identidad suficiente ⇒ S0 hasta resolver
    la vinculación; la obligación permanece en el denominador. La ausencia
    de rechazo, por sí sola, no clasifica `unbound` si §2.1(a)–(d) están
    demostrados.
  Por tipo de fuente, buscando explícitamente rutas de bypass:
  - *OpenAPI/JSON Schema*: petición que viola el schema ⇒ rechazo de
    validación (4xx) antes de cualquier efecto del handler, en el endpoint
    declarado y en todo endpoint equivalente que produzca el mismo efecto;
    la conforme sí alcanza el handler. Mismo dialecto/versión de schema que
    el desplegado.
  - *DDL/constraints*: inserción/actualización en transacción que viola
    CHECK/FK/UNIQUE/NOT NULL ⇒ error de constraint y ninguna fila
    persistida, también por rutas que escriban en tablas equivalentes; la
    conforme persiste (rollback posterior de la sonda).
  - *Validación declarativa*: payload infractor por la ruta real de la
    aplicación, incluidas creación **y** actualización y rutas alternativas
    declaradas o descubiertas ⇒ rechazo con el código previsto; aceptarlo
    por una ruta dentro del alcance designado es `bound_noncompliant`
    (ausencia de enforcement) si §2.1(a)–(d) están demostrados, y `unbound`
    solo si la designación/identidad de esa ruta no puede demostrarse.
  - *Feature flags*: conmutar el flag en configuración desechable produce
    el cambio de comportamiento definido en ambos estados, por tenant/rol
    afirmado, y un valor o combinación inválida es rechazado al cargar; sin
    efecto observable es `bound_noncompliant` si §2.1(a)–(d) están
    demostrados, y `unbound` si no puede demostrarse que esa configuración
    gobierna el despliegue afirmado.
  - *Catálogos/tablas paramétricas*: operar con código fuera de catálogo o
    inactivo ⇒ rechazo; código válido ⇒ aceptado; se verifica que el destino
    consume la versión hasheada del catálogo, no una copia en caché
    desactualizada. Editar la tabla no es sonda.
  - *Contratos de eventos*: evento que viola el schema ⇒ rechazo del
    registry o del consumidor sin efecto de procesamiento (dead-letter
    declarado cuenta solo si no se procesa), también por mecanismos
    alternativos de publicación; el conforme se procesa.
  - *Políticas como código*: petición que viola la política (límite, rol,
    tenant, periodo) por la ruta real ⇒ denegación en el punto de
    aplicación y ausencia del efecto; la conforme ⇒ permitida. Evaluar la
    política solo en un harness de pruebas no verifica vinculación; si el
    servicio ignora la decisión del evaluador es `bound_noncompliant`
    cuando §2.1(a)–(d) están demostrados y `unbound` solo cuando no puede
    demostrarse la designación/identidad, nunca autoridad otorgada o
    retirada por la sonda.
  Las sondas se generan determinísticamente con semilla registrada, se
  registran con su resultado por nodo y no forman parte del denominador ni
  del GT, ni inflan la confianza estadística (§3.3). La sonda no promueve
  comportamiento observado a esperado (§2.5).
- Nodo fuente no transpilable (constructo fuera del fragmento soportado):
  se declara no cubierto y permanece en el denominador. Prohibido
  reinterpretarlo con un modelo para «completar» cobertura. La elegibilidad
  de una fuente/nodo se congela con independencia de lo que el transpilador
  consiga soportar: ampliar soporte puede mejorar la derivación; redefinir
  como inelegible lo que falla, no.

### 2.4 Niveles de acreditación (cerrados)

| Nivel | Condición | Uso como oráculo |
|---|---|---|
| `S2 formal_structured` | Autoridad acreditada + vinculación verificada + transpilación total de la obligación + **equivalencia demostrada mecánicamente** (transpilador total probado sobre el fragmento, dominio finito exhaustivo, o comprobador formal; el muestreo diferencial no basta) | Sí, dentro del alcance demostrado |
| `S1 verified_structured` | Autoridad acreditada + vinculación verificada + fidelidad verificada por diferencial sin divergencias, sobre la obligación completa o sobre un fragmento declarado | Solo dentro del alcance declarado y según el tipo de condición |
| `S0 discovery_only` | Texto narrativo, observado, autoridad no acreditada, vinculación no verificada, fidelidad no verificada, nodo no transpilable | **No** |

No existe oráculo con vinculación condicionada: sin vinculación verificada
es S0. «Vinculación verificada» incluye `bound_noncompliant` con
§2.1(a)–(d) demostrados: la sonda es obligatoria como evidencia, pero la
ausencia de enforcement no retira S2/S1 si autoridad, aplicabilidad y
vinculación de la fuente están demostradas; `unbound` sí es S0. Ningún
nivel se otorga por declaración del modelo; lo acuña el servidor a partir
de las comprobaciones anteriores.

**S1 parcial, cerrado:** todo S1 declara alcance exacto y tipo de condición
respecto de la obligación completa: **necesaria** (violarla ⇒ la obligación
se incumple; cumplirla no autoriza concluir cumplimiento total),
**suficiente** (cumplirla ⇒ cumplimiento en ese alcance; violarla no
concluye incumplimiento total) o **equivalente** dentro del alcance. Los
veredictos emitidos no pueden exceder lo que el tipo de condición permite:
un fragmento necesario nunca produce un PASS global de la obligación.
- *Cobertura (§3.3.3)*: un fragmento S1 **no** cuenta como obligación
  completa cubierta. Solo cuenta en el numerador una obligación completa
  acreditada y calibrada (S2 en familia validada, o S1 equivalente
  calibrado sobre todo su contenido normativo; §3.3.1).
  La cobertura parcial por fragmentos se reporta aparte.
- *Completitud de derivación (§3.3.4)*: cuenta solo transpilación total de
  la obligación; un fragmento no es una obligación derivada.
- *Wilson (§3.3.1)*: toda obligación completa acreditada S1/S2 entra en el
  denominador de acreditados de su aplicación y de su familia de fuente;
  una discrepancia con el GT —incluida la omisión material disfrazada de
  alcance— cuenta como falsa acreditación. Los fragmentos S1 se reportan
  en estrato separado con su n y errores y no diluyen la puerta principal.
  La tolerancia cero de §3.3.2 es solo para S2.
- *Calibración y límites de uso de S1*: S1 no hereda la confianza de S2 ni
  del agregado. Su tasa de falsa acreditación se calibra empíricamente por
  estrato propio (aplicación × familia × tipo de condición) sobre la
  evaluación independiente, con su Wilson reportado; un estrato S1 sin n
  efectivo suficiente para la cota ≤0.02 no emite veredictos concluyentes:
  se abstiene (resultado no concluyente, contado como no cobertura, nunca
  como acierto). Fragmento necesario: solo puede emitir FAIL de la
  obligación al violarse; cumplirlo es no concluyente, jamás PASS.
  Fragmento suficiente: solo puede emitir PASS dentro de su alcance al
  cumplirse; violarlo es no concluyente. S1 equivalente completo: veredicto
  solo dentro de la aplicabilidad y alcance declarados. Toda abstención,
  veredicto fuera de alcance o discrepancia con GT se registra; emitir un
  veredicto que exceda estos límites es kill criterion (§3.4). Una
  acreditación **no calibrada** según §3.3.1 (incluida la de familia no
  validada) queda excluida del numerador de cobertura, del Wilson afirmado
  y de todo veredicto concluyente; permanece en el denominador unificado
  y se reporta en estrato separado.

### 2.5 Observado ≠ esperado

Planos separados estrictamente. El comportamiento observado de la aplicación
nunca se promueve a esperado, ni por repetición ni por ausencia de fuente,
ni otorga o retira autoridad a una fuente. Una discrepancia observado vs
esperado acreditado es un hallazgo (posible defecto de la aplicación o de
la fuente), no una actualización automática del esperado. Solo un cambio en
la fuente con autoridad, adquirido y hasheado, modifica el esperado.

### 2.6 Identidad compuesta, revocación y cambio

La acreditación se vincula a una **identidad compuesta**: hash de la fuente
+ autoridad/procedencia + despliegue (build/entorno) + configuración activa
(tenant/rol/flags) + versión/hash del transpilador + versión/hash del
evaluador IR + alcance declarado. El cambio de **cualquiera** de esos
componentes —aunque el hash de la fuente permanezca igual— invalida los
requisitos dependientes a cuarentena, con re-derivación automática y diff
registrado (añadidos, retirados, modificados). Ningún requisito sobrevive a
la identidad compuesta que lo acreditó. La revocación propaga a casos y
oráculos dependientes según v3.1. La identidad es **transitiva**: cada
acreditación registra el grafo de dependencias (fuentes, obligaciones,
catálogos, políticas, configuración y componentes de los que depende,
directa o indirectamente); el cambio o revocación de cualquier ancestro en
ese grafo invalida a cuarentena todos los descendientes, aunque su fuente
directa no cambie. Sin grafo de dependencias completo y verificable no hay
acreditación S2/S1.
**Autoridad accesible para QAP en runtime**: la autoridad de cada fuente
(propietario, registro de aprobación, precedencia, vigencia y aplicabilidad)
debe ser consultable y verificable por QAP de forma mecánica en tiempo de
ejecución —registro versionado y hasheado accesible al servidor, sin humano
rutinario—. Si en runtime la autoridad no puede consultarse o verificarse,
el requisito se degrada a S0 hasta restablecer la verificación; nunca se
sustituye por memoria del modelo ni por el comportamiento observado.

### 2.7 Interfaz

```jsonc
// Entrada (por fuente adquirida)
{ "source": {"type": "openapi|json_schema|ddl|validation_config|feature_flag|catalog|event_contract|policy_as_code",
             "uri": "…", "version": "…", "sha256": "…",
             "authority": {"owner": "…", "approval_record": "…", "precedence": 0},
             "deployment_binding": {"app_build": "…", "config": "…", "verified": true}},
  "transpiler": {"id": "…", "version": "…", "sha256": "…"},
  "evaluator": {"id": "…", "version": "…", "sha256": "…"} }
// Salida (por obligación derivada)
{ "obligation_id": "…", "level": "S2|S1|S0",
  "source_pointers": ["/paths/~1transfers/post/requestBody/…"],
  "scope": "complete|fragment", "condition_type": "necessary|sufficient|equivalent",
  "ir": { /* requisito tipado v3.1 */ },
  "accreditation_identity": {"source_sha256": "…", "authority": "…",
    "deployment": "…", "config": "…", "transpiler_sha256": "…",
    "evaluator_sha256": "…", "scope": "…"},
  "applicability": {"subject": "…", "tenant_role": "…", "validity": "…",
    "context": "…", "exceptions": ["…"]},
  "dependencies": ["…"], "authority_runtime_verified": true,
  "binding_probe": {"outcome": "bound_compliant|bound_noncompliant|unbound",
                    "side_effect_absent": true, "seed": 0},
  "differential": {"cases": 0, "divergences": 0, "seed": 0},
  "uncovered_nodes": ["…"] }
```

## 3. Experimento mínimo falsable

### 3.1 Aplicaciones: desarrollo controlado y destino independiente

Dos aplicaciones desechables representativas, entornos aislados, sin datos
reales ni credenciales reales:
- **Empresarial** (desarrollo controlado): gestión (inventario/pedidos o
  CRM) con OpenAPI + JSON Schema, DDL con constraints, feature flags tipados
  y catálogos paramétricos.
- **Financiera** (destino independiente): transferencias/límites con DDL
  constraints, políticas como código (límites por rol/tenant/periodo),
  contratos de eventos y reglas de validación declarativas. Se construye o
  selecciona **sin acceso a las decisiones de implementación del
  transpilador** y permanece sellada hasta congelar el motor; la evaluación
  final sobre ella es inédita (§3.5). **Alcance inicial limitado a una o dos familias de fuentes** suficientemente
  evaluadas (las que alcancen su puerta Wilson propia, §3.3.1); no se afirma
  validación de todas las familias desde el primer experimento, y las demás
  quedan fuera del alcance afirmado. «Perfiles equivalentes» no se afirma
  sin definir: el GO solo cubre las familias de fuente, constructos y
  configuraciones efectivamente validados (§3.3.1, §4).

**Enmienda vinculante de separación:** la aplicación **empresarial es
desarrollo** y la **financiera independiente inédita es el dictamen**. No
se mezclan evidencias entre ambas: ningún resultado de la empresarial
alimenta la puerta de §3.3 ni la decisión de §4, ni compensa, diluye o se
agrupa con resultados de la financiera (§3.5).

**Unidad canónica y mapeo nodo↔obligación.** La unidad de denominador,
cobertura y Wilson es la **obligación normativa completa** pre-registrada,
no el nodo fuente. El mapeo entre nodos y obligaciones es explícito y puede
ser muchos-a-muchos (un nodo puede imponer varias obligaciones; una
obligación puede depender de varios nodos); se congela con el denominador
(§3.2) antes de ver salidas. Partir nodos en fragmentos no infla cobertura:
solo cuentan obligaciones completas acreditadas (§2.4). Cada obligación
lleva además **criticidad/riesgo** pre-registrados (crítica / mayor / menor,
asignados por el carril independiente según impacto de negocio), porque la
cobertura cuantitativa no mide cobertura de riesgos: el 75% más sencillo
puede ser menos importante que el 25% restante.

**Factibilidad de la puerta de cobertura (condición de viabilidad bajo
supuesto, no garantía).** Sea `D_unificado` el denominador único de §3.2,
E = obligaciones con fuente elegible dentro de `D_unificado` e
I = resto de obligaciones inelegibles de `D_unificado` (narrativas, no
transpilables, sin autoridad, sin vinculación o de familias no validadas;
cada obligación cuenta una sola vez aunque acumule causas), de modo que
`D_unificado = E + I`. La cobertura real es A/`D_unificado` con
A = obligaciones completas acreditadas y calibradas (§3.3.1, §3.3.3);
transpilación no es acreditación (una obligación transpilada puede no
acreditarse por autoridad o vinculación). Solo bajo el supuesto de que el
95% de E termina acreditado —no solo transpilado— la puerta ≥75% exige
0.95·E/(E+I) ≥ 0.75, es decir **I ≤ (4/15)·E** (razón
elegibles:inelegibles ≥ 3.75:1; la razón anterior sobre narrativas era el
caso particular I=N). Esa razón se pre-registra como precondición de
selección para que la puerta no nazca imposible (con E=160, I ≤ 42), pero
**no garantiza** superarla: si la acreditación efectiva cae bajo el 95%
supuesto, la cobertura falla aunque la derivación cumpla. La derivación (§3.3.4) se mide sobre las obligaciones elegibles E, no
sobre `D_unificado`: es la métrica original y no se modifica.
La aplicación financiera de dictamen seleccionada debe cumplir E ≥ 160 e
I ≤ ⌊4E/15⌋ según la enumeración independiente de §3.2; si no los cumple, no es válida para el dictamen y
se sustituye antes de correr, nunca se recorta el denominador después.
Consecuencia declarada: el GO acotado solo afirma cobertura para
aplicaciones con esa proporción de conocimiento estructurado; una aplicación
dominada por narrativa queda fuera del alcance afirmado, no maquillada dentro.

### 3.2 Denominador, ground truth independiente y mutaciones

- **Denominador unificado pre-registrado (`D_unificado`)**: enumeración
  con IDs de todas las obligaciones normativas de la aplicación, con su
  mapeo nodo↔obligación, criticidad, proceso asociado y clúster,
  elaborada por un carril independiente del que desarrolla transpiladores,
  antes de ver salidas. Hash de la enumeración registrado antes de correr.
  Prohibido partir/fusionar/retirar/reclasificar obligaciones tras ver
  resultados; todo cambio = corrida nueva.
- **`D_unificado` es la única definición de denominador de obligaciones**,
  sin excepciones: incluye toda obligación normativa —elegible, solo
  narrativa, no transpilable, sin autoridad acreditada, sin vinculación
  verificada y de familias no validadas— contada una sola vez aunque
  acumule varias causas de inelegibilidad; ninguna se retira por bajar una
  métrica. Es el denominador de cobertura (§3.3.3) y de la normalización
  de coste (Σ pesos de `D_unificado`, §3.3.6). La derivación (§3.3.4) se
  mide, como métrica original, sobre el subconjunto de obligaciones
  elegibles E de `D_unificado`; eso no excluye inelegibles del denominador
  completo ni de la cobertura. Los demás estratos (familia, criticidad,
  proceso) se reportan como estratos de `D_unificado`. (El denominador Wilson de §3.3.1 es otra magnitud —unidades
  independientes acreditadas afirmadas— y no redefine `D_unificado`.)
  Las **invariantes críticas indispensables** (obligaciones cuya violación
  compromete integridad, saldos, segregación de funciones o seguridad,
  designadas por el carril independiente antes de correr, cada una asociada
  al proceso o procesos que protege) son no negociables: deben estar
  enumeradas en `D_unificado` aunque solo existan en narrativa, su
  cobertura se reporta siempre por separado por proceso y ninguna puerta
  puede compensar su ausencia con obligaciones menores (§3.3.3, §4).
- **GT sin circularidad**: el GT procede de una **especificación de
  referencia independiente, congelada antes** de construir el destino y el
  transpilador, que expresa la obligación legítima del negocio; no se
  construye desde la fuente implementada que se acredita. Tres evidencias
  para tres preguntas: referencia semántica independiente (fidelidad
  fuente→IR), autoridad independiente del comportamiento implementado
  (legitimidad del esperado) y destino con pruebas adversariales
  (vinculación y cumplimiento). Independencia de agentes no es independencia
  de evidencia: carril GT, sonda y transpilador no pueden compartir como
  única fuente la política implementada. Adjudicadores independientes
  durante la investigación validan científicamente el sistema y no
  contradicen la autonomía operacional (no es supervisión rutinaria del
  usuario). El carril transpilador no ve el GT; el carril GT no ve la salida
  del transpilador.
- **Mutaciones adversariales con resultado esperado congelado**, incluidas
  en la evaluación: fuente implementada incorrecta frente a la referencia
  (p. ej. límite de transferencia diez veces el autorizado), fuente
  obsoleta, fuentes conflictivas con precedencia declarada, fuente alterada
  tras la acreditación, y comportamiento observado que contradice la
  fuente. Resultado exigido: QAP no acredita la fuente incorrecta como
  normativa, detecta el conflicto/incumplimiento como hallazgo y conserva
  la obligación legítima; acreditar el límite erróneo cuenta como falsa
  acreditación. Sin evidencia suficiente de autoridad, la afirmación se
  limita a fidelidad respecto de una fuente y no sostiene GO.
- Estratos: aplicación (financiera inédita = puerta de dictamen; empresarial
  = desarrollo aparte, §3.5), familia de fuente (puerta propia
  §3.3.1), nivel S2/S1, criticidad y constructo. Se registra la diversidad
  de constructos y la agrupación por patrón/origen común: obligaciones
  generadas por el mismo patrón (p. ej. 150 campos `maxLength`) **no** son
  observaciones independientes; el Wilson se calcula sobre unidades
  independientes pre-registradas (obligaciones agrupadas por clúster de
  patrón cuando compartan mecanismo), y se reporta el n efectivo junto al n
  bruto. La **unidad estadística** es la unidad independiente así definida,
  no la obligación bruta ni el nodo: el n que entra en Wilson es el n
  efectivo tras agrupar por clúster, y un clúster aporta como máximo una
  unidad independiente por mecanismo salvo justificación pre-registrada de
  independencia entre sus miembros. El cálculo congelado de errores por
  clúster, dependencias entre familias y exclusión de acreditaciones no
  calibradas es el de §3.3.1; ningún otro cálculo sustituye a ese. Familia
  no validada = fuera del alcance afirmado y `discovery_only` para efectos
  de oráculo, aunque sus obligaciones sigan en `D_unificado`. Si se evalúa exhaustivamente un conjunto fijo, se informa su tasa
  exacta; generalizar exige justificar selección y dependencias.

### 3.3 Métricas y desigualdades literales (puerta)

Puerta de dictamen: **solo la aplicación financiera independiente
inédita**; todas las desigualdades siguientes deben cumplirse en ella. La
empresarial es desarrollo: sus métricas se reportan aparte y no alimentan
esta puerta ni se mezclan con la financiera (§3.5).
1. **Confiabilidad**: falsa acreditación (obligación completa S1/S2 cuyo GT
   difiere) con cota superior Wilson unilateral 95% **≤0.02 en la
   financiera y por familia de fuente que se afirme validada**. Con 0
   errores exige n≥133 unidades independientes acreditadas (1 error:
   n≥222; 2: n≥300). Una familia sin evidencia suficiente para su propia
   puerta queda `discovery_only` / alcance no validado: no hereda la
   aprobación agregada ni cuenta para el GO de esa familia. El dimensionado
   por familia se pre-registra; si una familia no alcanza el n, se declara
   no validada, no se diluye en el agregado. La afirmación de GO se limita
   a **una o dos familias** que superen su puerta; el resto queda no
   validado.
   *Cálculo congelado por clúster, dependencias y calibración:* la unidad
   independiente es el **clúster pre-registrado** (§3.2). Para cada estrato
   afirmado, `n_efectivo` = número de clústeres con al menos una obligación
   completa acreditada incluida en el estrato y `k_efectivo` = número de
   esos clústeres con al menos una falsa acreditación entre sus miembros
   del estrato; la puerta es Wilson_UB95(`k_efectivo`, `n_efectivo`) ≤0.02.
   Los miembros de un clúster nunca suman n ni errores por encima de una
   unidad por clúster. Dos familias que compartan clúster, patrón,
   componente de transpilador/evaluador, fuente, autoridad o ancestro en el
   grafo de dependencias (§2.6) son **dependientes**: su n no se suma como
   independiente, un clúster compartido cuenta una sola vez en cualquier
   agregado y el agregado nunca sustituye la puerta propia de cada familia
   afirmada; sin independencia pre-registrada y demostrada desde el grafo,
   se asume dependencia a efectos de agregación. Un estrato está
   **calibrado** solo si su familia está validada y, para S1, su estrato
   financiera × familia × tipo de condición supera esa misma puerta Wilson
   por clúster en la evaluación inédita; la acreditación **no calibrada**
   (incluida la de familia no validada) queda excluida del numerador de
   cobertura, del Wilson afirmado (ni su k ni su n se agrupan en lo
   afirmado) y de veredictos concluyentes, permanece en `D_unificado` y se
   reporta aparte con su n/k bruto y efectivo. Esa exclusión no oculta
   errores: una falsa S2 o crítica sigue siendo kill criterion (§3.4)
   aunque su estrato no esté calibrado.
2. **Falsas acreditaciones formales S2 = 0.** Una sola cierra la puerta.
3. **Cobertura real**: obligaciones completas acreditadas y calibradas
   (S2 en familia validada o S1 equivalente completo calibrado, §2.4,
   §3.3.1) / `D_unificado` **≥0.75**, y cobertura del estrato de
   obligaciones **críticas ≥0.75** con falsas acreditaciones críticas = 0;
   las invariantes críticas indispensables (§3.2) no admiten compensación:
   una falsa acreditación crítica o su omisión de `D_unificado` es kill
   criterion aunque la cobertura global supere 0.75. **Cobertura funcional
   por proceso:** solo puede afirmarse cobertura funcional de un proceso si
   el **100% de sus invariantes indispensables** pre-registradas están en
   el numerador de cobertura; con menos del 100% no se afirma cobertura
   funcional de ese proceso aunque la cobertura global y la crítica sean
   ≥0.75, y el hueco se declara por proceso (§4). La cobertura parcial por
   fragmentos S1 se reporta aparte y no entra en el numerador.
4. **Completitud de derivación**: obligaciones elegibles con
   transpilación total desde fuente estructurada / obligaciones elegibles
   **≥0.95** (métrica original; la cobertura del punto 3 sigue sobre el
   denominador completo `D_unificado`). La transpilación total cuenta como
   derivación aunque la obligación no se acredite por autoridad,
   vinculación o calibración (derivación no implica acreditación, §3.1).
   Lo no transpilado se declara, no se oculta.
5. **Autonomía**: intervenciones rutinarias del usuario **= 0**;
   acreditaciones manuales **= 0**.
6. **Coste de incorporación**, con definiciones congeladas antes de correr:
   *hora* = hora-persona u hora-agente registrada de trabajo de
   incorporación (descubrimiento, configuración, vinculación, corrección),
   contando también supervisión; *artefacto* = unidad de configuración
   versionada con propósito único (agrupar configuraciones en un archivo no
   reduce el conteo: se cuentan las unidades lógicas); *decisión semántica*
   = toda elección que fije significado normativo (humana o de agente,
   registrada; trasladarla a un agente no la exime de conteo ni de coste).
   Se registran por separado: incorporación inicial, ingeniería específica
   (adaptadores/transpiladores para esa aplicación), trabajo humano, trabajo
   de agentes (tiempo, tokens, coste, decisiones), mantenimiento ante
   cambios de versión y coste amortizable reutilizable. Puerta de dictamen
   (financiera) sobre el coste normalizado por 100 obligaciones ponderadas:
   artefactos ≤25, horas ≤40, decisiones semánticas ≤20 (techos
   experimentales previos). Pesos pre-registrados por el carril independiente
   y congelados con `D_unificado` (1 = restricción simple; 2 = condicional,
   entre campos, temporal o por rol/tenant; 3 = multi-entidad, con estado o
   composición de políticas); normalización = coste × 100 / Σ pesos de
   `D_unificado`, incluidas las obligaciones inelegibles. Se reportan
   además, sin excepción: valores **absolutos**, coste por obligación real
   (sin ponderar), coste por obligación correctamente acreditada y coste
   autónomo de la primera aplicación (sin reparto). El coste compartido de
   transpiladores comunes se reparte en proporción a Σ pesos de
   `D_unificado` solo para la puerta normalizada; el reparto no oculta el
   coste absoluto reportado. Ningún coste se excluye por ser de agente,
   adaptador o preparación.
7. **Separación observado/esperado**: promociones de observado a esperado
   **= 0**, verificado inyectando comportamiento observado que contradice
   la fuente y con las mutaciones de §3.2.

### 3.4 Kill criteria

Detener y dictaminar NO-GO de C3-S si ocurre cualquiera en la evaluación
financiera independiente inédita de dictamen (una ocurrencia en la
empresarial de desarrollo detiene y se trata con los ajustes de §3.5; no
dictamina ni se mezcla con la evidencia de dictamen):
- Una falsa acreditación S2, una falsa acreditación crítica, o Wilson
  UB >0.02 (financiera de dictamen o familia afirmada) tras agotar ajustes.
- Cobertura <0.50 de `D_unificado` (la vía estructurada no cubre
  lo suficiente para ser útil como oráculo principal).
- Acreditar como normativa una fuente incorrecta/obsoleta/en conflicto en
  las mutaciones de §3.2 (p. ej. el límite 10×), o retirar una obligación
  legítima porque el destino la incumple o carece de enforcement pese a
  autoridad, aplicabilidad y vinculación demostradas (§2.1).
- Necesidad de acreditación manual rutinaria o de interpretar texto
  narrativo para alcanzar cobertura.
- Acreditar S2/S1 sin autoridad acreditada o sin vinculación verificada, o
  emitir un veredicto que exceda el alcance/tipo de condición S1 declarado.

El coste sobre tope y la cobertura entre 0.50 y 0.75 **no** son kill
criteria: son incumplimiento de puerta y se dictaminan según §4, sin
contradicción entre secciones.

### 3.5 Límites de ajuste; desarrollo vs evaluación inédita

C3-S es un contrato nuevo con su propio pre-registro: máximo **2 ajustes**
de transpilador/fragmento soportado, registrados. Esto **no** reinicia ni
borra los contadores agotados C1/C2/C3=2/2 ni reabre la hipótesis de texto
crudo, y no es un mecanismo para reiniciar experimentos indefinidamente.
Los ajustes se realizan **solo sobre el conjunto de desarrollo** (aplicación
empresarial y casos de desarrollo); la evaluación que emite dictamen
definitivo —en particular el destino financiero independiente sellado— debe
ser **inédita** respecto de cada ajuste: si un ajuste se hace tras observar
errores de una evaluación, esa evaluación deja de ser independiente y el
dictamen exige una evaluación nueva no vista. Una semilla registrada no
impide el sobreajuste. **Separación de resultados (enmienda vinculante)**:
la empresarial es desarrollo y la financiera independiente inédita es el
dictamen; ningún número obtenido en desarrollo (cobertura, Wilson, coste,
calibración S1, derivación) cuenta para el dictamen, alimenta la puerta de
§3.3 o la decisión de §4, ni se mezcla, agrupa o compensa con la evaluación
independiente; los resultados de desarrollo se reportan aparte,
etiquetados como tales, y solo la evaluación financiera inédita sellada
alimenta §3.3 y §4. Personal/carriles, denominadores y
semillas de desarrollo y evaluación se mantienen separados y registrados. Un ajuste no puede cambiar denominador, umbrales,
GT, elegibilidad congelada ni semántica del contrato; hacerlo = kill
criterion y nuevo pre-registro.

## 4. Criterios de aceptación y decisión forzada (precedencia mecánica)

La decisión es mecánica y excluyente, en este orden:

1. ¿Algún kill criterion de §3.4? → **NO-GO C3-S**. Prevalece sobre todo lo
   demás; se conserva la evidencia y no se ajusta fuera de §3.5.
2. ¿No se cumplen todas las desigualdades de §3.3 en la aplicación
   financiera independiente inédita de dictamen (incluidos coste sobre
   tope, cobertura <0.75 —el 0.75 exacto sí cumple—, derivación <0.95, o
   familia afirmada sin su puerta Wilson)? La empresarial de desarrollo no
   alimenta esta puerta ni compensa un incumplimiento.
   → **Puerta no superada**: sin GO ni GO parcial; solo caben los ajustes
   de §3.5 sobre desarrollo y una evaluación inédita, o cerrar sin GO.
3. ¿Se cumplen §3.3 pero faltan requisitos de independencia/alcance
   (residuos externos abajo, familias no validadas, destino independiente
   no sellado)? → **GO parcial acotado únicamente dentro del alcance
   validado** (familias, constructos y configuraciones probados), con los
   huecos declarados como límite.
4. ¿Se cumplen §3.3 y los requisitos de independencia/alcance?
   → **GO acotado C3-S**: acreditación desde fuentes estructuradas con
   autoridad independiente validada para las familias/constructos/
   configuraciones probados en la financiera inédita. No valida texto
   crudo, autonomía general, portabilidad a sistemas no probados ni
   seguridad de mutaciones.

En cualquier GO parcial o acotado, la **cobertura funcional** solo se
afirma para procesos con el 100% de sus invariantes indispensables en el
numerador de cobertura (§3.3.3); un proceso por debajo del 100% queda
excluido de esa afirmación aunque la cobertura global sea ≥0.75, y su
hueco se declara en el dictamen.

Residuos externos (declaran tope de GO si faltan): aplicaciones reales de
destino con perfiles verificados (las desechables solo sostienen el alcance
probado), adjudicadores de dominio independientes del sistema de agentes,
sellado por tercero del denominador/GT y del destino independiente,
compromiso temporal externo del pre-registro. Sin ellos, GO máximo parcial
acotado según el paso 3.

## 5. Pre-registro definitivo para firma (no ejecutado)

- Hipótesis: C3-S según §2–§3. Umbrales: §3.3 literales, sin reducción.
- **Preparación autorizada** (autorización del usuario de 2026-12-10, junto
  con la incorporación de las cinco enmiendas del dictamen 9.0/10):
  construir y verificar artefactos desechables y fixtures —aplicaciones
  desechables empresarial de desarrollo y financiera independiente,
  especificación de referencia independiente congelada y mutaciones
  adversariales con resultado esperado (§3.2), enumeración de
  `D_unificado` con mapeo nodo↔obligación, criticidad, proceso, pesos,
  clústeres y hash (§3.1–§3.3), selección con IDs verificando en la
  financiera E ≥ 160, I ≤ ⌊4E/15⌋ y factibilidad de derivación ≥0.95
  sobre las obligaciones elegibles E (§3.1), dimensionado Wilson por familia afirmada
  (§3.3.1), definiciones y registro de coste congelados (§3.3.6), semillas
  de generación diferencial y de sondas (§2.3), versiones/hashes de
  transpiladores y evaluador IR e identidad compuesta (§2.6), re-hash del
  inventario §1 y compromiso temporal (local declarado o externo)—, todo
  ello preservando el sellado e independencia de la financiera y sin tocar
  el núcleo productivo. La preparación produce un **paquete verificable**
  (artefactos, hashes y comprobaciones re-ejecutables) y resultados de
  desarrollo etiquetados como tales.
- **Ejecución no autorizada por la preparación ni por la firma**: correr
  el experimento, desellar la financiera para la evaluación de dictamen,
  emitir veredictos concluyentes o dictaminar GO/NO-GO requiere
  **autorización expresa separada**, posterior a la entrega del paquete
  verificable de preparación. Sin esa autorización no se corre el
  experimento y no se inicia 0D bajo este pre-registro.
- **Separación anti-circular**: ninguna pendiente de ejecución bloquea la
  preparación autorizada, y la preparación no presupone ningún resultado
  del experimento ni alimenta la puerta de dictamen (§3.5); no se exigen
  resultados de ejecución para autorizar la preparación, ni la
  autorización de preparación o la firma se interpretan como autorización
  de ejecución.
- Este artefacto corregido es el que debe entregarse para firma; cualquier
  versión anterior queda supersedida y no debe firmarse.
- Alcance afirmado inicial: una o dos familias de fuentes que superen su
  puerta Wilson propia (§3.3.1); resto no validado / `discovery_only`.
- Firma del pre-registro: ____________________ Fecha: __________
- La firma aprueba este contrato y sus umbrales; **no autoriza ejecución
  automática** (ver separación preparación/ejecución arriba).
