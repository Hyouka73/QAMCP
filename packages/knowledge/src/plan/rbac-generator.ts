import { createHash } from 'node:crypto';

import { ProcessingBudget, ProcessingLimitError, type ProcessingOptions } from '@qap/engine';
import type { AuthProfile, ModuleContext, RuleEntry, TCCase, TCStep } from '@qap/shared';
import { filterValidRoles, normalizeSlug } from '@qap/shared';

/** Selector CSS estándar de denegación observable (cuando se habilita explícitamente observable_denial: true o denial_oracle: true). */
export const DEFAULT_DENIAL_SELECTOR = '[data-testid="access-denied"], .error-403, .unauthorized';

/**
 * Subconjunto de ModuleContext que usa el generador RBAC.
 * Soporta configuración explícita de oráculo de denegación observable y roles heredados.
 */
export type RbacModuleContext = Partial<Omit<ModuleContext, 'users'>> & {
  users?: Array<string | { role?: string; roles?: string[] }>;
  denial_selector?: string;
  privileged_selector?: string;
  observable_denial?: boolean;
  denial_oracle?: boolean | string;
};

/** Procedencias acreditadas para reglas RBAC (excluye inferencias no validadas como 'agent' o 'dom'). */
const TRUSTED_RULE_SOURCES: ReadonlySet<string | undefined> = new Set([
  'user_confirmed',
  'prd',
  'user_text',
  'user',
  'doc',
  undefined,
]);

/** UUID v4 determinista a partir de una cadena semilla. */
function generateDeterministicUuid(seed: string): string {
  const hash = createHash('sha256').update(seed).digest('hex');
  return `${hash.substring(0, 8)}-${hash.substring(8, 12)}-4${hash.substring(13, 16)}-a${hash.substring(17, 20)}-${hash.substring(20, 32)}`;
}

/** Escapa caracteres especiales para expresiones regulares literales. */
function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const STAGE = 'casos de permisos';
/** Buscar un texto en otro cuesta en el peor caso el producto de sus longitudes. */
const MAX_ROLE_LENGTH = 1_000;

/**
 * Expresiones de restricción antes y después del rol. La primera termina en cuanto casa, sin los sufijos opcionales de género
 * y número: lo que falte de la palabra cabe en el hueco que se admite hasta el rol. Las dos se buscan con `(?=…)` para que
 * den también las que se solapan.
 */
const RESTRICTION_BEFORE_ROLE =
  /(?=(prohibid[oa]|proh[ií]be|prohibir|denegad[oa]|deniega|bloquead[oa]|bloquea|restringid[oa]|restringe|no\s+(?:se\s+)?permite|sin\s+acceso|no\s+autorizad[oa]))/gi;
const RESTRICTION_AFTER_ROLE =
  /(?=\b(?:no\s+(?:tiene\s+acceso|puede|debe|est[aá]\s+autorizado)|(?:est[aá]|tiene|qued[ao])\s+(?:prohibid[oa]s?|denegad[oa]s?|bloquead[oa]s?|restringid[oa]s?)|proh[ií]be[sn]?|deniega[n]?|bloquea[n]?|restringe[n]?)\b)/gi;
const SENTENCE_END = /[.;!?\n]/g;

/** Posiciones de un texto de regla que deciden si un rol está restringido. Se calculan una vez y sirven para todos los roles. */
interface RuleText {
  text: string;
  /** Dónde termina cada restricción que puede preceder a un rol, en orden. */
  restrictionEnds: number[];
  /** Dónde empieza cada restricción que puede seguir a un rol, en orden. */
  restrictionStarts: number[];
  sentenceEnds: number[];
}

function analyzeRuleText(text: string, budget: ProcessingBudget): RuleText {
  /** Con `end`, la posición tras lo que captura la expresión; sin él, donde empieza. */
  const positions = (pattern: RegExp, end = false): number[] => {
    const found: number[] = [];
    for (const match of text.matchAll(pattern)) {
      budget.checkTime(STAGE);
      found.push(match.index + (end ? (match[1] ?? '').length : 0));
    }
    return found.sort((a, b) => a - b);
  };
  return {
    text,
    restrictionEnds: positions(RESTRICTION_BEFORE_ROLE, true),
    restrictionStarts: positions(RESTRICTION_AFTER_ROLE),
    sentenceEnds: positions(SENTENCE_END),
  };
}

/** Índice del primer elemento mayor o igual que `value` en una lista ordenada. */
function lowerBound(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (sorted[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

const isWordCharacter = (character: string | undefined): boolean => character !== undefined && /\w/.test(character);
/** `\b` en una posición concreta. */
const isWordBoundary = (text: string, index: number): boolean => isWordCharacter(text[index - 1]) !== isWordCharacter(text[index]);

/** Busca un rol como palabra completa. Está prohibido si en la misma oración lo precede o lo sigue una restricción. */
function findRole(
  { text, restrictionEnds, restrictionStarts, sentenceEnds }: RuleText,
  role: string,
  budget: ProcessingBudget
): 'forbidden' | 'mentioned' | undefined {
  let found: 'mentioned' | undefined;
  for (let start = text.indexOf(role); start !== -1; start = text.indexOf(role, start + 1)) {
    budget.checkTime(STAGE);
    const end = start + role.length;
    if (!isWordBoundary(text, start) || !isWordBoundary(text, end)) continue;
    found = 'mentioned';
    const sentence = lowerBound(sentenceEnds, start);
    const sentenceStart = sentence === 0 ? 0 : sentenceEnds[sentence - 1] + 1;
    const sentenceEnd = sentence === sentenceEnds.length ? text.length : sentenceEnds[sentence];
    const before = lowerBound(restrictionEnds, sentenceStart);
    const after = lowerBound(restrictionStarts, end);
    if ((before < restrictionEnds.length && restrictionEnds[before] <= start) ||
        (after < restrictionStarts.length && restrictionStarts[after] <= sentenceEnd)) return 'forbidden';
  }
  return found;
}

interface RuleRoleGrounding {
  authorized: Set<string>;
  forbidden: Set<string>;
}

const AUTHORIZED_PATTERNS = [
  /(?:solo|s[oó]lo)\s+(?:usuarios?\s+con\s+rol\s+|el\s+rol\s+|los?\s+)?([a-z0-9_-]+)/gi,
  /(?:exclusivo\s+(?:para\s+)?|restringido\s+a\s+)(?:el\s+rol\s+|los?\s+)?([a-z0-9_-]+)/gi,
  /(?:requiere\s+(?:el\s+)?(?:rol\s+)?)([a-z0-9_-]+)/gi,
  /(?:permite\s+(?:el\s+)?acceso\s+a|permitido\s+(?:para|a)\s+)(?:el\s+rol\s+|los?\s+)?([a-z0-9_-]+)/gi,
];

const IGNORED_ROLE_WORDS = new Set([
  'acceso',
  'usuario',
  'usuarios',
  'el',
  'la',
  'los',
  'las',
  'un',
  'una',
  'autenticado',
  'autenticados',
  'sistema',
  'modulo',
  'vista',
]);

/**
 * Fundamenta los roles autorizados y prohibidos para una regla actor específica.
 * - Solo admite etiquetas con semántica explícita de rol (`role:<rol>`, `actor:<rol>`) o etiquetas
 *   que correspondan a un rol válido del proyecto (nunca etiquetas temáticas como `'seguridad'`).
 * - Elimina definitivamente cualquier inferencia o fallback desde `moduleContext.users`.
 */
function extractRuleRoleGrounding(
  rule: RuleEntry,
  validRoles: string[],
  validRoleSet: ReadonlySet<string>,
  budget: ProcessingBudget
): RuleRoleGrounding | null {
  const authorized = new Set<string>();
  const forbidden = new Set<string>();

  // 1. Tags de la regla:
  // - Prefijo explícito `role:<rol>` o `actor:<rol>` (solo si corresponde a un rol válido del proyecto)
  // - O coincidencia exacta con un rol válido del proyecto (`validRoleSet`)
  // Las etiquetas temáticas (ej. 'seguridad', 'role:seguridad') o roles inexistentes ('actor:superadmin')
  // NO fundamentan permisos ni fabrican matrices de denegación.
  for (const rawTag of rule.tags ?? []) {
    if (typeof rawTag !== 'string') continue;
    budget.checkTime(STAGE);
    const trimmed = rawTag.trim();
    const explicitPrefix = /^(?:role|actor)\s*[:=-]/i.exec(trimmed);
    const explicitRole = explicitPrefix ? trimmed.slice(explicitPrefix[0].length).trimStart() : '';
    if (explicitRole && !/[\n\r\u2028\u2029]/.test(explicitRole)) {
      const candidate = normalizeSlug(explicitRole);
      if (candidate.length > 0 && !IGNORED_ROLE_WORDS.has(candidate) && validRoleSet.has(candidate)) {
        authorized.add(candidate);
      }
      continue;
    }

    const normalizedTag = normalizeSlug(trimmed);
    if (normalizedTag.length > 0 && !IGNORED_ROLE_WORDS.has(normalizedTag) && validRoleSet.has(normalizedTag)) {
      authorized.add(normalizedTag);
    }
  }

  // 2. Texto sustantivo de la regla (description, condition, user_text, action)
  const textToSearch = [
    rule.description,
    rule.condition,
    rule.user_text,
    rule.action,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  // a) Extraer roles autorizados mediante patrones gramaticales explícitos ("solo <rol>", etc.)
  for (const pattern of AUTHORIZED_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(textToSearch)) !== null) {
      budget.checkTime(STAGE);
      const candidate = normalizeSlug(match[1] ?? '');
      if (candidate && !IGNORED_ROLE_WORDS.has(candidate)) {
        authorized.add(candidate);
      }
    }
  }

  // b) Evaluar roles conocidos del proyecto en el texto
  const ruleText = analyzeRuleText(textToSearch, budget);
  for (const role of validRoles) {
    budget.addItems(1, STAGE);
    const mention = findRole(ruleText, role, budget);
    if (mention === 'forbidden') forbidden.add(role);
    else if (mention === 'mentioned') authorized.add(role);
  }

  // Sin fallback a moduleContext.users: si la regla confirmada no fundamenta permisos por sí misma, fail-closed.
  if (authorized.size === 0 && forbidden.size === 0) {
    return null;
  }

  return { authorized, forbidden };
}

/**
 * Resuelve los pasos de aserción observables de denegación.
 *
 * Garantías (H01 & H07):
 * - NUNCA acredita una caída HTTP 500 o página vacía mediante `not_exists` aislado.
 *   La ausencia de un control privilegiado (`not_exists`) por sí sola no demuestra autorización denegada,
 *   por lo que solo puede emitirse como verificación adicional tras una evidencia positiva de bloqueo (`visible`).
 * - NUNCA inventa selectores de denegación ante metadatos ausentes: requiere `denial_selector`,
 *   `denial_oracle` explícito o confirmación `observable_denial: true`.
 * - NUNCA emite `selector: 'body', assertion_type: 'exists'`.
 */
function resolveDenialSteps(moduleContext: RbacModuleContext): TCStep[] | null {
  if (!moduleContext || typeof moduleContext !== 'object') {
    return null;
  }

  // Compuerta explícita de inexistencia de oráculo
  if (moduleContext.observable_denial === false || moduleContext.denial_oracle === false) {
    return null;
  }

  const customDenialSelector =
    typeof moduleContext.denial_selector === 'string' && moduleContext.denial_selector.trim().length > 0
      ? moduleContext.denial_selector.trim()
      : typeof moduleContext.denial_oracle === 'string' && moduleContext.denial_oracle.trim().length > 0
      ? moduleContext.denial_oracle.trim()
      : undefined;

  const hasExplicitDefaultOracle =
    moduleContext.observable_denial === true || moduleContext.denial_oracle === true;

  const positiveDenialSelector =
    customDenialSelector ?? (hasExplicitDefaultOracle ? DEFAULT_DENIAL_SELECTOR : undefined);

  // Sin evidencia positiva de denegación acreditada, fail-closed (no emitir not_exists aislado ni inventar selector)
  if (!positiveDenialSelector) {
    return null;
  }

  const steps: TCStep[] = [
    {
      type: 'assert',
      selector: positiveDenialSelector,
      assertion_type: 'visible',
    },
  ];

  // Si además se especifica un control privilegiado, verificar también su ausencia en el DOM
  if (
    typeof moduleContext.privileged_selector === 'string' &&
    moduleContext.privileged_selector.trim().length > 0
  ) {
    steps.push({
      type: 'assert',
      selector: moduleContext.privileged_selector.trim(),
      assertion_type: 'not_exists',
    });
  }

  return steps;
}

/**
 * Resuelve el ID del auth_profile acreditado para un rol dado (H06 / RBAC-1 / RBAC-6).
 *
 * Reglas de integridad de identidad:
 * 1. Si el perfil define `profile.role` no vacío, ese rol explícito es VINCULANTE:
 *    solo coincide si `normalizeSlug(profile.role) === role`. Jamás se permite que el prefijo
 *    de `profile.id` contradiga un `profile.role` explícito (ej. `{ id: 'viewer-admin', role: 'admin' }`
 *    nunca se asigna a una prueba para `'viewer'`).
 * 2. Solo si el perfil carece de `profile.role` (legacy), se permite compatibilidad por `profile.id`
 *    con frontera estricta de slug (`id === role` o `id` comienza con `${role}-` o `${role}_`)
 *    y verificando que el resto del identificador no mencione otro rol distinto del proyecto.
 * 3. Si existen múltiples perfiles candidatos ambiguos para el mismo rol, fail-closed (`undefined`).
 */
function resolveProfileId(
  role: string,
  profiles: AuthProfile[] | undefined,
  validRoleSet: ReadonlySet<string>,
  budget: ProcessingBudget
): string | undefined {
  if (!role || role.length === 0 || !profiles || profiles.length === 0) return undefined;

  const explicitMatches: string[] = [];
  const legacyPrefixMatches: string[] = [];
  const boundaryPattern = new RegExp(`^${escapeRegex(role)}(?:$|[-_].+)`, 'i');

  for (const profile of profiles) {
    budget.checkTime(STAGE);
    if (!profile || typeof profile !== 'object') continue;
    const rawId = typeof profile.id === 'string' ? profile.id.trim() : '';
    if (rawId.length === 0) continue;

    const rawRole = (profile as { role?: unknown }).role;
    const hasExplicitRole = typeof rawRole === 'string' && rawRole.trim().length > 0;

    if (hasExplicitRole) {
      const normalizedProfileRole = normalizeSlug(rawRole);
      if (normalizedProfileRole === role) {
        explicitMatches.push(rawId);
      }
      // Si tiene profile.role explícito y no coincide con `role`, jamás hacer fallback a profile.id
      continue;
    }

    // Perfil legacy sin profile.role: validar frontera estricta de slug en profile.id
    const normalizedId = normalizeSlug(rawId);
    if (!boundaryPattern.test(rawId) && !boundaryPattern.test(normalizedId)) {
      continue;
    }

    // Verificar que el sufijo del id no contenga otro rol del proyecto (evitar ambigüedad como 'viewer-admin')
    const remainder = normalizedId.slice(role.length).replace(/^[-_]+/, '');
    const remainderTokens = remainder.split(/[-_]+/).filter(Boolean);
    const hasConflictingRoleToken = remainderTokens.some((token) => token !== role && validRoleSet.has(token));
    if (hasConflictingRoleToken) {
      continue;
    }

    legacyPrefixMatches.push(rawId);
  }

  if (explicitMatches.length === 1) {
    return explicitMatches[0];
  }
  if (explicitMatches.length > 1) {
    // Ambigüedad entre múltiples perfiles explícitos para el mismo rol -> fail-closed
    return undefined;
  }

  if (legacyPrefixMatches.length === 1) {
    return legacyPrefixMatches[0];
  }

  return undefined;
}

/**
 * Genera casos RBAC negativos verificables: cada rol del proyecto que NO está autorizado
 * para la regla de actor confirmada intenta acceder y debe ser bloqueado con un resultado observable
 * acreditado (switch_auth -> navigate -> assert denial observable).
 */
export function generateRbacNegativeCases(
  moduleName: string,
  projectRoles: unknown[],
  moduleContext: RbacModuleContext,
  rules: RuleEntry[],
  profiles?: AuthProfile[],
  { budget = new ProcessingBudget() }: ProcessingOptions = {}
): TCCase[] {
  budget.addItems(Array.isArray(projectRoles) ? projectRoles.length : 0, STAGE);
  const validRoles = filterValidRoles(projectRoles)
    .map((role) => normalizeSlug(role))
    .filter((role) => role.length > 0);
  if (validRoles.length === 0) return [];

  // Solo procesar reglas confirmadas de categoría actor y procedencia acreditada
  budget.addItems(rules.length, STAGE);
  const actorRules = rules.filter(
    (rule) =>
      rule.status === 'confirmed' &&
      TRUSTED_RULE_SOURCES.has(rule.source) &&
      rule.category === 'actor'
  );
  if (actorRules.length === 0) return [];

  // Resolver los pasos de aserción de denegación observable acreditados; si no existen, fail-closed
  const denialSteps = resolveDenialSteps(moduleContext);
  if (!denialSteps || denialSteps.length === 0) return [];

  const targetUrl = moduleContext.base_route ?? `/${normalizeSlug(moduleName)}`;
  if (validRoles.some((role) => role.length > MAX_ROLE_LENGTH)) {
    throw new ProcessingLimitError('VOLUME_EXCEEDED', `Hay un rol de más de ${MAX_ROLE_LENGTH} caracteres (${STAGE}).`, { limit: 'characters', max: MAX_ROLE_LENGTH });
  }

  const cases: TCCase[] = [];
  const validRoleSet = new Set(validRoles);
  const profileIds = new Map<string, string | undefined>();

  for (const rule of actorRules) {
    const grounding = extractRuleRoleGrounding(rule, validRoles, validRoleSet, budget);
    if (!grounding) {
      // Regla sin fundamentación explícita de roles: omitir (fail-closed)
      continue;
    }

    for (const role of validRoles) {
      // Determinar si el rol es no autorizado para esta regla:
      // a) Explícitamente prohibido por la regla
      // b) O no incluido en el conjunto de roles autorizados cuando existen roles autorizados definidos
      const isUnauthorized =
        grounding.forbidden.has(role) ||
        (grounding.authorized.size > 0 && !grounding.authorized.has(role));

      if (!isUnauthorized) continue;

      // Resolver perfil acreditado para el rol no autorizado; si no existe o es incompatible, fail-closed
      if (!profileIds.has(role)) profileIds.set(role, resolveProfileId(role, profiles, validRoleSet, budget));
      const profileId = profileIds.get(role);
      if (!profileId) continue;
      budget.addItems(1, STAGE);
      budget.addCharacters(2 * (rule.id.length + role.length), STAGE);

      cases.push({
        _version: '1',
        id: generateDeterministicUuid(`${moduleName}:rbac:${rule.id}:${role}`),
        name: `Propuesta RBAC: verificar acceso del rol '${role}' según ${rule.id}; aprobación canónica pendiente`,
        case_category: 'rbac_negative',
        // users/profile heuristics do not prove permissions or a denial oracle.
        tags: ['rbac-negative', moduleName, 'candidate', 'blocked_missing_oracle'],
        source_rule_id: rule.id,
        steps: [
          { type: 'switch_auth', auth_profile: profileId },
          { type: 'navigate', url: targetUrl },
          ...denialSteps.map((step) => ({ ...step })),
        ],
      });
    }
  }

  return cases;
}
