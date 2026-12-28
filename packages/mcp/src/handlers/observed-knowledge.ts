import { createHash } from 'node:crypto';

import { isSubstantiveRuleText, normalizeSlug, type ServiceRequirementRecord } from '@qap/shared';

import type { QapApplicationService } from '../application/application-service.js';
import { sanitizeDossierText } from '../application/discovery-dossier.js';

/**
 * Lo que un agente aprendió de un módulo sin que nadie lo haya confirmado. Se guarda como requisito `inferred`
 * y sin alcance: ningún consumidor lo usa como resultado esperado, porque todos exigen `confirmed`.
 */
export const OBSERVED_STATUS = 'observado, por confirmar';
const PREFIX = 'OBS-';
const MAX_RULES = 50;
const MAX_TEXT = 600;

const SOURCES: Readonly<Record<string, ServiceRequirementRecord['source']>> = {
  dom: 'observed_dom', doc: 'ingested_doc', prd: 'ingested_doc', agent: 'agent_inferred',
};
const CATEGORIES: Readonly<Record<string, ServiceRequirementRecord['category']>> = {
  proposito: 'functional', actor: 'functional', campo: 'functional', accion: 'functional', error: 'functional',
  dato: 'business_rule', sensibilidad: 'security',
};
const ORIGIN: Readonly<Record<ServiceRequirementRecord['source'], string>> = {
  observed_dom: 'pantalla', spa_dom: 'pantalla', ingested_doc: 'documento', agent_inferred: 'deducción', user: 'persona',
};

/** «La clave es Abc123» o «PIN: 4821»: un secreto con su valor. Decir que la contraseña es obligatoria sí vale. */
const SECRET_VALUE =
  /(?:contraseñ[ao]|clave|password|passwd|pwd|pin|secreto?|token|api[ _-]?key)\b[^.;\n]{0,40}?(?:\bes\b|\bis\b|[:=])\s*["'«“]?(?=[^\s]*[\d!@#$%^&*])[^\s]{4,}/iu;
const PERSONAL_DATA = /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+|\b(?:\d[ -]?){10,}\b/gu;

type Rule = Record<string, unknown>;
const own = <T>(map: Readonly<Record<string, T>>, key: unknown): T | undefined =>
  typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : undefined;

/** Solo reglas declaradas como inferidas y de origen no humano. Todo lo demás sigue el camino anterior. */
export function isObservedRuleBatch(args: Rule): args is Rule & { rules: Rule[] } {
  return Array.isArray(args.rules) && args.rules.length > 0 && args.rules.every((rule: unknown) => {
    if (!rule || typeof rule !== 'object') return false;
    const { status, source, from_option, user_text } = rule as Rule;
    return status === 'inferred' && own(SOURCES, source) !== undefined && from_option === undefined && user_text === undefined;
  }) && args.category_waivers === undefined && args.propuesta_enunciado === undefined;
}

const project = (record: ServiceRequirementRecord) => ({
  id: record.requirement_id, texto: record.description, categoria: record.title.split(':', 1)[0], origen: ORIGIN[record.source],
  evidencia: record.risk_note ?? null, revision: record.revision, estado: OBSERVED_STATUS, actualizado: record.updated_at,
});

export function listObservedKnowledge(service: QapApplicationService, projectId: string, moduleKey: string) {
  return service.listServiceRequirements(projectId, moduleKey)
    .filter(record => record.requirement_id.startsWith(PREFIX) && record.validation_status === 'inferred').map(project);
}

export function saveObservedKnowledge(service: QapApplicationService, root: string, moduleName: string, rules: readonly Rule[]) {
  const blocked = (code: string, mensaje: string, extra: Rule = {}) => ({ status: 'blocked', code, persistence: 'not_attempted', mensaje, ...extra });
  const active = service.findActiveProjectByRoot(root);
  const key = normalizeSlug(moduleName);
  const module = active && service.resumeProject(active.project_id, { readOnly: true }).modules.find(item => item.key === key);
  if (!active || !module) return undefined;
  const revision = service.listDiscoveryRevisions(active.project_id, key)[0];
  // Decir «lo vi en pantalla» exige que QAP haya explorado de verdad este módulo.
  if (!revision && rules.some(rule => rule.source === 'dom')) return undefined;
  if (rules.length > MAX_RULES) return blocked('too_many_rules', `Guarda como máximo ${MAX_RULES} reglas por llamada.`);

  const prepared = [];
  for (const [index, rule] of rules.entries()) {
    const text = typeof rule.description === 'string' && rule.description.length <= MAX_TEXT
      ? sanitizeDossierText(rule.description, MAX_TEXT)?.replace(PERSONAL_DATA, '[DATO PERSONAL]') : undefined;
    const category = own(CATEGORIES, rule.category);
    if (text && (text === '[REDACTED]' || SECRET_VALUE.test(text))) {
      return blocked('sensitive_text_rejected', 'El texto parece contener un secreto. No se ha guardado nada.', { rule_index: index });
    }
    if (!text || !isSubstantiveRuleText(text) || !category) {
      return blocked('invalid_observed_rule', 'Cada regla necesita una categoría y un texto completo y breve.', { rule_index: index });
    }
    const ref = typeof rule.id === 'string' && rule.id.trim() ? rule.id.trim() : text.toLowerCase();
    prepared.push({
      requirementId: PREFIX + createHash('sha256').update(JSON.stringify([active.project_id, key, ref])).digest('hex').slice(0, 16),
      title: `${String(rule.category)}: ${text.slice(0, 100)}`, description: text, category, source: own(SOURCES, rule.source)!,
      riskNote: rule.source === 'dom' ? `Exploración ${revision.revision_id}` : null,
    });
  }
  if (new Set(prepared.map(item => item.requirementId)).size !== prepared.length) return blocked('duplicate_rule_id', 'Hay reglas repetidas en el lote.');
  const existing = service.listServiceRequirements(active.project_id, key);
  if (prepared.some(item => existing.some(record => record.requirement_id === item.requirementId && record.validation_status !== 'inferred'))) {
    return blocked('rule_already_reviewed', 'La persona ya revisó una de estas reglas. Lo observado no la sustituye.');
  }
  const saved = prepared.map(item => service.upsertServiceRequirement({
    projectId: active.project_id, moduleId: module.module_id, moduleKey: key, validationStatus: 'inferred', acceptanceCriteria: [], ...item,
  }));
  return {
    status: 'success', persistence: 'committed', module: moduleName, estado: OBSERVED_STATUS, reglas: saved.map(project),
    aviso: 'Nadie ha confirmado estas reglas: no sirven como resultado esperado de una prueba.',
  };
}
