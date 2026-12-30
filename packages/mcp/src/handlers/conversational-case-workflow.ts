import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { FileSystemStorage } from '@qap/knowledge';
import { normalizeSlug, SchemaValidator, type ServiceTestCaseRecord, type TCCase } from '@qap/shared';

import {
  canonicalizeCaseId,
  type OracleDecisionInput,
  type ProposeCaseInput,
} from '../application/block3-execution-repo.js';
import type { DiscoveryDossierScope } from '../application/discovery-dossier.js';
import { hasReviewedInventoryVisibility, inspectedInitialView, inventoryVisibilityExpectation,
  isInitialInventory, visibleInventoryControl } from '../application/discovery-case-evidence.js';
import { LineagedCaseError } from '../application/lineaged-case.js';
import { readableStep } from '../application/readable-steps.js';
import { suggestedCheck } from '../application/suggested-check.js';
import {
  resolveScopedBusinessRules,
  type DiscoveryDossierRuleResolution,
  type DossierRuleAmbiguity,
  type RuleAssertType,
} from '../application/scoped-rule-resolver.js';
import { arrivesHidden, FlowPlanError, hasEffects, hidesText, parseSteps } from '../effects/flow-plan.js';
import { effectsEnabled } from '../effects/flow-tool.js';
import { addressProblem, externalEnabled, isLocal, nameSigns } from '../effects/site.js';
import { oneLine } from '../form-text.js';
import { reviewDigest } from '../host-review.js';
import { requestRuleReview, type RuleReviewInvocation } from '../client-elicitation-authorizers.js';
import { EFFECTS, FLOW_TOOL } from '../roles/policy.js';

import type { HumanReviewRequest } from './canonical-interview-service.js';
import { binding, isObject, type StateDependencies } from './state-services.js';

/** The confirmed result replaces every earlier check of the case, and the person should know it before answering. */
function replacedChecksNotice(steps: ServiceTestCaseRecord['steps']): string {
  const checks = steps.filter(step => step.type === 'assert').length;
  return checks === 0 ? '' : checks === 1 ? ' Al confirmarlo, sustituye a la comprobación que ya tenía este caso.'
    : ` Al confirmarlo, sustituye a las ${checks} comprobaciones que ya tenía este caso.`;
}

const ALLOWED_ACTIONS = new Set([
  'propose_from_observations',
  'decide_oracles',
  'approve_batch',
  'accept_case_gap',
  'generate',
  'review',
]);
const ALLOWED_COMMAND_KEYS = new Set([
  'action',
  'proposals',
  'decisions',
  'case_ids',
  'acceptance',
]);
const ALLOWED_ORACLE_DECISION_KEYS = new Set([
  'case_id',
  'expected_outcome',
  'assert_selector',
  'assert_type',
  'risk_accepted',
  'risk_note',
]);

const blocked = (code: string, extra: Record<string, unknown> = {}) => ({
  status: 'blocked',
  code,
  ...extra,
});

function cleanControlText(v: unknown, max: number): v is string {
  return (
    typeof v === 'string' &&
    v.trim().length > 0 &&
    v.length <= max &&
    ![...v].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}

function resolveAbsoluteRouteUrl(baseUrl: string, routeHint?: string | null): string {
  const safeBase = baseUrl || 'http://127.0.0.1';
  const cleanRoute = routeHint && routeHint.trim() ? routeHint.trim() : '/';
  try {
    return new URL(cleanRoute, safeBase).toString();
  } catch {
    return safeBase;
  }
}

function normalizeStepsForProposal(
  rawSteps: readonly Record<string, unknown>[] | undefined,
  routeUrl: string,
  expectedOutcome?: string | null,
  assertHint?: { readonly selector?: string | null; readonly assertion_type?: string | null },
): Record<string, unknown>[] {
  if (rawSteps && rawSteps.length > 0) {
    const out: Record<string, unknown>[] = [];
    for (const st of rawSteps) {
      if (st.type === 'navigate' && typeof st.url === 'string' && st.url.startsWith('/')) {
        out.push({ ...st, url: resolveAbsoluteRouteUrl(routeUrl, st.url) });
      } else {
        out.push({ ...st });
      }
    }
    return out;
  }
  const steps: Record<string, unknown>[] = [
    { type: 'navigate', url: routeUrl },
    { type: 'waitFor', selector: 'body' },
  ];
  if (expectedOutcome && expectedOutcome.trim().length > 0) {
    const allowedType =
      assertHint?.assertion_type === 'visible' ||
      assertHint?.assertion_type === 'exists' ||
      assertHint?.assertion_type === 'contains' ||
      assertHint?.assertion_type === 'equals'
        ? assertHint.assertion_type
        : suggestedCheck(expectedOutcome, assertHint?.selector);
    steps.push({
      type: 'assert',
      selector: assertHint?.selector?.trim() || 'body',
      assertion_type: allowedType,
      expected: expectedOutcome.trim(),
    });
  }
  return steps;
}

/** Project the reviewed service record into the runner's canonical case format. */
export function materializeReviewedCase(tc: ServiceTestCaseRecord, module: string): TCCase {
  const steps = tc.steps.map(step => {
    // The check of an earlier case keeps the time it was approved with.
    if (step.type !== 'waitFor' || !step.selector || step.timeout === undefined || (step.prior_case && step.assertion_type)) return step;
    const { timeout: _timeout, ...normalized } = step;
    return normalized;
  }) as TCCase['steps'];
  return {
    _version: '1.0.0',
    id: tc.case_id,
    name: tc.title,
    tags: [module],
    case_category: 'happy_path',
    ...(tc.requirement_id ? { source_rule_id: tc.requirement_id } : {}),
    steps,
  };
}

export function hasBusinessAssertion(steps: readonly Record<string, unknown>[], expected: string | null): boolean {
  return Boolean(expected?.trim()) && steps.some(step =>
    step.type === 'assert' &&
    typeof step.selector === 'string' && Boolean(step.selector.trim()) &&
    (step.assertion_type === 'contains' || step.assertion_type === 'equals') &&
    step.expected === expected);
}

function buildProposalsFromResolution(params: {
  readonly resolution: DiscoveryDossierRuleResolution;
  readonly baseUrl: string;
  readonly fallbackRouteHint: string;
  readonly sourceKind: 'observed_dom' | 'spa_dom';
  readonly observedControls: readonly string[];
  readonly observedHeadings: readonly string[];
  readonly evidenceRefs: readonly string[];
}): ProposeCaseInput[] {
  const out: ProposeCaseInput[] = [];
  for (const dec of params.resolution.decisions) {
    const decRoute = dec.route_pathname === '*' ? params.fallbackRouteHint : dec.route_pathname;
    const decUrl = resolveAbsoluteRouteUrl(params.baseUrl, decRoute);
    if (dec.decision_status === 'accredited' && dec.expected_outcome) {
      out.push({
        title: `Verificar ${dec.title}`,
        ...(dec.source_kind === 'confirmed_requirement' && dec.source_id ? { requirement_id: dec.source_id } : {}),
        expected_outcome: dec.expected_outcome,
        oracle_source: dec.source_kind === 'confirmed_requirement' ? 'user' : 'ingested_doc',
        expectation_metadata: {
          rule_id: dec.decision_id,
          decision_status: dec.decision_status,
          ...(dec.source_ref ? { source_ref: dec.source_ref } : {}),
          ...(dec.source_version ? { source_version: dec.source_version } : {}),
          ...(dec.scope_match ? { scope_match: dec.scope_match } : {}),
        },
        observation: {
          source_kind: params.sourceKind,
          route: decRoute,
          observed_controls: params.observedControls.slice(0, 10),
          observed_headings: params.observedHeadings.slice(0, 10),
          evidence_refs: params.evidenceRefs.slice(0, 5),
        },
        inference: {
          rationale: dec.decision_reason,
          proposed_flow: `Navegar a ${decRoute} y validar '${dec.expected_outcome}' (${dec.source_ref ?? dec.source_kind ?? 'regla'} v${dec.source_version ?? '1'}).`,
          proposed_by: 'qap',
        },
        steps: normalizeStepsForProposal(undefined, decUrl, dec.expected_outcome, {
          selector: dec.assert_selector,
          assertion_type: dec.assert_type,
        }),
      });
      continue;
    }

    const matchingAmbiguity = params.resolution.ambiguities.find(
      (a) => a.rule_key === dec.rule_key && a.route_pathname === dec.route_pathname,
    );
    const firstCand = dec.candidates[0];
    out.push({
      title: `Aclarar ${dec.title} (${dec.decision_status})`,
      expected_outcome: null,
      oracle_source: 'missing',
      business_risk_question: matchingAmbiguity?.question ?? dec.decision_reason,
      expectation_metadata: {
        rule_id: dec.decision_id,
        decision_status: dec.decision_status,
        ...(firstCand?.source_ref ? { source_ref: firstCand.source_ref } : {}),
        ...(firstCand?.source_version ? { source_version: firstCand.source_version } : {}),
      },
      observation: {
        source_kind: params.sourceKind,
        route: decRoute,
        observed_controls: params.observedControls.slice(0, 10),
        observed_headings: params.observedHeadings.slice(0, 10),
        evidence_refs: params.evidenceRefs.slice(0, 5),
      },
      inference: {
        rationale: dec.decision_reason,
        proposed_flow: `Pendiente de resolución en ${decRoute} antes de emitir oráculo ejecutable.`,
        proposed_by: 'qap',
      },
      // Strictly NO assert step for contradictions, unaccredited expectations, or legacy unscoped entries
      steps: normalizeStepsForProposal(undefined, decUrl, null),
    });
  }
  return out;
}

async function synthesizeProposalsFromProjectState(
  root: string,
  moduleKey: string,
  baseUrl: string,
  routeHint: string | null,
  deps: StateDependencies,
  options?: { discoveryRevisionId?: string; effectiveScope?: DiscoveryDossierScope & { readonly base_url?: string } },
): Promise<{
  proposals: ProposeCaseInput[];
  discoveryRevisionId?: string;
  ruleResolutionSummary?: DiscoveryDossierRuleResolution['summary'];
  ruleAmbiguities?: readonly DossierRuleAmbiguity[];
  observedSmoke?: { readonly selector: string; readonly expected_outcome: string };
}> {
  const appService = deps.applicationService!;
  const project = appService.findActiveProjectByRoot(root)!;
  const bound = binding(root, deps);
  const effectiveScope = options?.effectiveScope;
  const revision = options?.discoveryRevisionId
    ? appService.getDiscoveryRevision(options.discoveryRevisionId)
    : effectiveScope
      ? appService.findLatestDiscoveryRevisionForScope(effectiveScope)
      : null;
  const initial = revision && isInitialInventory(revision.dossier);
  const routeForProposal = initial ? routeHint : revision?.dossier.target_pathname ?? routeHint;
  const targetUrl = resolveAbsoluteRouteUrl(baseUrl, routeForProposal);
  const effectiveRouteHint = initial ? new URL(targetUrl).pathname : routeForProposal ?? '/';
  const initialView = initial && revision ? inspectedInitialView(revision.dossier, effectiveRouteHint) : undefined;
  const observedControl = revision ? visibleInventoryControl(revision.dossier, effectiveRouteHint) : undefined;
  let observedSmoke = observedControl ? {
    selector: observedControl.control.selector_candidates[0],
    expected_outcome: inventoryVisibilityExpectation,
  } : undefined;

  const inventories = appService.listPartialInventories(project.project_id);
  const latestInv = inventories.find(inventory => inventory.target_url === targetUrl &&
    inventory.views_count > 0 && inventory.candidate_keys.includes(moduleKey));

  const observedControls: string[] = [];
  const observedHeadings: string[] = [];
  const evidenceRefs: string[] = [];

  if (revision) {
    const proposalViews = initial ? (initialView ? [initialView] : []) : revision.dossier.views;
    for (const v of proposalViews) {
      if (v.evidence_id) evidenceRefs.push(v.evidence_id);
      for (const h of v.headings) {
        if (typeof h === 'string' && h.trim()) observedHeadings.push(h.trim());
      }
      for (const c of v.controls) {
        if (typeof c.label === 'string' && c.label.trim()) observedControls.push(c.label.trim());
      }
    }
  } else if (bound && latestInv && appService.listDiscoveryRevisions(project.project_id, moduleKey).length === 0) {
    try {
      const candidate = appService.listModuleCandidates(project.project_id).find(c => c.key === moduleKey);
      const observations = await Promise.all((candidate?.evidence_refs ?? [])
        .map(id => bound.store.get(bound.applicationId, 'evidence', id)));
      for (const record of observations) {
        if (!record || record.entity.session_id !== latestInv.execution_id) continue;
        evidenceRefs.push(record.id);
        const view = (record.entity.metadata as { view?: { controls?: Array<{ text?: string }>; headings?: string[] } } | undefined)?.view;
        if (view?.headings) {
          for (const h of view.headings) {
            if (typeof h === 'string' && h.trim()) observedHeadings.push(h.trim());
          }
        }
        if (view?.controls) {
          for (const c of view.controls) {
            if (typeof c.text === 'string' && c.text.trim()) observedControls.push(c.text.trim());
          }
        }
      }
    } catch {
      // Observations optional if candidate came from doc ingest
    }
  }

  const sourceKind = revision
    ? (revision.dossier.mode.includes('spa') ? 'spa_dom' : 'observed_dom')
    : (latestInv?.mode?.includes('spa') ? 'spa_dom' : 'observed_dom');

  let activeResolution: DiscoveryDossierRuleResolution | undefined;
  if (revision) {
    // Frozen snapshot semantics: plan consumes ONLY the selected revision's persisted
    // rule resolutions, never mixing newer or unscoped live service_requirements.
    // The initial inventory has no module-level rule accreditation.
    activeResolution = initial ? undefined : revision.dossier.rule_resolution;
  } else if (effectiveScope) {
    const confirmedReqs = appService
      .listServiceRequirements(project.project_id, moduleKey)
      .filter((r) => r.validation_status === 'confirmed');
    activeResolution = resolveScopedBusinessRules({
      scope: {
        environment_name: effectiveScope.environment_name,
        tenant_id: effectiveScope.tenant_id ?? 'default',
        role: effectiveScope.role,
        module_key: moduleKey,
      },
      targetPathname: effectiveRouteHint,
      discoveredRoutes: [{ pathname: effectiveRouteHint }],
      views: [],
      scopedRules: appService.listScopedBusinessRules(project.project_id),
      ingestedDocs: appService.listIngestedDocuments(project.project_id),
      legacyRequirements: confirmedReqs,
    });
  }

  const proposals: ProposeCaseInput[] = activeResolution
    ? buildProposalsFromResolution({
        resolution: activeResolution,
        baseUrl,
        fallbackRouteHint: effectiveRouteHint,
        sourceKind,
        observedControls,
        observedHeadings,
        evidenceRefs,
      })
    : [];

  // Con reglas del módulo, los casos salen de ellas: ver un control no propone nada encima.
  if (proposals.length > 0) observedSmoke = undefined;
  if (proposals.length === 0) {
    const primaryLabel = observedControls[0] ?? observedHeadings[0] ?? moduleKey;
    proposals.push({
      title: observedSmoke ? `Visibilidad de un control en ${effectiveRouteHint}` : `Inspeccionar ${primaryLabel} en ${effectiveRouteHint} y registrar controles disponibles`,
      expected_outcome: null,
      oracle_source: 'missing',
      observation: {
        source_kind: sourceKind,
        route: effectiveRouteHint,
        observed_controls: observedControls.slice(0, 10),
        observed_headings: observedHeadings.slice(0, 10),
        evidence_refs: evidenceRefs.slice(0, 5),
      },
      inference: {
        rationale: 'Falta un criterio de negocio acreditado para este alcance; las observaciones DOM son solo descriptivas.',
        proposed_flow: observedSmoke?.expected_outcome ?? `Inspeccionar ${primaryLabel} en ${effectiveRouteHint} sin inferir un resultado de negocio.`,
        proposed_by: 'qap',
      },
      steps: observedSmoke ? [{ type: 'navigate', url: targetUrl }, { type: 'screenshot' }]
        : normalizeStepsForProposal(undefined, targetUrl, null),
    });
  }

  return {
    proposals,
    ...(revision ? { discoveryRevisionId: revision.revision_id } : {}),
    ...(observedSmoke ? { observedSmoke } : {}),
    ...(activeResolution ? {
      ruleResolutionSummary: activeResolution.summary,
      ruleAmbiguities: activeResolution.ambiguities,
    } : {}),
  };
}

function extractWorkflowRequestedCaseIds(action: string, command: Record<string, unknown>): string[] {
  if (action === 'review' || action === 'approve_batch') {
    return Array.isArray(command.case_ids)
      ? command.case_ids.map((id) => canonicalizeCaseId(String(id))).filter(Boolean)
      : [];
  }
  if (action === 'decide_oracles') {
    return Array.isArray(command.decisions)
      ? command.decisions
          .map((d) => (isObject(d) && typeof d.case_id === 'string' ? canonicalizeCaseId(d.case_id) : ''))
          .filter(Boolean)
      : [];
  }
  if (action === 'propose_from_observations' || action === 'generate') {
    return Array.isArray(command.proposals)
      ? command.proposals
          .map((p) => (isObject(p) && typeof p.case_id === 'string' ? canonicalizeCaseId(p.case_id) : ''))
          .filter(Boolean)
      : [];
  }
  if (action === 'accept_case_gap') {
    return isObject(command.acceptance) && typeof command.acceptance.case_id === 'string'
      ? [canonicalizeCaseId(command.acceptance.case_id)].filter(Boolean)
      : [];
  }
  return [];
}

function parseExplicitCaseIds(rawCaseIds: unknown): string[] | null {
  if (
    !Array.isArray(rawCaseIds) ||
    rawCaseIds.length === 0 ||
    rawCaseIds.some((id) => typeof id !== 'string' || !canonicalizeCaseId(id))
  ) {
    return null;
  }
  return rawCaseIds.map((id) => canonicalizeCaseId(id));
}

function selectRequestedCasesInScope<T extends { readonly case_id: string }>(
  allCases: readonly T[],
  requestedIds: readonly string[],
): T[] | null {
  const byId = new Map(allCases.map((c) => [canonicalizeCaseId(c.case_id), c]));
  const seen = new Set<string>();
  const selected: T[] = [];
  for (const id of requestedIds) {
    const match = byId.get(id);
    if (!match) return null;
    if (seen.has(id)) continue;
    seen.add(id);
    selected.push(match);
  }
  return selected;
}

/**
 * Un caso tal como lo lee la persona que lo aprueba. El detector de secretos revisa el formulario al salir y tomaría
 * «caso@v1: título» por «usuario@sitio: contraseña», y `tokenFields`, que solo lleva nombres de campos, por un código.
 * Título y resultado los escribe la IA: van en una línea y con su nombre, para que no parezcan otro caso.
 * Va un paso por línea porque en una línea larga puede no ver una contraseña. Va en palabras si las palabras lo dicen todo.
 */
const reviewedText = (c: ServiceTestCaseRecord): string => [
  `${oneLine(c.case_id)} (versión ${c.version}): ${oneLine(c.title)}`,
  ...(c.expectation.expected_outcome ? [`Resultado esperado: ${oneLine(c.expectation.expected_outcome)}`] : []),
  ...c.steps.map((step, index) => `  ${index + 1}. ${oneLine(readableStep(step))}`),
].join('\n');

export async function runConversationalCaseWorkflow(
  root: string,
  moduleName: string,
  command: Record<string, unknown>,
  deps: StateDependencies,
  options?: { discoveryRevisionId?: string; effectiveScope?: DiscoveryDossierScope & { readonly base_url?: string }; reviewInvocation?: RuleReviewInvocation },
): Promise<Record<string, unknown>> {
  const action = typeof command.action === 'string' ? command.action : '';
  if (!ALLOWED_ACTIONS.has(action) || Object.keys(command).some((k) => !ALLOWED_COMMAND_KEYS.has(k))) {
    return blocked('invalid_case_command');
  }

  const appService = deps.applicationService;
  if (!appService) {
    return blocked('application_service_unavailable');
  }
  const project = appService.findActiveProjectByRoot(root);
  if (!project) {
    return blocked('project_not_found');
  }
  const snapshot = appService.resumeProject(project.project_id);
  const existingMod =
    snapshot.modules.find((m) => m.title.toLowerCase() === moduleName.toLowerCase()) ??
    snapshot.modules.find((m) => m.key === normalizeSlug(moduleName));
  const targetModKey = existingMod?.key ?? normalizeSlug(moduleName);

  // Preflight sin efectos secundarios acotado al proyecto del llamador: bloquea candidatos propios antes de mutar módulos o invocar el gateway,
  // sin revelar la existencia de candidatos con linaje pertenecientes a otros proyectos en operaciones de lectura/lote.
  const preflightCaseIds = extractWorkflowRequestedCaseIds(action, command);
  if (preflightCaseIds.length > 0) {
    try {
      appService.assertNoProjectLineagedCaseIds(project.project_id, preflightCaseIds, action);
      if (action === 'propose_from_observations' || action === 'generate') {
        appService.assertNoLineagedCaseIds(preflightCaseIds, action);
      }
    } catch (err) {
      if (err instanceof LineagedCaseError) {
        return blocked(err.code, err.details);
      }
      throw err;
    }
  }

  if (action === 'review') {
    let explicitIds: string[] | undefined;
    if (command.case_ids !== undefined) {
      const parsed = parseExplicitCaseIds(command.case_ids);
      if (!parsed) {
        return blocked('invalid_case_command');
      }
      explicitIds = parsed;
    }
    const allCases = appService.listServiceCases(project.project_id, targetModKey);
    const filteredCases = explicitIds ? selectRequestedCasesInScope(allCases, explicitIds) : allCases;
    if (!filteredCases) {
      return blocked('case_not_found_in_scope', {
        operation: action,
        module: moduleName,
      });
    }

    const readyForApproval = filteredCases.filter(
      (c) =>
        c.conformity_status === 'proposed' &&
        c.oracle_status !== 'missing_oracle' &&
        c.risk_decision !== 'pending' &&
        c.steps.length > 0,
    );
    const approvedCases = filteredCases.filter((c) =>
      ['approved', 'pass', 'fail', 'not_run', 'technical_error', 'human_accepted'].includes(c.conformity_status),
    );
    const pendingOracle = filteredCases.filter(
      (c) =>
        c.conformity_status === 'pending_oracle' ||
        c.oracle_status === 'missing_oracle' ||
        c.risk_decision === 'pending',
    );
    const rejectedCases = filteredCases.filter((c) => c.conformity_status === 'rejected');

    return {
      status: 'review',
      read_only: true,
      module: moduleName,
      cases: filteredCases.map((c) => ({
        case_id: c.case_id,
        title: c.title,
        version: c.version,
        requirement_id: c.requirement_id,
        requirement_revision: c.requirement_revision,
        conformity_status: c.conformity_status,
        oracle_status: c.oracle_status,
        expectation: c.expectation,
        observation: c.observation,
        inference: c.inference,
        steps: c.steps,
        confirmed_by: c.confirmed_by,
        confirmed_at: c.confirmed_at,
        confirmation_digest: c.confirmation_digest,
      })),
      ready_for_approval: readyForApproval.map((c) => ({
        case_id: c.case_id,
        title: c.title,
        version: c.version,
        requirement_id: c.requirement_id,
        requirement_revision: c.requirement_revision,
        oracle_source: c.expectation.source,
      })),
      approved_cases: approvedCases.map((c) => ({
        case_id: c.case_id,
        title: c.title,
        version: c.version,
        conformity_status: c.conformity_status,
        confirmed_by: c.confirmed_by,
        confirmed_at: c.confirmed_at,
      })),
      pending_oracle: pendingOracle.map((c) => ({
        case_id: c.case_id,
        title: c.title,
        oracle_status: c.oracle_status,
        question: c.expectation.business_risk_question ?? null,
      })),
      summary: {
        total_cases: filteredCases.length,
        ready_for_approval: readyForApproval.length,
        approved: approvedCases.length,
        pending_oracle: pendingOracle.length,
        rejected: rejectedCases.length,
      },
      siguiente_accion: {
        tipo: readyForApproval.length > 0 ? 'decision' : pendingOracle.length > 0 ? 'entrevista' : 'trabajo',
        tool: readyForApproval.length > 0 || approvedCases.length > 0 ? 'qap_plan' : 'qap_rules_set',
        descripcion:
          readyForApproval.length > 0
            ? `Revisión de solo lectura: ${readyForApproval.length} caso(s) listo(s) para aprobar con action=approve_batch y ${pendingOracle.length} pendiente(s) de oráculo.`
            : pendingOracle.length > 0
              ? `Revisión de solo lectura: ${pendingOracle.length} caso(s) pendiente(s) de oráculo acreditado o confirmación humana.`
              : approvedCases.length > 0
                ? `Revisión de solo lectura: ${approvedCases.length} caso(s) aprobado(s) listo(s) para plan DAG.`
                : 'No hay casos propuestos para este módulo. Usa action=propose_from_observations.',
      },
    };
  }

  const resolveMod = () =>
    existingMod ??
    appService.upsertModule({ projectId: project.project_id, key: moduleName, title: moduleName });

  if (action === 'propose_from_observations' || action === 'generate') {
    const serviceMod = resolveMod();
    const baseUrl = options?.effectiveScope?.base_url ?? snapshot.environment?.base_url ?? 'http://127.0.0.1';
    const routeUrl = resolveAbsoluteRouteUrl(baseUrl, serviceMod.route_hint ?? '/');
    const modDir = join(root, '.qa', 'modules', moduleName);
    mkdirSync(modDir, { recursive: true });
    let inputs: ProposeCaseInput[];
    let usedDiscoveryRevisionId: string | undefined;
    let ruleResolutionSummary: DiscoveryDossierRuleResolution['summary'] | undefined;
    let ruleAmbiguities: readonly DossierRuleAmbiguity[] | undefined;
    let observedSmoke: { readonly selector: string; readonly expected_outcome: string } | undefined;
    if (Array.isArray(command.proposals)) {
      const confirmedReqs = appService
        .listServiceRequirements(project.project_id, serviceMod.key)
        .filter((r) => r.validation_status === 'confirmed' && r.acceptance_criteria.length > 0);
      const revision = options?.discoveryRevisionId
        ? appService.getDiscoveryRevision(options.discoveryRevisionId)
        : options?.effectiveScope
          ? appService.findLatestDiscoveryRevisionForScope(options.effectiveScope)
          : null;
      const activeResolution = isInitialInventory(revision?.dossier) ? undefined : revision?.dossier.rule_resolution;

      inputs = [];
      for (const rawItem of command.proposals) {
        if (!isObject(rawItem) || typeof rawItem.title !== 'string' || !rawItem.title.trim()) {
          return blocked('invalid_case_proposal');
        }
        const rawSteps = Array.isArray(rawItem.steps)
          ? rawItem.steps.filter((s): s is Record<string, unknown> => isObject(s))
          : undefined;
        const proposedExpected =
          typeof rawItem.expected_outcome === 'string' && rawItem.expected_outcome.trim()
            ? rawItem.expected_outcome.trim()
            : null;
        const rawReqId = typeof rawItem.requirement_id === 'string' ? rawItem.requirement_id.trim() : undefined;
        const rawRuleId =
          typeof rawItem.rule_id === 'string'
            ? rawItem.rule_id.trim()
            : isObject(rawItem.expectation_metadata) && typeof rawItem.expectation_metadata.rule_id === 'string'
              ? rawItem.expectation_metadata.rule_id.trim()
              : undefined;

        const matchingDecision = activeResolution?.decisions.find(
          (d) =>
            (rawRuleId && (d.decision_id === rawRuleId || d.rule_key === rawRuleId)) ||
            (rawReqId && d.source_id === rawReqId),
        );
        const isContradictedOrPendingInResolution = Boolean(
          matchingDecision && matchingDecision.decision_status !== 'accredited',
        ) || Boolean(
          rawReqId &&
            activeResolution?.ambiguities.some((a) =>
              a.candidates.some((c) => c.source_id === rawReqId),
            ),
        );

        const verifiedReq =
          rawReqId && !isContradictedOrPendingInResolution
            ? confirmedReqs.find((r) => r.requirement_id === rawReqId)
            : undefined;
        const verifiedDecision =
          matchingDecision && matchingDecision.decision_status === 'accredited' && matchingDecision.expected_outcome
            ? matchingDecision
            : undefined;

        const isAccredited = Boolean(verifiedReq || verifiedDecision);
        const accreditedExpected = verifiedDecision?.expected_outcome ?? verifiedReq?.acceptance_criteria[0] ?? null;
        const accreditedSource: 'user' | 'ingested_doc' | 'missing' = !isAccredited
          ? 'missing'
          : verifiedDecision
            ? verifiedDecision.source_kind === 'confirmed_requirement'
              ? 'user'
              : 'ingested_doc'
            : verifiedReq!.source === 'ingested_doc'
              ? 'ingested_doc'
              : 'user';

        if (isAccredited && ((proposedExpected && proposedExpected !== accreditedExpected) ||
            rawSteps?.some(step => step.type === 'assert' && step.expected !== accreditedExpected))) {
          return blocked('oracle_content_mismatch');
        }
        const safeSteps = isAccredited
          ? normalizeStepsForProposal(rawSteps, routeUrl, accreditedExpected)
          : normalizeStepsForProposal(
              rawSteps?.filter((s) => s.type !== 'assert'),
              routeUrl,
              null,
            );

        const pendingReason = isContradictedOrPendingInResolution
          ? `La regla '${rawItem.title.trim()}' tiene contradicción o estado '${matchingDecision?.decision_status ?? 'pending'}' y requiere confirmación humana antes de emitir oráculo.`
          : proposedExpected
            ? `La expectativa propuesta ('${proposedExpected}') no cuenta con una fuente acreditada ni confirmación humana verificable.`
            : `¿Cuál es el resultado de negocio esperado para "${rawItem.title.trim()}"?`;

        inputs.push({
          case_id: typeof rawItem.case_id === 'string' ? rawItem.case_id : undefined,
          title: rawItem.title.trim(),
          ...(verifiedReq ? { requirement_id: verifiedReq.requirement_id } : {}),
          expected_outcome: isAccredited ? accreditedExpected : null,
          oracle_source: accreditedSource,
          ...(!isAccredited ? { business_risk_question: pendingReason } : {}),
          ...(verifiedDecision
            ? {
                expectation_metadata: {
                  rule_id: verifiedDecision.decision_id,
                  decision_status: verifiedDecision.decision_status,
                  ...(verifiedDecision.source_ref ? { source_ref: verifiedDecision.source_ref } : {}),
                  ...(verifiedDecision.source_version ? { source_version: verifiedDecision.source_version } : {}),
                  ...(verifiedDecision.scope_match ? { scope_match: verifiedDecision.scope_match } : {}),
                },
              }
            : {}),
          risk_level:
            rawItem.risk_level === 'high' || rawItem.risk_level === 'critical' || rawItem.risk_level === 'low'
              ? rawItem.risk_level
              : 'medium',
          risk_accepted: rawItem.risk_accepted === true,
          observation: isObject(rawItem.observation)
            ? rawItem.observation
            : { route: serviceMod.route_hint ?? '/' },
          inference: isObject(rawItem.inference)
            ? rawItem.inference
            : !isAccredited && proposedExpected
              ? {
                  rationale: pendingReason,
                  proposed_flow: `Pendiente de confirmación humana o fuente acreditada en ${serviceMod.route_hint ?? '/'}.`,
                  proposed_by: 'qap',
                }
              : undefined,
          steps: safeSteps,
        });
      }
    } else {
      const synthesized = await synthesizeProposalsFromProjectState(
        root,
        options?.effectiveScope?.module_key ?? serviceMod.key,
        baseUrl,
        serviceMod.route_hint ?? '/',
        deps,
        options,
      );
      inputs = synthesized.proposals;
      usedDiscoveryRevisionId = synthesized.discoveryRevisionId;
      ruleResolutionSummary = synthesized.ruleResolutionSummary;
      ruleAmbiguities = synthesized.ruleAmbiguities;
      observedSmoke = synthesized.observedSmoke;
    }

    const proposalRes = appService.proposeModuleCases({
      projectId: project.project_id,
      moduleKey: serviceMod.key,
      campaignId: snapshot.campaign?.campaign_id ?? null,
      proposals: inputs,
    });

    appService.upsertTask({
      projectId: project.project_id,
      campaignId: snapshot.campaign?.campaign_id ?? '',
      moduleId: serviceMod.module_id,
      kind: 'case_proposal',
      title: `Casos propuestos para '${moduleName}'`,
      status: proposalRes.pending_oracle.length > 0 ? 'waiting_decision' : 'completed',
      progressCurrent: proposalRes.proposed.length,
      progressTotal: Math.max(1, proposalRes.all_cases.length),
      pendingDecision:
        proposalRes.pending_oracle.length > 0
          ? {
              decision_id: `oracle-${serviceMod.module_id}`,
              kind: 'oracle',
              prompt: `Falta oráculo de negocio en ${proposalRes.pending_oracle.length} caso(s); los casos válidos ya pueden aprobarse por lote sin bloqueo.`,
              options: [
                { id: 'decide_oracles', label: 'Resolver los oráculos pendientes', effect: 'qap_plan.case_workflow.decide_oracles' },
                { id: 'approve_batch', label: 'Aprobar el lote de casos válidos', effect: 'qap_plan.case_workflow.approve_batch' },
              ],
              target_entity: { kind: 'module', id: serviceMod.module_id },
              blocking: false,
            }
          : null,
    });

    const pendingSmoke = observedSmoke && proposalRes.pending_oracle[0];
    return {
      status: 'proposed',
      epistemic_separation: true,
      ...(pendingSmoke && observedSmoke ? {
        suggested_oracle: { case_id: pendingSmoke.case_id, expected_outcome: observedSmoke.expected_outcome,
          assert_selector: observedSmoke.selector, assert_type: 'visible', status: 'inferred' },
      } : {}),
      module: moduleName,
      ...(usedDiscoveryRevisionId ? { discovery_revision_id: usedDiscoveryRevisionId } : {}),
      ...(ruleResolutionSummary ? { rule_resolution_summary: ruleResolutionSummary } : {}),
      ...(ruleAmbiguities && ruleAmbiguities.length > 0 ? { rule_ambiguities: ruleAmbiguities } : {}),
      proposed_cases: proposalRes.proposed,
      pending_oracle_cases: proposalRes.pending_oracle,
      non_blocking_pending_oracles: proposalRes.pending_oracle.length > 0,
      summary: {
        proposed_ready: proposalRes.proposed.length,
        pending_oracle: proposalRes.pending_oracle.length,
        total_cases: proposalRes.all_cases.length,
      },
      siguiente_accion: {
        tipo: proposalRes.proposed.length > 0 ? 'decision' : 'trabajo',
        // Without cases to approve there is nothing to send to qap_plan: qap_status says which case or module goes next.
        tool: proposalRes.proposed.length > 0 ? 'qap_plan' : 'qap_status',
        descripcion:
          proposalRes.proposed.length > 0
            ? 'Aprueba el lote de casos válidos (approve_batch) o resuelve los oráculos pendientes (decide_oracles).'
            : 'Mantén estos casos indeterminados. Investiga reglas de alcance compatible y continúa con otros casos evaluables. No repitas la propuesta ni pidas confirmar cada interpretación.',
      },
    };
  }

  if (action === 'decide_oracles') {
    if (!Array.isArray(command.decisions) || command.decisions.length === 0) {
      return blocked('invalid_oracle_decisions');
    }
    const decisions: OracleDecisionInput[] = [];
    for (const d of command.decisions) {
      const canonicalCaseId = isObject(d) && typeof d.case_id === 'string' ? canonicalizeCaseId(d.case_id) : '';
      if (
        !isObject(d) ||
        Object.keys(d).some((k) => !ALLOWED_ORACLE_DECISION_KEYS.has(k)) ||
        !canonicalCaseId ||
        typeof d.expected_outcome !== 'string' ||
        d.expected_outcome.trim().length < 3
      ) {
        return blocked('invalid_oracle_decision');
      }
      decisions.push({
        case_id: canonicalCaseId,
        expected_outcome: d.expected_outcome.trim(),
        assert_selector: typeof d.assert_selector === 'string' ? d.assert_selector.trim() : undefined,
        assert_type:
          d.assert_type === 'visible' ||
          d.assert_type === 'exists' ||
          d.assert_type === 'contains' ||
          d.assert_type === 'equals'
            ? d.assert_type
            : undefined,
        risk_accepted: d.risk_accepted === true,
        risk_note: typeof d.risk_note === 'string' ? d.risk_note.trim() : undefined,
      });
    }

    const allCases = appService.listServiceCases(project.project_id, targetModKey);
    const casesById = new Map(allCases.map((c) => [canonicalizeCaseId(c.case_id), c]));
    const matchedPairs: Array<{
      readonly current: (typeof allCases)[number];
      readonly decision: OracleDecisionInput;
    }> = [];
    for (const dec of decisions) {
      const found = casesById.get(dec.case_id);
      if (!found) {
        return blocked('case_not_found_in_scope', {
          operation: action,
          module: moduleName,
        });
      }
      const selector = dec.assert_selector || found.steps.find(step => step.type === 'assert')?.selector;
      matchedPairs.push({ current: found, decision: { ...dec, case_id: found.case_id,
        assert_type: dec.assert_type ?? suggestedCheck(dec.expected_outcome, typeof selector === 'string' ? selector : undefined) } });
    }

    // A read of an unchanged confirmed requirement creates no new decision, review or batch approval.
    if (matchedPairs.every(({ current, decision }) => {
      const req = appService.listServiceRequirements(project.project_id, targetModKey)
        .find(r => r.requirement_id === current.requirement_id);
      const assertion = current.steps.filter(s => s.type === 'assert');
      return req?.validation_status === 'confirmed' && req.source === 'user' && req.revision === current.requirement_revision &&
        req.acceptance_criteria.length === 1 && req.acceptance_criteria[0] === decision.expected_outcome &&
        current.confirmed_at && current.conformity_status !== 'rejected' && current.oracle_status === 'accredited' &&
        current.expectation.expected_outcome === decision.expected_outcome && !decision.risk_accepted && !decision.risk_note &&
        assertion.length === 1 && assertion[0].selector === decision.assert_selector &&
        assertion[0].assertion_type === decision.assert_type && assertion[0].expected === decision.expected_outcome &&
        (!['contains', 'equals'].includes(String(assertion[0].assertion_type)) || assertion[0].whole_text === true);
    })) return { status: 'unchanged', reused: true, case_ids: matchedPairs.map(p => p.current.case_id) };

    const reviewGateway = deps.ruleReviewGateway;
    if (!reviewGateway) {
      return blocked('human_review_gateway_required', {
        human_review_required: true,
        siguiente_accion: { tipo: 'decision', tool: 'qap_plan', module: moduleName,
          descripcion: 'Usa un cliente MCP que admita formularios de revisión humana o solicita al operador un gateway de revisión autorizado.' },
      });
    }

    const serviceMod = resolveMod();
    const modKey = serviceMod.key;

    const envName = options?.effectiveScope?.environment_name ?? snapshot.environment?.name ?? 'default';
    const tenantId = options?.effectiveScope?.tenant_id ?? snapshot.environment?.default_tenant ?? 'default';
    const role = options?.effectiveScope?.role ?? 'default';
    // La comprobación de visibilidad solo vale contra la exploración que la mostró: se anota la vigente del módulo.
    const latestModuleRevisionId = options?.effectiveScope && !options.discoveryRevisionId
      ? appService.findLatestDiscoveryRevisionForScope(options.effectiveScope)?.revision_id : undefined;
    const validatedDecisions: OracleDecisionInput[] = [];
    const recordedOracleConfirmations: Array<{
      readonly case_id: string;
      readonly decision_id: string;
      readonly requirement_id: string;
      readonly revision: number;
      readonly approval_id: string;
      readonly request_digest: string;
      readonly presented_statement_digest: string;
      readonly reviewer: string;
    }> = [];

    for (const { current, decision: dec } of matchedPairs) {
      const routePathname = current.observation.route || serviceMod.route_hint || '/';
      const structural = dec.expected_outcome === inventoryVisibilityExpectation && dec.assert_type === 'visible' && Boolean(dec.assert_selector);
      const revisionId = options?.discoveryRevisionId ??
        (structural ? latestModuleRevisionId : undefined) ?? null;
      const ruleKey = normalizeSlug(current.title).replace(/-/g, '_') || `case_${current.case_id}`;
      const requirementId =
        current.requirement_id?.trim() ||
        `REQ-${modKey.toUpperCase()}-${createHash('sha256')
          .update(JSON.stringify([project.project_id, modKey, envName, tenantId, role, routePathname, current.case_id]))
          .digest('hex')
          .slice(0, 10)}`;
      const existingReq = appService
        .listServiceRequirements(project.project_id, modKey)
        .find((r) => r.requirement_id === requirementId);
      const existingRevision = existingReq?.revision ?? 0;
      const questionId = `oracle:${current.case_id}:v${current.version}`;
      const questionText = (structural
        ? '¿Confirmas esta comprobación de pantalla? QAP mirará que el control siga visible. No es una regla del negocio.'
        : current.expectation.business_risk_question ??
          `¿Cuál es el resultado de negocio esperado para "${current.title}"?`) + replacedChecksNotice(current.steps);
      const assertType: RuleAssertType =
        dec.assert_type === 'visible' || dec.assert_type === 'exists' ||
        dec.assert_type === 'contains' || dec.assert_type === 'equals' ? dec.assert_type : 'contains';
      const scopeContext = {
        action: 'decide_oracles' as const,
        case_id: current.case_id,
        case_version: current.version,
        environment_name: envName,
        tenant_id: tenantId,
        role,
        route_pathname: routePathname,
        risk_level: current.risk_level,
        risk_accepted: Boolean(dec.risk_accepted),
        risk_note: dec.risk_note ?? null,
        assert_selector: dec.assert_selector ?? null,
        assert_type: assertType,
        ...(revisionId ? { discovery_revision_id: revisionId } : {}),
      };
      const proposal = {
        title: current.title,
        description: dec.expected_outcome,
        category: structural ? 'ui' as const : 'business_rule' as const,
        acceptance_criteria: [dec.expected_outcome],
      };
      const evidenceRefs = [...new Set(current.observation.evidence_refs)];
      const statementDigest = reviewDigest({
        moduleKey: modKey,
        caseId: current.case_id,
        caseVersion: current.version,
        ruleKey,
        questionId,
        questionText,
        proposal,
        scope: scopeContext,
        evidenceRefs,
      });
      const body = {
        projectRoot: root,
        applicationId: project.project_id,
        environmentId: snapshot.environment?.env_id ?? envName,
        moduleId: serviceMod.module_id,
        moduleKey: modKey,
        questionId,
        context: JSON.stringify(scopeContext),
        statementVersion: existingRevision + 1,
        statementDigest,
        requirementId,
        expectedRevision: existingRevision,
        proposal,
        question: {
          category: 'accion' as const,
          text: questionText,
          evidenceRefs: evidenceRefs.map((id) => ({ kind: 'evidence' as const, id, revision: 1 })),
        },
      };
      const request: HumanReviewRequest = {
        ...body,
        requestDigest: reviewDigest(body),
      };

      const review = await requestRuleReview(reviewGateway, request, options?.reviewInvocation);
      if (review.outcome === 'blocked') {
        return blocked(review.code, {
          human_review_required: true,
          case_id: current.case_id,
          non_blocking_for_other_cases: true,
          siguiente_accion: { tipo: 'trabajo', tool: 'qap_plan', module: moduleName,
            parametros: { module: moduleName, case_workflow: { action: 'review' } },
            descripcion: 'Conserva la propuesta pendiente. Recupera el lote evaluable sin reenviar la revisión cancelada.' },
          review_request_digest: request.requestDigest,
        });
      }
      const { decision: reviewDecision, mechanism } = review;

      const now = Date.now();
      const at = Date.parse(reviewDecision.decidedAt);
      const expiry = Date.parse(reviewDecision.expiresAt);
      if (
        reviewDecision.requestDigest !== request.requestDigest ||
        reviewDecision.presentedStatementDigest !== request.statementDigest ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(reviewDecision.approvalId) ||
        !cleanControlText(reviewDecision.reviewer, 200) ||
        !Number.isFinite(at) ||
        !Number.isFinite(expiry) ||
        at > now ||
        expiry <= now ||
        expiry <= at ||
        expiry - at > 15 * 60_000 ||
        !['confirm', 'reject', 'defer'].includes(reviewDecision.decision) ||
        appService.hasUsedRuleApprovalId(project.project_id, reviewDecision.approvalId)
      ) {
        return blocked('human_review_invalid', {
          human_review_required: true,
          case_id: current.case_id,
          review_request_digest: request.requestDigest,
        });
      }

      if (reviewDecision.decision !== 'confirm') {
        return blocked(
          reviewDecision.decision === 'reject' ? 'human_review_rejected' : 'human_review_deferred',
          {
            human_review_required: true,
            case_id: current.case_id,
            decision: reviewDecision.decision,
            review_request_digest: request.requestDigest,
          },
        );
      }

      const latestCase = appService.listServiceCases(project.project_id, modKey).find(c => c.case_id === current.case_id);
      const latestRequirement = appService.listServiceRequirements(project.project_id, modKey).find(r => r.requirement_id === requirementId);
      if (reviewDigest(latestCase ?? null) !== reviewDigest(current) || (latestRequirement?.revision ?? 0) !== existingRevision) {
        return blocked('case_review_context_changed', { case_id: current.case_id, review_request_digest: request.requestDigest });
      }

      const recorded = appService.recordRuleConfirmationDecision({
        projectId: project.project_id,
        moduleKey: modKey,
        requirementId,
        ruleKey,
        title: current.title,
        expectedOutcome: dec.expected_outcome,
        questionId,
        questionText,
        decision: 'confirm',
        approvalId: reviewDecision.approvalId,
        requestDigest: request.requestDigest,
        presentedStatementDigest: reviewDecision.presentedStatementDigest,
        reviewer: reviewDecision.reviewer.trim(),
        mechanism,
        decidedAt: reviewDecision.decidedAt,
        evidenceRefs,
        discoveryRevisionId: revisionId,
        scope: {
          environment_name: envName,
          tenant_id: tenantId,
          role,
          route_pathname: routePathname,
          scope_declaration: 'exact',
        },
        assertSelector: dec.assert_selector ?? null,
        assertType,
        structural,
      });

      validatedDecisions.push(dec);
      recordedOracleConfirmations.push({
        case_id: current.case_id,
        decision_id: recorded.decision.decision_id,
        requirement_id: recorded.requirement!.requirement_id,
        revision: recorded.requirement!.revision,
        approval_id: reviewDecision.approvalId,
        request_digest: request.requestDigest,
        presented_statement_digest: reviewDecision.presentedStatementDigest,
        reviewer: reviewDecision.reviewer.trim(),
      });
    }

    const res = appService.decideCaseOracles({
      projectId: project.project_id,
      moduleKey: moduleName,
      decisions: validatedDecisions,
    });
    return {
      status: 'updated',
      module: moduleName,
      updated_cases: res.updated,
      missing_cases: res.missing_cases,
      human_confirmations: recordedOracleConfirmations,
      siguiente_accion: {
        tipo: 'decision',
        tool: 'qap_plan',
        descripcion: 'Oráculos acreditados. Confirma el lote de casos listos con action=approve_batch.',
      },
    };
  }

  if (action === 'approve_batch') {
    let caseIds: string[] | undefined;
    if (command.case_ids !== undefined) {
      const parsed = parseExplicitCaseIds(command.case_ids);
      if (!parsed) {
        return blocked('invalid_case_command');
      }
      caseIds = parsed;
    }

    const allModuleCases = appService.listServiceCases(project.project_id, targetModKey);
    const requestedCases = caseIds
      ? selectRequestedCasesInScope(allModuleCases, caseIds)
      : allModuleCases;
    if (!requestedCases) {
      return blocked('case_not_found_in_scope', {
        operation: action,
        module: moduleName,
      });
    }

    const skippedPending = requestedCases.filter((c) => c.conformity_status === 'pending_oracle');
    const eligibleCases = requestedCases.filter(
      (c) =>
        c.conformity_status !== 'pending_oracle' &&
        c.conformity_status !== 'rejected' &&
        c.oracle_status !== 'missing_oracle' &&
        c.risk_decision !== 'pending' &&
        c.steps.length > 0,
    );

    if (eligibleCases.length === 0 || (caseIds && eligibleCases.length !== requestedCases.length)) {
      return blocked(skippedPending.length > 0 ? 'oracle_required' : 'no_eligible_cases', {
        skipped_pending_oracle: skippedPending.map((c) => c.case_id),
      });
    }

    const withoutAssertion = eligibleCases.filter(c => !hasBusinessAssertion(c.steps, c.expectation.expected_outcome) &&
      !hasReviewedInventoryVisibility(appService, c));
    if (withoutAssertion.length) return blocked('executable_oracle_required', {
      case_ids: withoutAssertion.map(c => c.case_id),
      siguiente_accion: { tipo: 'trabajo', tool: 'qap_plan', module: moduleName,
        descripcion: 'Propón una aserción ejecutable que compruebe la expectativa acreditada, o selecciona los casos aptos para el lote.' },
    });

    // Nadie debe autorizar lo que no ve.
    const hidden = eligibleCases.filter(c => hidesText(c.title, c.expectation.expected_outcome, c.steps) || arrivesHidden(reviewedText(c))).map(c => c.case_id);
    if (hidden.length > 0) return blocked('case_text_hidden', { case_ids: hidden, razon: 'Hay texto tapado en el caso. Propónlo de nuevo sin ese texto antes de pedir su aprobación.' });

    // Antes de preguntar: un caso que cambia datos tiene sus propias comprobaciones.
    const changing = eligibleCases.filter(c => hasEffects(c.steps));
    if (changing.length > 0) {
      const url = snapshot.environment?.base_url;
      const reachable = url && (isLocal(url) || (externalEnabled(process.env) && !appService.isProductionAddress(url) && !nameSigns(url).real && !addressProblem(new URL(url).origin)));
      if (!effectsEnabled(process.env) || !reachable) return blocked('effects_not_available', { case_ids: changing.map(c => c.case_id) });
      try { for (const c of changing) parseSteps(c.case_id, c.steps, new URL(url).origin, EFFECTS); }
      catch (error) {
        if (error instanceof FlowPlanError) return blocked(error.code, { razon: error.detail });
        throw error;
      }
    }

    const alreadyConfirmed = eligibleCases.every(
      (c) =>
        ['approved', 'pass', 'fail', 'not_run', 'technical_error', 'human_accepted'].includes(c.conformity_status) &&
        Boolean(c.confirmed_at),
    );

    const serviceMod = resolveMod();
    const modKey = serviceMod.key;

    let approvedByReviewer = eligibleCases[0]?.confirmed_by ?? 'qa_user';
    let batchApprovalEvidence:
      | {
          readonly approval_id: string;
          readonly request_digest: string;
          readonly presented_statement_digest: string;
          readonly reviewer: string;
          readonly decided_at: string;
          readonly mechanism: string;
        }
      | undefined;

    if (!alreadyConfirmed) {
      const reviewGateway = deps.ruleReviewGateway;
      if (!reviewGateway) {
        return blocked('human_review_gateway_required', {
          human_review_required: true,
          siguiente_accion: { tipo: 'decision', tool: 'qap_plan', module: moduleName,
            descripcion: 'Usa un cliente MCP que admita formularios de revisión humana o solicita al operador un gateway de revisión autorizado.' },
        });
      }

      const sortedEligible = [...eligibleCases].sort((a, b) => a.case_id.localeCompare(b.case_id));
      const batchDigest = reviewDigest(
        sortedEligible.map((c) => ({
          case_id: c.case_id,
          version: c.version,
          requirement_id: c.requirement_id,
          requirement_revision: c.requirement_revision,
          confirmation_digest: c.confirmation_digest ?? `${c.case_id}:${c.version}`,
        })),
      );
      const envName = options?.effectiveScope?.environment_name ?? snapshot.environment?.name ?? 'default';
      const tenantId = options?.effectiveScope?.tenant_id ?? snapshot.environment?.default_tenant ?? 'default';
      const role = options?.effectiveScope?.role ?? 'default';
      const revisionId = options?.discoveryRevisionId ?? null;
      const batchQuestionId = `approve_batch:${modKey}:${batchDigest.slice(0, 16)}`;
      const batchQuestionText = `¿Confirmar la aprobación del lote de ${sortedEligible.length} caso(s) de prueba verificados para el módulo '${moduleName}'?`;
      const batchScopeContext = {
        action: 'approve_batch' as const,
        module_key: modKey,
        environment_name: envName,
        tenant_id: tenantId,
        role,
        ...(revisionId ? { discovery_revision_id: revisionId } : {}),
        cases: sortedEligible.map((c) => ({
          case_id: c.case_id,
          version: c.version,
          requirement_id: c.requirement_id,
          requirement_revision: c.requirement_revision,
          confirmation_digest: c.confirmation_digest,
        })),
      };
      const batchProposal = {
        title: `Lote de ${sortedEligible.length} caso(s) para '${moduleName}'`,
        description: sortedEligible
          .map(reviewedText)
          .join('\n\n'),
        category: 'functional' as const,
      };
      const statementDigest = reviewDigest({
        moduleKey: modKey,
        batchDigest,
        questionId: batchQuestionId,
        proposal: batchProposal,
        scope: batchScopeContext,
      });
      const batchReqId = `BATCH-${modKey.toUpperCase()}-${batchDigest.slice(0, 10)}`;
      const body = {
        projectRoot: root,
        applicationId: project.project_id,
        environmentId: snapshot.environment?.env_id ?? envName,
        moduleId: serviceMod.module_id,
        moduleKey: modKey,
        questionId: batchQuestionId,
        context: JSON.stringify(batchScopeContext),
        statementVersion: 1,
        statementDigest,
        requirementId: batchReqId,
        expectedRevision: 0,
        proposal: batchProposal,
        question: {
          category: 'accion' as const,
          text: batchQuestionText,
          evidenceRefs: [],
        },
      };
      const request: HumanReviewRequest = {
        ...body,
        requestDigest: reviewDigest(body),
      };

      const review = await requestRuleReview(reviewGateway, request, options?.reviewInvocation);
      if (review.outcome === 'blocked') {
        return blocked(review.code, {
          human_review_required: true,
          review_request_digest: request.requestDigest,
        });
      }
      const { decision: reviewDecision, mechanism } = review;

      const now = Date.now();
      const at = Date.parse(reviewDecision.decidedAt);
      const expiry = Date.parse(reviewDecision.expiresAt);
      if (
        reviewDecision.requestDigest !== request.requestDigest ||
        reviewDecision.presentedStatementDigest !== request.statementDigest ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(reviewDecision.approvalId) ||
        !cleanControlText(reviewDecision.reviewer, 200) ||
        !Number.isFinite(at) ||
        !Number.isFinite(expiry) ||
        at > now ||
        expiry <= now ||
        expiry <= at ||
        expiry - at > 15 * 60_000 ||
        !['confirm', 'reject', 'defer'].includes(reviewDecision.decision) ||
        appService.hasUsedRuleApprovalId(project.project_id, reviewDecision.approvalId)
      ) {
        return blocked('human_review_invalid', {
          human_review_required: true,
          review_request_digest: request.requestDigest,
        });
      }

      if (reviewDecision.decision !== 'confirm') {
        return blocked(
          reviewDecision.decision === 'reject' ? 'human_review_rejected' : 'human_review_deferred',
          {
            human_review_required: true,
            decision: reviewDecision.decision,
            review_request_digest: request.requestDigest,
          },
        );
      }

      const latestCases = appService.listServiceCases(project.project_id, targetModKey);
      const latestRequested = caseIds ? selectRequestedCasesInScope(latestCases, caseIds) : latestCases;
      if (!latestRequested || reviewDigest(latestRequested) !== reviewDigest(requestedCases)) {
        return blocked('case_review_context_changed', { review_request_digest: request.requestDigest });
      }
      appService.recordHumanApprovalReceipt({
        projectId: project.project_id,
        approvalId: reviewDecision.approvalId,
        requestDigest: request.requestDigest,
        presentedStatementDigest: reviewDecision.presentedStatementDigest,
        reviewer: reviewDecision.reviewer.trim(),
        mechanism,
        decidedAt: reviewDecision.decidedAt,
        kind: 'approve_batch',
      });

      approvedByReviewer = reviewDecision.reviewer.trim();
      batchApprovalEvidence = {
        approval_id: reviewDecision.approvalId,
        request_digest: request.requestDigest,
        presented_statement_digest: reviewDecision.presentedStatementDigest,
        reviewer: approvedByReviewer,
        decided_at: reviewDecision.decidedAt,
        mechanism,
      };
    }

    const approval = appService.approveCaseBatch({
      projectId: project.project_id,
      moduleKey: moduleName,
      caseIds,
      approvedBy: approvedByReviewer,
    });
    if (approval.status === 'blocked') {
      return blocked(approval.code ?? 'case_approval_blocked', {
        skipped_pending_oracle: approval.skipped_pending_oracle.map((c) => c.case_id),
      });
    }

    const storage = new FileSystemStorage({ rootDir: root });
    const modDir = join(root, '.qa', 'modules', moduleName);
    mkdirSync(modDir, { recursive: true });
    if (!existsSync(join(modDir, 'context.yaml'))) {
      await storage.saveModuleContext(moduleName, {
        _version: '2',
        module: moduleName,
        routes: [serviceMod.route_hint ?? '/'],
      });
    }

    const validator = new SchemaValidator();
    const flows = approval.approved_cases.filter(tc => hasEffects(tc.steps)).map(tc => tc.case_id);
    for (const tc of approval.approved_cases) {
      // No se escribe entre las pruebas normales: qap_test no debe ni intentarlo.
      if (flows.includes(tc.case_id)) continue;
      const normalizedTc = materializeReviewedCase(tc, moduleName);
      const tcValidation = validator.validateTcCase(normalizedTc);
      if (!tcValidation.valid) {
        return blocked('invalid_test_case', { case_id: tc.case_id, errors: tcValidation.errors });
      }
      await storage.saveTestCase(moduleName, normalizedTc, `TC-${tc.case_id}`);
    }

    return {
      status: 'approved',
      idempotent: approval.idempotent,
      duplicate_confirmation_prevented: approval.duplicate_confirmation_prevented,
      confirmation_digest: approval.confirmation_digest,
      ...(batchApprovalEvidence ? { evidence: batchApprovalEvidence } : {}),
      module: moduleName,
      cases: approval.approved_cases.map((c) => ({
        case_id: c.case_id,
        version: c.version,
        requirement_id: c.requirement_id,
        requirement_revision: c.requirement_revision,
        conformity_status: c.conformity_status,
      })),
      skipped_pending_oracle: approval.skipped_pending_oracle.map((c) => ({
        case_id: c.case_id,
        title: c.title,
        question: c.expectation.business_risk_question,
      })),
      ...(flows.length ? { casos_que_cambian_datos: flows } : {}),
      siguiente_accion: flows.length === approval.approved_cases.length ? {
        tipo: 'trabajo', tool: FLOW_TOOL, parametros: { accion: 'preparar', casos: flows },
        descripcion: 'Casos aprobados. Cambian datos, así que falta un permiso para la lista exacta de acciones.',
      } : {
        tipo: 'trabajo',
        tool: 'qap_plan',
        descripcion: `Lote aprobado (${approval.approved_cases.length} caso(s)). Genera el plan DAG con qap_plan antes de ejecutar qap_test.`,
      },
    };
  }

  if (action === 'accept_case_gap') {
    const acceptance = command.acceptance;
    if (
      !isObject(acceptance) ||
      typeof acceptance.case_id !== 'string' ||
      typeof acceptance.reason !== 'string' ||
      acceptance.reason.trim().length < 15
    ) {
      return blocked('invalid_human_acceptance', {
        razon: 'La aceptación humana requiere case_id y reason de al menos 15 caracteres.',
      });
    }
    const canonicalCaseId = canonicalizeCaseId(acceptance.case_id);
    if (!canonicalCaseId) {
      return blocked('invalid_human_acceptance', {
        razon: 'La aceptación humana requiere case_id y reason de al menos 15 caracteres.',
      });
    }
    try {
      const recorded = appService.recordCaseHumanAcceptance({
        projectId: project.project_id,
        caseId: canonicalCaseId,
        moduleKey: moduleName,
        acceptedBy: 'qa_user',
        reason: acceptance.reason.trim(),
      });
      if (!recorded) {
        return blocked('case_result_not_found');
      }
      return {
        status: 'human_accepted',
        module: moduleName,
        case_result: recorded,
      };
    } catch (err) {
      if (err instanceof LineagedCaseError) {
        return blocked('case_result_not_found');
      }
      throw err;
    }
  }

  return blocked('invalid_case_command');
}
