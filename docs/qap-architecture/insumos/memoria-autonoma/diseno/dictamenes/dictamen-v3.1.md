# Dictamen adversarial — QAP Memoria Autónoma v3.1

Calificación arquitectónica

# 8.6/10

## APROBADA COMO BASE ARQUITECTÓNICA

---

---

**Recomendación: cerrar el diseño general y avanzar a la fase 0 de validación técnica, previa autorización.**

He revisado la v3.1 completa. Esta vez no encuentro razones suficientes para exigir otro rediseño arquitectónico. Los problemas restantes deben abordarse mediante especificaciones ejecutables y pruebas, no mediante otra iteración documental general.

## 1\. Validación de las siete correcciones

| Corrección | Dictamen | Sección |
|--------|--------|--------|
| Aplicabilidad, cumplimiento y autoridad normativa | Parcial | §3.2 |
| Acreditación formal y probabilística | Parcial | §4.2 |
| Completitud de evidencia | Parcial | §5.3 |
| Eliminar veto de propuestas no acreditadas | Resuelto | §3.5 |
| Ventanas entre autorización y ejecución | Parcial | §6.2 |
| Fencing externo e identidad de operaciones | Parcial | §6.4 |
| Intenciones como políticas ejecutables | Resuelto en diseño | §7.1 |

Las cinco correcciones parciales ya tienen una dirección técnica adecuada. Lo que falta es precisar sus garantías y demostrar que funcionan.

## 2\. Últimos hallazgos adversariales

### 1\. La autoridad normativa puede eliminar restricciones compatibles

**Severidad: alta.**

La v3.1 establece autoridad normativa antes que especificidad. fileciteturn2file0L176-L180

Contraejemplo: una regulación permite transferencias hasta \$100,000, pero una política interna establece un máximo de \$20,000.

La política interna no contradice necesariamente la regulación: puede imponer una restricción adicional legítima.

**Corrección\:** distinguir entre contradicción normativa, restricciones complementarias y excepciones expresamente autorizadas. La autoridad superior no debe eliminar automáticamente obligaciones inferiores compatibles.

### 2\. La acreditación formal todavía promete demasiado

**Severidad: crítica.**

El documento distingue correctamente entre acreditación formal y probabilística, pero permite considerar formalmente verificable una equivalencia basada en cobertura y contraejemplos. fileciteturn2file0L231-L238

Superar cien contraejemplos no demuestra que el contraejemplo número 101 no exista.

**Corrección\:** reservar la acreditación formal para transformaciones cuya equivalencia pueda demostrarse mecánicamente dentro de un dominio definido. Las pruebas finitas no exhaustivas y la validación mediante modelos deben permanecer clasificadas como probabilísticas.

Esta sigue siendo la parte más delicada de QAP.

### 3\. Paginación completa no significa evidencia completa

**Severidad: alta.**

El contrato de completitud es una mejora importante. fileciteturn2file0L292-L298

Sin embargo, una API podría devolver 1,000 registros cuando se esperaban 1,000, pero incluir un asiento duplicado y omitir otro.

La cardinalidad coincide y la paginación termina, pero el universo evaluado es incorrecto.

**Corrección\:** verificar identidad y unicidad de los elementos, pertenencia al universo esperado y consistencia de los datos, no solamente de la configuración.

### 4\. Las precondiciones desconocidas siguen siendo desconocidas

**Severidad: alta.**

Las plantillas por clase de operación reducen el riesgo, pero aprender dependencias a partir de fallos puede implicar descubrirlas después de una mutación perjudicial. El documento reconoce expresamente este límite. fileciteturn2file0L336-L343

**Corrección\:** realizar el descubrimiento experimental de dependencias mutantes exclusivamente en entornos aislados y desechables. Las operaciones de alto riesgo deben exigir garantías adicionales antes de habilitarse.

### 5\. Idempotencia y fencing siguen siendo garantías diferentes

**Severidad: crítica.**

La v3.1 mejora considerablemente la recuperación y propone aplicar fencing en el destino o mediante un despachador único. fileciteturn2file0L361-L369

Pero la idempotencia evita repetir una misma operación; no impide necesariamente que un runner obsoleto ejecute una operación diferente que ya no está autorizada.

**Corrección\:** comprobar por separado la exclusión de ejecutores obsoletos, la deduplicación de operaciones, la revocación de permisos y la reconciliación de efectos pendientes.

## 3\. ¿Qué tan cerca estamos de lo que realmente queremos?

La arquitectura ya contempla los elementos fundamentales que buscábamos\:

- Preservar tanto lo que QAP sabe como lo que el usuario quiere.
- Continuar el trabajo entre agentes y sesiones.
- Corregir conocimiento sin destruir el historial.
- Comprender múltiples configuraciones de una aplicación.
- Adquirir conocimiento faltante autónomamente.
- Recuperarse de bloqueos y fallos.
- Funcionar desde aplicaciones pequeñas hasta cores financieros complejos.

El riesgo principal ahora es que la complejidad semántica haga que QAP necesite demasiada configuración específica por aplicación. Eso debe comprobarse experimentalmente, especialmente mediante A19, A20 y A22.

## 4\. ¿Qué debemos hacer ahora?

**No pediría una v3.2 ni una v4.**

Congelaría la v3.1 como referencia arquitectónica y trasladaría los cinco hallazgos anteriores a los criterios de aceptación de la fase 0.

**Diseño arquitectónico**

Aprobado como referencia

---

**Fase 0 — Validación de contratos**

Siguiente paso recomendado

---

La fase 0 debe producir contratos verificables, fixtures independientes y evidencia sobre la viabilidad del resolver, la acreditación semántica y los oráculos.

No debería modificar todavía el núcleo productivo de QAP.

## Veredicto definitivo

| Decisión | Dictamen |
|--------|--------|
| Aprobar la arquitectura | **Sí** |
| Continuar rediseñándola | No |
| Conservar SQLite | Sí |
| Autorizar la fase 0 | Recomendado |
| Autorizar la implementación integral | Todavía no |
| Considerar demostrada la autonomía | No |

La calificación de 8.6/10 corresponde al diseño, no al funcionamiento real. No he ejecutado pruebas ni inspeccionado el repositorio en esta revisión.

**Ya tenemos una arquitectura suficientemente sólida para comenzar a comprobarla. A partir de ahora, QAP debe ganarse los puntos restantes con evidencia técnica, no con documentos cada vez más largos.**