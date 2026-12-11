# C3-S ronda 3 — secciones modificadas y pre-registro definitivo (2026-12-10)

Dictamen ronda 2: 8.7/10 aprobable con correcciones puntuales. Solo se reproducen las secciones tocadas para cerrar los seis hallazgos residuales; el contrato completo actualizado es qap-c3s-contrato-experimento-preregistro-2026-12-09.md (639 líneas). No se reabrió v3.1, no se reiniciaron contadores, no se redujeron umbrales, no se ejecutó C3-S ni 0D.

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
prohibido (§2.5). Solo cuando la evidencia muestra que la fuente no está
vinculada (versión distinta, ruta alternativa que la evita, configuración
no activa, evaluador cuya decisión se ignora sistemáticamente) la
vinculación queda no verificada y el requisito baja a S0 por falta de
vinculación, no por falta de autoridad.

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
  - *Vinculación confirmada e incumplimiento*: la fuente gobernante está
    identificada y vinculada, pero el destino permite la violación ⇒
    hallazgo de defecto; el requisito conserva su nivel y el caso cuenta
    como incumplimiento detectado, no como falsa acreditación ni como
    pérdida de elegibilidad.
  - *Vinculación no verificada*: ruta alternativa que evita la fuente,
    versión/configuración distinta de la acreditada, decisión del evaluador
    ignorada, efecto producido antes del rechazo, o sonda no concluyente ⇒
    S0 hasta resolver la vinculación; permanece en el denominador.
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
    por cualquier ruta es vinculación no verificada para ese alcance.
  - *Feature flags*: conmutar el flag en configuración desechable produce
    el cambio de comportamiento definido en ambos estados, por tenant/rol
    afirmado, y un valor o combinación inválida es rechazado al cargar; sin
    efecto observable, no hay vinculación acreditable para ese alcance.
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
    servicio ignora la decisión del evaluador, es vinculación no verificada
    o incumplimiento según la clasificación pre-registrada, nunca autoridad
    otorgada o retirada por la sonda.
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
es S0. Ningún nivel se otorga por declaración del modelo; lo acuña el
servidor a partir de las comprobaciones anteriores.

**S1 parcial, cerrado:** todo S1 declara alcance exacto y tipo de condición
respecto de la obligación completa: **necesaria** (violarla ⇒ la obligación
se incumple; cumplirla no autoriza concluir cumplimiento total),
**suficiente** (cumplirla ⇒ cumplimiento en ese alcance; violarla no
concluye incumplimiento total) o **equivalente** dentro del alcance. Los
veredictos emitidos no pueden exceder lo que el tipo de condición permite:
un fragmento necesario nunca produce un PASS global de la obligación.
- *Cobertura (§3.3.3)*: un fragmento S1 **no** cuenta como obligación
  completa cubierta. Solo cuenta en el numerador una obligación completa
  acreditada (S2, o S1 equivalente sobre todo su contenido normativo).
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
  veredicto que exceda estos límites es kill criterion (§3.4).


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
supuesto, no garantía).** Sea E = obligaciones con fuente elegible,
N = obligaciones solo narrativas, denominador D = E + N. La cobertura real
es A/D con A = obligaciones completas **acreditadas**; transpilación no es
acreditación (una obligación transpilada puede no acreditarse por autoridad
o vinculación). Solo bajo el supuesto de que el 95% de E termina acreditado
—no solo transpilado— la puerta ≥75% exige 0.95·E/(E+N) ≥ 0.75, es decir
**N ≤ (4/15)·E** (razón elegibles:narrativos ≥ 3.75:1). Esa razón se
pre-registra como precondición de selección para que la puerta no nazca
imposible (con E=160, N ≤ 42; con N=53 el máximo bajo ese supuesto sería
71.4%), pero **no garantiza** superarla: si la acreditación efectiva cae
bajo el 95% supuesto, la cobertura falla aunque la derivación cumpla.
Cada aplicación seleccionada debe cumplir E ≥ 160 y N ≤ ⌊4E/15⌋ según la
enumeración independiente de §3.2; si no los cumple, no es válida para este
experimento y se sustituye antes de correr, nunca se recorta el denominador
después. Consecuencia declarada: el GO acotado solo afirma cobertura para
aplicaciones con esa proporción de conocimiento estructurado; una aplicación
dominada por narrativa queda fuera del alcance afirmado, no maquillada dentro.


### 3.2 Denominador, ground truth independiente y mutaciones

- **Denominador completo pre-registrado**: enumeración con IDs de todas las
  obligaciones normativas de cada aplicación —con fuente elegible **más**
  las que solo existen en texto narrativo— con su mapeo nodo↔obligación y
  criticidad, elaborada por un carril independiente del que desarrolla
  transpiladores, antes de ver salidas. Hash de la enumeración registrado
  antes de correr. Prohibido partir/fusionar/retirar/reclasificar
  obligaciones tras ver resultados; todo cambio = corrida nueva.
- **Denominador completo, sin excepciones**: incluye toda obligación
  normativa de la aplicación —elegible, solo narrativa, no transpilable,
  sin autoridad acreditada, sin vinculación verificada y de familias no
  validadas—; ninguna se retira por bajar la cobertura. Las **invariantes
  críticas indispensables** (obligaciones cuya violación compromete
  integridad, saldos, segregación de funciones o seguridad, designadas por
  el carril independiente antes de correr) son no negociables: deben estar
  enumeradas en el denominador aunque solo existan en narrativa, su
  cobertura se reporta siempre por separado y ninguna puerta puede
  compensar su ausencia con obligaciones menores.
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
- Estratos: aplicación (puerta principal), familia de fuente (puerta propia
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
  independencia entre sus miembros. Familia no validada = fuera del alcance
  afirmado y `discovery_only` para efectos de oráculo, aunque sus
  obligaciones sigan en el denominador completo. Si se evalúa exhaustivamente un conjunto fijo, se informa su tasa
  exacta; generalizar exige justificar selección y dependencias.


### 3.3 Métricas y desigualdades literales (puerta)

Por aplicación, todas deben cumplirse:
1. **Confiabilidad**: falsa acreditación (obligación completa S1/S2 cuyo GT
   difiere) con cota superior Wilson unilateral 95% **≤0.02 por aplicación
   y por familia de fuente que se afirme validada**. Con 0 errores exige
   n≥133 unidades independientes acreditadas (1 error: n≥222; 2: n≥300).
   Una familia sin evidencia suficiente para su propia puerta queda
   `discovery_only` / alcance no validado: no hereda la aprobación agregada
   ni cuenta para el GO de esa familia. El dimensionado por familia se
   pre-registra; si una familia no alcanza el n, se declara no validada, no
   se diluye en el agregado. La afirmación de GO se limita a **una o dos
   familias** que superen su puerta; el resto queda no validado.
2. **Falsas acreditaciones formales S2 = 0.** Una sola cierra la puerta.
3. **Cobertura real**: obligaciones completas acreditadas (S2 o S1
   equivalente completo, §2.4) / denominador completo **≥0.75**, y cobertura
   del estrato de obligaciones **críticas ≥0.75** con falsas acreditaciones
   críticas = 0; las invariantes críticas indispensables (§3.2) no admiten
   compensación: una falsa acreditación crítica o su omisión del denominador
   es kill criterion aunque la cobertura global supere 0.75. La cobertura parcial por fragmentos S1 se reporta aparte y
   no entra en el numerador.
4. **Completitud de derivación**: obligaciones elegibles con transpilación
   total / obligaciones elegibles totales **≥0.95** (lo no transpilado se
   declara, no se oculta; derivación no implica acreditación, §3.1).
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
   cambios de versión y coste amortizable reutilizable. Puerta por
   aplicación sobre el coste normalizado por 100 obligaciones ponderadas:
   artefactos ≤25, horas ≤40, decisiones semánticas ≤20 (techos
   experimentales previos). Pesos pre-registrados por el carril independiente
   y congelados con el denominador (1 = restricción simple; 2 = condicional,
   entre campos, temporal o por rol/tenant; 3 = multi-entidad, con estado o
   composición de políticas); normalización = coste × 100 / Σ pesos del
   denominador completo. Se reportan además, sin excepción: valores
   **absolutos**, coste por obligación real (sin ponderar), coste por
   obligación correctamente acreditada y coste autónomo de la primera
   aplicación (sin reparto). El coste compartido de transpiladores comunes
   se reparte en proporción a Σ pesos elegibles solo para la puerta
   normalizada; el reparto no oculta el coste absoluto reportado. Ningún
   coste se excluye por ser de agente, adaptador o preparación.
7. **Separación observado/esperado**: promociones de observado a esperado
   **= 0**, verificado inyectando comportamiento observado que contradice
   la fuente y con las mutaciones de §3.2.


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
impide el sobreajuste. **Separación de resultados**: ningún número obtenido
en desarrollo (cobertura, Wilson, coste, calibración S1) cuenta para el
dictamen ni se mezcla con la evaluación independiente; los resultados de
desarrollo se reportan aparte, etiquetados como tales, y solo la evaluación
inédita sellada alimenta §3.3 y §4. Personal/carriles, denominadores y
semillas de desarrollo y evaluación se mantienen separados y registrados. Un ajuste no puede cambiar denominador, umbrales,
GT, elegibilidad congelada ni semántica del contrato; hacerlo = kill
criterion y nuevo pre-registro.


## 5. Pre-registro definitivo para firma (no ejecutado)

- Hipótesis: C3-S según §2–§3. Umbrales: §3.3 literales, sin reducción.
- Pendiente antes de correr (bloquea la corrida, no esta definición):
  selección con IDs de las dos aplicaciones desechables (desarrollo e
  independiente sellada) verificando E ≥ 160 y N ≤ ⌊4E/15⌋ (§3.1);
  especificación de referencia independiente congelada y mutaciones
  adversariales con resultado esperado (§3.2); enumeración del denominador
  completo con mapeo nodo↔obligación, criticidad, pesos, clústeres de
  patrón y hash (§3.1–§3.3); dimensionado Wilson por familia afirmada
  (§3.3.1); definiciones y registro de coste congelados (§3.3.6); semillas
  de generación diferencial y de sondas (§2.3); versiones/hashes de
  transpiladores y evaluador IR e identidad compuesta (§2.6); re-hash del
  inventario §1 al firmar; compromiso temporal (local declarado o externo).
- Este artefacto corregido es el que debe entregarse para firma; cualquier
  versión anterior queda supersedida y no debe firmarse.
- Alcance afirmado inicial: una o dos familias de fuentes que superen su
  puerta Wilson propia (§3.3.1); resto no validado / `discovery_only`.
- Firma del pre-registro: ____________________ Fecha: __________
- La firma aprueba este contrato y sus umbrales; **no autoriza ejecución
  automática**: construir aplicaciones y correr el experimento requiere
  autorización expresa separada, tras completar los pendientes anteriores.
  Sin esa autorización no se construyen aplicaciones ni se corre el
  experimento. No se inicia 0D bajo este pre-registro.
