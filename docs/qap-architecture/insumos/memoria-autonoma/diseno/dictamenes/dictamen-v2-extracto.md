# Dictamen técnico adversarial — QAP Memoria Autónoma v2

Evaluación arquitectónica v2

# 6.5/10

Versión anterior: 5.3/10

(NO APROBADA)

---

Resueltos en diseño

# 1/10

Parcialmente resueltos

# 8/10

Problema desplazado

# 1/10

---

**Decisión: no autorizaría construir la v2 tal como está.**

Conservaría su dirección arquitectónica, pero exigiría corregir su contrato semántico y sus mecanismos de acreditación antes de implementar.

La v2 representa una mejora real. No es simplemente una reescritura cosmética de la v1. Identifica correctamente que almacenar conocimiento y garantizar su validez son problemas diferentes.

Sin embargo, aparece un problema más profundo\:

**La v2 define considerablemente mejor cómo QAP debe rechazar conocimiento incorrecto que cómo puede obtener, comprender y acreditar conocimiento correcto de manera autónoma.**

Es posible construir exactamente lo que describe el documento, superar las doce pruebas de aceptación y terminar con una plataforma segura para abstenerse, pero incapaz de realizar buena parte del QA autónomo que justifica su existencia.

La calificación corresponde exclusivamente al diseño documental. He revisado la v2 completa, pero no he ejecutado código, pruebas ni verificado directamente el estado actual de `develop`\. Los escenarios siguientes son contraejemplos arquitectónicos, no incidentes comprobados en QAP.

## 1\. Resultado de los diez problemas originales

| \# | Problema | Dictamen | Severidad residual |
|--------|--------|--------|--------|
| 1 | Condiciones combinadas | Parcialmente resuelto | Crítica |
| 2 | Identidad, aplicabilidad y autorización | Resuelto en diseño | Media |
| 3 | Observado y esperado independientes | Parcialmente resuelto | Crítica |
| 4 | Autoridad y verificación de fuentes | Problema desplazado | Crítica |
| 5 | Snapshot y deriva | Parcialmente resuelto | Crítica |
| 6 | Diario durable de acciones | Parcialmente resuelto | Crítica |
| 7 | Contexto obligatorio | Parcialmente resuelto | Alta |
| 8 | Evaluación independiente | Parcialmente resuelto | Crítica |
| 9 | Autorización y aislamiento | Parcialmente resuelto | Crítica |
| 10 | Cuarentena y revocación | Parcialmente resuelto | Crítica |

Ninguno de los diez mecanismos debe considerarse demostrado operacionalmente. El punto 2 está resuelto como separación conceptual, no como implementación comprobada.

## 2\. Revisión individual de los diez problemas

### 1\. Condiciones combinadas frente a capas lineales

(Parcialmente resuelto) Severidad crítica · §2, §3.2 y A1

**Lo que sí corrige\:** sustituir una jerarquía lineal por condiciones combinadas y un orden parcial es una decisión correcta. Permite representar configuraciones que anteriormente eran incompatibles con el modelo.

**El fallo\:** el algoritmo de resolución sigue siendo incorrecto cuando existen condiciones desconocidas que podrían modificar el resultado. El paso 6 del §3.2 únicamente devuelve `indeterminate` cuando ningún claim resulta verdadero. fileciteturn0file0L126-L148

Consideremos estas reglas\:

| Regla | Condición | Valor esperado |
|--------|--------|--------|
| R1 | General | Firma no requerida |
| R2 | Crédito superior a \$500,000 y flag de seguridad activo | Firma requerida |

QAP está probando un crédito de \$800,000, pero desconoce el valor del flag.

R1 — Regla general

TRUE

R2 — Regla específica

UNKNOWN

---

Resultado según algoritmo v2

**Firma no requerida**

Resultado correcto

INDETERMINATE

La regla general no debería resolverse definitivamente porque existe una excepción potencialmente aplicable.

**Otros errores del mismo mecanismo\:**

- Dos fuentes con condiciones equivalentes y valores contradictorios no son incomparables: ambas condiciones se implican mutuamente. El algoritmo no define qué hacer.
- La especificidad sintáctica no garantiza implicación lógica real para combinaciones de `any`, `not`, rangos e intervalos.
- La regla de firma adicional del propio ejemplo no puede resolverse correctamente mediante un único ganador. Hay requisitos acumulativos y requisitos sustitutivos.
- `not_applicable` no debe confundirse con ausencia de conocimiento.
- No se distingue adecuadamente entre un valor nulo real y un valor desconocido.

**Consecuencia\:** QAP puede seleccionar una regla incorrecta, ejecutar una prueba y producir un PASS técnicamente consistente con una expectativa equivocada.

**Corrección obligatoria\:** definir formalmente la resolución de condiciones desconocidas, equivalentes e incomparables; resolver conjuntos de candidatos maximales y establecer tipos de predicados con semánticas diferentes: sustitución, acumulación, prohibición y restricciones.

No basta con implementar lógica trivaluada. Hay que definir cómo afecta esa lógica a la selección final.

---

### 2\. Separación entre identidad, aplicabilidad y autorización

(Resuelto en diseño) Severidad residual media · §2, §3.1 y A2

La separación es correcta\: