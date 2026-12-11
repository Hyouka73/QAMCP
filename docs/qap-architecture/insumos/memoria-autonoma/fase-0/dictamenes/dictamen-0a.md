# Dictamen — Fase 0A

## AVANCE A 0B CONDICIONADO

Fixtures aprobados

# 30/30

Aserciones reportadas

# 275

Divergencias reportadas

# 0

Inconsistencias detectadas

# 2

Procesé el JSON directamente y confirmé los conteos. Sin embargo, encontré dos inconsistencias que las aserciones no detectaron\:

- **C2-03\:** utiliza la delegación `del-1` y simultáneamente la registra como inválida. Esto podría habilitar una excepción normativa incorrectamente.
- **C1-20\:** identifica `raw_exception` como desconocido decisivo, pero devuelve vacía la lista de IDs de desconocidos decisivos.

Además, C1 ya consumió sus dos iteraciones de ajuste y C2 consumió una. No debemos reiniciar artificialmente ese contador.

El reporte confirma los resultados declarados, pero no incluye el código ni los artefactos suficientes para verificar independientemente la ejecución y el compromiso temporal.

## Respuesta para Jueves

:::writing{variant="chat_message" id="83642"}
Autorizo continuar con 0B, condicionado a lo siguiente:

1. Investiga las inconsistencias de C2-03 y C1-20. Determina si son defectos semánticos, de serialización o de cobertura de las aserciones.
2. Respeta los límites acumulados de ajustes por contrato. No reinicies contadores ni modifiques el ground truth para conseguir resultados verdes.
3. Registra semillas, generador, propiedades y hashes antes de ejecutar 0B.
4. Comprueba que el resolver y la implementación de referencia sean realmente independientes.
5. Conserva la corrida inicial de 0/30 como evidencia histórica.

Si las inconsistencias activan un kill criterion, detente y reporta.

No modifiques el núcleo productivo de QAP. Entrega resultados verificables y los artefactos necesarios para reproducirlos.
:::

**Vamos bien, men.** Pero ahora precisamente debemos evitar confiar ciegamente en un 100% de pruebas verdes. QAP tiene que demostrar que puede detectar errores que sus propios fixtures no anticiparon.