Men, **decido continuar QAP con un rediseño acotado de C3, basado en fuentes estructuradas.** No abandonaré el proyecto, ni reduciré sus estándares de confiabilidad, ni autorizaré otro intento del mismo enfoque.

## 1\. Cerramos el experimento original

## NO-GO del enfoque original de acreditación

Exactitud completa

# 55.6%

Exactitud crítica

# 83.3%

Candidatos aceptados por el verificador

# 27

Candidatos aceptados discrepantes

# 44.4%

Revisé los 36 casos mediante Python. También encontré discrepancias discutibles en el propio ground truth, por lo que no atribuiría todos los errores exclusivamente al modelo.

Pero eso no cambia la decisión: **el mecanismo de acreditación no ha demostrado ser confiable.**

## 2\. Cambiamos cómo QAP adquiere conocimiento

No necesitamos que QAP convierta cualquier documento del mundo en una regla ejecutable. Necesitamos que aprenda lo necesario para probar software correctamente.

**Conocimiento mecánicamente verificable**
OpenAPI, JSON Schema, contratos, restricciones de bases de datos, configuraciones autorizadas y especificaciones ejecutables.

Elegible para acreditación mediante verificación.

---

**Conocimiento interpretado**
Manuales, documentos, conversaciones, requisitos narrativos y reglas de negocio.

Sirve para descubrir, planificar y proponer hipótesis.

---

**Conocimiento empírico**
Comportamientos observados, respuestas, errores y resultados históricos.

Permite aprender cómo funciona la aplicación, sin asumir que funciona correctamente.

Una fuente estructurada tampoco es automáticamente verdadera: necesitamos verificar su autoridad, vigencia, alcance y correspondencia con la obligación evaluada.

El objetivo de autonomía permanece intacto. No quiero trasladarte el trabajo de acreditar manualmente cada regla.

## 3\. Orden para Jueves

:::writing{variant="chat_message" id="83742"}
Decisión definitiva del orquestador:

Cierra la fase 0 original con NO-GO para la hipótesis de acreditación semántica desde texto crudo. Conserva todos los resultados, incluidos los fracasos. No habrá más ajustes bajo ese pre-registro.

Autorizo diseñar y preparar una nueva hipótesis experimental acotada, denominada C3-S.

Directrices:

- Conservar la arquitectura v3.1 y los resultados de 0A/0B.
- Priorizar fuentes estructuradas, autorizadas y verificables mecánicamente.
- Mantener el texto narrativo como conocimiento de descubrimiento mientras no pueda acreditarse.
- Separar estrictamente comportamiento observado de comportamiento esperado.
- Permitir que el orquestador descubra y adquiera fuentes automáticamente.
- No trasladar la acreditación rutinaria al usuario.
- Medir cobertura real de requisitos, confiabilidad, autonomía y coste de incorporación de aplicaciones.
- Utilizar aplicaciones representativas de software empresarial y sistemas financieros, con entornos desechables.

Establece un nuevo pre-registro sin borrar ni reinterpretar el fracaso anterior. No reduzcas artificialmente los denominadores ni los estándares de confiabilidad.

Entrega únicamente el nuevo contrato C3-S, su experimento mínimo falsable y sus criterios de aceptación.

No modifiques el núcleo productivo ni inicies 0D.
:::

**No estamos renunciando a la autonomía de QAP. Estamos renunciando a un mecanismo que no ha conseguido demostrarla.** Prefiero construir una plataforma que sepa qué conoce realmente antes que una que crea saberlo todo.