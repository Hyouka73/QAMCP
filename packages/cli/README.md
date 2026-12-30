# @hyouka73/qap-cli

CLI y servidor MCP de QA Agent Platform (QAP): documenta los módulos de una aplicación, planifica sus pruebas, las ejecuta y genera los reportes.

Si vienes de la 2.1.2, lee antes la [guía de migración a 3.0.0](https://github.com/Hyouka73/QAMCP/blob/main/packages/cli/docs/migracion-3.0.0.md): hay cambios incompatibles.

## Requisitos

- Node.js 22.16.0 o posterior. En Windows se recomienda la 24.16.0 o posterior (en la rama 26, la 26.1.0): las anteriores, y toda la rama 22 hasta hoy, tienen un defecto que de vez en cuando cierra QAP al conectarse a una aplicación.
- Chromium de Playwright, solo para explorar y ejecutar pruebas en el navegador: `npx playwright-core@1.63.0 install chromium`.
- Windows con escritorio para `qap clean`, `qap reset` y `qap auth set-secret`, que piden la confirmación o la contraseña en un diálogo de Windows. En otros sistemas, de `clean` y `reset` solo funciona `--preview`.

## Instalación

```bash
npm install -g @hyouka73/qap-cli
qap --version
```

## Primeros pasos

Desde la carpeta del proyecto que quieres probar:

```bash
qap init          # crea .qa/
qap status        # estado del proyecto; exige que la carpeta esté autorizada
qap mcp register  # registra el servidor MCP en Claude Code, Antigravity, Cursor y Claude Desktop
```

`qap mcp register --client <cliente>` lo registra solo en uno, y `--dry-run` muestra la entrada sin escribirla. La entrada fija la versión del CLI que la crea: **después de actualizar el CLI, vuelve a ejecutar `qap mcp register` en cada proyecto**. Actualiza la entrada en su sitio y conserva lo que le hayas añadido, como `env`.

### Autorizar una carpeta

QAP solo trabaja en carpetas autorizadas en el equipo. En Windows con escritorio, `qap status` abre el diálogo de autorización. En los demás casos termina con código 69 y muestra el comando para autorizarla, que también puedes ejecutar por adelantado, por ejemplo en integración continua:

```bash
node "$(npm root -g)/@hyouka73/qap-cli/dist/assets/scripts/qap-authorize-workspace.mjs" "<ruta-absoluta-del-proyecto>"
```

Con `QAP_DISABLE_INTERACTIVE_AUTH=1` nunca se abre un diálogo de autorización.

## Comandos

| Comando | Qué hace |
|---|---|
| `init` | Crea `.qa/` en el proyecto |
| `status [módulo]` | Muestra el estado del proyecto o de un módulo |
| `discover [módulo]` | Documenta un módulo sin navegar. Para navegar, usa la herramienta MCP `qap_discover` |
| `context`, `search` | Muestran el contexto de un módulo y buscan selectores |
| `plan <módulo>` | Genera los casos de prueba y el plan |
| `test`, `run` | Ejecutan el plan vigente |
| `update`, `rollback` | Actualizan un módulo o lo restauran desde un respaldo |
| `report`, `serve` | Generan reportes o abren el visor local |
| `prune` | Elimina corridas y artefactos caducados |
| `auth` | Gestiona los perfiles de autenticación |
| `config`, `validate`, `flow`, `runtime reindex` | Configuración, validación de definiciones, consulta de flujos y reconstrucción del índice |
| `clean`, `reset` | Restablecen el proyecto, con confirmación en un diálogo de Windows |
| `mcp`, `mcp register` | Inician el servidor MCP o lo registran en un cliente |

`qap <comando> --help` muestra las opciones de cada uno.

### Visor local

`qap serve` y `qap report --serve` exigen la variable `QAP_VIEWER_ACCESS_TOKEN`, de 32 a 128 letras, números, guiones o guiones bajos. Puedes generar un valor así:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Abre `http://127.0.0.1:9280` (con `localhost` responde 403) y entra con el usuario `qap` y ese token.

### Limpieza

`qap prune` elimina las corridas de 30 días o más, los videos de 7 y las trazas de 14, sin preguntar. No limita por cantidad ni toca `.qa/executions/`, salvo que indiques `--max-entries` o `--older-than-days`. `--dry-run` muestra lo que eliminaría.

## Más información

- [Cambios de cada versión](https://github.com/Hyouka73/QAMCP/blob/main/packages/cli/CHANGELOG.md)
- [Códigos de salida, límites y diferencias de cada comando](https://github.com/Hyouka73/QAMCP/blob/main/packages/cli/docs/mcp-unification.md)

## Licencia

MIT
