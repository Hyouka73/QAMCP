# Plugin de QAP para Claude Code

Hablas con un orquestador. Él decide qué subagentes lanzar: uno explora, otro ejecuta y otro documenta. Cada uno se conecta a QAP con un rol fijo, y el servidor rechaza lo que ese rol no puede hacer. Para crear, modificar, borrar o enviar datos hace falta además tu permiso, que se pide con un formulario dentro del chat.

Es un esqueleto. Diseño y límites: `docs/vnext/ORQUESTADOR_ROLES_Y_PERMISOS.md`.

## Probarlo desde el repositorio

```powershell
pnpm install; pnpm build
claude --plugin-dir .\plugins\qap
```

## Si ya tenías QAP registrado

Ese registro no tiene rol. El plugin rechaza sus herramientas, pero conviene quitarlo. Este programa enseña los pasos sin cambiar nada:

```powershell
node .\plugins\qap\instalacion\cambiar-conexion.mjs --qap .\packages\cli\dist\entrypoint.js
```

Con `--aplicar` copia tu configuración, instala el plugin y retira el registro antiguo. Al terminar muestra la orden para volver atrás, que se ejecuta en una terminal fuera de Claude Code.

## Una conversación de prueba

Con la tienda de ejemplo, sin tocar ningún sistema real. En una terminal:

```powershell
node .\plugins\qap\pruebas\tienda-ejemplo.mjs
```

En otra, desde la raíz del repositorio, abre Claude Code con el plugin (la primera vez pide iniciar sesión):

```powershell
claude --plugin-dir .\plugins\qap
```

Escribe solo esto: «Prueba la pantalla de pedidos de http://127.0.0.1:4173. Usa una carpeta nueva para el proyecto». Debe explorar, guardar lo aprendido como «por confirmar», proponer la prueba y ejecutarla. Todas las preguntas salen en el chat.
