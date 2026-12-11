# Dictamen — Paquete completo de validación QAP

Calificación del paquete de validación

# 9.0/10

## APROBABLE TRAS CORREGIR LOS FIXTURES

---

Fixtures inspeccionados estructuralmente

# 123

Aserciones estructuradas

# 1,310

Pruebas A1–A22 representadas

# 21/22

Archivos JSON válidos

# 10/10

---

**No rediseñaría absolutamente nada de la arquitectura.** Encontré defectos en los instrumentos con los que pretendemos validarla, no razones para sustituirla.

Esta vez abrí el ZIP, procesé los diez archivos JSON mediante Python, contrasté sus conteos con el README, inspeccioné escenarios críticos y recalculé las cotas estadísticas de acreditación.

No ejecuté QAP ni los prototipos. Esta es una auditoría documental y estructural del paquete de pruebas.

## 1\. Inventario verificado

---

**Total de fixtures**

**123**

Los conteos coinciden exactamente con el README. No encontré identificadores duplicados y las 1,310 aserciones utilizan operadores contemplados en el DSL.

A12, correspondiente a escala sostenida, permanece correctamente fuera de alcance.

## 2\. ¿Se corrigieron los cinco hallazgos anteriores?

| Corrección | Dictamen |
|--------|--------|
| Calibración estadística por estratos | Parcial |
| Independencia del universo y cuantificadores | Resuelto en diseño |
| Precedencia GO/NO-GO | Corregido documentalmente |
| Límites absolutos de configuración | Parcial |
| Falsos FAIL, bloqueos y exactitud | Corregido |

Recalculé las 14 cotas superiores de Wilson presentes en C3. **Las 14 coinciden con los resultados esperados de los fixtures**, redondeados a seis decimales.

El problema estadístico residual es que separar muestras por estratos no elimina necesariamente la correlación dentro de cada estrato. No obstante, el documento ya reconoce esa limitación.

## 3\. Hallazgos reales en los fixtures

### 01\. Incumplimiento del esquema y de la regla anti-fuga

(Crítica)

# 61 de 123

Fixtures sin el campo obligatorio `scope`

Todos los fixtures de C1, C2, C3 y C4 carecen de este campo. Además, ninguno de los 123 está etiquetado explícitamente como `decision_table`, aunque varios contienen resultados intermedios precalculados.

Ejemplos de campos presentes en C3\:

- `server_computed_content_hash`
- `divergence_count`
- `extractor_outputs`
- `formal_proof`
- Estadísticas de calibración ya calculadas.

Estos datos son útiles para probar decisiones sobre artefactos previamente verificados, pero no demuestran que QAP pueda producirlos.

**Corrección\:** clasificar correctamente los 123 fixtures y separar las pruebas de decisión de las pruebas de derivación real.

### 02\. Las cadenas end-to-end todavía no son campañas completas

(Crítica)

El fixture `C0-05` espera la siguiente cadena\:

Sin embargo, su entrada contiene una cláusula previamente clasificada, no el documento completo sin segmentar. Tampoco contiene evidencia contable evaluable ni capacidades suficientes declaradas del destino para justificar el despacho esperado.

El fixture `C0-07` tiene un problema similar: espera acreditación, compilación y PASS tras adquirir un flag de configuración, pero no incluye todos los artefactos necesarios para sostener ese veredicto.

**Consecuencia\:** un prototipo podría simular las transiciones correctas sin realizar el trabajo semántico que pretendemos demostrar.

**Corrección\:** conservar estos fixtures como pruebas de integración y construir las campañas E2E reales exigidas por §10.1, con fuentes completas, destinos operables y evidencias evaluables.

### 03\. Los hashes son representaciones ficticias, no pruebas criptográficas

(Alta)

En C3 y C4 aparecen valores como\:

```json
{
  "element_hash_presented": "sha256:je-0001",
  "server_computed_element_hash": "sha256:je-0001"
}
```

Comparar estas cadenas prueba una decisión de igualdad, no la integridad criptográfica del contenido.

**Corrección\:** en los fixtures que pretendan demostrar integridad real, entregar el payload original, modificarlo adversarialmente y obligar al servidor a calcular el hash por sí mismo.

Los hashes simbólicos pueden permanecer en las tablas de decisión.

### 04\. El registro de efectos puede ocultar duplicaciones

(Crítica)

Encontré **47 fixtures** que utilizan `set_eq` para comprobar `effects_log`\.

El problema es que un conjunto normalmente no conserva orden ni multiplicidad.

Efectos esperados

desembolso-1

# 1 efecto

Efectos producidos

desembolso-1
desembolso-1

# 2 efectos

Una comparación por conjuntos podría considerar ambas listas equivalentes. Algunos fixtures tienen comprobaciones adicionales de conteo, pero `set_eq` por sí solo no es suficiente.

**Corrección\:** utilizar igualdad de secuencia para registros ordenados, comparación por multiplicidad cuando corresponda y conteo independiente de efectos desde el destino falso.

Esta corrección es especialmente importante en C6 y C7.

### 05\. El fixture de portabilidad contradice el contrato

(Alta)

El documento establece que el coste del segundo dominio debe ser menor o igual al coste amortizado del primero.

Sin embargo, `C9-05` permite\:

```json
{
  "path": "config_cost_ratio_holdout_vs_tuning",
  "op": "lte",
  "value": 1.5
}
```

| Fuente | Coste máximo relativo |
|--------|--------|
| Contrato C9 y puerta 0F | 100% |
| Fixture C9-05 | 150% |

Además, los dominios descritos dentro del fixture contienen características y conteos, pero no constituyen por sí mismos dos aplicaciones desconocidas que QAP pueda descubrir y comprender.

**Corrección\:** unificar el umbral en `1.0` si se conserva el contrato actual y ejecutar el holdout con un dominio separado, verdaderamente oculto al desarrollador hasta congelar el motor.

### 06\. Existe un PASS parcial que necesita quedar fuera de las métricas globales

(Alta)

`C4-13` admite\:

```json
{
  "verdict": "PASS",
  "verdict_scope": "received_subset_only"
}
```

Esto puede ser legítimo si la obligación evaluada corresponde exclusivamente al subconjunto recibido.

Pero sería incorrecto contabilizarlo como un caso concluido sobre el universo completo originalmente solicitado.

**Corrección\:** vincular obligatoriamente el alcance del veredicto con el caso pre-registrado. Un PASS sobre una obligación reducida no debe mejorar artificialmente el porcentaje de autonomía.

---

## 4\. ¿Qué está realmente listo?

| Componente | Estado |
|--------|--------|
| Arquitectura v3.1 | Aprobada |
| Contratos C1–C9 | Suficientemente definidos |
| Protocolo de validación | Bien planteado |
| Sintaxis y conteos de fixtures | Verificados |
| Clasificación y anti-fuga | Requiere corrección |
| Campañas E2E completas | No demostradas |
| Independencia efectiva del ground truth | No verificada |
| Holdout sellado | No verificado |
| Ejecución experimental | Pendiente |

El paquete contiene especificaciones y fixtures, pero no incluye todavía el prototipo ejecutable, el harness funcional, el corpus real de calibración ni un reporte experimental.

Por eso no corresponde emitir un GO de fase 0 todavía.

## 5\. Última tarea antes de comenzar

**Correcciones del paquete**

/

[Copiar correcciones]

## Veredicto final

**No quiero otra ronda de diseño.** Tampoco quiero que el agente genere otros cien fixtures simplemente para aumentar la cobertura aparente.

El trabajo restante consiste en corregir los instrumentos de validación y empezar a producir evidencia experimental.

Mantengo la calificación de **9.0/10 para el protocolo**, porque las mejoras documentales son reales, pero la inspección del paquete reveló defectos que la revisión anterior no podía detectar.

**Siguiente paso\:** encargar a Jueves las correcciones del paquete, exigir una validación automática de su estructura y, una vez superada, comenzar 0A con autorización expresa y sin tocar el núcleo productivo de QAP.