# Continuidad entre clientes MCP · OP-02

## Alcance comprobable

Un host local selecciona un único caso de lectura ya revisado y acreditado. El objetivo es verificarlo una vez y generar su informe. La prueba recorre una aplicación desechable, ejecuta el caso y deja la publicación pendiente. Otro proceso puede terminarla aunque ya no tenga la configuración de ejecución del primero. El arnés usa clientes deterministas. No evalúa razonamiento del host, recuperación de mutaciones, C9 ni aceptación de fase 0.

## Configuración exclusiva del host

- Usar una raíz autorizada explícita en `QAP_MCP_WORKSPACE_ROOT`, datos privados independientes en `QAP_MCP_HOST_DATA_DIR` y permisos de acceso, observación y ejecución vigentes. La aplicación, el perfil de prueba y los artefactos deben ser desechables.
- `QAP_MCP_SYNTHETIC_FIXTURE` se admite en la composición Stdio con `NODE_ENV=test`. Contiene un objeto JSON con exactamente tres campos. `projectId` identifica el proyecto activo, `confirmationDigest` es la huella SHA-256 de confirmación del servicio en hexadecimal minúsculo y `url` es la dirección HTTP canónica exacta en 127.0.0.1 con puerto explícito, sin credenciales, consulta ni fragmento. Se rechazan objetos de más de 2048 caracteres. El host debe obtener estos valores del caso aprobado. No se suministran por MCP, argumentos CLI ni archivos del proyecto.
- La fijación limita una ejecución funcional a navegación y aserción `contains` en local, sin sesión, con expectativa de usuario acreditada. La autorización de red y la comprobación del caso siguen siendo obligatorias. Quien controla el entorno del servidor controla el host. El indicador de prueba no constituye aislamiento frente a ese operador.
- Para iniciar continuidad, el host añade `QAP_MCP_CONTINUITY=high:json`. Admite prioridad `normal` o `high` y formato `json` o `markdown`. La primera operación inicializa la intención en Knowledge. El contrato de este incremento admite una sola intención por proyecto. Cambiar variables o contexto heredado no sustituye la revisión vigente. Para reanudar la publicación basta conservar el mismo host y workspace autorizados. Se puede retirar la fijación de ejecución.
- El navegador de la prueba funcional no ejecuta JavaScript. Cuando detecta scripts, contenido alternativo o manejadores de carga y falta evidencia para concluir la aserción, devuelve `indeterminate` con `javascript_not_evaluated`. No se publica FAIL en ese caso. Un PASS solo acredita el texto observado en HTML estático. La detección es conservadora y no identifica todas las dependencias de un navegador dinámico.

## Recuperación y procedencia

Usar `qap_project` con `action=continuity` y `targetPath` autorizado. La respuesta contiene intención, prioridad, política, plan, caso y versión, revisión de descubrimiento, referencias de ejecución verificadas, bloqueo y `next`. Aplicar la operación indicada con la misma raíz. La lectura comprueba la revisión de descubrimiento, el entorno, el caso y, si existe ejecución, el recibo, el digest y la línea de tiempo. Verificar de nuevo estas referencias no navega a la aplicación. La vigencia externa de la página no queda acreditada.

Para consultar referencias, usar `section` con `module`, `observation`, `inference`, `requirement` o `history`. Cada página contiene de 1 a 10 entradas como máximo según `limit` (5 por defecto). Reenviar `next_cursor` como `cursor` con la misma consulta. Las referencias de Knowledge se resumen por huella, sin cuerpos de página. Los hechos, las inferencias y los requisitos conservan su categoría. Una propuesta `review_scope` o `review_evidence` exige `expected_revision` y queda sin revisar. La corrección crea otra revisión. Las identidades de cliente y sesión son técnicas, asignadas por el servidor por conexión Stdio. No hay identidad de agente acreditada.

Cada transición usa la coordinación de proyecto y la escritura condicional de Knowledge. Antes de actuar se reserva la operación. Si el proceso muere durante la transacción, SQLite la revierte. Si muere después de reservar pero antes de confirmar el resultado, queda `running` con `outcome_unconfirmed_do_not_retry`. Ese intervalo requiere revisión y no se reintenta automáticamente. La reserva, los archivos y el servicio de aplicación no forman una única transacción distribuida.

## Reproducción local

Desde la raíz del repositorio con dependencias ya disponibles, Node 24.15.0, SQLite con FTS5 y Chromium de Playwright instalado, ejecutar en PowerShell

```powershell
pnpm --workspace-concurrency=1 -r build
pnpm --filter @qap/mcp exec vitest run test/continuity.test.ts test/worker-isolation.test.ts --maxWorkers 1 --no-file-parallelism
```

La prueba imprime `OP02` y un registro JSON de los dos clientes. El proceso de prueba registra una copia en el temporal desechable. El corte se inyecta solo en un servidor de prueba después de escribir una revisión y antes del COMMIT. La prueba comprueba la reversión, la identidad del intento, la publicación efectiva, el rechazo de duplicados, el historial y una carrera de dos escritores. Los archivos de prueba y la aplicación no se publican como evidencia de producción.
