# Adenda normativa R1 · qap_retract preview

Decisión del Orquestador, 15 de diciembre de 2026. Se aplica a MEM-0A en los §§2, 7 y 8 de 03 y sustituye exclusivamente la opción A predeterminada de C4 en el encargo 06 de Carbon. El contrato y los expedientes originales se conservan sin cambios.

1. `preview` es lectura estricta. Cualquiera puede simular la revocación total de una afirmación, corrida o respaldo con evidencia E0 del sistema indicado. Solo requiere `system`, `op: "preview"` y `target`.
2. No exige una corrida ni arrendamiento activo. No reserva ni consulta `op_id`, aunque un cliente antiguo lo envíe. La operación no modifica tablas de dominio, `op_log`, `retrieval_log` ni ninguna otra tabla. Para la misma entrada y estado devuelve el mismo resultado.
3. La simulación no confiere autoridad. `apply` sigue requiriendo un token vigente y solo permite revocar la contribución de la época propia. Lo ajeno exige solicitud motivada. La idempotencia persistente por `op_id` corresponde a las escrituras.

## Convenciones de implementación

La lista `descartadas` contiene las afirmaciones activas que caerían. `sobreviven` solo incluye las relacionadas que conservan respaldo. Ambas listas se ordenan por ID. Si se aportan corrida y prueba de la época actual, `alcance_propio` describe la simulación limitada a esa época. Sin prueba aplicable vale null. `solicitud` indica si hace falta revisión para el objetivo total con la titularidad demostrada.

La vigencia temporal se expresa como límite absoluto `aplicable_con_lease_vigente_hasta` en milisegundos Unix. La vista no decide en función del reloj. Incluso con una época identificada, al pasar ese instante hace falta renovar la titularidad para poder escribir. El servidor comprueba el token y el vencimiento dentro de la transacción de escritura. La herramienta MCP común conserva la anotación sensible por incluir apply y request.

Pruebas en [A15](test/claims.test.mjs) y [DEF-04](test/r1.test.mjs). Se comprueban el impacto total y parcial, la reutilización de ID, la igualdad del resultado por stdio y llamada directa, la versión de datos SQLite y la denegación de escrituras sin autoridad.
