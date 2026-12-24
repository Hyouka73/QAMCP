# CODEX-OP-03 · Operación y verificación local

**Dictamen PARCIAL.** Base `170aa14309ac6909286cd73a4c599ffc67e5b3c1` en develop. El [registro de incidentes](incidentes-op-03.md) distingue la prueba real de las pruebas sintéticas. Este incremento no es aceptación del producto.

## Alcance y dependencias

A recupera la ubicación y Knowledge. B transforma evidencia de Discovery en trabajo priorizado. C limita las proyecciones ejecutables a compromisos independientes. D reutiliza las revisiones de continuidad para coordinar E. F mide el recorrido. Se revisaron la [visión](../QAP-VISION-AUTONOMIA.md), [D01–D21](../qap-architecture/acta-decisiones.md), las ampliaciones [DE](../qap-architecture/cierre-av-01/acta-ratificacion-de.md) y [AC](../qap-architecture/cierre-av-01/acta-ratificacion-ac01.md), [memoria v3.1, orquestador, chalán y decisión C3](../qap-architecture/insumos/memoria-autonoma/README.md), [OP-01](../qap-architecture/insumos/memoria-autonoma/decisiones/acta-codex-op-01.md) y [OP-02](cierre-op-02.md). El antecedente `archive/2026-11-23/codex/qap-autonomous-mvp` separa ámbito, control observado y elegibilidad en `handlers/autonomous-cases.ts`. Aquí se reutilizan las comprobaciones de develop, sin recuperar las escrituras de ese laboratorio.

### A · Inicio y documentos

El host resuelve y autoriza la raíz. En Stdio, `qap_start` recupera el entorno local registrado y restaura el contexto que falta como inferido. Al registrar una URL nueva se conserva el orden de preparación, vinculación y proyección. Cuando falta el destino, el estado proporciona una acción de ubicación antes de la ingesta. La detección de una dirección local en el README da una pista. No habilita navegación a ese destino. Se mantiene la distinción entre ubicación ausente, autoridad de raíz revocada e incidencia técnica del bootstrap.

La inspección automática se limita a README.md en la raíz, archivo regular de hasta 512 KiB, sin enlaces y sin ejecutar instrucciones ni seguir referencias del documento. Se compara SHA-256 con las ingestas del proyecto. La declaración acepta una referencia opaca devuelta por el servicio, por ejemplo `source_of_truth: {type: "prd", ref: "doc-1234abcd", source: "inferred", declared: false}`, únicamente si existe en ese proyecto. La referencia no es una ruta. Los demás documentos se entregan por contenido o propuesta. Las reglas recibidas por MCP se conservan sin acreditar aunque se autodenominen acreditadas.

### B · Inventario y alcance

El plan usa exclusivamente vistas inspeccionadas del inventario público vigente, con su identificador de evidencia. Distingue dependencias de navegación, campos obligatorios, controles visibles y formularios. La prioridad del inventario considera enlaces de entrada y formularios. La cola sintética prioriza riesgo medio sobre bajo. Estas señales no acreditan reglas de negocio. El parámetro opcional `modules` limita la selección del plan y el trabajo de la invocación. Con un subconjunto sin inventario público disponible se conserva `scoped_inventory_required`. No se amplía automáticamente a un barrido completo.

El inventario público continúa mientras exista frontera reanudable y cada lote añada visitas. Se detiene sin progreso, ante barreras o cancelación. La detección de acceso combina perfiles y barreras de Discovery con una pista textual del README. Una pista por sí sola no inicia sesión ni desactiva un perfil. Ante login, ambigüedad de perfil o inventario incompleto siguen vigentes los controles de acceso y paginación. No se declara capacidad general de resolver cualquier aplicación autenticada.

### C · Autoridad y revisión

| Categoría | Tratamiento |
| --- | --- |
| Acreditada | Requisito de servicio confirmado por autoridad independiente, fuente user, revisión exacta y un criterio explícito para el recorrido sintético. |
| Derivada | Copia literal de ese criterio a una aserción contains incluida en la huella revisada. No hay interpretación automática de prosa. |
| Propuesta documental | Una ingesta tiene identidad y procedencia. Requiere autoridad para convertirse en regla. |
| Observación | Ruta y controles de una vista inspeccionada. Sin PASS funcional por sí solos. |
| Inferencia | Agrupación, prioridad y escenarios sugeridos. No son decisiones de aprobación. |
| Ejecución | Resultado del runner verificado contra caso, versión, intento, recibo, digest y cronología. |

La cadena observada pasa por `PlanHandler`, `caseWorkflow` y `runConversationalCaseWorkflow`. El fallback de propuestas sin criterio generaba un título genérico y recomendaba una entrevista. `decide_oracles` construye una solicitud por decisión y llama a `requestRuleReview`. Cuando el gateway devuelve cancelación, se propaga `human_review_cancelled` con `human_review_required`. Esto no prueba la intención de quien canceló. Una consulta idéntica sobre expectativa ya revisada puede devolver `unchanged` sin modificar la decisión. Una decisión nueva conserva la revisión. La cancelación devuelve una continuación de lectura del lote. La aprobación de lote conversacional conserva su control independiente.

El host sintético puede suministrar `QAP_MCP_SYNTHETIC_READS` en Stdio con raíz fija, NODE_ENV=test, sin la intención única ni el pin único de OP-02. Es una lista de hasta 16 objetos de tres campos, `requirement`, `selector` de ID simple y `pin` de OP-02. Cada pin fija proyecto, URL HTTP canónica con puerto explícito sobre 127.0.0.1 y SHA-256 del caso revisado. El test calcula las huellas desde la especificación del host antes de obtener casos del servidor. El agente no elige el valor esperado ni certifica su salida. Un pin incorrecto deja la propuesta sin aprobar. Una autorización execute por sí sola no permite crear una acreditación. El objetivo no implica accept.

**Dependencia para el Orquestador.** El NO-GO de C3 mantiene la narrativa en discovery_only. Antes de retirar la revisión de interpretaciones nuevas se necesitaría una decisión ratificada que habilite una derivación verificable dentro del alcance autorizado de C3-S o una acreditación independiente externa equivalente. Se propone acotar una futura decisión al formato estructurado, revisión, ámbito, prueba de derivación y revocación de una regla, preservando el rechazo de texto libre. No se ejecutó ni cambió ningún contrato experimental.

### D y E · Continuidad, ejecución y veredictos

Cada unidad tiene identidad estable por proyecto, requisito y revisión. Las revisiones de tipo continuity de OP-02 conservan las fases test, running, report, done y blocked en registros independientes. La respuesta de campaña distingue además pending, authorization_required e indeterminate. No se abre una base de memoria adicional. La reserva de prueba incorpora el ID del intento antes del I/O. Un reinicio solo adopta el resultado comprometido de ese intento después de verificar evidencia. Una publicación ya comprometida se comprueba por intento y huella de artefacto. Sin prueba concluyente, running queda con `outcome_unconfirmed_do_not_retry`. No se autoriza una repetición por tiempo transcurrido.

El recorrido usa la materialización de servicio, PlanHandler, TestHandler, el runner y ReportHandler. Se excluyen sesiones, navegación fuera de la fijación, flujos de escritura y resultados creados por el cliente. Cuando el runner señala scripts no evaluados, se devuelve `javascript_not_evaluated` con veredicto indeterminado aunque el texto esté presente. Se conserva la detección estática de OP-02. No demuestra ausencia universal de comportamiento dinámico.

## Prueba desde el cliente

El cliente determinista traduce «Quiero probar este sistema» a una llamada inicial a qap_start con la raíz. No invoca una secuencia preprogramada de qap_plan, qap_test o qap_report. La preparación independiente registra el proyecto, el destino, dos claves normativas con sus requisitos, las huellas y permisos sintéticos. No hay .qa, memoria de Discovery, casos ni resultados al iniciar. El servidor de prueba expone enlaces de navegación a clientes y ayuda. Ayuda no figura en los requisitos. El cliente no es un agente de lenguaje natural. Antigravity y la aceptación del propietario quedan pendientes.

| ID | Control reproducible | Alcance |
| --- | --- | --- |
| U01 | op03.test, arranque sin URL con README y registro posterior | Ubicación antes de ingesta |
| U02 | Reutilización por doc_id y SHA-256, ID inexistente y ruta ajena rechazados | Proyecto actual |
| U03 | Reconexión entre registro e ingesta, recuperación después del corte | Stdio local |
| U04 | Sin execute no se emite tráfico de prueba. Tras la concesión del host se retoma. Campaña sin accept | No se prueba toda combinación de revocaciones |
| U05 | inicio, clientes y ayuda, segundo proceso restringido a clientes | Inventario público |
| U06 | Pista anónima del README, conflicto en op03-policy y barreras de Discovery | Sin credenciales reales |
| U07 | Controles y campos obligatorios más tres casos de lectura específicos | Sin generación de flujos mutantes |
| U08 | Casos comprobados contra huellas independientes antes de ejecutar | Proyección literal |
| U09 | Declaración documental inventada, pin alterado, política malformada e inyección por MCP | No hay acreditación narrativa |
| U10 | Dos PASS y un FAIL legítimo. test-handler cubre inclusión y retirada del texto mediante script | HTML sintético |
| U11 | Primera huella incorrecta, trabajo posterior completado | Bloqueo local |
| U12 | Tres intentos, ejecuciones e informes en dos módulos | Mismo proyecto |
| U13 | op03-interrupt interrumpe antes del recibo y durante el COMMIT de la transición a report | Ningún GET de prueba repetido. Con efecto desconocido continúan dos casos |
| U14 | Una llamada inicial, cero preguntas señaladas por el servidor | Cliente determinista |
| U15 | Comparación con la base y reapertura sin navegación adicional | Una muestra por versión |
| U16 | continuity, worker-isolation, test-handler y comparación por identidad de MCP | Ver resultados y límites |

## Reproducción

Usar Node 24.15.0, pnpm 12.3.4, Chromium previamente instalado y Python 3.12 o posterior en Windows. Dependencias locales existentes. Desde la raíz de develop con el parche aplicado una sola vez, ejecutar secuencialmente en PowerShell.

```powershell
git rev-parse HEAD
pnpm --workspace-concurrency=1 -r build
pnpm exec tsc --pretty false --noEmit --typeRoots ./packages/mcp/node_modules/@types
$env:QAP_DISABLE_INTERACTIVE_AUTH='1'
pnpm --filter @qap/mcp exec vitest run test/op03.test.ts test/op03-policy.test.ts test/continuity.test.ts test/worker-isolation.test.ts --maxWorkers 1 --no-file-parallelism
python scripts/op03-audit.py benchmark
```

El benchmark compila los fuentes de MCP de la base con esbuild ya instalado y los paquetes internos sin cambios. Requiere que dist/op03-reference no exista al comenzar. El build secuencial normal regenera dist para otra corrida. El directorio temporal impreso contiene los JSON de cada recorrido. Para la suite completa aislada y los resultados por identidad, ver el expediente local de OP-03. Con dos reportes completos de Vitest se puede ejecutar `python scripts/op03-audit.py compare base.json actual.json identidad.csv`. El programa usa archivo relativo, nombre completo y ordinal y devuelve error ante pérdidas de pruebas verdes.

## F · Comparación registrada el 14 de diciembre

Se ejecutó el mismo cliente, sin instrucciones adicionales de QA, contra dos procesos Stdio y dos aplicaciones equivalentes en puertos efímeros. Ambas instancias disponían de los mismos tipos de permiso y requisitos, sin resultados anteriores. El cliente hizo una segunda llamada con la ubicación registrada únicamente si la primera no entregó Discovery. Las métricas de llamadas son externas al servidor. Los tiempos de etapa pertenecen a la operación interna y excluyen parte de la coordinación, serialización y transferencia.

| Métrica del recorrido en frío | Base 170aa143 | OP-03 |
| --- | ---: | ---: |
| Llamadas MCP hasta obtener inventario | 2 | 1 |
| Reenvíos de ubicación ya disponible | 1 | 0 |
| Preguntas explícitas en siguiente_accion | 0 | 0 |
| Visitas repetidas a la ruta de control ayuda | 0 | 0 |
| Reintentos sin progreso observados | 0 | 0 |
| Rutas inspeccionadas | 3 | 3 |
| Casos generados / ejecutables / finalizados | 0 / 0 / 0 | 4 / 3 / 3 |
| Operaciones bloqueadas de caso | 0 | 1 por independent_review_required |
| GET totales | 3 | 6 |
| Tiempo de las llamadas, ms | 278 + 5123 | 8468 |

OP-03 registró 406 ms en inicio, 3900 en inventario, 83 en proyección, 254 en planificación, 2179 en ejecución y 576 en informes. Hubo dos PASS y un FAIL. El filtro mostraba Filtrar y el compromiso independiente exigía Buscar. La cuarta propuesta carecía de una huella válida. Ayuda aportó evidencia estructural sin oráculo de negocio. Al reconectar con alcance clientes se recuperaron dos resultados, sin repetir descubrimiento, ejecución ni solicitudes HTTP.

La mejora medida es la eliminación de una llamada redundante y el trabajo completado en el primer turno. La base terminó antes y dejó todo el trabajo funcional sin realizar. El arnés mide preguntas emitidas por la interfaz, no intervenciones de un modelo ni tiempo de conversación. La muestra no permite generalizar latencias ni equiparar la base al incidente de 26 minutos.

## Verificación acumulada y pendientes

El build secuencial compiló los diez paquetes. El único paquete con cambios de código fue MCP. En la suite completa, 78 archivos y 852 pruebas en 952 segundos, pasaron los siete controles nuevos, incluidos el corte anterior al recibo, la recuperación de una ejecución confirmada y la concesión posterior de execute. Pasaron también continuity y worker-isolation. La suite y TypeScript siguen con código de salida distinto de cero.

| Referencia | Aprobadas | Fallidas | Omitidas |
| --- | ---: | ---: | ---: |
| OP-02 Codex | 533 | 307 | 5 |
| OP-02 Claude | 535 | 305 | 5 |
| OP-03 final | 542 | 305 | 5 |

Por archivo, nombre completo y ordinal coinciden los estados de las 845 pruebas previas con la auditoría de Claude. Las dos diferencias contra Codex son los controles de revocación de project-id-authority-r1 que habían agotado el tiempo. No hay cambios de verde a rojo. Entre los fallos compartidos con Codex variaron 25 mensajes parcialmente normalizados. No se presume igualdad de causas. En block2-input-auth-discovery la primera aserción fallida de qap_status pasó de initialized a isError. Sigue sin certificarse el flujo SPA protegido. TypeScript global registró 590 diagnósticos en ambas corridas sin altas ni bajas al comparar archivo, código y mensaje, omitiendo la posición.

**Límite operativo.** El plan público resume escenarios y verificaciones de estructura. Sin los compromisos del host de prueba no se habilita la ejecución funcional multiprueba. Una instalación que solo tenga el README aún necesita una fuente independiente para las expectativas de negocio. El mecanismo de revisión de texto nuevo, las sesiones y las escrituras mantienen sus restricciones. La salida del plan público sin trabajo funcional puede requerir que el agente busque fuentes adicionales. El banco determinista no acredita esa iniciativa de un agente real. No se certifica lenguaje natural, el comportamiento ante todas las interrupciones, la ejecución funcional de aplicaciones dinámicas ni la eliminación de toda intervención rutinaria en Antigravity.

El expediente local conserva los reportes de Vitest, resultados por identidad, mensajes normalizados, tiempos y parche. No se alteraron memoria v3.1, contratos C1–C9, C3-S, contadores ni umbrales. No se abrió fase 0 ni se ejecutó 0D. No hubo publicación.
