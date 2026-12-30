import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ROLE_INSTRUCTIONS } from '../roles/policy.js';

const PLUGIN = resolve(fileURLToPath(new URL('../../../../plugins/qap', import.meta.url)));
const { hooks } = JSON.parse(readFileSync(join(PLUGIN, 'hooks/hooks.json'), 'utf8')) as { hooks: { PreToolUse: Array<{ matcher: string }> } };
const matcher = new RegExp(`^(?:${hooks.PreToolUse[0].matcher})$`);

/** Devuelve el motivo del rechazo, o undefined si la llamada pasa. */
function guard(tool_name: string, agent?: string): string | undefined {
  if (!matcher.test(tool_name)) return undefined;
  const { stdout, status } = spawnSync(process.execPath, [join(PLUGIN, 'scripts/rol-correcto.mjs')],
    { input: JSON.stringify({ tool_name, ...(agent ? { agent_id: 'a1', agent_type: agent } : {}) }), encoding: 'utf8', windowsHide: true });
  expect(status).toBe(0);
  if (!stdout.trim()) return undefined;
  const { permissionDecision, permissionDecisionReason } = (JSON.parse(stdout) as { hookSpecificOutput: Record<string, string> }).hookSpecificOutput;
  expect(permissionDecision).toBe('deny');
  return permissionDecisionReason;
}

describe('El plugin solo deja usar la conexión de cada rol', () => {
  it.each([['mcp__qap__qap_project', undefined], ['mcp__qap__qap_prune', 'qap:ejecutor'], ['mcp__mi-qap__qap_start', undefined], ['mcp__mi__qap__qap_start', undefined]])(
    'rechaza %s y explica cómo quitarla', (tool, agent) => {
      const name = tool.replace(/^mcp__/, '').replace(/__qap_[a-z]+$/, '');
      expect(guard(tool, agent)).toContain(`claude mcp remove ${name}»`);
    });

  it('explica lo que toca cuando la trae otro plugin o un conector', () => {
    expect(guard('mcp__plugin_otro_qap__qap_status')).toContain('desinstalar el otro plugin');
    expect(guard('mcp__claude_ai_QAP__qap_status')).toContain('conectores de Claude');
  });

  it('deja pasar a cada rol por su conexión y no toca otras herramientas', () => {
    expect(guard('mcp__plugin_qap_orquestador__qap_project')).toBeUndefined();
    expect(guard('mcp__plugin_qap_ejecutor__qap_test', 'qap:ejecutor')).toBeUndefined();
    expect(guard('mcp__plugin_qap_ejecutor__qap_test')).toContain('qap:ejecutor');
    expect(guard('mcp__plugin_qap_orquestador__qap_project', 'qap:explorador')).toContain('conversación principal');
    expect(guard('mcp__github__get_issue')).toBeUndefined();
    expect(guard('Bash')).toBeUndefined();
  });

  it('el orquestador elige las secciones y el explorador las abre con su motivo', () => {
    const text = (path: string) => readFileSync(join(PLUGIN, path), 'utf8');
    const skill = text('skills/qa/SKILL.md');
    const explorer = text('agents/explorador.md');
    for (const term of ['enlaces_anotados', 'choice_pending', 'motivo', 'aviso_cobertura', 'qap:explorador']) expect(skill).toContain(term);
    for (const term of ['visit: [{ path, reason }]', 'inventario-provisional', 'choice_pending', 'seleccion', 'address_not_noted']) expect(explorer).toContain(term);
    expect(ROLE_INSTRUCTIONS.orquestador).toContain('elige tú las secciones');
    expect(ROLE_INSTRUCTIONS.explorador).toContain('visit: [{ path, reason }]');
  });
});
