import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { KnowledgeRecord } from '@qap/engine';
import { FileSystemStorage } from '@qap/knowledge';
import { SchemaValidator } from '@qap/shared';

import type { QapApplicationService } from '../application/application-service.js';
import { resolveContainedPath } from '../application/safe-storage.js';

import { validateReportEvidence, verifyCommittedEvidence } from './report.handler.js';
import { binding, result, type ProjectKnowledgeBinding, type StateDependencies } from './state-services.js';
import type { SyntheticFixture } from './test.handler.js';

type Revision = KnowledgeRecord<'continuity'>;
type Work = Revision['entity'];
type Args = Record<string, unknown>;
const deny = (code: string) => result({ status: 'blocked', code }, true);
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const id = (project: string) => 'continuity-' + project;

function next(work: Work) {
  switch (work.phase) {
    case 'discover': return { tool: 'qap_discover', name: work.module_key };
    case 'test': return { tool: 'qap_test', module: work.module_key, case_ids: [work.case_id], environment: 'local' };
    case 'report': return { tool: 'qap_report', executionId: work.execution_id, format: work.format };
    default: return null;
  }
}

// One Stdio connection per server. Client-supplied names and conversation IDs confer no authority.
export class Continuity {
  private readonly session = randomUUID();
  private readonly client = randomUUID();
  constructor(private readonly pin?: SyntheticFixture, private readonly policy?: string,
    private readonly item?: { caseId: string; inventory: string; attempt: string }) {}

  private key(project: string) {
    return this.item ? 'continuity-' + digest(JSON.stringify([project, this.item.caseId])) : id(project);
  }

  async active(bound: ProjectKnowledgeBinding | undefined) {
    if (this.policy !== undefined) return true;
    return Boolean(bound?.projectAccess &&
      await bound.store.get(bound.applicationId, 'continuity', id(bound.projectAccess.projectId)));
  }

  private async append(bound: ProjectKnowledgeBinding, deps: StateDependencies, work: Work,
    previous: number, source: 'host' | 'agent_proposal' | 'qap_discover' | 'qap_test' | 'qap_report') {
    if (!deps.validateKnowledgeBinding?.(bound) || bound.projectAccess?.projectId !== work.project_id)
      throw new Error('scope');
    const [revision] = await bound.store.commit(bound.applicationId, [{
      kind: 'continuity', expected_revision: previous, entity: work,
      trace: { recorded_by: this.client + '/' + this.session, source, recorded_at: new Date().toISOString(),
        reason: source === 'agent_proposal' ? 'non_authoritative' : work.phase,
        environment_id: bound.environmentId, review: 'unreviewed', evidence_refs: [] },
    }]);
    return revision as Revision;
  }

  private async load(bound: ProjectKnowledgeBinding, deps: StateDependencies) {
    const project = bound.projectAccess?.projectId;
    if (!project || !deps.validateKnowledgeBinding?.(bound)) throw new Error('scope');
    const current = await bound.store.get(bound.applicationId, 'continuity', this.key(project));
    if (current) {
      if (this.item && (current.entity.case_id !== this.item.caseId ||
          digest(JSON.stringify(this.pin)) !== current.entity.pin_digest)) throw new Error('changed pin');
      return current;
    }
    if (this.policy === undefined) return;
    if (!this.pin || this.pin.projectId !== project || !/^(normal|high):(json|markdown)$/.test(this.policy))
      throw new Error('policy');
    const [priority, format] = this.policy.split(':') as [Work['priority'], Work['format']];
    const reviewed = deps.applicationService!.listServiceCases(project).filter(c =>
      (!this.item || (c.case_id === this.item.caseId && !!c.confirmed_at)) && c.confirmation_digest === this.pin!.confirmationDigest && c.oracle_status === 'accredited' &&
      c.expectation.source === 'user' && c.steps[0]?.url === this.pin!.url);
    if (reviewed.length !== 1) throw new Error('ambiguous case');
    const c = reviewed[0];
    return this.append(bound, deps, {
      id: this.key(project), project_id: project, application_id: bound.applicationId,
      objective: 'verify_and_report', priority, format, policy: 'local_anonymous_once',
      pin_digest: digest(JSON.stringify(this.pin)), phase: this.item ? 'test' : 'discover',
      ...(this.item ? { discovery_id: this.item.inventory } : {}),
      module_key: c.module_key, case_id: c.case_id, case_version: c.version,
    }, 0, 'host');
  }

  // Recheck authoritative rows and original evidence. Never derive a verdict from workspace text.
  private async inspect(service: QapApplicationService, bound: ProjectKnowledgeBinding, work: Work) {
    const project = work.project_id;
    const env = service.resumeProject(project, { readOnly: true }).environment;
    const current = service.listServiceCases(project, work.module_key).find(c => c.case_id === work.case_id);
    const appEnv = await bound.store.get(bound.applicationId, 'environment', bound.environmentId);
    const url = current?.steps[0]?.url;
    if (project !== bound.projectAccess?.projectId || env?.name !== 'local' || env.is_production ||
        !appEnv || appEnv.entity.is_production || typeof url !== 'string' ||
        new URL(url).origin !== new URL(env.base_url).origin || new URL(url).origin !== new URL(appEnv.entity.base_url).origin ||
        !current || current.version !== work.case_version || current.oracle_status !== 'accredited' ||
        current.expectation.source !== 'user' ||
        digest(JSON.stringify({ projectId: project, confirmationDigest: current.confirmation_digest, url })) !== work.pin_digest)
      throw new Error('stale case');
    const discovery = work.discovery_id ? service.listLatestDiscoveryRevisionsByScope(project)
      .find(r => r.revision_id === work.discovery_id && r.environment_id === env.env_id && !r.profile_id) : null;
    if (this.item) {
      const path = new URL(url).pathname;
      if (!current.confirmed_at || !discovery || discovery.dossier.scope.inventory_environment_revision !== appEnv.revision ||
          !discovery.dossier.inventory?.modules?.some(m => m.key === work.module_key && m.paths.includes(path)) ||
          !discovery.dossier.views.some(v => v.route_index !== undefined &&
            discovery.dossier.routes[v.route_index]?.authorized_pathname === path)) throw new Error('stale inventory');
    } else if (work.discovery_id && (!discovery || discovery.module_key !== work.module_key ||
        discovery.dossier.target_pathname !== new URL(url).pathname)) throw new Error('stale discovery');
    let verified;
    if (work.execution_id) {
      const attempt = service.listExecutionAttempts(project, work.module_key)
        .find(a => a.execution_id === work.execution_id && a.attempt_id === work.attempt_id);
      const root = bound.projectRoot;
      resolveContainedPath(root, '.qa/executions/' + work.execution_id + '.json');
      const raw = await new FileSystemStorage({ rootDir: root }).getExecutionResult(work.execution_id);
      if (!attempt || attempt.profile_id || attempt.case_ids.length !== 1 || attempt.case_ids[0] !== work.case_id ||
          attempt.case_versions[work.case_id] !== work.case_version || attempt.env_id !== env.env_id || !raw || raw.execution_id !== work.execution_id ||
          !new SchemaValidator().validateExecutionResult(raw).valid || !validateReportEvidence(raw) ||
          verifyCommittedEvidence(root, raw, attempt) || raw.cases.length !== 1 || raw.cases[0].id !== work.case_id ||
          raw.scope === 'structural' || !['passed', 'failed'].includes(raw.result)) throw new Error('stale evidence');
      verified = { execution_id: work.execution_id, attempt_id: work.attempt_id, verdict: raw.result,
        evidence_digest: attempt.result_digest };
    }
    if (work.publication_id) {
      const pub = service.block3.getPublication(work.publication_id);
      const artifact = pub?.published_formats[work.format];
      if (!pub || pub.project_id !== project || pub.attempt_id !== work.attempt_id || pub.execution_id !== work.execution_id ||
          !artifact || digest(readFileSync(resolveContainedPath(bound.projectRoot, artifact.path))) !== artifact.sha256)
        throw new Error('stale report');
    }
    return { verified, discovery: discovery && { revision_id: discovery.revision_id, module: discovery.module_key,
      routes: discovery.dossier.route_counts, views: discovery.dossier.views.length,
      observations: discovery.dossier.source_refs.filter(r => r.kind === 'knowledge_observation').length } };
  }

  // A reserved attempt identifies one worker. Never infer success from the latest run of a module.
  private async recover(record: Revision, deps: StateDependencies, bound: ProjectKnowledgeBinding) {
    const w = record.entity;
    if (w.phase !== 'running' || !w.attempt_id) return record;
    const service = deps.applicationService!;
    if (w.execution_id) {
      const pub = service.block3.publicationForAttempt(w.project_id, w.attempt_id);
      if (!pub?.published_formats[w.format]) return record;
      const work = { ...w, phase: 'done' as const, publication_id: pub.publication_id };
      await this.inspect(service, bound, work);
      return this.append(bound, deps, work, record.revision, 'qap_report');
    }
    const attempt = service.listExecutionAttempts(w.project_id, w.module_key).find(a => a.attempt_id === w.attempt_id);
    if (!attempt?.result_digest) return record;
    const work = { ...w, phase: 'report' as const, execution_id: attempt.execution_id };
    await this.inspect(service, bound, work);
    return this.append(bound, deps, work, record.revision, 'qap_test');
  }

  async read(args: Args, deps: StateDependencies) {
    try {
      const service = deps.applicationService!;
      return await service.withProjectOperation(async () => {
        const bound = binding(String(args.targetPath), deps);
        if (!bound) return deny('continuity_unbound');
        let record = await this.load(bound, deps);
        if (!record) return deny('continuity_not_configured');
        record = await this.recover(record, deps, bound);
        const facts = await this.inspect(service, bound, record.entity);
        if (!deps.validateKnowledgeBinding?.(bound)) return deny('continuity_unbound');
        if (args.proposal === 'review_scope' || args.proposal === 'review_evidence') {
          if (record.revision !== args.expected_revision || record.entity.phase === 'running') return deny('revision_conflict');
          if (args.proposal !== record.entity.proposal) record = await this.append(bound, deps,
            { ...record.entity, proposal: args.proposal }, record.revision, 'agent_proposal');
        }
        const work = record.entity;
        const page = { limit: Number(args.limit ?? 5), cursor: args.cursor as string | undefined };
        const app = bound.applicationId;
        const common = { status: 'success', project_id: work.project_id, application_id: app,
          session_id: this.session, client_id: this.client, agent_identity: 'unverified', revision: record.revision };
        if (args.section === 'history') {
          const history = await bound.store.history(app, 'continuity', work.id, page);
          return result({ ...common, next_cursor: history.next_cursor, items: history.items.map(r => ({
            revision: r.revision, source: r.trace.source, recorded_by: r.trace.recorded_by, at: r.trace.recorded_at,
            phase: r.entity.phase, proposal: r.entity.proposal, discovery_id: r.entity.discovery_id,
            attempt_id: r.entity.attempt_id, publication_id: r.entity.publication_id, block: r.entity.block })) });
        }
        if (args.section === 'observation' || args.section === 'module' || args.section === 'inference' || args.section === 'requirement') {
          const rows = await bound.store.query(app, args.section, page);
          return result({ ...common, next_cursor: rows.next_cursor, items: rows.items.map(r => ({
            kind: r.kind, revision: r.revision, ref: digest(r.id), at: r.trace.recorded_at,
            ...('observed_by' in r.entity ? { observed_by: r.entity.observed_by, type: r.entity.kind } : {}),
            ...('validation_status' in r.entity ? { validation: r.entity.validation_status } : {}),
            references: r.references.slice(0, 5).map(link => ({ kind: link.kind, ref: digest(link.id), revision: link.revision })),
          })) });
        }
        return result({ ...common, intent: { authority: 'host', objective: work.objective, priority: work.priority,
          policy: work.policy, format: work.format }, plan: ['discover', 'test', 'report'], phase: work.phase,
          block: work.phase === 'running' ? 'outcome_unconfirmed_do_not_retry' : work.block,
          proposal: work.proposal ? { source: 'agent', status: 'unreviewed', value: work.proposal } : undefined, case: { id: work.case_id, version: work.case_version,
            module: work.module_key, oracle: 'accredited', source: 'user' },
          ...facts, publication_id: work.publication_id, next: work.phase === 'discover' && this.pin &&
            digest(JSON.stringify(this.pin)) === work.pin_digest
            ? { ...next(work), path: new URL(this.pin.url).pathname } : next(work) });
      });
    } catch { return deny('continuity_unavailable_or_stale'); }
  }

  // Reserve before releasing the project lock for browser I/O. A lost worker cannot trigger an automatic retry.
  async run(name: string, args: Args, bound: ProjectKnowledgeBinding | undefined,
    deps: StateDependencies, dispatch: () => Promise<CallToolResult>): Promise<CallToolResult> {
    if (!bound) return this.policy === undefined ? dispatch() : deny('continuity_unbound');
    const service = deps.applicationService!;
    try {
      const reservation = await service.withProjectOperation(async () => {
        const record = await this.load(bound, deps);
        if (!record) return null;
        const work = record.entity;
        await this.inspect(service, bound, work);
        if (next(work)?.tool !== name) return false;
        if (name === 'qap_test' && (Object.keys(args).some(k => !['targetPath', 'module', 'case_ids', 'environment'].includes(k)) ||
            !this.pin || digest(JSON.stringify(this.pin)) !== work.pin_digest ||
            args.module !== work.module_key || args.environment !== 'local' || args.profile || args.headed ||
            !Array.isArray(args.case_ids) || args.case_ids.length !== 1 || args.case_ids[0] !== work.case_id)) return false;
        if (name === 'qap_discover' && (!this.pin || digest(JSON.stringify(this.pin)) !== work.pin_digest ||
            args.name !== work.module_key || args.path !== new URL(this.pin.url).pathname || args.profile ||
            Object.keys(args).some(k => !['name', 'path', 'targetPath'].includes(k)))) return false;
        if (name === 'qap_report' && (Object.keys(args).some(k => !['targetPath', 'executionId', 'format'].includes(k)) ||
            args.executionId !== work.execution_id || args.format !== work.format ||
            args.recover_pending || args.module)) return false;
        return this.append(bound, deps, { ...work, phase: 'running',
          ...(this.item && name === 'qap_test' ? { attempt_id: this.item.attempt } : {}) }, record.revision, name as 'qap_test' | 'qap_report' | 'qap_discover');
      });
      if (reservation === null) return dispatch();
      if (!reservation) return deny('continuity_policy_or_duplicate');
      const response = await dispatch();
      const first = response.content[0];
      const data = first?.type === 'text' ? JSON.parse(first.text) as Args : {};
      const work = reservation.entity;
      const publication = data.publication as Args | undefined;
      if (name === 'qap_discover' && !response.isError && typeof data.discovery_revision_id === 'string') {
        work.phase = 'test';
        work.discovery_id = data.discovery_revision_id;
      } else if (name === 'qap_test' && !response.isError && ['pass', 'fail'].includes(String(data.functional_verdict)) &&
          typeof data.execution_id === 'string' && typeof data.attempt_id === 'string') {
        if (this.item && data.attempt_id !== work.attempt_id) throw new Error('attempt mismatch');
        work.phase = 'report';
        work.execution_id = data.execution_id;
        work.attempt_id = data.attempt_id;
      } else if (name === 'qap_report' && !response.isError && typeof publication?.publication_id === 'string') {
        work.phase = 'done';
        work.publication_id = publication.publication_id;
      } else {
        work.phase = 'blocked';
        work.block = name === 'qap_discover' ? 'discovery_unavailable' : name === 'qap_report' ? 'report_unavailable' :
          data.code === 'javascript_not_evaluated' ? 'javascript_not_evaluated' : 'execution_unavailable';
      }
      await service.withProjectOperation(async () => {
        await this.inspect(service, bound, work);
        await this.append(bound, deps, work, reservation.revision, name as 'qap_test' | 'qap_report' | 'qap_discover');
      });
      return response;
    } catch { return deny('continuity_unavailable_or_stale'); }
  }
}
