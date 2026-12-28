# Plugin de QAP para Claude Code

Hablas con un orquestador. Él decide qué subagentes lanzar: uno explora, otro ejecuta y otro documenta. Cada uno se conecta a QAP con un rol fijo, y el servidor rechaza lo que ese rol no puede hacer. Para crear, modificar, borrar o enviar datos hace falta además tu permiso, que se pide con un formulario dentro del chat.

Es un esqueleto. Diseño y límites: `docs/vnext/ORQUESTADOR_ROLES_Y_PERMISOS.md`.

## Probarlo desde el repositorio

```powershell
pnpm install; pnpm build
claude --plugin-dir .\plugins\qap
```

Antes, quita el registro anterior de QAP (`claude mcp remove qap -s user`): ese servidor no tiene rol y no aplica estos límites.
