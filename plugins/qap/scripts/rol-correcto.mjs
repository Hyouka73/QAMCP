// Segunda barrera: cada subagente usa solo su conexión, la conversación principal solo la del orquestador, y nadie
// usa una conexión de QAP que no sea del plugin. La primera barrera, la que no depende de Claude Code, está en el servidor.
import { readFileSync } from 'node:fs';

const { tool_name: herramienta = '', agent_type: agente, agent_id: subagente } = JSON.parse(readFileSync(0, 'utf8'));
const rol = /^mcp__plugin_qap_(orquestador|explorador|ejecutor|documentador)__/.exec(herramienta)?.[1];
const correcto = rol === 'orquestador' ? !subagente : rol !== undefined && Boolean(subagente) && agente === `qap:${rol}`;

function otraConexion() {
  const nombre = /^mcp__([\w-]+)__qap_/.exec(herramienta)?.[1] ?? 'desconocida';
  const quitar = nombre.startsWith('plugin_') ? 'desinstalar el otro plugin que la trae'
    : nombre.startsWith('claude_ai_') ? 'desconectarla en la configuración de conectores de Claude'
      : `ejecutar «claude mcp remove ${nombre}»`;
  return `«${nombre}» es otra conexión de QAP y no aplica los permisos por rol, así que no se usa. Trabaja con la conexión de tu rol. ` +
    `Avisa a la persona de que existe y de cómo quitarla: ${quitar} y abrir una conversación nueva. No la quites sin que lo pida.`;
}

if (!correcto) {
  console.log(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: 'deny',
    permissionDecisionReason: rol === undefined ? otraConexion()
      : rol === 'orquestador' ? 'Solo la conversación principal usa la conexión del orquestador.' : `Lanza el subagente qap:${rol} para esto.`,
  } }));
}
