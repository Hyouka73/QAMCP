# QAP — Dictamen de continuidad del Orquestador

Retomo la dirección técnica de QAP. Ya revisé el documento de continuidad, recuperé el contexto de nuestro trabajo anterior y analicé la última investigación de Neon.

**Mi dictamen: vamos bien en la visión del producto, pero todavía no estamos listos para aprobar el nuevo plan de desarrollo.**

Neon acertó en la dirección de las nuevas integraciones, pero sigue trabajando con información incompleta y ha cometido un error conceptual importante sobre C3-S.

No necesitamos reinventar QAP. Necesitamos recuperar el camino hacia un producto funcional sin perder las garantías que tanto trabajo nos ha costado definir.

## 1\. Estado actual del proyecto

| Componente | Estado |
|--------|--------|
| Visión general de QAP | (Definida) |
| Memoria autónoma v3.1 | (Congelada · 8.6/10) |
| HOST + DETERMINISTIC | (Ratificado) |
| Fases 0A y 0B | (Superadas según reportes) |
| C3 original | (NO-GO) |
| Instrumentos C3-S | (Defectos críticos) |
| UTCP | (Propuesta técnica) |
| Mobile híbrido | (Propuesta técnica) |
| Repositorio instalador | (Propuesta técnica) |
| Autonomía integral | Pendiente de demostrar |
| Implementación nueva | No autorizada |

La arquitectura de memoria no necesita otra revisión integral por ahora. Los resultados experimentales favorables tampoco demuestran todavía que QAP funcione autónomamente de principio a fin.

## 2\. Qué está bien y qué está mal en la investigación de Neon

| Propuesta | Mi dictamen |
|--------|--------|
| Un único MCP expuesto al HOST | De acuerdo. |
| UTCP como motor interno de invocación | De acuerdo, sujeto a validación técnica. |
| Generación autónoma de contratos UTCP | Correcto. Es una capacidad que queremos. |
| ADB + ARTEMIS | Buena dirección, pendiente de comprobar. |
| Repositorio instalador independiente | Recomendable. |
| Memoria compartida entre modalidades | Indispensable. |
| Desarrollo mediante cortes funcionales | De acuerdo. |
| Modificar anticipadamente SQLite y sus interfaces | Prematuro. |
| Clasificar C3-S como aislamiento del SO | Incorrecto. |
| Dejar las garantías de seguridad para la última etapa | Inaceptable. |

### El error más importante

Neon confunde C3-S con un mecanismo de aislamiento del sistema operativo.

**C3-S existe para que QAP pueda determinar qué comportamiento es correcto y acreditarlo como requisito verificable**, no para aislar procesos externos.

El contrato original confirma expresamente esto. fileciteturn1file3

Podemos aplazar C3-S como mecanismo especializado de acreditación, pero no podemos aplazar la necesidad de distinguir entre un comportamiento observado y uno correcto.

De lo contrario, construiremos una herramienta que automatiza acciones, pero que no necesariamente sabe realizar QA.

## 3\. La dirección que recomiendo

**HOST**

Codex · Claude Code · Antigravity · Otros

Orquestador

Chalán

# QAP

Único servidor MCP

---

Memoria autónoma

Políticas y permisos

Planificación y casos

Acreditación

Evidencias

Veredictos

**Web**

Playwright

**API y herramientas**

UTCP

**Mobile**

ADB + ARTEMIS

**Documentos**

PDF y Excel

**Repositorio instalador**

Dependencias · Skills · Agentes · Hooks · Configuración

Dirección conceptual propuesta, no una arquitectura nueva ni implementación autorizada.

La idea es que QAP sea el sistema inteligente de QA y que las demás tecnologías sean sus instrumentos de trabajo.

No quiero que construyamos cuatro herramientas independientes ni que reinventemos motores de automatización que ya existen.

## 4\. Qué debemos hacer con C3-S

Recomiendo separar el desarrollo en dos carriles\:

**Carril A — Producto**

Descubrimiento, planificación, memoria, ejecución, evidencias y reportes funcionales.

---

Objetivo: disponer de una herramienta utilizable progresivamente.

**Carril B — Acreditación**

C3-S, oráculos independientes, equivalencia semántica y confiabilidad experimental.

---

Objetivo: ampliar las capacidades que QAP puede acreditar autónomamente.

Esto no significa reducir los requisitos originales, sino evitar que una hipótesis experimental bloquee capacidades que pueden funcionar independientemente.

Hay que demostrar qué partes son realmente independientes antes de autorizar ese desacoplamiento. Las garantías de seguridad, integridad de memoria y veredictos confiables siguen siendo obligatorias desde el principio.

## 5\. Recuperé parte de la documentación faltante

Encontré en nuestra biblioteca los siguientes documentos originales que Neon no había consultado\:

- Diseño de memoria autónoma v3\.1 congelado\. fileciteturn1file0
- Fase 0: contratos verificables y fixtures independientes\. fileciteturn1file1
- Contrato C3\-S, versión corregida después del dictamen de 8\.7/10\. fileciteturn1file3
- Diseño del plugin orquestador y chalán\. fileciteturn2file0

La auditoría completa de Claude se encontraba en `c3s-auditoria-adversarial`, y el paquete experimental en `Downloads\garbage`\.

No he recuperado directamente esos últimos artefactos ni reproducido sus pruebas. Tampoco he verificado nuevamente el código actual de `develop` o las afirmaciones técnicas externas de Neon.

## 6\. Siguiente encargo para Gemini Neon

No pondría todavía a Claude a realizar otra auditoría ni a Codex a implementar. Primero debemos obtener una propuesta de continuidad que considere toda la documentación.

Envíale este prompt a Neon junto con los documentos recuperados y la auditoría de Claude.

:::writing{variant="document" id="82614"}
# QAP — Encargo de dirección técnica ORQ-01

Continúa como investigador técnico principal de QAP bajo la dirección del Orquestador.

Tu investigación anterior es útil, pero no queda aprobada como plan de implementación porque se realizó sin consultar documentación fundamental del proyecto.

## Corrección obligatoria

C3-S no es un mecanismo de aislamiento del sistema operativo. Es una hipótesis de acreditación semántica autónoma desde fuentes estructuradas con autoridad normativa independiente.

Corrige todas las conclusiones afectadas por esta interpretación.

## Fuentes obligatorias

- Repositorio QAMCP, rama develop.
- Visión original y decisiones ratificadas.
- Memoria autónoma v3.1 congelada.
- Contratos y resultados de fase 0.
- Contrato C3-S en su última versión.
- Auditoría adversarial de Claude.
- Diseño del plugin orquestador/chalán.
- Tu investigación anterior sobre UTCP, ARTEMIS y distribución.

## Objetivo

Determinar cómo continuar el desarrollo de QAP para conseguir un producto funcional, profesional y verdaderamente autónomo, conservando las capacidades originales y evitando la parálisis por exceso de especificación.

Investiga y responde:

1. ¿Qué capacidades ya existen realmente en el código?
2. ¿Cuáles podemos reutilizar sin modificaciones importantes?
3. ¿Qué capacidades dependen estrictamente de C3-S y cuáles pueden desarrollarse independientemente?
4. ¿Qué garantías de memoria, seguridad, ejecución y veredictos son indispensables desde el primer corte funcional?
5. ¿Cómo integrar UTCP y mobile sin duplicar mecanismos existentes ni reabrir la arquitectura v3.1?
6. ¿Cuál es el menor corte vertical funcional que podemos construir para que Carlos comience a utilizar QAP en su trabajo real?
7. ¿Qué defectos de la auditoría de Claude son exclusivos del instrumental experimental y cuáles afectan potencialmente al núcleo?
8. ¿Qué debemos conservar, corregir, aplazar o descartar, y por qué?

Considera explícitamente la posibilidad de separar el desarrollo operativo del producto y la investigación experimental de acreditación, sin reducir las garantías originales.

No confundas ejecutar acciones autónomamente con realizar QA autónomamente.

## Entregable

Presenta un informe ejecutivo y técnico que contenga:

- Dictamen general.
- Estado real de las capacidades.
- Dependencias y bloqueos demostrados.
- Propuesta de desarrollo incremental.
- Primer entregable funcional concreto.
- Criterios verificables de aceptación.
- Decisiones que requieren autorización del propietario.
- Riesgos y afirmaciones todavía no verificadas.

Justifica cada conclusión importante mediante evidencia documental o referencias concretas al código.

No generes otra arquitectura integral. No abras memoria v3.2. No implementes, instales, ejecutes experimentos, modifiques el repositorio, deselles el destino financiero, reinicies contadores, reduzcas umbrales ni inicies 0D.

Si falta una fuente, identifícala expresamente y no inventes su contenido.

El propósito de este encargo es tomar una decisión de desarrollo, no producir otra ronda interminable de documentación.
:::

## 7\. Mi prioridad como Orquestador

Quiero que lleguemos cuanto antes al punto en que puedas decirle a un agente **«prueba este sistema»** y QAP haga trabajo útil, recuerde lo aprendido y pueda justificar sus resultados.

No necesitamos que todos los experimentos estén terminados para empezar a obtener utilidad, pero tampoco vamos a presentar automatización básica como autonomía real.

**Siguiente paso\:** Neon completa este encargo, nosotros confrontamos sus conclusiones con la auditoría existente de Claude y decidimos qué primera implementación autorizar a Codex.

Sin rediseñar nuevamente todo QAP.