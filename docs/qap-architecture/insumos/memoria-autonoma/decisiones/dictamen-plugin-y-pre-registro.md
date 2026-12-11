# Dictamen — QAP Plugin y pre-registro

Diseño orquestador + chalán

# 9.0/10

Pre-registro

# 9.5/10

---

## DIRECCIÓN DE PRODUCTO APROBADA

No requiere modificar la arquitectura v3.1. Sí requiere precisar la separación de responsabilidades antes de experimentar.

## 1\. Así debería funcionar QAP

```svg
<svg viewBox="0 0 340 330" width="100%" xmlns="http://www.w3.org/2000/svg"><rect x="95" y="5" width="150" height="45" rx="8" fill="#64748b13" stroke="#888" /><text x="170" y="23" text-anchor="middle" font-size="12" font-weight="600" fill="currentColor">Usuario</text><text x="170" y="38" text-anchor="middle" font-size="10" fill="currentColor">Objetivos y restricciones</text><path d="M170 50 V73 m-4 -5 l4 5 4 -5" stroke="currentColor" fill="none" /><rect x="65" y="75" width="210" height="54" rx="8" fill="#3b82f615" stroke="#3b82f6" /><text x="170" y="94" text-anchor="middle" font-size="13" font-weight="600" fill="currentColor">Orquestador</text><text x="170" y="108" text-anchor="middle" font-size="10" fill="currentColor">Modelo potente</text><text x="170" y="120" text-anchor="middle" font-size="10" fill="currentColor">Comprende, planifica y resuelve</text><path d="M115 129 V162 m-4 -5 l4 5 4 -5 M225 162 V129 m-4 5 l4 -5 4 5" stroke="currentColor" fill="none" /><text x="80" y="148" font-size="9" fill="currentColor">Plan</text><text x="233" y="148" font-size="9" fill="currentColor">Escalación</text><rect x="65" y="164" width="210" height="54" rx="8" fill="#d9770615" stroke="#d97706" /><text x="170" y="183" text-anchor="middle" font-size="13" font-weight="600" fill="currentColor">Chalán</text><text x="170" y="197" text-anchor="middle" font-size="10" fill="currentColor">Modelo económico + skills</text><text x="170" y="209" text-anchor="middle" font-size="10" fill="currentColor">Ejecuta y recopila evidencia</text><path d="M170 218 V248 m-4 -5 l4 5 4 -5 M65 102 H20 V278 H37 M275 191 H320 V278 H303" stroke="currentColor" opacity=".65" fill="none" /><rect x="40" y="250" width="260" height="73" rx="8" fill="#16a34a12" stroke="#16a34a" /><text x="170" y="270" font-size="13" font-weight="600" fill="currentColor" text-anchor="middle">Servidor MCP de QAP</text><text x="170" y="286" font-size="10" fill="currentColor" text-anchor="middle">Memoria compartida y persistente</text><text x="170" y="299" font-size="10" fill="currentColor" text-anchor="middle">Permisos, políticas y verificación</text><text x="170" y="312" font-size="10" fill="currentColor" text-anchor="middle">Evaluación objetiva de resultados</text></svg>
```

La separación propuesta es correcta: utilizar inteligencia costosa para tomar decisiones y modelos económicos para ejecutar tareas delimitadas. Ninguno de los dos controla directamente la verdad almacenada en memoria ni los veredictos. fileciteturn5file0L61-L78

## 2\. Lo que corregiría del plugin

| Problema | Corrección |
|--------|--------|
| Orquestador revisando cada resultado | Que intervenga ante excepciones, no rutinariamente. |
| Chalán ejecutando pasos deterministas | Si un paso puede ejecutarse mediante código sin IA, no gastar tokens en él. |
| Hooks dependientes del host | Las restricciones obligatorias deben imponerse en el servidor y en la vía real de ejecución, aunque el host no tenga hooks. |
| Cambio de rol en una misma sesión | No considerarlo aislamiento de seguridad. El servidor debe verificar identidades y permisos efectivos. |
| Plan demasiado rígido | Permitir desviaciones operativas seguras y acotadas, sin modificar el objetivo, las prohibiciones ni el oráculo. |
| SQLite dentro del plugin | Separar los archivos instalados de los datos persistentes para que actualizar o reinstalar QAP no destruya su memoria. |

Especialmente importante: **el chalán no debe sustituir al motor determinista de ejecución. Debe complementarlo cuando se necesite inteligencia.**

## 3\. ¿Realmente ahorra dinero?

La fase 0 debería comparar tres modalidades sobre los mismos casos\:

Modalidad A

**Modelo potente**

Planea y ejecuta.

Modalidad B

**Orquestador + chalán**

División entre modelos.

Modalidad C

**Híbrida**

Modelos + ejecución determinista.

Medir coste por caso correctamente concluido, tiempo, errores, escalaciones, tokens y reutilización de memoria.

Mi hipótesis es que la modalidad C será la más eficiente, pero debemos demostrarlo. No asumir que dos agentes necesariamente son mejores o más económicos que uno.

## 4\. Estado del pre-registro

| Elemento | Estado |
|--------|--------|
| Enumeración de los 131 fixtures | Corregida |
| Umbrales experimentales | Definidos |
| Mínimos de campañas | Definidos |
| Hashes del paquete | Declarados |
| Semillas | Pendientes |
| Corpus independiente | Pendiente |
| Holdout sellado | Pendiente |
| Perfiles de destino | Pendientes |
| Firma y autorización | Pendientes |

Hay una contradicción que debemos corregir antes de firmar: la autorización de 0A está condicionada al cierre de pendientes que incluyen el hash de un prototipo que todavía no está autorizado a existir. fileciteturn5file1L98-L111fileciteturn5file1L147-L160

Cada requisito debe cerrarse antes de la etapa que lo necesita, sin alterar retrospectivamente los criterios de aceptación.

He revisado ambos documentos. No he vuelto a ejecutar el validador actualizado ni verificado los hashes declarados contra un nuevo ZIP.

## 5\. Siguiente instrucción para Jueves

:::writing{variant="chat_message" id="83621"}
Apruebo la dirección de producto de QAP como plugin con orquestador, chalán y servidor MCP.

Integra las siguientes precisiones:

- Priorizar ejecución determinista cuando no se necesite inteligencia.
- Reservar el chalán para tareas que realmente requieran un agente.
- Garantizar permisos y políticas desde el servidor, independientemente de los hooks del host.
- Separar la memoria persistente de los archivos instalados del plugin.
- Evitar que el orquestador y el usuario se conviertan en supervisores rutinarios.
- Incorporar una comparación experimental entre modelo único, orquestador + chalán y ejecución híbrida.

Corrige la dependencia circular del pre-registro, diferenciando los requisitos previos a 0A de los correspondientes a etapas posteriores.

No reabras la arquitectura v3.1 ni generes otro rediseño general. Presenta únicamente los cambios puntuales y los requisitos pendientes para autorizar 0A.

No modifiques todavía el núcleo productivo.
:::

**La visión final debería ser un sistema de QA autónomo que utiliza agentes, no un conjunto de agentes que intenta comportarse como un sistema de QA.** Esa diferencia es fundamental.