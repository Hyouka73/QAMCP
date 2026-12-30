import { existsSync, mkdirSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

import { CaseGenerator, FileSystemStorage } from '@qap/knowledge';
import { normalizeSlug, SchemaValidator, validateExpectedRequirement, type ServiceTestCaseRecord, type TCCase } from '@qap/shared';

import { hasReviewedInventoryVisibility } from '../application/discovery-case-evidence.js';
import type { DiscoveryDossierScope } from '../application/discovery-dossier.js';
import { stableStringify } from '../application/lineaged-case.js';
import { knownFlows, priorCaseChanged, withPriorCases } from '../application/prior-cases.js';
import type { RuleReviewInvocation } from '../client-elicitation-authorizers.js';
import { reviewDigest } from '../host-review.js';
import { currentInventory } from '../application/observe-pending.js';
import { answeredGateway, askRules, casesToAsk, markAsked, visibleTexts, walksFromInventory } from '../application/rule-questions.js';

import { hasBusinessAssertion, materializeReviewedCase, runConversationalCaseWorkflow } from './conversational-case-workflow.js';
import { ModuleObservationBridge } from './module-observation-bridge.js';
import { binding, isObject, type StateDependencies } from './state-services.js';

export interface CaseProposal { requirement_id: string; expected_revision: number; name: string; steps: TCCase['steps'] }
export interface CaseWorkflowCommand { action: 'generate' | 'review'; proposals?: CaseProposal[] }
const blocked = (code: string, extra = {}) => ({ status: 'blocked', code, ...extra });

export async function caseReviewRequest(root: string, module: string, cases: TCCase[], deps: StateDependencies) {
  const bound = binding(root, deps);
  if (!bound) return { error: 'knowledge_unbound' } as const;
  const bridge = new ModuleObservationBridge(bound.store, { ...bound, projectRoot: root });
  const identity = await bridge.resolve(module);
  if (identity.status !== 'resolved') return { error: identity.status } as const;
  if (!cases.length) return { error: 'no_test_cases' } as const;
  const requirements = [];
  for (const tc of [...cases].sort((a,b) => a.id.localeCompare(b.id))) {
    const requirement = tc.source_rule_id ? await bound.store.get(bound.applicationId, 'requirement', tc.source_rule_id) : null;
    if (!requirement || requirement.entity.module_key !== identity.link.moduleKey || !requirement.entity.is_active ||
      requirement.entity.validation_status !== 'confirmed' || !validateExpectedRequirement(requirement.entity).valid || !requirement.entity.acceptance_criteria?.length) return { error: 'confirmed_oracle_required' } as const;
    requirements.push({ id: requirement.id, revision: requirement.revision, digest: reviewDigest(requirement.entity) });
  }
  const body = { projectRoot: root, applicationId: bound.applicationId, environmentId: bound.environmentId,
    module, context: identity.fingerprint, requirements, cases: [...cases].sort((a,b) => a.id.localeCompare(b.id)) };
  return { request: { ...body, requestDigest: reviewDigest(body) }, bound } as const;
}

/** For a canonical project every executable case requires an exact host receipt, including manually edited files. */
export async function verifyCaseApproval(root: string, module: string, cases: TCCase[], deps: StateDependencies,
  options: { structuralOnly?: boolean } = {}) {
  const bound = binding(root, deps);
  if (!bound?.moduleBindings?.length && !bound?.caseReviewGateway && deps.applicationService) {
    const project = deps.applicationService.findActiveProjectByRoot(root);
    if (!project) return bound ? { allowed: false, code: 'project_not_found' } : { allowed: true };
    if (!cases.length) return { allowed: false, code: 'no_test_cases' };
    const serviceCases = deps.applicationService.listServiceCases(project.project_id, module);
    const requirements = deps.applicationService.listServiceRequirements(project.project_id, module);
    const receipts = [];
    for (const tc of cases) {
      if (priorCaseChanged(tc, deps.applicationService.listServiceCases(project.project_id))) return { allowed: false, code: 'previous_case_changed',
        message: 'Un caso previo cambió o dejó de estar aprobado. Propón de nuevo este caso con casos_previos para tomar sus pasos actuales, y apruébalo.' };
      const match = serviceCases.find(sc => sc.case_id === tc.id);
      if (!match) return { allowed: false, code: 'case_approval_required' };
      if (match.oracle_status === 'missing_oracle' ||
          (!options.structuralOnly && !hasBusinessAssertion(match.steps, match.expectation.expected_outcome) &&
            !hasReviewedInventoryVisibility(deps.applicationService, match))) {
        return { allowed: false, code: 'executable_oracle_required' };
      }
      if (!match.confirmed_at || !match.confirmation_digest ||
          ['pending_oracle', 'rejected', 'proposed'].includes(match.conformity_status)) {
        return { allowed: false, code: 'case_approval_required' };
      }
      if (stableStringify(tc) !== stableStringify(materializeReviewedCase(match, module))) {
        return { allowed: false, code: 'case_approval_content_mismatch' };
      }
      if (match.requirement_id) {
        const current = requirements.find(req => req.requirement_id === match.requirement_id);
        if (!current || current.validation_status !== 'confirmed' || current.revision !== match.requirement_revision) {
          return { allowed: false, code: 'case_oracle_revision_changed' };
        }
      }
      receipts.push({ case_id: tc.id, version: match.version, id: match.requirement_id,
        revision: match.requirement_revision, digest: match.confirmation_digest });
    }
    return {
      allowed: true,
      request_digest: reviewDigest({ projectId: project.project_id, module, cases: receipts }),
      requirements: receipts.filter(receipt => receipt.id !== null),
    };
  }
  if (!bound) return { allowed: true };
  if (deps.prepareWorkspace && !bound.moduleBindings?.length && !bound.caseReviewGateway) return { allowed: true };
  const value = await caseReviewRequest(root, module, cases, deps);
  if ('error' in value) return { allowed: false, code: value.error };
  if (!value.bound.caseReviewGateway) return { allowed: false, code: 'case_review_gateway_required' };
  return value.bound.caseReviewGateway.approvedCases(value.request)
    ? { allowed: true, request_digest: value.request.requestDigest, requirements: value.request.requirements }
    : { allowed: false, code: 'case_approval_required', review_request_digest: value.request.requestDigest };
}

/** What was explored of this section, as cases that still need the rule of the person. */
async function exploredWalks(root: string, module: string, deps: StateDependencies): Promise<Record<string, unknown>[] | undefined> {
  const service = deps.applicationService!;
  const inventory = await currentInventory(root, deps).catch(() => undefined);
  const found = service.resumeProject(service.findActiveProjectByRoot(root)!.project_id, { readOnly: true }).modules
    .find(item => item.title.toLowerCase() === module.toLowerCase() || item.key === normalizeSlug(module));
  if (!inventory || !found?.route_hint) return undefined;
  let entry: string;
  try { entry = new URL(found.route_hint, 'http://qap.invalid').pathname; } catch { return undefined; }
  const walks = walksFromInventory(inventory, entry, found.title);
  // Without a text to choose from there would be nothing to ask.
  return walks.some(walk => visibleTexts(inventory, (walk.observation as { route: string }).route).length) ? walks : undefined;
}

/** The questions that are left, together and once. Every rule goes through the same confirmation as any other. */
async function askForRules(root: string, cases: readonly ServiceTestCaseRecord[], deps: StateDependencies, options: Parameters<typeof caseWorkflow>[4]): Promise<Record<string, unknown>> {
  const next = { tipo: 'trabajo', tool: 'qap_status', descripcion: 'Continúa con lo que falta del plan.', parametros: { targetPath: root } };
  const inventory = await currentInventory(root, deps).catch(() => undefined);
  const pending = casesToAsk(root, cases, inventory);
  if (!inventory || !pending.length) return { status: 'unchanged', code: 'no_rules_to_ask', siguiente_accion: next };
  const reply = deps.askPerson && await askRules(root, pending, inventory, deps.askPerson, options?.reviewInvocation?.signal);
  if (!reply) {
    if (!options?.reviewInvocation?.signal?.aborted) markAsked(root, pending);
    return blocked('rule_question_unanswered', { message: 'La persona no respondió la pregunta sobre las reglas. Los casos siguen por confirmar: no cuentan como prueba aprobada ni fallida.',
      siguiente_accion: { tipo: 'decision', tool: 'qap_status', descripcion: 'Cuéntale qué se vio y pregúntale en el chat qué debe mostrar cada pantalla. No lo supongas.' } });
  }
  const confirmed: string[] = [];
  let left = reply.answered.map(({ item }) => item);
  try {
    for (const module of new Set(reply.answered.map(({ item }) => item.module_key))) {
      const own = reply.answered.filter(({ item }) => item.module_key === module);
      const value = await runConversationalCaseWorkflow(root, module, { action: 'decide_oracles', decisions: own.map(({ item, rule }) => ({ case_id: item.case_id,
        expected_outcome: rule.text, assert_selector: rule.selector, assert_type: 'contains' })) }, { ...deps, ruleReviewGateway: answeredGateway(own) },
      options?.effectiveScope?.module_key === module ? options : { ...options, discoveryRevisionId: undefined });
      if (value.status === 'blocked') return { ...value, reglas_sin_guardar: left.map(item => item.title), aviso: 'La persona contestó, pero estas reglas no se guardaron. Díselo: los casos siguen por confirmar.' };
      confirmed.push(...own.map(({ item }) => item.title));
      left = left.filter(item => item.module_key !== module);
    }
  } finally {
    // Without this note the same questions would come back after a failure.
    if (left.length) markAsked(root, left);
  }
  return { status: 'updated', reglas_confirmadas: confirmed, por_confirmar: reply.unknown.map(item => item.title), ...(reply.left ? { faltan_por_preguntar: reply.left } : {}), siguiente_accion: next };
}

export async function caseWorkflow(
  root: string,
  module: string,
  command: unknown,
  deps: StateDependencies,
  options?: { discoveryRevisionId?: string; effectiveScope?: DiscoveryDossierScope & { readonly base_url?: string }; reviewInvocation?: RuleReviewInvocation },
) {
  const bound = binding(root, deps);
  if (
    isObject(command) &&
    !bound?.moduleBindings?.length &&
    deps.applicationService?.findActiveProjectByRoot(root)
  ) {
    const cases = deps.applicationService.listServiceCases(deps.applicationService.findActiveProjectByRoot(root)!.project_id);
    if (command.action === 'ask_rules') return askForRules(root, cases, deps, options);
    const proposed = command.action === 'propose_from_observations' && command.proposals === undefined ? await exploredWalks(root, module, deps) : undefined;
    const expanded = withPriorCases(proposed?.length ? { ...command, proposals: proposed } : command, cases);
    if ('code' in expanded) return expanded;
    const value = await runConversationalCaseWorkflow(root, module, expanded.command, deps, options);
    // The next step names its section, so nobody has to guess it.
    const next = 'siguiente_accion' in value ? value.siguiente_accion as Record<string, unknown> | undefined : undefined;
    if (next?.tool === 'qap_plan' && !next.parametros) Object.assign(next, { module, parametros: { targetPath: root, module } });
    return ['generate', 'propose_from_observations', 'review'].includes(String(command.action)) ? { ...value, ...knownFlows(cases) } : value;
  }
  if (!isObject(command) || !['generate','review'].includes(String(command.action)) || Object.keys(command).some(k => !['action','proposals'].includes(k))) return blocked('invalid_case_command');
  if (!bound) return blocked('knowledge_unbound');
  const identity = await new ModuleObservationBridge(bound.store, { ...bound, projectRoot: root }).resolve(module);
  if (identity.status !== 'resolved') return blocked(identity.status);
  const storage = new FileSystemStorage({ rootDir: root });
  const dir = join(root, '.qa/modules', module); mkdirSync(dir, { recursive: true });
  const lock = join(dir, 'case-workflow.lock');
  let descriptor: number;
  try { descriptor = openSync(lock, 'wx'); } catch { return blocked('case_workflow_busy'); }
  try {
    if (command.action === 'generate') {
      if (command.proposals !== undefined && (!Array.isArray(command.proposals) || command.proposals.length > 100)) return blocked('invalid_case_proposals');
      const proposals = (command.proposals ?? []) as CaseProposal[];
      const page = await bound.store.query(bound.applicationId, 'requirement', { references: { kind: 'module', id: identity.module.id }, limit: 100 });
      if (page.next_cursor) return blocked('requirement_inventory_truncated');
      const ready = page.items.filter(r => r.entity.module_key === identity.link.moduleKey && r.entity.is_active && r.entity.validation_status === 'confirmed' && validateExpectedRequirement(r.entity).valid);
      const prepared: TCCase[] = [];
      for (const p of proposals) {
        if (!isObject(p) || Object.keys(p).some(k => !['requirement_id','expected_revision','name','steps'].includes(k)) || typeof p.name !== 'string' || !p.name.trim() || p.name.length > 200 || !Array.isArray(p.steps) || p.steps.length > 100) return blocked('invalid_case_proposal');
        const requirement = ready.find(r => r.id === p.requirement_id && r.revision === p.expected_revision);
        if (!requirement) return blocked('requirement_not_confirmed_or_changed');
        if (!requirement.entity.acceptance_criteria?.length || !p.steps.some(s => s.type === 'assert' && s.selector &&
          ((['equals','contains','attribute'].includes(s.assertion_type ?? '') && typeof s.expected === 'string' && s.expected.length > 0) ||
           (['visible','exists','not_visible','not_exists'].includes(s.assertion_type ?? '')) ||
           (s.assertion_type === 'count' && Number.isInteger(s.expected_count))))) return blocked('oracle_required');
        const tc = { ...CaseGenerator.generateCase({ moduleName: module, caseName: p.name, steps: p.steps }), source_rule_id: requirement.id, case_category: 'happy_path' as const };
        if (!new SchemaValidator().validateTcCase(tc).valid) return blocked('invalid_test_case');
        if (prepared.some(c => c.id === tc.id)) return blocked('duplicate_case_ids');
        prepared.push(tc);
      }
      // Preflight every collision before publishing any file; never overwrite edited proposals.
      for (const tc of prepared) {
        const path = join(dir, 'tests', 'TC-' + tc.id + '.yaml');
        if (existsSync(join(dir, 'tests', tc.id + '.yaml'))) return blocked('case_edit_preserved', { case_id: tc.id });
        if (existsSync(path)) {
          const prior = await storage.getTestCase(module, 'TC-' + tc.id);
          if (reviewDigest(prior) !== reviewDigest(tc)) return blocked('case_edit_preserved', { case_id: tc.id });
        }
      }
      const planned = (await storage.getLifecycleState()).session?.plan?.find(p => p.module === module);
      if (!existsSync(join(dir, 'context.yaml'))) await storage.saveModuleContext(module, { _version: '2', module, routes: planned?.path ? [planned.path] : [] });
      for (const tc of prepared) await storage.saveTestCase(module, tc, 'TC-' + tc.id);
      return { status: 'proposed', cases: prepared, approval: 'required',
        blocked_cases: ready.filter(r => !prepared.some(c => c.source_rule_id === r.id)).map(r => ({ requirement_id: r.id, revision: r.revision, code: 'executable_oracle_required', acceptance_criteria: r.entity.acceptance_criteria ?? [] })),
        next_safe_action: 'Revisar los pasos y resultados esperados; qap_plan con case_workflow.action=review.' };
    }
    if (command.proposals !== undefined) return blocked('invalid_case_command');
    const cases = await Promise.all((await storage.listTestCases(module)).map(id => storage.getTestCase(module, id)));
    const value = await caseReviewRequest(root, module, cases, deps);
    if ('error' in value) return blocked(value.error!);
    if (!bound.caseReviewGateway) return blocked('case_review_gateway_required');
    if (bound.caseReviewGateway.approvedCases(value.request)) return { status: 'approved', idempotent: true,
      request_digest: value.request.requestDigest, cases: cases.map(c => c.id) };
    const decision = bound.caseReviewGateway.request('cases', value.request);
    if (!decision) return blocked('case_review_pending', { review_request_digest: value.request.requestDigest, cases });
    if (decision.decision !== 'approve') return blocked('case_review_rejected');
    bound.caseReviewGateway.acceptCases(value.request);
    return { status: 'approved', request_digest: value.request.requestDigest, cases: cases.map(c => c.id), approval_id: decision.approvalId };
  } finally { closeSync(descriptor); unlinkSync(lock); }
}
