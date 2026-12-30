/**
 * QAP Session Gap Report Generator (E3)
 *
 * Función 100 % pura y determinista para generar el reporte de brechas
 * al cerrar una sesión de trabajo (WORKING -> WRAP_UP).
 *
 * Ubicado en @qap/engine sin dependencias de I/O.
 */

import type { RuleEntry, CategoryWaiver, ModuleStateInfo } from '@qap/shared';
import { isValidRoleName, redactSensitiveTexts } from '@qap/shared';

import { ProcessingBudget, type ProcessingOptions } from './processing-budget.js';

export interface SessionGapReportParams {
  sessionId: string;
  startedAt: string;
  closedAt: string;
  projectContext?: {
    objective?: string;
    roles?: Array<{ name: string; description?: string } | string>;
    critical_flows?: Array<{ name: string; description?: string } | string>;
  } | null;
  plan: Array<{ module: string; path: string; priority: string; status: string; flujos?: string[] }>;
  modules: Record<string, ModuleStateInfo & { accepted_gaps?: { accepted?: boolean; reason?: string; sustantivas?: number; total_aplicables?: number; accepted_at?: string } }>;
  moduleRules: Record<string, { rules?: RuleEntry[]; category_waivers?: CategoryWaiver[] }>;
  profiles?: Array<{ id: string; role?: string; verified?: boolean }>;
  discoveredRoutes?: string[];
}

export interface SessionGapSummary {
  flujos_cubiertos: number;
  flujos_totales: number;
  roles_verificados: number;
  roles_totales: number;
  modulos_cerrados: number;
  modulos_totales: number;
  cobertura_alcance: string;
}

const STAGE = 'informe de brechas';
const normalizeName = (name: string): string => name.trim().toLowerCase();

/** Nombres de flujo cubiertos: los de los módulos del plan con reglas y los que esos módulos declaran. */
function coveredFlowNames({ plan, moduleRules }: SessionGapReportParams, budget: ProcessingBudget): Set<string> {
  const names = new Set<string>();
  for (const item of plan) {
    budget.addItems(1, STAGE);
    if (!moduleRules[item.module]?.rules?.length) continue;
    names.add(normalizeName(item.module));
    if (!Array.isArray(item.flujos)) continue;
    budget.addItems(item.flujos.length, STAGE);
    for (const flow of item.flujos) names.add(normalizeName(flow));
  }
  return names;
}

/** Roles e identificadores de los perfiles con sesión verificada. */
function verifiedRoleNames({ profiles }: SessionGapReportParams, budget: ProcessingBudget): Set<string> {
  const names = new Set<string>();
  for (const profile of profiles || []) {
    budget.addItems(1, STAGE);
    if (profile.verified !== true) continue;
    if (profile.role) names.add(normalizeName(profile.role));
    if (profile.id) names.add(normalizeName(profile.id));
  }
  return names;
}

export function computeSessionGapSummary(
  params: SessionGapReportParams,
  { budget = new ProcessingBudget() }: ProcessingOptions = {}
): SessionGapSummary {
  const declaredFlows = (params.projectContext?.critical_flows || [])
    .map((f) => (typeof f === 'string' ? f : f.name))
    .filter(Boolean);
  const totalFlows = declaredFlows.length;

  budget.addItems(totalFlows, STAGE);
  const coveredNames = totalFlows > 0 ? coveredFlowNames(params, budget) : new Set<string>();
  const coveredFlowsSet = new Set(declaredFlows.filter((f) => coveredNames.has(normalizeName(f))));

  const declaredRoles = (params.projectContext?.roles || [])
    .map((r) => (typeof r === 'string' ? r : r.name))
    .filter((r) => isValidRoleName(r));
  const totalRoles = declaredRoles.length;

  budget.addItems(totalRoles, STAGE);
  const verifiedNames = totalRoles > 0 ? verifiedRoleNames(params, budget) : new Set<string>();
  const verifiedRolesSet = new Set(declaredRoles.filter((r) => verifiedNames.has(normalizeName(r))));

  const closedModulesCount = params.plan.filter(
    (p) => params.modules[p.module]?.state === 'closed' || params.modules[p.module]?.state === 'waived'
  ).length;

  return {
    flujos_cubiertos: coveredFlowsSet.size,
    flujos_totales: totalFlows,
    roles_verificados: verifiedRolesSet.size,
    roles_totales: totalRoles,
    modulos_cerrados: closedModulesCount,
    modulos_totales: params.plan.length,
    cobertura_alcance: `Cobertura del alcance declarado: ${coveredFlowsSet.size} de ${totalFlows} flujos, ${verifiedRolesSet.size} de ${totalRoles} roles`,
  };
}

export function generateSessionGapReport(
  params: SessionGapReportParams,
  { budget = new ProcessingBudget() }: ProcessingOptions = {}
): string {
  // Los textos proceden de documentos y de la memoria del proyecto. El resumen solo cuenta: usa los originales.
  const { sessionId, startedAt, closedAt, projectContext, plan, modules, moduleRules, discoveredRoutes } = redactSensitiveTexts(params);

  const summary = computeSessionGapSummary(params, { budget });
  const lines: string[] = [];
  const add = (line: string): void => {
    budget.addItems(1, STAGE);
    budget.addCharacters(line.length, STAGE);
    lines.push(line);
  };

  add(`# Reporte de Brechas de Calidad - Sesión: ${sessionId}`);
  add('');
  add(`## ${summary.cobertura_alcance}`);
  add('');
  add('## Información de la Sesión');
  add(`- **ID de Sesión**: ${sessionId}`);
  add(`- **Inicio**: ${startedAt}`);
  add(`- **Cierre**: ${closedAt}`);
  add(`- **Cobertura del Alcance**: ${summary.cobertura_alcance}`);
  add('');

  add('## Contexto de Negocio');
  add(`- **Objetivo**: ${projectContext?.objective || 'No especificado'}`);

  add('- **Roles de Usuario**:');
  const roles = (projectContext?.roles || []).filter((r) => isValidRoleName(typeof r === 'string' ? r : r.name));
  if (roles.length === 0) {
    add('  - (No declarados)');
  } else {
    for (const r of roles) {
      const rName = typeof r === 'string' ? r : r.name;
      const rDesc = typeof r === 'object' && r.description ? ` - ${r.description}` : '';
      add(`  - ${rName}${rDesc}`);
    }
  }

  add('- **Flujos Críticos**:');
  const flows = projectContext?.critical_flows || [];
  if (flows.length === 0) {
    add('  - (No declarados)');
  } else {
    for (const f of flows) {
      const fName = typeof f === 'string' ? f : f.name;
      const fDesc = typeof f === 'object' && f.description ? ` - ${f.description}` : '';
      add(`  - ${fName}${fDesc}`);
    }
  }
  add('');

  add('## Resumen por Módulo');

  const waivedModulesList: Array<{ module: string; reason: string }> = [];
  const allWaiversList: Array<{ module: string; category: string; reason: string }> = [];
  const allDeferredRules: Array<{ module: string; id: string; description: string; category?: string }> = [];
  const nonUserConfirmedRules: Array<{ module: string; id: string; description: string; source: string; category?: string }> = [];
  const agentRulesList: Array<{ module: string; id: string; description: string; category?: string }> = [];

  for (const item of plan) {
    const modName = item.module;
    const modInfo = modules[modName];
    const modState = modInfo?.state || 'desconocido';
    const rulesData = moduleRules[modName] || {};
    const rules = rulesData.rules || [];
    const waivers = rulesData.category_waivers || [];

    if (modState === 'waived') {
      waivedModulesList.push({
        module: modName,
        reason: modInfo?.waived_reason || 'Sin justificación',
      });
    }

    for (const w of waivers) {
      allWaiversList.push({
        module: modName,
        category: w.category,
        reason: w.reason,
      });
    }

    budget.addItems(rules.length + waivers.length, STAGE);
    const rulesByStatus: Record<string, number> = {
      confirmed: 0,
      rejected: 0,
      deferred: 0,
      inferred: 0,
    };

    const rulesBySource: Record<string, number> = {
      user: 0,
      user_text: 0,
      user_confirmed: 0,
      dom: 0,
      prd: 0,
      agent: 0,
    };

    for (const r of rules) {
      const s = r.status || 'inferred';
      rulesByStatus[s] = (rulesByStatus[s] || 0) + 1;

      const src = r.source || 'dom';
      rulesBySource[src] = (rulesBySource[src] || 0) + 1;

      if (r.status === 'deferred') {
        allDeferredRules.push({
          module: modName,
          id: r.id,
          description: r.description,
          category: r.category,
        });
      }

      if (r.status === 'confirmed' && (r.source === 'dom' || r.source === 'prd')) {
        nonUserConfirmedRules.push({
          module: modName,
          id: r.id,
          description: r.description,
          source: r.source,
          category: r.category,
        });
      }

      if (r.source === 'agent') {
        agentRulesList.push({
          module: modName,
          id: r.id,
          description: r.description,
          category: r.category,
        });
      }
    }

    add(`### Módulo: ${modName}`);
    add(`- **Ruta**: ${item.path} (Prioridad: ${item.priority})`);
    add(
      `- **Estado final**: ${modState}${
        modState === 'waived' && modInfo?.waived_reason ? ` (Razón: ${modInfo.waived_reason})` : ''
      }`
    );
    add('- **Reglas por Status**:');
    add(`  - confirmed: ${rulesByStatus.confirmed}`);
    add(`  - rejected: ${rulesByStatus.rejected}`);
    add(`  - deferred: ${rulesByStatus.deferred}`);
    add(`  - inferred: ${rulesByStatus.inferred}`);
    add('- **Reglas por Source**:');
    add(`  - user: ${rulesBySource.user + rulesBySource.user_text + rulesBySource.user_confirmed}`);
    add(`  - dom: ${rulesBySource.dom}`);
    add(`  - prd: ${rulesBySource.prd}`);
    if (rulesBySource.agent > 0) {
      add(`  - agent: ${rulesBySource.agent}`);
    }

    add('- **Waivers de Categoría**:');
    if (waivers.length === 0) {
      add('  - (Sin waivers)');
    } else {
      for (const w of waivers) {
        add(`  - [${w.category}] ${w.reason}`);
      }
    }

    add('- **Reglas Pospuestas (Deferred)**:');
    const modDeferred = rules.filter((r) => r.status === 'deferred');
    if (modDeferred.length === 0) {
      add('  - (Sin reglas pospuestas)');
    } else {
      for (const d of modDeferred) {
        add(`  - [${d.id}] ${d.description}`);
      }
    }
    add('');
  }

  add('## Brechas');

  // 1. Módulos Renunciados
  add('### 1. Módulos Renunciados (Waived)');
  if (waivedModulesList.length === 0) {
    add('- (Sin módulos renunciados)');
  } else {
    for (const w of waivedModulesList) {
      add(`- **${w.module}**: ${w.reason}`);
    }
  }
  add('');

  // 2. Waivers de Categoría
  add('### 2. Waivers de Categoría Declarados');
  if (allWaiversList.length === 0) {
    add('- (Sin waivers declarados)');
  } else {
    for (const w of allWaiversList) {
      add(`- **${w.module}** [${w.category}]: ${w.reason}`);
    }
  }
  add('');

  // 3. Reglas Pospuestas
  add('### 3. Reglas Pospuestas (Deferred)');
  if (allDeferredRules.length === 0) {
    add('- (Sin reglas pospuestas)');
  } else {
    for (const d of allDeferredRules) {
      add(`- **${d.module}** [${d.id}]: ${d.description}`);
    }
  }
  add('');

  // 4. Reglas Confirmadas sin validación
  add('### 4. Reglas Confirmadas Sin Validación de Usuario (Solo DOM/PRD)');
  if (nonUserConfirmedRules.length === 0) {
    add('- (Sin reglas automáticas confirmadas)');
  } else {
    for (const r of nonUserConfirmedRules) {
      add(`- **${r.module}** [${r.id}] (Fuente: ${r.source}): ${r.description}`);
    }
  }
  add('');

  // 5. Flujos críticos sin módulo ni reglas
  add('### 5. Flujos Críticos Declarados Sin Módulo ni Reglas Asociados');
  const declaredFlowsList = (projectContext?.critical_flows || [])
    .map((f) => (typeof f === 'string' ? f : f.name))
    .filter(Boolean);
  const coveredNames = declaredFlowsList.length > 0 ? coveredFlowNames(params, budget) : new Set<string>();
  const uncoveredFlowsList = declaredFlowsList.filter((f) => !coveredNames.has(normalizeName(f)));

  if (uncoveredFlowsList.length === 0) {
    add('- Todos los flujos declarados cuentan con módulo y reglas asociados');
  } else {
    for (const uf of uncoveredFlowsList) {
      add(`- **${uf}**: Flujo crítico declarado sin módulo ni reglas asociados en esta sesión`);
    }
  }
  add('');

  // 6. Roles declarados sin perfil verificado
  add('### 6. Roles Declarados Sin Perfil Verificado');
  const declaredRolesList = (projectContext?.roles || [])
    .map((r) => (typeof r === 'string' ? r : r.name))
    .filter((r) => isValidRoleName(r));
  const verifiedNames = declaredRolesList.length > 0 ? verifiedRoleNames(params, budget) : new Set<string>();
  const unverifiedRolesList = declaredRolesList.filter((r) => !verifiedNames.has(normalizeName(r)));

  if (unverifiedRolesList.length === 0) {
    add('- Todos los roles declarados cuentan con perfil verificado');
  } else {
    for (const ur of unverifiedRolesList) {
      add(`- **${ur}**: Rol declarado en el contexto sin perfil de autenticación verificado`);
    }
  }
  add('');

  // 7. Módulos del plan sin cerrar
  add('### 7. Módulos del Plan Sin Cerrar');
  const unclosedModules = plan.filter(
    (p) => modules[p.module]?.state !== 'closed' && modules[p.module]?.state !== 'waived'
  );
  if (unclosedModules.length === 0) {
    add('- Todos los módulos planificados están cerrados o renunciados formalmente');
  } else {
    for (const um of unclosedModules) {
      add(`- **${um.module}**: Estado actual '${modules[um.module]?.state || 'planned'}' en ruta '${um.path}'`);
    }
  }
  add('');

  // 8. Rutas detectadas fuera del plan
  add('### 8. Rutas Detectadas Fuera del Plan');
  const planPaths = new Set(plan.map((p) => p.path));
  const routesOutside = (discoveredRoutes || []).filter((r) => r && !planPaths.has(r));
  if (routesOutside.length === 0) {
    add('- Todas las rutas detectadas forman parte del plan de sesión');
  } else {
    for (const ro of routesOutside) {
      add(`- Ruta fuera del plan: ${ro}`);
    }
  }
  add('');

  // 9. Módulos cerrados con brechas aceptadas
  add('### 9. Módulos Cerrados con Brechas Aceptadas');
  const acceptedGapsList = Object.entries(modules).filter(
    ([, m]) => m?.accepted_gaps?.accepted === true
  );
  if (acceptedGapsList.length === 0) {
    add('- Ningún módulo fue cerrado con brechas aceptadas');
  } else {
    for (const [mName, mInfo] of acceptedGapsList) {
      const ag = mInfo.accepted_gaps!;
      add(`- **${mName}**: Justificación: "${ag.reason}" (${ag.sustantivas ?? 0} de ${ag.total_aplicables ?? 0} categorías sustantivas)`);
    }
  }
  add('');

  // 10. Reglas con source agent
  add('### 10. Reglas con Procedencia de Agente (Source: agent)');
  if (agentRulesList.length === 0) {
    add('- No existen reglas inferidas por el agente sin validación de usuario');
  } else {
    for (const ar of agentRulesList) {
      add(`- **${ar.module}** [${ar.id}]: ${ar.description}`);
    }
  }
  add('');

  return lines.join('\n');
}
