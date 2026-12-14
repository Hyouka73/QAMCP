# Cierre de CODEX-OP-02 · Continuidad entre procesos MCP

**14 de diciembre de 2026 · develop · base `23450738cb7d7f0f434152809b535d1f27f20000`**

Claude emitió el dictamen independiente **APROBADO PARA CIERRE**. El Orquestador aceptó el resultado dentro del alcance sintético de la [guía de OP-02](continuidad-op-02.md). Tras el [acta inicial](../qap-architecture/insumos/memoria-autonoma/decisiones/acta-codex-op-02.md), el propietario autorizó en CODEX-OP-02-CLOSE la restauración offline, su verificación, este registro y la publicación en `develop`.

La evidencia cubre clientes deterministas, procesos MCP distintos y una aplicación local de prueba con lectura anónima y aserción `contains` sobre HTML estático. No acredita agentes reales, razonamiento autónomo, memoria v3.1 completa ni C9. Fase 0, C3-S, contadores y umbrales permanecen sin cambios.

## Matriz de aceptación independiente

| Criterio | Dictamen | Evidencia |
| --- | --- | --- |
| B1 · Identidad y procedencia | Cumple | El servidor distingue conexiones, registra origen y revisión, y rechaza identidades declaradas por el cliente. |
| B2 · Consulta MCP | Cumple | `qap_project action=continuity` recupera estado y referencias con paginación acotada y cursor ligado a la consulta. |
| B3 · Intención y restricciones | Cumple | La intención y la política sobreviven al reinicio. Otra configuración y las propuestas sin revisar no las sustituyen. |
| B4 · Continuidad | Cumple | Persisten fases, referencias y motivos de bloqueo. Un corte dentro de la transacción revierte la reserva y se rechazan duplicados. |
| B5 · Integridad del conocimiento | Cumple | Las observaciones conservan su categoría. Las correcciones generan revisiones y los oráculos requieren revisión humana. |
| B6 · Aislamiento e integridad | Cumple | Se rechazó el acceso cruzado. Dos servidores concurrentes produjeron un solo informe. No se hallaron secretos de prueba en respuestas ni en almacenamiento. |
| B7 · Utilidad | Cumple en el alcance literal | Un cliente nuevo completó una operación pendiente con la referencia recuperada. Claude verificó también la ejecución pendiente con autorización renovada. |
| B8 · Garantías de OP-01 | Cumple | Se verificaron el perfil aislado, las restricciones del entorno sintético y el resultado `indeterminate` ante una ausencia de texto atribuible a JavaScript. Pasaron los controles anteriores de MCP (6/6), Git (46/46) y visor (54/54, una nota). |

**Continuidad administrativa (S1).** Tras interrumpir al primer servidor, el segundo cliente recuperó la ejecución verificada y publicó el informe sin pin, preguntas, redescubrimiento ni nuevas peticiones a la aplicación. Un tercer proceso confirmó `done` en la revisión 7.

**Continuidad operativa (S2).** Claude interrumpió el recorrido después del descubrimiento. Sin pin, el servidor rechazó la ejecución sin emitir peticiones. Cuando el host volvió a autorizarla, el nuevo proceso ejecutó el caso pendiente con una sola petición, sin redescubrir, y otro proceso publicó el informe.

**Controles negativos (S3).** El servidor rechazó 54 de 54 intentos, sin cambio de revisión ni tráfico a la aplicación. Se probaron, entre otros, suplantación, acceso cruzado, cambios de intención o política, revisiones inválidas, duplicación y fabricación de resultados. Estos controles son independientes de los 54 del visor.

## Comparación de las ocho suites

Resultados de los expedientes originales en orden de aprobadas, fallidas y omitidas.

| Corrida | Siete paquetes sin MCP | MCP | Total |
| --- | --- | --- | --- |
| Base OP-01 de Codex | 1249 / 0 / 7 | 531 / 306 / 5 | 1780 / 306 / 12 |
| OP-02 de Codex | 1249 / 0 / 7 | 533 / 307 / 5 | 1782 / 307 / 12 |
| OP-02 de Claude | 1249 / 0 / 7 | 535 / 305 / 5 | 1784 / 305 / 12 |

En MCP persisten 305 fallos heredados. Pasaron tres pruebas nuevas y una prueba variable de `qap-start`. Codex registró dos tiempos de espera en `project-id-authority-r1.test.ts` que Claude vinculó a la suspensión del equipo. El archivo pasó 20/20 al repetirlo y en la corrida independiente. No se confirmó una regresión funcional. Los diagnósticos de TypeScript se mantuvieron en 590 para Codex y 271 para Claude, sin diferencias al normalizar el tamaño de una unión de tipos.

## Limitaciones y riesgos residuales

1. Cada proyecto admite una intención, un caso y una ejecución. Tras `done` no se admite otra ronda.
2. `running` y `blocked` carecen de recuperación operativa. Un corte tras reservar puede dejar un informe en disco sin confirmación.
3. La identidad identifica la conexión. La del agente sigue sin acreditar (`unverified`).
4. La autorización de ejecución no persiste. El host debe suministrar el pin en cada proceso que ejecute.
5. Se comprueban referencias locales. Falta verificar la vigencia del conocimiento frente a la página actual.
6. `module`, `inference` y `requirement` quedaron vacías. La consulta devuelve huellas y el contenido depende de `discovery_dossier`.
7. Las herramientas legacy `qap_init`, `qap_prune`, la vista previa de `qap_project_reset` y `propose_from_observations` siguen fuera de la continuidad. En la auditoría respetaron el estado protegido.
8. Puede haber un falso PASS sin advertencia si JavaScript retira o cambia el texto presente en el HTML servido.
9. El aislamiento es incompleto para hijos con entorno mínimo explícito que pierden `NODE_OPTIONS` y pueden resolver el `keytar` real. El acceso al llavero requiere habilitación explícita.

## Incidente de dependencias y verificación del cierre

Durante la auditoría, pnpm reescribió enlaces a través de directorios compartidos con la copia temporal. El intento de reparación se interrumpió por acceso denegado. En el árbol real faltaban cuatro dependencias directas de la raíz y 88 enlaces apuntaban a la copia, incluidos 31 de paquetes internos.

Se aislaron los once directorios `node_modules` dañados fuera del repositorio sin seguir sus enlaces. Con pnpm 12.3.4, `pnpm install --frozen-lockfile --offline` reutilizó 453 paquetes y descargó 0. Los manifiestos y el lockfile conservaron sus huellas. Se verificaron 92 referencias directas, incluidas las 31 de `@qap/*`, y 1499 enlaces locales válidos sin destinos temporales.

Con Node 24.15.0, la compilación secuencial de los diez paquetes terminó correctamente. Las dos invocaciones directas de `reproducir.md` pasaron en el workspace real con un trabajador y sin paralelismo entre archivos. Tanto `worker-isolation.test.ts` como `continuity.test.ts` aprobaron 1/1. El cierre no repitió la auditoría completa.

## Integridad y expedientes locales

Los 25 archivos reproducen el árbol Git aprobado `5b8ae14c5c0f6d7d63167f43dbf14dd11b01f703` antes de añadir este registro. Los cambios preexistentes en `insumos/README.md` e `inventario-estatico-g0-01-a.md` conservan sus huellas y quedan fuera de la publicación. Los originales permanecen fuera de Git.

| Original local | SHA-256 |
| --- | --- |
| `codex-op-02/codex-op-02.patch` | `9cb438fa533690081764e015b2a13eeec65cc915b2e888f64f9ec52f162e4caf` |
| `codex-op-02/sha256.txt` (66/66 entradas verificadas) | `e6c3e700686e64659fa90977f9869b86f87b9298017efbe77a24c5a03f465a8b` |
| `claude-op-02/dictamen-claude-op-02.md` | `d658e6cf518c49a8bd42a61187eb42e1aaea78eff93d4274b7b2a70d0c4628a1` |
| `claude-op-02/` (81 archivos, incluido el dictamen) | `82b53cc78f8faaa9038b9a96361090578694cb590a05354ec4185b4c6803329f` |

La huella del directorio de Claude se calcula sobre líneas UTF-8 ordenadas por ruta relativa, cada una con el SHA-256 hexadecimal en minúsculas del archivo, dos espacios, la ruta con separadores `/` y un salto LF.
