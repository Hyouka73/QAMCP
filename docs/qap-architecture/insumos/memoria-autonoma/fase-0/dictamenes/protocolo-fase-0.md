# Dictamen adversarial — QAP Fase 0

Calificación del protocolo de validación

# 9.0/10

## APROBABLE CON CORRECCIONES PUNTUALES

---

Diseño arquitectónico v3.1

**8.6/10**

Definición de fase 0

**9.0/10**

Validación experimental

(Sin ejecutar)

Esta vez estamos en la dirección correcta. El documento ya no intenta demostrar que QAP funcionará mediante argumentos arquitectónicos: establece experimentos que podrían demostrar que estamos equivocados.

**No solicitaría otro rediseño.** Corregiría algunos detalles del protocolo y comenzaría la validación experimental fuera del núcleo productivo.

## 1\. Evaluación de los nueve contratos

| Contrato | Nota | Dictamen |
|--------|--------|--------|
| C1 — Resolver semántico | 9.0 | Sólido |
| C2 — Autoridad normativa | 9.0 | Sólido |
| C3 — Acreditación semántica | 8.0 | Riesgo residual importante |
| C4 — Oráculos y evidencia | 8.5 | Corrección necesaria |
| C5 — Cuarentena y revocación | 9.0 | Sólido |
| C6 — Seguridad de ejecución | 9.0 | Sólido para experimentar |
| C7 — Idempotencia y fencing | 9.5 | Muy sólido |
| C8 — Intenciones y políticas | 9.0 | Sólido |
| C9 — Autonomía y portabilidad | 8.5 | Hipótesis pendiente de demostrar |

Los cinco hallazgos pendientes de la v3.1 tienen ahora contratos y criterios de aceptación específicos. No se han limitado a cambiarles el nombre.

## 2\. Hallazgos que todavía corregiría

**01\. La calibración probabilística puede generar confianza excesiva**

C3 · §3, reglas 9–10

(Crítica)

La cota superior de Wilson es una buena incorporación. Incluso comprobé el cálculo del documento: cuatro errores en 400 muestras producen una cota unilateral del 95% de aproximadamente **2.21%**\.

Pero 400 requisitos extraídos de documentos muy similares no necesariamente constituyen 400 muestras independientes. Los errores pueden estar correlacionados.

**Corrección\:** calibrar sobre documentos, familias de requisitos y configuraciones suficientemente diversas. Separar corpus de ajuste y evaluación, y no interpretar el riesgo estadístico como garantía absoluta. fileciteturn3file0L234-L244

---

**02\. Un universo autenticado puede estar equivocado**

C4 · §4, reglas 7–10

(Crítica)

Si una API defectuosa omite un asiento tanto en el manifiesto de universo como en los resultados, QAP podría verificar correctamente ambos y emitir PASS.

También debe distinguirse el cuantificador: un elemento incorrecto demuestra el incumplimiento de una regla universal, pero no necesariamente el de una regla existencial.

**Corrección\:** definir independencia del universo cuando la prueba lo requiera y condiciones de suficiencia específicas por cuantificador. fileciteturn3file0L285-L294

---

**03\. Las reglas GO/NO-GO pueden solaparse**

§12 y §13

(Alta)

Un fallo crítico en C7 podría activar simultáneamente un criterio de NO-GO y permitir interpretar que procede un GO parcial de solo lectura.

**Corrección\:** establecer precedencia explícita entre decisiones y diferenciar fallos que invalidan todo el sistema de aquellos que únicamente invalidan una capacidad.

---

**04\. La prueba de portabilidad puede resultar demasiado favorable**

C9-05 · §9

(Alta)

El primer dominio puede resultar costoso por la creación del registro común, facilitando que el segundo parezca barato en comparación.

**Corrección\:** incorporar un límite absoluto pre-registrado de configuración manual, decisiones semánticas y horas por cada 100 requisitos. No depender únicamente de la comparación relativa. fileciteturn3file0L523-L535

---

**05\. Cero falsos PASS no significa necesariamente buena evaluación**

§10.1 y §11

(Alta)

La combinación de cero falsos PASS y 95% de casos concluyentes podría ocultar falsos FAIL si no se contrasta cada veredicto con el ground truth.

**Corrección\:** medir explícitamente falsos FAIL, falsos bloqueos y exactitud de veredictos, desglosados por dominio y dificultad.

## 3\. Lo mejor del documento

Hay cinco decisiones que considero especialmente acertadas\:

- Congelar el ground truth antes de ejecutar los experimentos.
- Distinguir entradas crudas de tablas de decisión que ya contienen información procesada.
- Utilizar destinos falsos con registros independientes de los efectos realmente ejecutados.
- Limitar los ajustes para evitar modificar indefinidamente el sistema hasta conseguir pruebas verdes.
- Evaluar la incorporación de un dominio desconocido con el motor congelado.

Especialmente importante es la regla anti-fuga y la puerta end-to-end. Impiden que se confunda acertar una tabla de decisiones con comprender autónomamente una aplicación. fileciteturn3file0L37-L46

## 4\. ¿Qué me sigue preocupando de QAP?

La **cantidad de configuración específica que necesitará cada aplicación**\.

Imaginemos estos dos resultados hipotéticos\:

Escenario deseable

## QAP autónomo

---

Conectar aplicación

Descubrir y adquirir conocimiento

Aprender y ejecutar QA

Escenario indeseable

## QAP dependiente

---

Conectar aplicación

Configurar reglas y predicados manualmente

Ejecutar QA preconfigurado

Ambos sistemas podrían ser técnicamente correctos, pero únicamente el primero cumple realmente nuestra visión de autonomía.

Por eso considero que **C3 y C9 son los experimentos decisivos de toda esta fase**\. Si fracasan, no importa que SQLite, el resolver y el resto de los mecanismos funcionen perfectamente.

## 5\. ¿Estamos listos para comenzar?

Existe un pendiente importante: el archivo adjunto referencia los fixtures JSON y su README, pero estos no están incluidos entre los archivos que recibí.

Por tanto, he podido evaluar los contratos y el protocolo, pero **no verificar la calidad, independencia, cobertura ni ejecutabilidad de los fixtures reales**\. Tampoco he ejecutado experimentos ni modificado QAMCP.

## 6\. Veredicto definitivo

| Decisión | Dictamen |
|--------|--------|
| Mantener congelada la v3.1 | Sí |
| Rediseñar nuevamente la memoria | No |
| Aprobar la estructura de fase 0 | Sí, con correcciones |
| Revisar los fixtures reales | Obligatorio |
| Autorizar prototipos desechables | Recomendado tras cerrar los pendientes |
| Modificar el núcleo de QAP | No |
| Declarar demostrada la autonomía | No |

**Siguiente paso\:** corregir los cinco hallazgos puntuales, revisar los archivos JSON de C1–C9 y cerrar el paquete de pre-registro para comenzar 0A.

Ya llevamos suficiente diseño. No seguiría buscando una arquitectura perfecta sobre papel. Ahora necesitamos comprobar si QAP realmente puede hacer lo que queremos.