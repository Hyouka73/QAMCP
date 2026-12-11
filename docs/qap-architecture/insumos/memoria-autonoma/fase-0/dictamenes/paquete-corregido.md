# Dictamen — Paquete corregido de fase 0

Calificación del paquete

# 9.3/10

## APROBABLE PARA PREPARAR LA FASE 0

---

Fixtures inspeccionados

# 131

Aserciones estructuradas

# 1,402

Archivos JSON válidos

# 10/10

Validador automático

# PASS

---

Ejecuté `validate_fixtures.py`\: terminó correctamente con código de salida 0.

**Ya no necesitamos otra revisión general del diseño.** Jueves corrigió prácticamente todos los problemas estructurales detectados anteriormente. Sin embargo, encontré tres defectos semánticos concretos que el validador todavía no detecta.

## 1\. Verificación de las ocho correcciones

| Corrección anterior | Resultado |
|--------|--------|
| Clasificar todos los fixtures | Resuelto |
| Separar decisión y derivación | Parcial |
| Construir campañas E2E | Parcial |
| Incorporar hashes reales | Resuelto |
| Preservar multiplicidad de efectos | Resuelto |
| Unificar umbral de portabilidad | Resuelto |
| Excluir PASS parciales de métricas | Resuelto |
| Pre-registro y validador automático | Pendiente de cierre |

## 2\. Resultados comprobados

**Distribución de los 131 fixtures**

---

Estos resultados son de la inspección de los instrumentos de validación, no de la ejecución de QAP.

## 3\. Los tres defectos restantes

### 01\. El fixture E2E exige un requisito inexistente

(Crítica) `C0-09`

El documento contable proporcionado como fuente establece que los asientos deben cuadrar y describe excepciones para ajustes de fin de mes.

Sin embargo, el segundo caso exige\:

> Ningún asiento del lote B-E2E supera 4500.

Ese límite no aparece en la fuente normativa.

El ground truth exige `FAIL`, cuando QAP, siguiendo nuestra arquitectura, debería abstenerse de evaluar esa obligación como acreditada, salvo que reciba otra fuente autorizada.

**Corrección\:** incorporar el límite al documento fuente con su unidad correspondiente o modificar el ground truth para exigir ausencia de acreditación.

### 02\. Todavía existe fuga de respuestas esperadas

(Alta) `C3-16` y `C4-20`

Los nuevos fixtures criptográficos incluyen dentro de `input`\:

```json
"expected_match": false
```

El prototipo podría leer directamente ese resultado en lugar de calcular el hash.

Comprobé que los hashes realmente corresponden a los casos válidos y alterados. El problema no es el cálculo, sino dónde se encuentra la respuesta esperada.

**Corrección\:** trasladar `expected_match` al ground truth y asegurar que el prototipo reciba exclusivamente las entradas necesarias para producir el resultado.

### 03\. Las campañas E2E todavía son demasiado pequeñas

(Alta) `C0-09` y `C0-10`

Campaña de lectura

# 2 casos

Campaña mutante

# 1 caso

Son buenos puntos de partida para probar integración, pero insuficientes para evaluar autonomía sostenida.

Además, `C0-10` proporciona el estado posterior a la cancelación mediante `evidence_after`\. Ese estado debe obtenerse del destino falso después de ejecutar realmente la operación, no suministrarse al prototipo como resultado anticipado.

**Corrección\:** mantener estas campañas como pruebas iniciales y completar el alcance experimental durante el pre-registro, incluyendo adquisición de conocimiento, fallos, recuperación y cambios de agente.

## 4\. Lo que todavía debes autorizar o definir

El nuevo archivo `qap-fase-0-pre-registro.md` deja explícitamente pendientes los siguientes elementos\:

| Pendiente | Importancia |
|--------|--------|
| Autorización expresa para comenzar 0A | Obligatoria |
| Alcance de las campañas experimentales | Obligatoria |
| Semillas y compromiso temporal | Obligatoria |
| Corpus independiente de calibración | Necesario para superar 0C |
| Dominio holdout sellado | Necesario para GO completo |
| Perfiles reales de destinos | Necesario para extender garantías |
| Límites de configuración por aplicación | Pendiente de aprobación |

Los límites propuestos por Jueves para incorporar un dominio son\:

Artefactos

# ≤25

Horas

# ≤40

Decisiones semánticas

# ≤20

Por cada 100 requisitos ponderados.

Consideraría estos límites como techos experimentales iniciales, no como objetivos aceptables del producto definitivo. Una plataforma que exige 40 horas de configuración manual por cada 100 requisitos todavía estaría lejos de nuestra visión de autonomía.

## 5\. Evolución del proyecto

Calificaciones cualitativas de los respectivos diseños y paquetes, no resultados operacionales acumulativos.

## Veredicto definitivo

**No pediría otra ronda de revisión documental.** Los tres defectos identificados pueden corregirse directamente al preparar los instrumentos ejecutables.

Autorizaría avanzar a la preparación de 0A, condicionando su ejecución al cierre del pre-registro. No autorizaría todavía modificar el núcleo productivo, migrar la memoria existente ni declarar demostrada la autonomía.

He ejecutado únicamente el validador de fixtures y comprobaciones independientes sobre el contenido del ZIP. No he ejecutado QAP ni sus prototipos.

**Siguiente paso: empezar a experimentar. Ya invertimos suficiente esfuerzo en diseñar cómo debería funcionar QAP; ahora toca descubrir si realmente funciona.**