# CODEX-OP-03 · Registro previo a la intervención

Prueba de Antigravity del 14 de diciembre de 2026, QAP-ONBOARDING-01. Objetivo «Quiero probar este sistema». Base de investigación 170aa14309ac6909286cd73a4c599ffc67e5b3c1. El propietario informó los siguientes síntomas. La bitácora automática local no contiene la conversación.

| ID | Hecho comunicado |
| --- | --- |
| ONB-01 | La secuencia pidió Knowledge antes de la URL necesaria para vincularlo. |
| ONB-02 | La selección de documentos llevó a referencias que la declaración rechazó. |
| ONB-03 | Los mensajes confundieron falta de inicialización y falta de autoridad. |
| ONB-04 | Permisos futuros se presentaron como impedimentos inmediatos. |
| ONB-05 | El agente necesitó ayuda para recuperarse de errores previsibles. |
| AUT-01 | Solicitó confirmar información ordinaria ya documentada. |
| AUT-02 | Delegó la selección de módulos. |
| AUT-03 | Preguntó por autenticación sin agotar la investigación. |
| AUT-04 | Pidió confirmar individualmente expectativas documentadas. |
| AUT-05 | La revisión de oráculos detuvo la planificación. |
| AUT-06 | Faltó continuación útil tras el bloqueo. |
| EFF-01 | Una sesión reportó 26 minutos antes de consultar una expectativa descrita en el README. |

## Evidencia y límites

La bitácora local .qa/logs/QAP_PRUEBA_USUARIO.md registra 18 eventos UTC entre 21:24:43 y 21:52:53. Incluye qap_rules_set bloqueado por unbound, tres qap_context_set exitosos, plan_candidate_not_found, un error sin código, dos Discovery parciales intercalados con consultas de estado, propuesta a las 21:51:11, human_review_cancelled a las 21:52:50 y otra propuesta. Hay fichas de inicio y clientes. Según el incidente, qap_plan propuso dos casos, decide_oracles indicó human_review_required=true y quedaron pendientes accept y execute. No hubo ejecución funcional.

La secuencia y los códigos están corroborados. Quedan por contrastar con el código las causas de cada bloqueo. El registro no permite determinar quién canceló, cuántas preguntas exactas hubo, qué parte de la espera corresponde al cliente o si ambos descubrimientos fueron redundantes. Los 26 minutos no son una medida de CPU ni una base experimental. No se reinicializó este proyecto ni QAP-DEMO-01.

## Contraste posterior con la base

| Hallazgos | Mecanismo confirmado en el código de la base | Lo que sigue abierto |
| --- | --- | --- |
| ONB-01, ONB-03 | WorkspaceBootstrap.prepare puede crear el andamiaje y devolver undefined sin URL. StatusHandler condicionaba la pregunta de ubicación a docs.length === 0. ContextHandler podía diagnosticar falta de autoridad cuando todavía no había binding. | No se reconstruyó la totalidad de las respuestas de Antigravity. |
| ONB-02 | La entrevista ofrecía IDs de archivo, tool-catalog publicaba referencias de ruta y tanto server como ContextHandler descartaban ref. La ingesta sin contenido volvía a usar la referencia almacenada como ruta. | No se atribuye a cada documento histórico una ingesta concreta sin su recibo. |
| ONB-04, ONB-05 | El resumen mostraba todas las capacidades, la instrucción pedía seguir el desbloqueo y no distinguía de forma consistente entre trabajo futuro y acción actual. | El registro no demuestra que el motor denegara Discovery por falta de accept. |
| AUT-01–03 | La instrucción de inicio del servidor pedía alcance tras el inventario y la guía devolvía entrevistas de selección. Discovery ya distingue perfiles y barreras. | No se puede inferir qué razonó o qué fuentes agotó el cliente. |
| AUT-04–06 | La propuesta sin regla invitaba a definir un resultado. decide_oracles enviaba cada decisión al gateway y propagaba la cancelación sin una continuación de lote. OP-02 usaba una sola clave de continuidad por proyecto. | Una revisión cancelada no prueba un fallo del gateway. Suprimir una acreditación independiente necesaria requeriría otra decisión de autoridad. |
| EFF-01 | La bitácora permite medir duración por operación y tiempo entre eventos. Hubo tres consultas de estado y dos propuestas. | No mide tiempo humano, cómputo del agente ni equivalencia de las propuestas. |

La [verificación operativa](operacion-op-03.md) documenta lo que se reprodujo en un entorno desechable y lo que queda por validar con el propietario.
