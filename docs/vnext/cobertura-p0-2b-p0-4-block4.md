# Cobertura real de P0.2b, P0.4 y Bloque 4

Qué acredita cada prueba de estos tres archivos de `packages/mcp/src/__tests__/`, por qué vía y con qué dobles. Las pruebas marcadas **nueva** o **ampliada** se añadieron el 2026-12-22.

Vías:

- **Stdio real**: un proceso servidor por conexión, hablado por stdin/stdout.
- **Despachador en proceso**: cliente MCP real contra `createMcpServer()` por `InMemoryTransport`. Recorre validación, resolución de workspace, autoridad y despacho, pero no cruza procesos.
- **Llamada directa**: la prueba usa `QapApplicationService` o un manejador sin pasar por MCP.

## Límite común

El `qap_test` público ejecuta casos con la sesión guardada de un acceso (desde el 2026-12-29). Exige:

- `profile`, y una sesión guardada para el origen exacto del entorno.
- El permiso de la persona para esa sección, carpeta, sistema y acceso, y cada caso con su regla confirmada y su aprobación.
- Solo pasos de abrir, esperar y comprobar, sin ventana visible y fuera de producción.

De esas ejecuciones se guardan los pasos, su resultado y una imagen de cada pantalla con los datos tapados, nunca vídeo, traza ni texto de la pantalla. Si no se puede asegurar que todo quede tapado, no se guarda la imagen y el paso lo dice. La sesión guardada se cifra con una llave que vive junto a las contraseñas. Antes de dar cada resultado, QAP abre otra vez la pantalla a la que llevó el acceso y comprueba que siga siendo la misma que vio al guardar la sesión, sin contar lo que también se ve sin entrar. Si no lo es, la sesión caducó: la prueba queda bloqueada, no se guarda como resultado, la sesión se borra y `qap_test` no envía la contraseña. La mira durante seis segundos seguidos, porque algunas conservan el menú y piden entrar después. Si esa pantalla no responde, no tiene nada propio que la distinga o deja una duda (un texto ambiguo como "Sesión cerrada", o un 403 en todos sus datos), la prueba también queda bloqueada, sin dar la sesión por terminada.

Sin cubrir: una sesión caducada que tarda más de seis segundos en notarse, que avisa con otras palabras o en otro idioma que no sea español o inglés, o solo con una imagen, o que conserva la pantalla y no avisa de nada; y un aviso con el mismo texto que ya se veía al entrar. Si falta algo, responde `structural_session_unavailable` como antes. Cubierto en `chat-access.test.ts` y en `private-session-chromium.test.ts` de `@qap/playwright-runner`.

Sin acceso, solo emite un veredicto funcional para una página sin JavaScript en `127.0.0.1`, con un único caso de dos pasos que coincida con un pin configurado por el host. Ese pin solo se acepta por entorno con `NODE_ENV=test`.

Donde aparece una ejecución autenticada con vídeo, traza o capturas, la lanzó la prueba llamando a `TestHandler` directamente.

## `p0-2b-scoped-business-rules.test.ts`

Las cuatro pruebas usan el despachador en proceso para `qap_project`, `qap_context_set`, `qap_auth_add`, `qap_session_plan`, `qap_discover` y `qap_plan`, con Chromium real contra una SPA local.

| Prueba | Qué acredita | Por llamada directa |
|---|---|---|
| Aísla reglas por (tenant, rol) | Dos alcances exactos en la misma ruta no se mezclan. Aplica una regla general compatible y excluye un documento sin alcance. Tenant y rol cambian a la vez, así que no separa un eje del otro. | Registro de los documentos acreditados |
| Contradicciones, sin acreditar y legacy | Dos fuentes de igual autoridad quedan pendientes. Un documento ingerido por el agente no se acredita a sí mismo. Un requisito exacto gana a un documento general. | Documentos acreditados y requisitos |
| Reinicio y revisión congelada | El plan sobre una revisión antigua no hereda reglas posteriores. El reinicio cierra y reabre servicio y servidor en el mismo proceso. | Documentos acreditados y requisitos |
| **Nueva**: cada eje por separado, precedencia y conflicto | Entorno, tenant, rol, módulo y ruta excluyen cada uno por su motivo. Las mismas reglas vistas desde otro alcance invierten las exclusiones de tenant y rol. Un documento exacto gana a un requisito general de mayor autoridad. Dos alcances distintos con igual especificidad quedan en contradicción y no generan oráculo. Se comprueba en el expediente y en los casos propuestos. | Documentos acreditados y un requisito |

**Dobles:** autorizadores de workspace, Discovery y auth que siempre aprueban; proveedor de credenciales en memoria; permiso de login concedido por la prueba.

**No queda cubierto:**

- El alta de un documento acreditado por una vía de usuario. No existe como herramienta MCP: `qap_context_ingest` solo crea propuestas sin acreditar.
- La exclusión de entorno se prueba con una regla de `production` vista desde `staging`. No se ejecuta Discovery en dos entornos.
- Las listas de alcance (`tenant=a,b`) solo se prueban en `scoped-rule-resolver.test.ts`, llamando a la función directamente.
- La ejecución de los casos propuestos: se comprueba el oráculo, no un veredicto.

## `p0-4-mcp-evidence-report.test.ts`

| Prueba | Qué acredita | Vía |
|---|---|---|
| Vincula WebM, captura, timeline y `trace.zip` | Los cuatro artefactos de un intento autenticado quedan ligados al intento y al reporte, sobreviven al reinicio, se purgan por antigüedad y un vídeo fuera de `.qa/` se rechaza. También fija que `qap_test` público ejecuta ese caso sin guardar imágenes. | Mixta. Onboarding, plan y `qap_report`: despachador en proceso. **Ejecución: `TestHandler` directo.** Requisitos y módulo: servicio directo. Retención: `PruningEngine` directo con reloj simulado. |
| **Nueva**: recorrido solo por herramientas MCP | De `qap_start` a `qap_report`, con la regla confirmada por formulario y el caso aprobado por MCP. `qap_test` público se bloquea sin permiso y sin pin. Con ambos da PASS y luego FAIL en Chromium real. Otro servidor publica cada reporte. Vídeo y timeline pertenecen a su intento, y el FAIL muestra el valor observado. | Despachador en proceso, sobre la composición estándar del host |

**Dobles de la primera:** los cuatro autorizadores y la revisión humana siempre aprueban; credenciales en memoria.

**Dobles de la nueva:** el cliente acepta el formulario de confirmación automáticamente. La prueba hace de operador: autoriza la raíz, concede `execute` y fija el pin leyendo la huella del caso en el servicio. El vídeo se activa con una opción programática del servidor, que no tiene variable de entorno.

**No queda cubierto:**

- `trace.zip` y capturas en un recorrido solo por MCP: la ejecución con pin no los produce.
- Que la retención se dispare sola en producción.
- La reproducción del vídeo: solo se comprueba su cabecera WebM.

## `block4-clean-package-acceptance.test.ts`

| Prueba | Qué acredita | Vía |
|---|---|---|
| Paquete limpio (**ampliada**) | El paquete de la CLI se empaqueta e instala fuera del repositorio, con FTS5, Chromium y los scripts de diálogo. Un workspace vacío se bloquea y se desbloquea con el autorizador incluido. **Añadido:** el mismo recorrido completo de P0.4, hasta un reporte PASS y otro FAIL, con cada servidor como proceso del paquete instalado. | Stdio real |
| Matriz de aceptación | PASS y FAIL autenticados, oráculo ausente, rechazo, sesión caducada, revocación, recuperación de un reporte parcial, segunda campaña y borrado aislado. | Mixta. Conversación: despachador en proceso. **Ejecución: `TestHandler` directo.** Por servicio directo: caducidad y renovación de la sesión, publicación interrumpida, revocación y nueva concesión de `execute`, y aceptación humana del caso. |

**Plazo de la primera:** subió de 120 a 300 s al añadirle el recorrido completo por stdio, que se suma a empaquetar, instalar y arrancar en frío. Ejecutando solo este archivo el 2026-12-22, la prueba tardó 53,4 s y la matriz 27,1 s (83,9 s en total con el arranque de Vitest). Pasa también dentro del plazo anterior de 120 s, así que el aumento no oculta un fallo: es margen para una máquina cargada o una caché de paquetes vacía. No se midió dentro de la suite completa.

**Dobles de la primera:** en el recorrido, los mismos que en P0.4 salvo el vídeo, que no se graba. Los servidores del recorrido corren con `NODE_ENV=test`, necesario para el pin; el arranque en frío usa `production`.

**Dobles de la matriz:** cuatro autorizadores y revisión humana simulados; credenciales en memoria.

**No queda cubierto:**

- Los diálogos de Windows: se comprueba que los scripts existen, no que se muestren ni que una persona responda.
- El llavero real del sistema.
- El "reinicio" de la matriz recrea el servidor MCP, pero conserva el mismo `QapApplicationService`. No es un reinicio de proceso.
- La prueba empaqueta el `dist` que haya en `packages/cli` y no lo recompila. Si está desactualizado, acredita ese binario y no las fuentes actuales.
- Instalación sin conexión o desde el registro público: usa el tarball local y `--prefer-offline`.
