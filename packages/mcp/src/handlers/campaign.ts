import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { FileSystemStorage } from '@qap/knowledge';
import { SchemaValidator, type ServiceRequirementRecord } from '@qap/shared';

import type { DiscoveryRevisionRecord } from '../application/discovery-dossier.js';
import { inspectedInitialView, inventoryVisibilityExpectation } from '../application/discovery-case-evidence.js';
import { resolveContainedPath } from '../application/safe-storage.js';
import { stableStringify } from '../application/lineaged-case.js';
import { suggestedCheck } from '../application/suggested-check.js';
import type { McpInvocationContext } from '../dispatcher.js';

import { Continuity } from './continuity.js';
import { materializeReviewedCase } from './conversational-case-workflow.js';
import { PlanHandler } from './plan.handler.js';
import { ReportHandler } from './report.handler.js';
import type { ProjectKnowledgeBinding, StateDependencies } from './state-services.js';
import { TestHandler, type SyntheticFixture, type TestHandlerOptions } from './test.handler.js';

export interface ReviewedRead {
  pin: SyntheticFixture;
  requirement: string;
  selector: string;
}

type Data = Record<string, unknown>;
function parse(reply: CallToolResult): Data {
  const first = reply.content[0];
  return first?.type === 'text' ? JSON.parse(first.text) : {};
}

export function inventoryPlan(revision: DiscoveryRevisionRecord, scope?: string[]) {
  const d = revision.dossier;
  return (d.inventory?.modules ?? []).filter(m => !scope || scope.includes(m.key)).flatMap(m =>
    m.paths.flatMap(path => {
      const view = inspectedInitialView(d, path);
      if (!view) return [];
      const fields = view.controls.filter(c => c.required_in_dom);
      const controls = view.controls.filter(c => c.visibility === 'visible' && !c.disabled);
      const dependencies = (d.relations ?? []).filter(r => r.to_route_index === view.route_index)
        .map(r => d.routes[r.from_route_index]?.authorized_pathname).filter(p => p && p !== path);
      return [{ module: m.key, path, evidence: view.evidence_id, dependencies,
        structural: { headings: view.headings.length, visible_controls: controls.length,
          required_fields: fields.length, forms: view.forms_count },
        proposals: [
          ...fields.slice(0, 4).map((_, i) => 'Validar campo obligatorio vacío ' + (i + 1) + ' en ' + path),
          ...controls.filter(c => c.tag === 'button').slice(0, 4).map((_, i) => 'Comprobar disponibilidad del botón ' + (i + 1) + ' en ' + path),
          ...(view.links_count ? ['Verificar los ' + view.links_count + ' enlaces de navegación de ' + path] : []),
          'Comprobar la estructura de encabezados en ' + path,
        ], oracle: 'missing', functional_verdict: 'indeterminate' }];
    })).sort((a, b) => a.dependencies.length - b.dependencies.length ||
      b.structural.required_fields - a.structural.required_fields || b.structural.forms - a.structural.forms);
}

export function projectCase(req: ServiceRequirementRecord, read: ReviewedRead) {
  const expected = req.acceptance_criteria[0];
  // Una comprobación de pantalla ya tiene su caso; no es una regla de la que sacar otro.
  if (expected === inventoryVisibilityExpectation) return;
  if (req.validation_status !== 'confirmed' || req.source !== 'user' || !expected?.trim() ||
      req.acceptance_criteria.length !== 1 || !['low', 'medium'].includes(req.risk_level)) return;
  const hash = createHash('sha256').update(JSON.stringify([req.project_id, req.requirement_id, req.revision])).digest('hex');
  const caseId = [hash.slice(0,8), hash.slice(8,12), '8' + hash.slice(13,16), 'a' + hash.slice(17,20), hash.slice(20,32)].join('-');
  const steps = [{ type: 'navigate', url: read.pin.url },
    { type: 'assert', selector: read.selector, assertion_type: suggestedCheck(expected, read.selector), expected, whole_text: true }];
  return { case_id: caseId, title: 'Verificar ' + req.title, requirement_id: req.requirement_id, steps };
}

export async function runCampaign(revision: DiscoveryRevisionRecord, reads: ReviewedRead[], scope: string[] | undefined,
  plan: ReturnType<typeof inventoryPlan>, bound: ProjectKnowledgeBinding, deps: StateDependencies, context: McpInvocationContext, options: TestHandlerOptions) {
  const service = deps.applicationService!;
  const root = bound.projectRoot;
  const projectId = revision.project_id;
  const snapshot = service.resumeProject(projectId, { readOnly: true });
  const env = snapshot.environment;
  const storage = new FileSystemStorage({ rootDir: root });
  const outcomes: Data[] = [];
  const times: Record<string, number> = {};
  const measure = async <T>(name: string, fn: () => Promise<T>) => {
    const start = performance.now();
    try { return await fn(); } finally { times[name] = (times[name] ?? 0) + Math.round(performance.now() - start); }
  };
  const requirements = service.listServiceRequirements(projectId);
  const candidates = reads.map(read => ({ read, req: requirements.find(r => r.requirement_id === read.requirement) }))
    .filter(({ req }) => !scope || (req && scope.includes(req.module_key)))
    .sort((a,b) => Number(b.req?.risk_level === 'medium') - Number(a.req?.risk_level === 'medium') ||
      plan.findIndex(p => p.module === a.req?.module_key) - plan.findIndex(p => p.module === b.req?.module_key));
  let generated = 0, executable = 0, completed = 0;
  for (const { read, req } of candidates) {
    const pin = read.pin;
    const path = new URL(pin.url).pathname;
    const module = req?.module_key;
    const entry: Data = { module, requirement: read.requirement, phase: 'pending' };
    outcomes.push(entry);
    const stop = (code: unknown, phase = 'blocked') => Object.assign(entry, { phase, code });
    if (context.signal.aborted) continue;
    const proposal = req && projectCase(req, read);
    const observed = plan.find(p => p.module === module && p.path === path);
    const mod = snapshot.modules.find(m => m.key === module);
    if (!proposal || !module || !mod || !observed || !env || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(module) ||
        pin.projectId !== projectId || !deps.validateKnowledgeBinding?.(bound) || bound.projectAccess?.projectId !== projectId ||
        env.env_id !== revision.environment_id || env.name !== 'local' || env.is_production || revision.profile_id ||
        snapshot.profiles.length || env.tenant_mode !== 'single' || new URL(env.base_url).origin !== new URL(pin.url).origin ||
        (snapshot.campaign?.target_module_ids.length && !snapshot.campaign.target_module_ids.includes(mod.module_id)) ||
        ['closed', 'waived'].includes(mod.status)) {
      stop('scope_or_requirement_unavailable'); continue;
    }
    try {
      const caseId = proposal.case_id;
      const accepted = await measure('projection', () => service.withProjectOperation(async () => {
        if (!deps.validateKnowledgeBinding?.(bound)) return;
        const currentScope = service.resumeProject(projectId, { readOnly: true });
        if (currentScope.environment?.env_id !== revision.environment_id || currentScope.environment.is_production ||
            currentScope.environment.base_url !== env.base_url || currentScope.environment.tenant_mode !== 'single' ||
            currentScope.profiles.length || currentScope.discrepancies?.some(d => d.resolution_status === 'pending_user_decision')) return;
        const current = service.listServiceRequirements(projectId, module).find(r => r.requirement_id === read.requirement);
        if (!current || current.module_id !== mod.module_id || stableStringify(projectCase(current, read)) !== stableStringify(proposal)) return;
        const find = () => service.listServiceCases(projectId, module).find(c => c.case_id === caseId);
        let row = find();
        if (!row) {
          service.proposeModuleCases({ projectId, moduleKey: module, proposals: [{ ...proposal,
            observation: { source_kind: 'observed_dom', route: path, evidence_refs: [observed.evidence] } }] });
          generated++;
          row = find();
        }
        // The host reviewed the exact projection independently. No MCP-supplied attestation is accepted.
        if (!row || row.confirmation_digest !== pin.confirmationDigest || row.requirement_id !== current.requirement_id ||
            row.requirement_revision !== current.revision || stableStringify(row.steps) !== stableStringify(proposal.steps) ||
            row.expectation.expected_outcome !== current.acceptance_criteria[0] || row.oracle_status !== 'accredited' ||
            row.expectation.source !== 'user' || row.conformity_status === 'rejected') return;
        if (!row.confirmed_at) {
          if (row.conformity_status !== 'proposed' || service.approveCaseBatch({ projectId, moduleKey: module,
            caseIds: [caseId], approvedBy: 'synthetic-host' }).status !== 'approved') return;
        }
        return row;
      }));
      if (!accepted) { stop('independent_review_required'); continue; }
      const attempt = 'att_' + randomUUID().replaceAll('-', '').slice(0, 16);
      const memory = new Continuity(pin, 'normal:json', { caseId, inventory: revision.revision_id, attempt });
      const state = async () => parse(await memory.read({ targetPath: root }, deps));
      let progress = await state();
      Object.assign(entry, { case_id: caseId, title: proposal.title, oracle: 'accredited' });
      if (progress.phase === 'test') {
        const grant = service.authority.check(projectId, 'execute', { env_id: env.env_id, origin: new URL(pin.url).origin,
          root_path: root, module_id: mod.module_id });
        if (!grant.allowed || grant.grant.granted_by === 'host_bound_scope') {
          stop('execute_authorization_required', 'authorization_required'); continue;
        }
        const ready = await measure('plan', async () => {
          await service.withProjectOperation(async () => {
            if (!deps.validateKnowledgeBinding?.(bound)) throw new Error('scope');
            const tc = materializeReviewedCase(accepted, module);
            if (!new SchemaValidator().validateTcCase(tc).valid) throw new Error('case');
            const file = resolveContainedPath(root, '.qa/modules/' + module + '/tests/TC-' + caseId + '.yaml');
            if (!existsSync(file)) await storage.saveTestCase(module, tc, 'TC-' + caseId);
          });
          return new PlanHandler(deps, { limits: options.planLimits }).execute({ targetPath: root, module, environment: 'local' }, context);
        });
        if (ready.isError) { stop(parse(ready).code ?? 'plan_unavailable'); continue; }
        executable++;
        const args = { targetPath: root, module, environment: 'local', case_ids: [caseId] };
        const reply = await measure('test', () => memory.run('qap_test', args, bound, deps,
          () => new TestHandler(deps, { ...options, syntheticFixture: pin, reservedAttemptId: attempt }).execute(args, context)));
        if (reply.isError) { const data = parse(reply); stop(data.code, data.functional_verdict === 'indeterminate' ? 'indeterminate' : 'blocked'); continue; }
        progress = await state();
      }
      if (progress.phase === 'report' && !context.signal.aborted) {
        const args = { targetPath: root, executionId: (progress.verified as Data).execution_id, format: 'json' };
        const reply = await measure('report', () => memory.run('qap_report', args, bound, deps,
          () => new ReportHandler(deps, true).execute(args, context)));
        if (reply.isError) { stop(parse(reply).code ?? 'report_unavailable'); continue; }
        completed++;
        progress = await state();
      }
      Object.assign(entry, { phase: progress.block === 'javascript_not_evaluated' ? 'indeterminate' : progress.phase ?? 'blocked',
        code: progress.block ?? progress.code, verified: progress.verified, publication_id: progress.publication_id });
    } catch (error) { stop(error instanceof Error && ['case','scope'].includes(error.message) ? error.message : 'campaign_item_unavailable'); }
  }
  return { outcomes, metrics: { stage_ms: times, generated, executable, completed,
    blocked: outcomes.filter(o => o.code).map(o => o.code) } };
}
