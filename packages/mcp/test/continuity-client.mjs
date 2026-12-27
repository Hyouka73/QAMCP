// Standalone deterministic MCP client. Only the host and workspace bindings are shared.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { stderr } from 'node:process';
import { pathToFileURL } from 'node:url';

const role = process.argv[2];
const targetPath = process.env.QAP_MCP_WORKSPACE_ROOT;
const client = new Client({ name: 'synthetic-' + role, version: '1' });
const args = [resolve('dist/server.js')];
if (role === 'interrupt') args.unshift('--import', pathToFileURL(resolve('test/interrupt-commit.mjs')).href);
const transport = new StdioClientTransport({ command: process.execPath, args, env: process.env, stderr: 'pipe' });
// Diagnosis only: the SDK reports a dead server as "Connection closed" and drops why it died.
let serverLog = '';
let serverExit = 'still running';
transport.stderr.on('data', chunk => { serverLog = (serverLog + chunk).slice(-4000); });
const start = transport.start.bind(transport);
transport.start = async () => {
  await start();
  transport._process?.once('exit', (code, signal) => { serverExit = `code=${code} signal=${signal}`; });
};
const redact = text => text.replace(/CREDENTIAL_CANARY|[0-9a-f]{32,}/gi, '[redacted]');
let questions = 0;
let queries = 0;
const calls = [];
const call = async (name, input, negative = false) => {
  calls.push(name);
  const reply = await client.callTool({ name, arguments: { targetPath, ...input } }, undefined, { timeout: 90000 });
  const data = JSON.parse(reply.content[0].text);
  if (data.status === 'question') questions++;
  assert.equal(Boolean(reply.isError), negative, JSON.stringify([name, data.status, data.code, data.message]));
  return data;
};
const read = async (extra = {}, negative = false) => {
  queries++;
  const state = await call('qap_project', { action: 'continuity', ...extra }, negative);
  assert(!JSON.stringify(state).includes('CREDENTIAL_CANARY'));
  return state;
};
const follow = async state => {
  const { tool, ...input } = state.next;
  assert(['qap_report','qap_test','qap_discover'].includes(tool));
  return call(tool, input);
};
try {
  await client.connect(transport);
  const pid = transport.pid;
  let before, after, evidence;
  if (role === 'interrupt') {
    await assert.rejects(read({ proposal: 'review_scope', expected_revision: Number(process.argv[3]) }));
  } else if (role === 'stale') {
    await read({}, true);
  } else if (role.startsWith('race')) {
    const reply = await client.callTool({ name: 'qap_project', arguments: { targetPath, action: 'continuity',
      proposal: role === 'race1' ? 'review_scope' : 'review_evidence', expected_revision: Number(process.argv[3]) } });
    evidence = { won: !reply.isError };
  } else {
    before = await read();
    if (role === 'A') {
      await call('qap_context_set', { base_url: new URL(JSON.parse(process.env.QAP_MCP_SYNTHETIC_FIXTURE).url).origin });
      const discovery = await follow(before);
      const ready = await read();
      const run = await follow(ready);
      evidence = { discovery: discovery.discovery_revision_id, observations: discovery.observations,
        execution: run.execution_id, verdict: run.functional_verdict, attempt: run.attempt_id };
    } else if (role === 'B') {
      const publication = await follow(before);
      evidence = { publication: publication.publication, execution: publication.executionId };
    } else if (role === 'controls') {
      for (const extra of [{client_id:'host'}, {objective:'replace'}, {source:'host'}, {oracle_status:'accredited'},
        {functional_verdict:'pass'}, {section:'observation',limit:101}, {proposal:'review_scope',expected_revision:0},
        {project_id:'foreign'}, {targetPath:process.argv[3],proposal:'review_scope',expected_revision:before.revision}]) {
        await read(extra, true);
      }
      await call('qap_context_set', {objective:'Change the host objective unilaterally',source:'user'}, true);
      await call('qap_report', {executionId:before.verified.execution_id,format:before.intent.format}, true);
      const test = {module:before.case.module,case_ids:[before.case.id],environment:'local'};
      await call('qap_test', test, true);
      await call('qap_test', {...test,syntheticFixture:{}}, true);
      const obs = await read({section:'observation',limit:1});
      const history = await read({section:'history',limit:1});
      assert(history.next_cursor);
      await read({section:'observation',cursor:history.next_cursor}, true);
      const second = await read({section:'history',limit:1,cursor:history.next_cursor});
      assert.equal(second.items[0].revision,2);
      evidence = { obs, first: history.items[0], history:(await read({section:'history',limit:10})).items };
    } else if (role === 'correct') {
      await read({ proposal: before.proposal.value === 'review_scope' ? 'review_evidence' : 'review_scope',
        expected_revision: before.revision });
      evidence = (await read({section:'history',limit:10})).items;
    }
    after = await read();
  }
  console.log(JSON.stringify({ role, client:process.pid, server:pid, queries, questions, calls, before, after, evidence }));
} catch (error) {
  stderr.write(`[server ${serverExit}] ${redact(serverLog)}\n`);
  throw error;
} finally { await client.close(); }
