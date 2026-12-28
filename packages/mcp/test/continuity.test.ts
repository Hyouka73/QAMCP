import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { FileSystemStorage } from '@qap/knowledge';
import { expect, it } from 'vitest';
import YAML from 'yaml';

import { QapApplicationService } from '../src/application/application-service.js';
import { materializeReviewedCase } from '../src/handlers/conversational-case-workflow.js';
import { PlanHandler } from '../src/handlers/plan.handler.js';
import { WorkspaceBootstrap } from '../src/workspace-bootstrap.js';

it('hands real discovery and verified work to an independent Stdio client after rollback', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'op02-')));
  const host = join(base, 'host'), root = join(base, 'project'), other = join(base, 'other');
  const requests: string[] = [];
  const route = '/catalog-' + randomUUID().slice(0, 8);
  const app = createServer((req, res) => {
    requests.push(req.url!);
    res.writeHead(req.url === route ? 200 : 404, { 'Content-Type': 'text/html' });
    res.end('<html><title>Shop</title><body><h1 id="title">Catalog</h1><button>Filter</button></body></html>');
  });
  await new Promise<void>(ok => app.listen(0, '127.0.0.1', ok));
  try {
    const origin = 'http://127.0.0.1:' + (app.address() as AddressInfo).port;
    const url = origin + route;
    const module = 'catalog';
    const caseId = 'TC-' + randomUUID().slice(0, 8);
    for (const d of [host, other, ...['project', 'modules/catalog/tests', 'cache/history', 'executions']
      .map(d => join(root, '.qa', d))]) mkdirSync(d, { recursive: true });
    const yaml = (file: string, doc: unknown) => writeFileSync(join(root, '.qa', file), YAML.stringify(doc));
    yaml('project/context.yaml', { _version: '1', project_name: 'Synthetic',
      roles: [{name:'operator', source:'user'}], critical_flows:[{name:'Read public catalog',source:'user'}],
      objective:'Verify the approved case and publish its report', objective_source:'user',
      source_of_truth:{type:'none',declared:true,source:'user'} });
    yaml('project/environments.yaml', { default: 'local', environments: { local: { url: origin } } });
    yaml('modules/catalog/context.yaml', { _version: '1', name: module, routes: [route], manually_edited: false });
    const workspace = join(host, 'workspaces');
    const env = { ...process.env, NODE_ENV: 'test', QAP_DISABLE_INTERACTIVE_AUTH: '1',
      QAP_MCP_HOST_DATA_DIR: host, QAP_MCP_WORKSPACE_ROOT: root };
    execFileSync(process.execPath, [resolve('../../scripts/qap-authorize-workspace.mjs'), root], { env, windowsHide: true });
    const service = new QapApplicationService({ hostRootDir: join(host, 'application'), projectOperationDirectory: workspace });
    const bootstrap = new WorkspaceBootstrap(workspace, service);
    let pin: string;
    try {
      await bootstrap.prepare(root, origin);
      const project = service.findActiveProjectByRoot(root)!;
      const projectId = project.project_id;
      for (const capability of ['observe', 'execute'] as const) {
        service.authority.grant({ project_id: projectId, capability, granted_by: 'synthetic-host',
          scope: { env_id: project.active_env_id!, origin, ...(capability === 'execute' ? { root_path: root } : {}) } });
      }
      // qap_discover only opens addresses that are the entry, were chosen or are in the plan.
      service.upsertModule({ projectId, key: module, routeHint: route });
      service.proposeModuleCases({ projectId, moduleKey: module, proposals: [{
        case_id: caseId, title: 'Read catalog', expected_outcome: 'Catalog', oracle_source: 'user',
        expectation_metadata: { decision_status: 'accredited' }, steps: [{ type: 'navigate', url },
          { type: 'assert', selector: '#title', assertion_type: 'contains', expected: 'Catalog' }],
      }] });
      const batch = service.approveCaseBatch({ projectId, moduleKey: module, caseIds: [caseId], approvedBy: 'synthetic-host' });
      expect(batch.status).toBe('approved');
      const [reviewed] = service.listServiceCases(projectId, module);
      pin = JSON.stringify({ projectId, confirmationDigest: reviewed.confirmation_digest, url });
      await new FileSystemStorage({ rootDir: root }).saveTestCase(module, materializeReviewedCase(reviewed, module));
      const plan = await new PlanHandler({ projectRoots: [root] }).execute({ module, targetPath: root, environment: 'local' },
        { requestId: 'host-plan', signal: new AbortController().signal });
      expect(plan.isError).toBeFalsy();
    } finally { bootstrap.close(); service.close(); }
    writeFileSync(join(workspace, 'test-authorizations.json'), JSON.stringify([{ projectRoot: root, allowedOrigins: [origin] }]));
    const invoke = async (role: string, extra = '') => {
      const { stdout } = await promisify(execFile)(process.execPath, ['test/continuity-client.mjs', role, extra],
        { windowsHide: true, timeout: 110000, env: role === 'A' ?
          { ...env, QAP_MCP_CONTINUITY: 'high:json', QAP_MCP_SYNTHETIC_FIXTURE: pin } : env });
      return JSON.parse(stdout.trim());
    };
    const a = await invoke('A');
    expect(a.evidence.verdict).toBe('pass');
    expect(a.evidence.observations).toBeGreaterThan(0);
    expect(a.after.phase).toBe('report');
    const count = requests.length;
    await invoke('interrupt', String(a.after.revision));
    expect(Number(readFileSync(join(host, 'interrupted'), 'utf8'))).toBe(a.after.revision + 1);
    const b = await invoke('B');
    expect(b.client).not.toBe(a.client);
    expect(b.server).not.toBe(a.server);
    expect(b.before.session_id).not.toBe(a.after.session_id);
    expect(b.before.client_id).not.toBe(a.after.client_id);
    expect(b.before).toMatchObject({ intent: a.before.intent, revision: a.after.revision, phase: 'report',
      discovery: { revision_id: a.evidence.discovery }, verified: { verdict: 'passed', attempt_id: a.evidence.attempt,
        execution_id: a.evidence.execution } });
    expect(b.before.proposal).toBeUndefined();
    expect(b.calls).toEqual(['qap_project', 'qap_report', 'qap_project']);
    expect(b.evidence.publication.generated_formats).toEqual(['json']);
    expect(b.after.phase).toBe('done');
    expect(b.questions).toBe(0);
    expect(requests).toHaveLength(count);
    const controls = await invoke('controls', other);
    expect(controls.evidence.obs.items[0].kind).toBe('observation');
    expect(controls.before.revision).toBe(controls.after.revision);
    expect(existsSync(join(other, '.qa'))).toBe(false);
    const race = await Promise.all(['race1', 'race2'].map(role => invoke(role, String(b.after.revision))));
    expect(race.filter(r => r.evidence.won)).toHaveLength(1);
    const correction = await invoke('correct');
    expect(correction.evidence.slice(-2).map((e: {proposal: string}) => e.proposal))
      .toEqual([correction.before.proposal.value, correction.after.proposal.value]);
    expect(correction.after.proposal.value).not.toBe(correction.before.proposal.value);
    expect(correction.after.intent).toEqual(a.before.intent);
    const execution = join(root, '.qa/executions', a.evidence.execution + '.json');
    writeFileSync(execution, JSON.stringify({ result: 'passed', secret: 'CREDENTIAL_CANARY' }));
    await invoke('stale');
    expect(requests.length).toBe(count);
    const evidence = { a, b, beforeRestartRequests: count, afterRestartRequests: requests.length - count,
      rollbackRevision: a.after.revision + 1, concurrentWritersAccepted: race.filter(r => r.evidence.won).length,
      history: correction.evidence, negative: controls.calls };
    console.log('OP02', JSON.stringify(evidence));
    writeFileSync(join(base, 'op02-' + a.client + '.json'), JSON.stringify(evidence, null, 2), { flag: 'wx' });
  } finally { app.close(); }
}, 180000);
