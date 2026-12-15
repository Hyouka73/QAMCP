# Cierre funcional de MEM-0A

El 15 de diciembre de 2026 el Orquestador aceptó MEM-0A-R1. Quedan acreditados los **32 criterios**, sin pendientes funcionales. Carbon reverificó los 31 técnicos, los 15 controles focalizados y los diez defectos. El expediente posterior CLAUDE-MEM-0A-A27 completó la demostración que Carbon dejó pendiente.

## Matriz final

La fuente de A1 a A26, incluidos los cinco subcriterios, es CARBON-MEM-0A-R1, documento 01 por identificador. Los nombres cortos indican los archivos de test con sufijo .test.mjs. G identifica las garantías ADV-G del auditor. La columna final remite a evidencia ya ejecutada.

| ID | Criterio | Estado | Evidencia |
|---|---|---|---|
| A1 | Persistencia entre procesos | Cumple | process A1 y relevo nativo |
| A2 | Subárbol y orden de recuperación | Cumple | claims A2, G01 y DEF-09 |
| A3 | Presupuesto, prioridad y cursor | Cumple | claims A3, G04, DEF-03 y DEF-08 |
| A4 | Continuación y reconciliación | Cumple | process y edges A4, G06 |
| A5 | Atomicidad e idempotencia de escrituras | Cumple | process y edges A5, G02 y G06, DEF-04 y DEF-05 |
| A6 | Identidad independiente de la carpeta | Cumple | process A6 y A27 |
| A7 | Vínculos, ambigüedad y autorización | Cumple | claims A7 |
| A8 | Marcadores comparados sin escribir | Cumple | claims y edges A8, DEF-10 |
| A9 | Entornos, vigencia y revalidación | Cumple | claims y edges A9, DEF-01 |
| A9b | Solo el propietario puede sustituir | Cumple | claims A9b |
| A10 | Planos por origen y pista operativa | Cumple | claims A10, DEF-06 |
| A11 | Corroboración sin duplicar | Cumple | claims A11 |
| A12 | Disputa y refutación independiente | Cumple | claims A12, DEF-02 y DEF-08 |
| A12b | Prioridad de ámbito específico | Cumple | claims A12b, DEF-09 |
| A13 | Discrepancia entre planos | Cumple | claims A13 |
| A14 | Grupos por corrida y dependencias transitivas | Cumple | claims y edges A14, G07 y DEF-01 |
| A14b | Confirmación limitada al plano observado y sin resolver disputas | Cumple | claims A14b, DEF-02 y DEF-03 |
| A15 | Simulación, aplicación propia, solicitud y restauración | Cumple | claims y edges A15, G03, DEF-03, DEF-04 y DEF-10 |
| A15b | Límites y paginación de conflictos | Cumple | claims A15b, DEF-08 |
| A16 | Solo propuestas sin autoridad y E0 | Cumple | boundary A16 |
| A17 | Exclusividad de directivas del propietario | Cumple | boundary A17 y G04 |
| A18 | Aislamiento de instrucciones plantadas | Cumple | boundary A18, DEF-03, DEF-07 y retorno A27 |
| A19 | Rechazo de secretos sintéticos | Cumple | boundary A19 y DEF-07 |
| A20 | Aislamiento entre sistemas | Cumple | boundary A20, G01, G02 y DEF-10 |
| A21 | Concurrencia multiproceso | Cumple | process A21 y G05 |
| A22 | Toma exclusiva y privacidad del arrendamiento | Cumple | process A22, G03 y G05 |
| A22b | Reenvío tras cesión y toma | Cumple | process y edges A22b, DEF-05 |
| A23 | Detección y reparación de FTS5 | Cumple | process A23 y G05 |
| A24 | Ocho secciones, referencias y requisitos vacíos | Cumple | boundary A24, DEF-03 y DEF-08 a DEF-10 |
| A25 | Rechazo de la ficha como fuente | Cumple | boundary A25 y DEF-10 |
| A26 | Carga progresiva y generalidad de la skill | Cumple | boundary A26 |
| A27 | Codex → Claude Code → Codex | Cumple | R1 nuevo.jsonl y CLAUDE-MEM-0A-A27 §§1–8 |

## Cierre de defectos

Carbon documentó los cierres en 03 y 04. Las 50 pruebas del paquete incluyen 13 regresiones R1. Las siete garantías adversariales se mantuvieron y las diez pruebas que exigían la presencia del defecto fallaron por los motivos previstos. Las cinco verificaciones positivas independientes pasaron. POS-DEF-01 a 04 son individuales y POS-DEF-05..10 es conjunta.

| Hallazgo | Estado | Resultado comprobado |
|---|---|---|
| DEF-01 | Cerrado | Se recupera vigencia mediante un grupo íntegro de otra corrida. |
| DEF-02 | Cerrado | Confirmar detecta valores rivales y conserva la disputa hasta una observación independiente. |
| DEF-03 | Cerrado | Revocar y restaurar reconstruye las disputas y sospechas. El trabajo revocado deja de condicionar lecturas. |
| DEF-04 | Cerrado | Preview simula el objetivo ajeno completo sin lease, autoridad, escrituras ni reserva de op_id. |
| DEF-05 | Cerrado | Reenviar un checkpoint de cesión recupera el resultado sin duplicar trabajo. |
| DEF-06 | Cerrado | Las pistas muestran el último éxito y fallo activos, revisión y clase del fallo. |
| DEF-07 | Cerrado | El detector admite lenguaje descriptivo y validaciones de QA, manteniendo los controles de secretos. |
| DEF-08 | Cerrado | El cursor progresa, las disputas figuran una vez en la ficha y se permite refutar una nota objetada. |
| DEF-09 | Cerrado | BM25 conserva prioridad entre entidades y la ficha admite entornos nuevos. |
| DEF-10 | Cerrado | Hash global de ficha, épocas de trabajo y eventos, claves de marcadores y esquemas MCP tipados. |

## Alcance y limitaciones aceptadas

- La adenda de preview limita la idempotencia persistente a las escrituras. Aplicar exige arrendamiento vigente y época propia. La simulación es determinista para la misma entrada y estado.
- La paginación puede exceder el presupuesto para avanzar un elemento indivisible y lo señala. La cabecera y los títulos de la ficha llevan su identificador dentro del comentario HTML. Una nota multivalor con localizadores ambiguos requiere aclarar el objetivo.
- Carbon registró tres límites menores. La heurística puede combinar un verbo y un sustantivo sensible en una ventana de 100 caracteres. El resumen directo del trabajo omite entity, disponible en el evento. Harness y modelo son autodeclarados y pueden quedar desconocidos.
- La ejecución acreditada empleó Windows, Node 24.15.0 y SQLite 3.51.3. La aceptación corresponde a ejercicios sintéticos locales. No acredita ahorro, entornos empresariales ni otras versiones.

## A27 y desviaciones de procedimiento

Codex abrió una semilla nueva por MCP nativo y dejó cuatro afirmaciones y un pendiente. En ese origen, dos confirmaciones mixtas fueron rechazadas y corregidas según el plano. Claude Code recuperó las cuatro afirmaciones y el pendiente antes de consultar Boyas. Cerró el trabajo y dejó seis afirmaciones y un nuevo pendiente. Codex en una sesión limpia identificó el aporte de Claude antes de consultar Bitácora, registró dos afirmaciones y cerró el pendiente. El final contiene ocho registros, siete visibles y una instrucción declarada aislada. No quedaron pendientes. El recorrido con Antigravity se acreditó por separado.

El orquestador de Claude conocía la secuencia y lanzó las sesiones con los prompts previstos. Claude Code usó la app de escritorio porque el CLI aislado carecía de sesión. Habilitó el servidor en el proyecto y recibió contexto neutro obligatorio. El retorno Codex usó configuración temporal, aislamiento del perfil y revisión automática. Un primer intento salió con código 2 por opciones incompatibles antes de iniciar sesión. El pendiente ordinario cerró sin reconciliation, campo obligatorio al cerrar una operación incierta. No se observaron intervenciones humanas ni navegación repetida de pantallas conocidas.

El relevo utilizó una copia autocontenida. Activar WAL cambió cuatro bytes de cabecera del fichero principal antes del retorno. Las transcripciones acreditan las navegaciones de aplicación. El registro HTTP del fixture está vacío y no permite descartar peticiones auxiliares del navegador. Se mantienen las evidencias detalladas fuera del conjunto de integración.
