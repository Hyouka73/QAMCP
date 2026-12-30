import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { expect, it } from 'vitest';

import { QapApplicationService } from '../src/application/application-service.js';

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function workspace() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'op03-')));
  const root = join(base, 'project'), host = join(base, 'host');
  mkdirSync(root);
  mkdirSync(host);
  const env = { ...process.env, NODE_ENV: 'test', QAP_DISABLE_INTERACTIVE_AUTH: '1',
    QAP_MCP_HOST_DATA_DIR: host, QAP_MCP_WORKSPACE_ROOT: root };
  execFileSync(process.execPath, [resolve('../../scripts/qap-authorize-workspace.mjs'), root], { env, windowsHide: true });
  const connect = async (reads?: unknown, interrupt: boolean | string = false, baseline = false) => {
    const client = new Client({ name: 'op03', version: '1' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [
      ...(interrupt ? ['--import', pathToFileURL(resolve('test/op03-interrupt.mjs')).href] : []),
      resolve(baseline ? 'dist/op03-reference/server.js' : 'dist/server.js')],
      env: { ...env, OP03_UNKNOWN: interrupt === 'unknown' ? '1' : '0', QAP_MCP_SYNTHETIC_READS: JSON.stringify(reads ?? []) } as Record<string,string>, stderr: 'pipe' }));
    const call = async (name: string, args = {}) => {
      const result = await client.callTool({ name, arguments: { targetPath: root, ...args } }, undefined, { timeout: 90000 });
      return JSON.parse((result.content as { text: string }[])[0].text);
    };
    return { call, close: () => client.close() };
  };
  return { root, host, connect };
}

it('U01–U04 resolves location before Knowledge and reuses only local document IDs', async () => {
  const w = workspace();
  writeFileSync(join(w.root, 'README.md'), '# Manual\nNo requiere cuenta.');
  const a = await w.connect();
  try {
    const start = await a.call('qap_start');
    expect(start.siguiente_accion?.pregunta?.id, JSON.stringify(start).slice(0,600)).toBe('onboarding.system_location');
    expect(await a.call('qap_rules_set', { module: 'inicio' })).toMatchObject({ code: 'application_location_required' });
    expect(await a.call('qap_context_ingest', { docContent: '# Documento local' })).toMatchObject({ status: 'success' });
    expect(await a.call('qap_context_set', { base_url: 'http://127.0.0.1:42176' })).toMatchObject({ status: 'success' });
    expect(await a.call('qap_context_set', { source_of_truth: { ref: '../other' } })).toMatchObject({ code: 'direct_document_path_unavailable' });
  } finally { await a.close(); }
  const b = await w.connect();
  try {
    const doc = await b.call('qap_context_ingest', { docContent: '# Prueba\nDocumento funcional del catálogo.',
      business_rules: [{ title: 'Falsa', authority_status: 'accredited', expected_outcome: 'Inventado' }] });
    expect(doc.provenance?.doc_id, JSON.stringify(doc).slice(0,500)).toBeTruthy();
    const link = (ref: string) => b.call('qap_context_set', { source_of_truth: { type: 'prd', ref, source: 'inferred', declared: false }, source: 'inferred' });
    expect(await link('doc-00000000')).toMatchObject({ code: 'document_not_in_project' });
    expect(await link(doc.provenance.doc_id)).toMatchObject({ status: 'success' });
    expect(await b.call('qap_context_ingest')).toMatchObject({ reused: true, provenance: { doc_id: doc.provenance.doc_id } });
    const service = new QapApplicationService({ hostRootDir: join(w.host, 'application'), projectOperationDirectory: join(w.host, 'workspaces') });
    try {
      const project = service.findActiveProjectByRoot(w.root)!;
      expect(service.listScopedBusinessRules(project.project_id).map(r => r.authority_status)).toEqual(['unaccredited']);
    } finally { service.close(); }
  } finally { await b.close(); }
}, 90000);

it.each([false, true, 'unknown', 'permission'])('U05–U15 Quiero probar este sistema · independent requirements, cold project, interruption %s', async (interrupt: boolean | string) => {
  const w = workspace();
  const requests: string[] = [];
  const app = createServer((req,res) => {
    requests.push(req.url!);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<html><body>' + (req.url === '/' ?
      '<h1 id="title">Directorio</h1><nav><a href="/clientes">Clientes</a><a href="/ayuda">Ayuda</a></nav>' :
      '<h1 id="title">Clientes</h1><button id="filter">Filtrar</button><input required>') + '</body></html>');
  });
  await new Promise<void>(ok => app.listen(0,'127.0.0.1',ok));
  try {
    const origin = 'http://127.0.0.1:' + (app.address() as AddressInfo).port;
    writeFileSync(join(w.root,'README.md'), '# Directorio\nNo requiere cuenta. Inicio muestra Directorio. Clientes permite filtrar.\n' + origin + '/');
    const service = new QapApplicationService({ hostRootDir: join(w.host, 'application'), projectOperationDirectory: join(w.host, 'workspaces') });
    const reads: import('../src/handlers/campaign.js').ReviewedRead[] = [];
    try {
      const project = service.createProject({ name: 'Local', canonicalRoot: w.root, baseUrl: origin }).project;
      const projectId = project.project_id;
      for (const capability of ['access','observe','execute'] as const) {
        if (interrupt === 'permission' && capability === 'execute') continue;
        service.authority.grant({ project_id: projectId, capability, granted_by: 'synthetic-host',
          scope: { env_id: project.active_env_id!, ...(capability !== 'access' ? { origin } : {}),
            ...(capability !== 'observe' ? { root_path: w.root } : {}) } });
      }
      // Independent host commitments computed before any discovery, proposal or case exists.
      for (const [moduleKey, requirement, selector, expected] of [
        ['inicio','bad','#title','Inventado'], ['inicio','home','#title','Directorio'],
        ['clientes','list','#title','Clientes'], ['clientes','filter','#filter','Buscar'],
      ]) {
        const path = moduleKey === 'inicio' ? '/' : '/clientes';
        const url = origin + path;
        const mod = service.upsertModule({ projectId, key: moduleKey, routeHint: path });
        const req = service.upsertServiceRequirement({ projectId, moduleId: mod.module_id, moduleKey, requirementId: requirement,
          title: moduleKey + ' contiene ' + expected, description: expected, source: 'user', validationStatus: 'confirmed',
          acceptanceCriteria: [expected], riskLevel: 'low' });
        const hash = sha([projectId, requirement, req.revision]);
        const caseId = [hash.slice(0,8), hash.slice(8,12), '8' + hash.slice(13,16), 'a' + hash.slice(17,20), hash.slice(20,32)].join('-');
        const confirmationDigest = sha({ caseId, moduleKey, version: 1, requirementId: requirement,
          requirementRevision: req.revision, steps: [{ type: 'navigate', url },
            { type: 'assert', selector, assertion_type: 'contains', expected, whole_text: true }],
          expectation: { oracle_status: 'accredited', expected_outcome: expected, source: 'user' } });
        reads.push({ requirement, selector, pin: { projectId, url, confirmationDigest: requirement === 'bad' ? '0'.repeat(64) : confirmationDigest } });
      }
      expect(service.listServiceCases(projectId)).toHaveLength(0);
      expect(existsSync(join(w.root,'.qa'))).toBe(false);
    } finally { service.close(); }
    const baseline = process.env.OP03_COMPARE === 'base';
    const calls: { ms: number; question: boolean; revision?: string; code?: string; status?: string }[] = [];
    const start = async (args = {}) => {
      const client = await w.connect(reads, false, baseline);
      const then = performance.now();
      try {
        const data = await client.call('qap_start', args);
        calls.push({ ms: Math.round(performance.now() - then), question: !!data.siguiente_accion?.pregunta,
          revision: data.discovery_inicial?.revision_id, code: data.code, status: data.status });
        return data;
      } finally { await client.close(); }
    };
    if (!baseline) {
      // QAP reads the entry and notes its links. Nothing else is opened or tested until sections are chosen.
      const chooser = await w.connect(reads);
      try {
        const noted = await chooser.call('qap_start');
        expect(noted.onboarding_inventory).toMatchObject({ choice_pending: true, can_scope: false });
        expect(noted.work).toBeUndefined();
        expect(requests).toEqual(['/']);
        const chosen = await chooser.call('qap_discover', { ...noted.siguiente_accion.parametros,
          visit: ['/clientes', '/ayuda'].map(path => ({ path, reason: 'Quiero probar este sistema' })) });
        expect(chosen.onboarding_inventory).toMatchObject({ choice_pending: false, can_scope: true });
        expect([...requests].sort()).toEqual(['/', '/ayuda', '/clientes']);
      } finally { await chooser.close(); }
    }
    if (interrupt === 'permission') {
      const pending = await start();
      expect(pending.work.slice(1).every((item: { phase: string }) => item.phase === 'authorization_required')).toBe(true);
      expect(requests).toHaveLength(3);
      const operator = new QapApplicationService({ hostRootDir: join(w.host, 'application'), projectOperationDirectory: join(w.host, 'workspaces') });
      try {
        const project = operator.findActiveProjectByRoot(w.root)!;
        operator.authority.grant({ project_id: project.project_id, capability: 'execute', granted_by: 'synthetic-host',
          scope: { env_id: project.active_env_id!, origin, root_path: w.root } });
      } finally { operator.close(); }
    } else if (interrupt) {
      const client = await w.connect(reads, interrupt);
      try { await expect(client.call('qap_start')).rejects.toThrow(); } finally { await client.close(); }
      expect(existsSync(join(w.host,'cut'))).toBe(true);
      expect(requests.filter(p => p === '/')).toHaveLength(2);
    }
    const cold = await start();
    const first = cold.discovery_inicial ? cold : await start({ base_url: origin });
    const metrics = { calls, questions: calls.filter(c => c.question).length,
      redundant_location_requests: cold.discovery_inicial ? 0 : 1,
      repeated_discoveries: requests.filter(p => p === '/ayuda').length - 1,
      retries_without_progress: calls.filter((c,i) => i && !c.revision && c.code === calls[i-1].code).length,
      cases: first.work?.length ?? 0, executed: first.work?.filter((o: { verified: unknown }) => o.verified).length ?? 0,
      stages: first.metrics, requests: [...requests] };
    writeFileSync(join(tmpdir(), interrupt === true ? 'op03-recovery.json' :
      interrupt ? 'op03-' + interrupt + '.json' : 'op03-metrics.json'), JSON.stringify(metrics));
    if (baseline) { expect(first.discovery_inicial?.revision_id).toBeTruthy(); return; }
    expect(metrics.questions).toBe(0);
    expect(metrics.calls).toHaveLength(interrupt === 'permission' ? 2 : 1);
    expect(requests.filter(p => p === '/')).toHaveLength(2);
    const details = JSON.stringify({ status: first.status, code: first.code, metrics: first.metrics, plan: first.inventory_plan,
      work: first.work, discovery: first.discovery_inicial, next: first.siguiente_accion, requests });
    if (!interrupt) writeFileSync(join(tmpdir(), 'op03-evidence.json'), details);
    expect(first.documentation?.access_hint, details).toBe('anonymous');
    expect(first.siguiente_accion, details).toBeNull();
    expect(first.inventory_plan.map((p: { module: string }) => p.module)).toContain('ayuda');
    if (interrupt === 'unknown') {
      expect(first.work[1]).toMatchObject({ phase: 'running', code: 'outcome_unconfirmed_do_not_retry' });
      expect(first.work.slice(2).map((p: { phase: string }) => p.phase)).toEqual(['done','done']);
      const hits = requests.length;
      expect((await start()).work[1].phase).toBe('running');
      expect(requests).toHaveLength(hits);
      return;
    }
    expect(first.work.map((p: { phase: string }) => p.phase), details).toEqual(['blocked','done','done','done']);
    expect(first.work.slice(1).map((p: { verified: { verdict: string } }) => p.verified.verdict)).toEqual(['passed','passed','failed']);
    expect(first.work[0].code).toBe('independent_review_required');
    expect(first.metrics.completed).toBe(3);
    expect(first.metrics.executable).toBe(interrupt === true ? 2 : 3);
    const hits = requests.length;
    const second = await start({ modules: ['clientes'] });
    expect(second.documentation.reused).toBe(true);
    expect(second.work).toEqual(first.work.slice(2));
    expect(second.metrics).toMatchObject({ generated: 0, executable: 0, completed: 0, discovery_reused: true });
    expect(requests).toHaveLength(hits);
    expect((await start({ syntheticReads: reads })).code).toBe('invalid_arguments');
    console.log('OP03', details, second.metrics);
  } finally { app.close(); }
}, 180000);
