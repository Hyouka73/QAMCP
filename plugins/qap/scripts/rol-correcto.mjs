// Segunda barrera: cada subagente usa solo su conexión, y la conversación principal solo la del orquestador.
// La primera barrera, la que no depende de Claude Code, está en el servidor.
import { readFileSync } from 'node:fs';

const { tool_name: herramienta = '', agent_type: agente, agent_id: subagente } = JSON.parse(readFileSync(0, 'utf8'));
const rol = /^mcp__plugin_qap_(orquestador|explorador|ejecutor|documentador)__/.exec(herramienta)?.[1];
const correcto = rol === 'orquestador' ? !subagente : rol !== undefined && Boolean(subagente) && agente === `qap:${rol}`;
if (!correcto) {
  console.log(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: 'deny',
    permissionDecisionReason: rol === 'orquestador' ? 'Solo la conversación principal usa la conexión del orquestador.' : `Lanza el subagente qap:${rol} para esto.`,
  } }));
}
