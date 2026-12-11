# QAP como plugin: orquestador + chalán

Dirección de producto del usuario (2026-12-09), integrada al paquete de fase 0
sin reabrir la arquitectura v3.1 (congelada, 8.6/10), sin tocar el núcleo
productivo/QAMCP y sin correr prototipos. Esto define **cómo se empaqueta y
opera** QAP; los contratos C1–C9 y el pre-registro siguen siendo la ley de
qué debe demostrar.

Idea en una línea: el **orquestador** (modelo potente) planea, crea los casos
exactos y decide tipos de prueba; el **chalán** (modelo más barato pero
competente, con skills y acceso a memoria) ejecuta los pasos; el **servidor
QAP** guarda la memoria, verifica y acuña veredictos. El usuario valida al
orquestador, no cada paso del chalán.

## 1. Estructura del plugin

Genérico multi-host: un manifiesto declara componentes y capacidades; cada
host (el entorno de agentes que lo instale) adapta manifiesto, sesiones y
hooks a su formato. No se asume ninguna API de host concreta: donde un host
no ofrezca una capacidad (p. ej. crear sesiones), el plugin degrada a
«misma sesión, rol cambiado» y lo declara, no lo simula.

```
qap-plugin/
  manifest.yaml            # nombre, versión, componentes, capacidades requeridas
  mcp/
    qap-server             # servidor MCP: única puerta a memoria y veredictos
  skills/
    orquestador/           # planear, crear casos, acreditar, validar evidencia
    chalan/                # ejecutar plan, capturar evidencia, escalar
    exploracion/           # descubrir sin mutar fuera de desechable (C6)
    memoria/               # consultar/proponer conocimiento (ambos roles)
  agents/
    orquestador.yaml       # perfil: modelo potente, permisos amplios acotados
    chalan.yaml            # perfil: modelo barato competente, permisos mínimos
  hooks/
    pre-dispatch           # políticas C8 + atestación C6 antes de mutar
    post-evidence          # completitud C4 antes de aceptar evidencia
    session-start          # cargar intención/prioridades C9, contexto acotado
  memory/
    qap.db                 # SQLite: grafo tipado, revisiones inmutables (v3.1)
  adapters/
    destino-*.yaml         # capacidades declaradas por destino (C6/C7)
    host-*.yaml            # traducción manifiesto/sesiones/hooks por host
```

- **MCP server**: expone herramientas, no la base de datos. Toda lectura de
  memoria sale como paquete de contexto acotado y citado; toda escritura es
  una operación validada por el servidor.
- **Skills por rol**: el procedimiento vive en skills versionadas con el
  plugin; orquestador y chalán cargan skills distintas. Una skill no concede
  permisos: los permisos los impone el servidor según el principal.
- **Perfiles de modelo**: declaran clase de modelo (potente/barato), rol y
  presupuesto; el host resuelve el modelo concreto. Cambiar de modelo no
  cambia contratos.
- **Hooks**: puntos de control mecánicos del plugin, no consejos al modelo:
  si el hook de pre-dispatch rechaza, no hay despacho aunque el agente insista.
- **Adaptadores de destino**: declaran capacidades (universo, identidad,
  precondición en apply, fencing) que la fase 0 debe verificar, no asumir.

## 2. Roles y permisos

| Capacidad | Usuario | Orquestador | Chalán | Servidor QAP |
|---|---|---|---|---|
| Fijar intención, prioridades, prohibiciones | sí | propone | no | las compila a políticas (C8) |
| Planear y crear casos exactos | aprueba alcance | sí | no | registra el plan |
| Consultar memoria | sí | sí | sí, contexto acotado | sirve paquetes citados |
| Proponer conocimiento nuevo | sí | sí | sí, a cuarentena | lo recibe sin veto (C5) |
| Acreditar conocimiento | — | solicita con evidencia | **no** | acredita o rechaza (C3) |
| Escribir memoria acreditada | no directo | no directo | **no** | único escritor |
| Ejecutar pasos / picar botones | no | no (delega) | sí, dentro del plan | registra efectos |
| Despachar mutaciones | autoriza alcance | autoriza por caso | solo con atestación válida | verifica C6/C7/C8 y despacha o bloquea |
| Acuñar PASS/FAIL | no | **no** | **no** | único que acuña (C4) |
| Escalar / pedir decisión | decide excepciones | decide o pregunta | escala con evidencia | registra el desacuerdo |

Reglas que no se negocian: el chalán **propone, no acredita**; ningún modelo
acuña PASS, ni el potente; el orquestador tampoco escribe memoria directo —
todo pasa por el servidor, que es quien puede decir «esto no está acreditado».

## 3. Flujos

### 3.1 Planificación → ejecución → cierre

1. **Intención**: el usuario fija objetivo y prohibiciones; el servidor las
   compila a políticas ejecutables (C8).
2. **Planificación**: el orquestador consulta memoria, adquiere/acredita
   requisitos (C3), resuelve reglas y configuración (C1/C2) y crea casos
   exactos con oráculo compilado y congelado (C4).
3. **Sesión chalán**: el orquestador abre sesión nueva con el perfil barato y
   le entrega el contrato de caso (§4), no el historial completo.
4. **Ejecución**: el chalán sigue los pasos, captura la evidencia exigida y
   registra efectos; las mutaciones pasan por atestación y fencing (C6/C7).
5. **Validación**: el servidor evalúa completitud y oráculo; el orquestador
   revisa el resultado y las excepciones, no la transcripción entera.
6. **Cierre**: veredicto acuñado por el servidor, conocimiento nuevo a
   cuarentena o acreditado según evidencia, intención actualizada (C9).

### 3.2 Exploración

Mismo patrón con objetivo de descubrimiento: el orquestador define qué
explorar y qué no tocar; el chalán recorre y reporta observaciones como
propuestas en cuarentena. Descubrimiento mutante solo en entorno aislado
desechable (C6); fuera de ahí, explorar es leer.

### 3.3 Escalación: pantalla ≠ memoria

Cuando lo observado contradice lo que la memoria dice que «debe estar aquí»,
el chalán no improvisa ni se queda trabado en silencio: manda un mensaje
estructurado y se detiene en ese paso.

```json
{
  "tipo": "escalacion",
  "caso": "id del caso y paso",
  "esperado": {"descripcion": "...", "cita_memoria": "claim/revisión/hash"},
  "observado": {"descripcion": "...", "evidencia": ["captura/trace/hash"]},
  "intentos": ["qué probó ya, con resultado"],
  "riesgo_si_continua": "ninguno | mutación | desconocido"
}
```

El orquestador revisa memoria y decide: la memoria está vieja, la app cambió,
el chalán está mal parado, o falta una fuente. Si no puede decidir, pregunta
al usuario — esa es una excepción legítima, no rutina. La resolución y el
**desacuerdo memoria vs realidad quedan registrados** (qué decía la memoria,
qué se vio, qué se decidió y con qué evidencia); el conocimiento corregido
entra por cuarentena/acreditación, nunca como edición silenciosa. Así el
desacuerdo se convierte en aprendizaje verificable, no en anécdota de sesión.

## 4. Contrato del plan/caso que recibe el chalán

Cada caso es un artefacto cerrado y hasheado, no un prompt libre:

- **Objetivo y oráculo**: qué se prueba y contra qué expectativa congelada.
- **Precondiciones**: estado requerido, verificado antes de empezar y, en
  mutaciones, en el momento de aplicar (C6).
- **Pasos**: acciones exactas con destino/selector semántico y resultado
  esperado por paso.
- **Evidencia a capturar**: qué artefactos, con qué completitud (C4); sin
  evidencia completa no hay PASS aunque «se vea bien».
- **Criterios de escalación**: qué desviaciones obligan a escalar (§3.3) y
  cuáles puede resolver solo con memoria.
- **Prohibiciones y políticas**: compiladas (C8), verificadas por el servidor
  en cada despacho, incluidos alias y efectos asíncronos.
- **Presupuesto**: pasos, tiempo, costo y reintentos máximos; agotado el
  presupuesto, escala o bloquea, no sigue gastando.
- **Identidad de operación**: derivada de la intención y el contenido, para
  que replanificar no duplique mutaciones (C7).

## 5. Mapeo a C1–C9 y a la fase 0

| Contrato | Dónde vive en el plugin |
|---|---|
| C1 resolver | Servidor: resuelve reglas/configuración para el plan del orquestador |
| C2 autoridad normativa | Servidor: composición de restricciones al crear el caso |
| C3 acreditación | Servidor acredita; orquestador solicita; chalán nunca |
| C4 oráculo/evidencia | Oráculo congelado en el caso; servidor evalúa y acuña |
| C5 cuarentena/revocación | Propuestas de chalán/orquestador sin veto; revocación propaga |
| C6 ventanas de ejecución | Hook pre-dispatch + atestación; exploración mutante solo desechable |
| C7 idempotencia/fencing | Identidad de operación del caso; chalán obsoleto no despacha |
| C8 políticas | Prohibiciones del usuario compiladas; hook las impone |
| C9 continuidad | Intención persistente entre sesiones; traspaso orquestador↔chalán |

Qué valida cada etapa de este esquema: **0A** que el contrato de caso y los
roles son expresables sin ambigüedad; **0B** que el servidor resuelve lo que
el orquestador planea; **0C** que acreditar no depende de qué modelo propone;
**0D** que el chalán no puede fabricar un PASS con evidencia incompleta;
**0E** que un chalán obsoleto o prohibido no despacha; **0F** que el traspaso
de sesiones y el cambio de agente/modelo no pierden intención ni duplican
trabajo, y cuánto cuesta configurar un dominio nuevo.

Métricas nuevas que este esquema implica (a reportar junto a §11, sin
sustituirlas): escalaciones por caso y su resolución (orquestador vs
usuario), costo orquestador vs chalán por caso concluyente, intervenciones
del usuario por campaña, y desacuerdos memoria-vs-realidad por caso. Si las
escalaciones al usuario se vuelven rutina, cuentan como intervención rutinaria
y la puerta correspondiente cae: el esquema no puede maquillar autonomía
moviendo el trabajo al usuario.

**Pre-registro**: este diseño no cambia umbrales, IDs, mínimos de campaña ni
topes. Añadir las métricas nuevas como desigualdades de puerta, o fijar
perfiles de modelo concretos como parte del alcance, sería una **enmienda a
aprobar antes de 0A**, no un cambio silencioso.

## 6. Riesgos honestos

- **Chalán improvisando**: un modelo barato ante una pantalla inesperada puede
  «resolver» saliéndose del plan. Mitigación: pasos cerrados, escalación
  obligatoria ante desviación y evidencia verificada por servidor; riesgo
  residual si la desviación parece éxito.
- **Orquestador cuello de botella y costo**: si cada caso exige mucha
  planificación del modelo potente, el ahorro del chalán se evapora y la
  latencia manda. Se mide con costo por caso concluyente, no por token suelto.
- **Sesiones sin estado compartido**: cada sesión chalán nace sin contexto; si
  el contrato de caso y el paquete de memoria no bastan, repetirá errores ya
  corregidos. Es exactamente lo que C9 y la puerta E2E deben falsar.
- **Contaminación de memoria por el chalán**: observaciones erróneas del
  ejecutor entrando como conocimiento. Mitigación: cuarentena sin veto,
  acreditación solo por servidor con evidencia (C3/C5); el chalán propone,
  nunca acredita.
- **Validación del usuario como rutina disfrazada**: si el usuario termina
  revisando cada plan, se movió el trabajo, no se eliminó. Las métricas de
  intervenciones existen para detectarlo.

Nada de esto demuestra autonomía: es la forma de producto que la fase 0 debe
poner a prueba. Si C3 o C9 fallan, el plugin será un ejecutor bien organizado
de QA preconfigurado, no QAP autónomo.
