# Acta de autorización operativa · CODEX-OP-01

El propietario autorizó el 11 de diciembre de 2026 un incremento interno de QAP en `develop`, con base `560322ab608ad43a37ceaffca8d071d05ed402c6`. Se permite modificar código, recuperar piezas verificadas de los tags archivados y ejecutar controles locales con fixtures desechables y datos ficticios. La captura sensible se suprime fuera de los fixtures autorizados. La captura privada cifrada se aplaza.

Esta decisión actualiza la precedencia de [ORQ-01](orq-01.md) para CODEX-OP-01. G0-01.a sigue sin adjudicación y EXP-06a, sin certificación. Memoria v3.1, C3-S, sus contadores y umbrales permanecen congelados. El destino financiero sigue sellado. Quedan fuera de esta autorización 0D, el lanzamiento, el commit, el push y CODEX-OP-02.

## Cierre de CODEX-OP-01 · 13 de diciembre de 2026

Claude emitió el dictamen independiente **APROBADO PARA CIERRE** para CODEX-OP-01-R1, sin bloqueantes. El Orquestador ratificó la aprobación técnica. El propietario amplió la autorización al commit de los 68 archivos con esta síntesis y al push exclusivo a `develop`. Se mantienen las demás exclusiones.

**Resultados de Codex.** Compilaron 19 de 19 proyectos. TypeScript pasó de 591 a 590 diagnósticos, sin altas. En seis suites completas hubo 888 ejecuciones aprobadas, 306 fallidas y 12 omitidas (8 nuevas y 4 previas). Los 306 fallos corresponden a pruebas de MCP que ya fallaban en la base. De las 26 pruebas afectadas en OP-01, 20 volvieron a pasar y 6 quedaron omitidas por capacidades deshabilitadas. Ninguna pasó de verde en la base a rojo en R1.

**Verificación independiente.** Claude contrastó los resultados por identidad y repitió 18 archivos de MCP. Coincidieron 160 de 161 resultados, con una variación en `qap-start`. Para el resto de MCP se apoyó en la corrida completa de Codex. Confirmó el cumplimiento de A1–A10 dentro del alcance probado.

| Criterios | Evidencia de cumplimiento |
| --- | --- |
| A1–A2 | Argumentos seguros y fallos tipificados de Git. Pasaron 46 de 46 controles. |
| A3–A5 | Stdio y CLI comparten autoridad. Se aplicaron límites de alcance y permisos antes de emitir solicitudes y se protegieron las credenciales sintéticas. |
| A6–A8 | El visor autenticado restringió rutas y mostró contenido inerte sin tráfico externo automático. Pasaron 54 de 54 controles del visor. Se verificó la supresión de capturas. |
| A9 | Stdio y CLI reprodujeron PASS, FAIL, INDETERMINATE, BLOCKED y ERROR. Solo el caso local fijado por el host con oráculo acreditado admite un PASS funcional. |
| A10 | Compilación completa, sin diagnósticos nuevos de TypeScript ni regresiones de verde a rojo frente a la base. |

**Capacidades deshabilitadas.** Siguen bloqueadas la ejecución autenticada con `qap_test`, las campañas y la publicación con sesión, los veredictos funcionales fuera del caso sintético, las escrituras del visor y la captura privada fuera del entorno de prueba autorizado. En CLI siguen inactivos `discover --phase navigate`, `flow` (incluidos `run` y `resume`), `--tags`, `--retries`, `--shard`, `--fail-fast` y `--force-unlock`.

**Riesgos residuales y pendientes de OP-02 (sin iniciar).** Quedan pendientes el aislamiento efectivo de las pruebas respecto al perfil del operador, hoy dependiente del arnés, y la documentación y el endurecimiento de `QAP_MCP_SYNTHETIC_FIXTURE`, disponible en producción. El caso sintético solo evalúa el HTML servido y puede devolver FAIL si el contenido requiere JavaScript. Queda pendiente identificar expresamente esa evidencia como no evaluable. También quedan pendientes las capacidades deshabilitadas y la deuda de MCP, incluidos los 306 fallos, la variabilidad de `qap-start` y la comparación inconclusa de `block4` sin red. El llavero real de Windows y el diálogo de aprovisionamiento no se certificaron. Persisten residuos históricos en el llavero y el visor permite salir mediante un clic explícito en un enlace externo.

**Trazabilidad.** Las huellas SHA-256 identifican los originales conservados fuera del repositorio. El manifiesto de Codex incluye los resultados de las seis suites, los controles y la comparación por identidad.

| Evidencia | SHA-256 |
| --- | --- |
| Parche R1 antes de añadir el cierre al acta | `165367b0fa2e00eed1a83b757714df9f29fbd7ee39e34a6196b49d8f32951368` |
| Manifiesto de Codex R1 (`sha256.txt`) | `35b339ff3c21dffe311b1608b596ec2c0a9a9b6ebe40f8180da78e23b62c18b6` |
| Dictamen CLAUDE-OP-01-R1 | `397d408cc46505e3c881121be813fdf4059538d1f91de96b6416a69d2a80330b` |
