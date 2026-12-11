# Dictamen adversarial — QAP Memoria Autónoma v3

Calificación del diseño

# 8.0/10

## APROBABLE CON CORRECCIONES

---

---

**Autorizaría cerrar los contratos técnicos de la fase 0. Todavía no autorizaría la implementación integral.**

La v3 sí representa un avance arquitectónico importante. A diferencia de la v2, aborda directamente la acreditación semántica, la recuperación autónoma, la continuidad de intenciones y los límites reales de las garantías externas.

**Ya no recomendaría rediseñar toda la arquitectura.** La base tecnológica y la estructura general son adecuadas. Los problemas restantes están concentrados en contratos específicos que todavía contienen ambigüedades o garantías excesivas.

He evaluado el documento completo como propuesta de diseño. La calificación es cualitativa: no se han ejecutado pruebas ni inspeccionado directamente el código de `develop`\.

## 1\. ¿Corrigió los 15 problemas de la revisión anterior?

# 6/15

Resueltos en diseño

# 9/15

Parcialmente resueltos

| \# | Corrección exigida | Estado | Sección |
|--------|--------|--------|--------|
| 1 | Resolver incertidumbre y condiciones | Parcial | §3.2 |
| 2 | Identidad, temporalidad y predicados | Resuelto | §2.1–2.3 |
| 3 | Dependencias circulares | Resuelto | §3.1 |
| 4 | Acreditación semántica | Parcial | §4 |
| 5 | IR y compilador de oráculos | Parcial | §5 |
| 6 | Independencia entre observado y esperado | Resuelto | §3.4 |
| 7 | Frontera de seguridad y autorización | Parcial | §6.1 |
| 8 | Revocación y justificaciones | Parcial | §3.5 |
| 9 | Contexto obligatorio por operación | Parcial | §6.2 |
| 10 | Estabilidad del entorno y reproducibilidad | Parcial | §6.3 |
| 11 | Recuperación de mutaciones | Parcial | §6.4 |
| 12 | Adquisición y desbloqueo autónomo | Resuelto | §7.2 |
| 13 | Intención y aprendizaje persistente | Parcial | §7.1 |
| 14 | Pruebas independientes y métricas | Resuelto | §7.3, §9 |
| 15 | Orden y seguridad de la migración | Resuelto | §8 |

«Resuelto» significa que el diseño contiene una solución arquitectónica suficientemente definida para avanzar, no que su funcionamiento esté demostrado.

## 2\. Los problemas que todavía impedirían aprobarla

### 01\. El resolver todavía mezcla aplicabilidad y cumplimiento

Crítica · §3.2

La v3 corrige las excepciones desconocidas, las condiciones equivalentes y la acumulación de requisitos. Sin embargo, introduce un error en el modo `constraint`\: establece que una condición `false` significa que la restricción fue incumplida. fileciteturn1file0L177-L192

**Contraejemplo\:** los créditos hipotecarios requieren avalúo. QAP está evaluando un crédito personal.

La condición de aplicabilidad es falsa, pero eso no significa que exista un incumplimiento.

| Concepto | Pregunta |
|--------|--------|
| Aplicabilidad | ¿Esta obligación corresponde al crédito? |
| Cumplimiento | ¿El crédito satisface la obligación aplicable? |

**Consecuencia\:** falsos FAIL o restricciones incorrectamente aplicadas.

**Corrección\:** separar formalmente la selección de obligaciones de su evaluación. Definir también cómo interactúan la autoridad de las fuentes del §4.1 y la especificidad de las condiciones del §3.2. Una excepción de un manual interno no debería prevalecer sobre una prohibición legal simplemente por ser más específica.

### 02\. La acreditación semántica todavía puede producir conocimiento falso

Crítica · §4.2–4.3

Esta es nuevamente la parte más débil, aunque ha mejorado considerablemente.

La extracción independiente, la cobertura de cláusulas y los ejemplos frontera reducen errores. Pero **el acuerdo entre dos modelos no demuestra equivalencia semántica**\. fileciteturn1file0L231-L256

**Contraejemplo\:** una regla de intereses contiene una excepción definida mediante una referencia a otro capítulo del manual. Ambos modelos interpretan correctamente el párrafo principal, pero ninguno incorpora esa referencia.

```svg
<svg viewBox="0 0 320 189" width="100%" xmlns="http://www.w3.org/2000/svg"><rect x="65" y="4" width="190" height="34" rx="6" stroke="#888888" fill="#64748b13" /><text x="160" y="25" font-size="11" text-anchor="middle" fill="currentColor">Documento normativo</text><path d="M160 38 V49 H81 V62 M160 49 H239 V62" stroke="currentColor" opacity=".5" fill="none" /><rect x="8" y="62" width="146" height="42" rx="6" stroke="#888888" fill="#64748b13" /><rect x="166" y="62" width="146" height="42" rx="6" stroke="#888888" fill="#64748b13" /><text x="81" y="78" font-size="11" text-anchor="middle" fill="currentColor">Extractor A</text><text x="239" y="78" font-size="11" text-anchor="middle" fill="currentColor">Verificador B</text><text x="81" y="93" font-size="10" fill="#dc2626" text-anchor="middle">Omite excepción</text><text x="239" y="93" font-size="10" fill="#dc2626" text-anchor="middle">Omite excepción</text><path d="M81 104 V117 H160 M239 104 V117 H160 V129" stroke="currentColor" opacity=".5" fill="none" /><rect x="65" y="129" width="190" height="45" rx="6" stroke="#dc2626" fill="#ef444414" /><text x="160" y="147" font-size="11" text-anchor="middle" font-weight="600" fill="currentColor">Acuerdo incorrecto</text><text x="160" y="162" font-size="10" text-anchor="middle" fill="#dc2626">Regla falsa acreditada</text></svg>
```

También existe un sesgo en generar ejemplos frontera desde el propio IR: si una condición fue omitida del IR, esos ejemplos podrían nunca explorarla.

**Corrección\:** generar contraejemplos independientemente desde la fuente original, resolver referencias documentales y distinguir entre acreditación formalmente verificable y acreditación probabilística calibrada.

La segunda puede ser útil, pero no debe presentarse como certeza matemática.

### 03\. El oráculo puede aprobar evidencia incompleta

Crítica · §5.1–5.3

El IR tipado corrige el problema de granularidad contable de la v2. Sin embargo, no define suficientemente cómo demostrar que el universo de datos evaluados está completo. fileciteturn1file0L264-L305

**Contraejemplo\:** el requisito exige que cada asiento de un lote esté cuadrado. El lote contiene 1,000 asientos, pero una API paginada entrega únicamente los primeros 100.

Los 100 están correctos. El asiento 101 está descuadrado.

El compilador puede aplicar correctamente el cuantificador `each` y devolver PASS sobre una colección incompleta.

**Corrección\:** definir contratos de completitud de evidencia, incluyendo paginación, cardinalidad, filtros, consistencia temporal y procedencia. También establecer cuándo una colección vacía es válida y cuándo implica evidencia insuficiente.

El lenguaje de requisitos necesita soportar progresivamente obligaciones temporales, transiciones de estado y relaciones entre entidades, sin convertirse en un lenguaje de programación general.

### 04\. La cuarentena introduce una nueva vía para bloquear QAP

Crítica · §3.5

El mecanismo de soportes alternativos AND/OR es correcto. Sin embargo, la v3 establece que los claims degradados, incluyendo los que están en cuarentena, pueden impedir utilizar reglas generales. fileciteturn1file0L208-L216

**Contraejemplo\:** un agente propone una regla falsa según la cual ninguna transferencia puede ejecutarse sin autorización extraordinaria.

La propuesta entra en cuarentena, pero, al ser potencialmente restrictiva, podría bloquear una regla general legítimamente acreditada.

No necesita contaminar la memoria aceptada para impedir que QAP trabaje.

**Corrección\:** distinguir entre una regla previamente acreditada que perdió vigencia y una propuesta que jamás estuvo acreditada. Una propuesta sin autoridad no debería tener automáticamente poder de veto sobre conocimiento válido.

Las cuotas reducen el volumen del ataque; no corrigen su efecto semántico.

### 05\. La autorización, el contexto y la estabilidad no son atómicos

Crítica · §6.1–6.3

La atestación vinculada al comando exacto es una excelente incorporación. Los niveles de reproducibilidad R0–R3 también son una mejora real. fileciteturn1file0L324-L352

Pero persiste una ventana entre comprobar una precondición y ejecutar la acción.

1. QAP comprueba que el periodo contable está abierto.
2. El servidor autoriza cancelar un crédito.
3. Otro proceso cierra el periodo contable.
4. El runner ejecuta la cancelación previamente autorizada.

La autorización era válida al comprobarla, pero el estado cambió antes de utilizarla.

Además, el §6.2 afirma que las dependencias ausentes del grafo generan trabajo de adquisición, pero no explica cómo QAP descubre que una dependencia desconocida falta.

**Corrección\:** precondiciones verificadas por el destino en el momento de aplicar la operación cuando sea posible, generaciones asociadas a la ejecución efectiva, consumo atómico de atestaciones y contratos explícitos de dependencias por clase de operación.

La reproducibilidad y la seguridad de una mutación deben evaluarse por separado: R2 no garantiza por sí solo que una operación sea segura.

### 06\. El fencing no garantiza que un runner obsoleto no mute el destino

Crítica · §6.4

Separar `logical_operation_id` del intento y del snapshot corrige uno de los problemas más graves de la v2. fileciteturn1file0L354-L361

Sin embargo, rechazar escrituras de una época anterior en SQLite no impide necesariamente que un runner antiguo envíe una solicitud HTTP al core financiero.

**Contraejemplo\:** un runner pierde su lease mientras mantiene una solicitud pendiente. Un segundo runner toma el control. Ambos alcanzan el destino.

El fencing interno protege la memoria, pero no necesariamente el sistema externo.

**Corrección\:** definir dónde se aplica efectivamente el fencing, qué capacidades debe proporcionar el destino y cómo se comporta QAP si no puede impedir el despacho externo.

También vincular la identidad de operación al contenido de la mutación. Dos desembolsos deliberadamente distintos no deben confundirse, ni una misma clave de idempotencia reutilizarse con importes diferentes.

### 07\. La intención se conserva, pero todavía no se garantiza su cumplimiento

Alta · §7.1

La introducción de memoria de intención resuelve una ausencia fundamental de la v2. El problema es que el ejemplo almacena la instrucción como texto libre. fileciteturn1file0L367-L380

**Contraejemplo\:** el usuario indica «No probar desembolsos en producción». El agente siguiente recuerda la instrucción, pero considera que una prueba indirecta mediante otro flujo no constituye un desembolso.

La memoria funcionó. La restricción no.

**Corrección\:** separar intenciones descriptivas, objetivos, prioridades y prohibiciones ejecutables. Estas últimas deben convertirse en políticas verificables por el servidor, no depender de que el agente las interprete correctamente.

---

## 3\. ¿La v3 ya permite autonomía real?

**Arquitectónicamente, sí la hace viable. Operacionalmente, todavía no está demostrada.**

Por primera vez, el documento describe un ciclo de aprendizaje completo\:

La cola de adquisición, las suscripciones de casos bloqueados y su reactivación automática son mecanismos adecuados para evitar que QAP se limite a acumular bloqueos. fileciteturn1file0L382-L403

El problema restante no es demostrar que todas las reglas del mundo pueden formalizarse. Eso sería un objetivo imposible. Es demostrar que QAP puede formalizar y utilizar autónomamente una proporción suficientemente alta de los requisitos reales para resultar útil.

## 4\. ¿Las 22 pruebas son suficientes?

Son una base considerablemente mejor que A1–A12. Ya incorporan evaluaciones independientes, campañas longitudinales, fallos inducidos y portabilidad. fileciteturn1file0L429-L458

Pero ampliaría las pruebas existentes en lugar de seguir aumentando indefinidamente su número.

| Prueba | Escenario adicional obligatorio |
|--------|--------|
| A1 / A13 | Conflicto entre autoridad normativa y especificidad |
| A4 / A15 | Dos modelos coinciden en una interpretación incorrecta |
| A7 | Dependencia de negocio ausente del grafo |
| A8 / A18 | PASS sobre datos incompletos, paginados o vacíos |
| A10 / A21 | Propuesta en cuarentena utilizada para bloquear campañas |
| A16 / A17 | Runner obsoleto que alcanza el destino externo |
| A11 / A20 | Intención recordada, pero incumplida durante la ejecución |

Mantendría los umbrales provisionales de utilidad\:

Casos concluyentes

# ≥95%

Desbloqueo automático

# ≥90%

Falsos PASS adversariales

# 0

Auditorías rutinarias

# 0

Son objetivos de validación, no garantías universales. Especialmente el 95% debe contrastarse también contra el alcance original de la campaña, para evitar que un dominio considerado acreditado excluya demasiados requisitos difíciles.

## 5\. ¿La arquitectura está sobredimensionada?

En su infraestructura, no. En su alcance inicial, posiblemente.

Conservaría SQLite, el escritor único, las revisiones inmutables, el grafo tipado, FTS5 y los contratos fundamentales.

Lo que evitaría es intentar construir desde el primer lanzamiento un compilador capaz de comprender cualquier documento, cualquier dominio financiero y cualquier configuración.

**QAP debe tener un núcleo universal y capacidades semánticas extensibles.** Un sistema pequeño no debería necesitar configurar jerarquías normativas, múltiples extractores, decenas de predicados ni complejas políticas contables.

La arquitectura debe permitir incorporarlos cuando sean necesarios, no exigirlos siempre.

La migración propuesta en §8 ya tiene el orden adecuado. No volvería a modificarla sustancialmente. fileciteturn1file0L409-L425

## 6\. Cambios obligatorios pendientes

**Correcciones finales del diseño**

/

[Copiar correcciones]

## 7\. Veredicto final

| Aspecto | Calificación |
|--------|--------|
| Fundación tecnológica | 9.0 |
| Persistencia y continuidad | 9.0 |
| Resolución semántica | 7.5 |
| Acreditación del conocimiento | 6.5 |
| Evaluación independiente | 7.5 |
| Seguridad y aislamiento | 8.0 |
| Recuperación de operaciones | 8.0 |
| Diseño de autonomía | 8.5 |
| Viabilidad de implementación | 8.0 |
| **Global** | **8.0/10** |

**¿Construiría esta arquitectura? Sí, con cambios.**

**¿Construiría exactamente lo que dice el documento actual? No.**

**¿Solicitaría una v4 que rediseñe todo? Tampoco.**

La decisión más sólida es el ciclo de adquisición, acreditación, recuperación y reutilización del conocimiento. La más débil continúa siendo la acreditación semántica de requisitos en lenguaje natural.

Mi recomendación es cerrar una **v3.1 de precisión técnica**, limitada a las siete correcciones anteriores. Sin incorporar nuevas tecnologías, sin multiplicar componentes y sin ampliar innecesariamente el alcance.

Después de eso, dejaría de iterar sobre documentos generales y pasaría a validar los contratos de la fase 0, previa autorización.

**Estamos suficientemente cerca de una arquitectura viable. El siguiente riesgo ya no es únicamente diseñarla mal, sino caer en un ciclo interminable de diseño sin comprobar sus hipótesis.**