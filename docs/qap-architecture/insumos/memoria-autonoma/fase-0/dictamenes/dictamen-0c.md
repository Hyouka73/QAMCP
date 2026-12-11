**Sí, autorizaría el segundo intento de 0C.** No necesitamos otra revisión arquitectónica. El fracaso del extractor determinista era precisamente una de las hipótesis que necesitábamos comprobar.

## Dictamen de 0C — Primer intento

## NO SUPERADA — DISCOVERY\_ONLY

Fixtures C3

# 16/16

Exactitud de extracción

# 27.3%

Errores

# 48/66

Cota superior Wilson

# 80.72%

---

**Errores por categoría**, recalculados desde el JSON.

## Encontré dos problemas adicionales

- **El corpus contiene únicamente seis documentos de evaluación.** Con los 18 estratos actuales necesitaríamos al menos 2,394 casos de evaluación independientes y cero errores para alcanzar el umbral individual de Wilson.
- **El evaluador no comprueba toda la semántica.** El ground truth omite sujeto, acción y condiciones completas. Incluso EV-038 figura como correcto pese a que el extractor no identificó el sujeto.

Comprobé estos datos directamente en el JSON, aunque no ejecuté el acreditador ni inspeccioné las fuentes originales.

## Instrucción para Jueves

:::writing{variant="chat_message" id="83649"}
Autorizo un segundo intento experimental de 0C con extractor basado en un modelo potente, bajo las siguientes condiciones:

1. El modelo interpreta y propone conocimiento; el servidor verifica y acredita.
2. Conserva el extractor determinista como referencia comparativa y para validaciones mecánicas.
3. Amplía el ground truth para evaluar sujeto, acción, condiciones, excepciones, referencias, unidades y temporalidad completa.
4. Realiza primero un piloto sobre el corpus de ajuste antes de invertir recursos en miles de casos.
5. Construye un corpus de evaluación nuevo, diverso, independiente y suficientemente grande por estrato.
6. Mide exactitud, cobertura, abstenciones, costo y tiempo. No confundas abstenerse de acreditar con acertar.
7. Conserva el fracaso original y respeta los kill criteria. Registra el cambio de extractor como ajuste de C3 si corresponde; no reinicies contadores. Si el contrato exige detenerse, registra este intento como una nueva ronda acotada.

No reduzcas los umbrales para conseguir un PASS. No avances a 0D ni modifiques el núcleo productivo.

Entrega resultados experimentales reproducibles.
:::

**Esto refuerza la dirección del plugin\:** necesitamos inteligencia para comprender, determinismo para verificar y memoria para conservar lo aprendido.

Pero todavía debemos demostrar que la combinación funciona. El modelo potente no es automáticamente una solución confiable por el simple hecho de ser más inteligente.