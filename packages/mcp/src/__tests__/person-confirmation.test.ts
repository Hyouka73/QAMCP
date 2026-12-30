import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ListRootsRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadHostComposition } from '../host-composition.js';
import { createMcpServer } from '../server.js';

import { answersDeletion } from './helpers/deletion-answer.js';
import { LocalProject, type Answer } from './helpers/local-project.js';
import { toolText } from './helpers/tool-result.js';

const NO: Array<[string, ElicitResult]> = [
  ['no marca', { action: 'accept', content: { borrar: false } }], ['acepta sin contestar', { action: 'accept', content: {} }],
  ['rechaza', { action: 'decline' }], ['cancela', { action: 'cancel' }],
];

/** La conexión sin rol, la que ya puede estar registrada en Claude Code aparte del plugin. */
describe('Sin rol, borrar también lo decide la persona', { timeout: 60_000 }, () => {
  let project: LocalProject;
  const closers: Array<() => Promise<void>> = [];
  beforeEach(() => { project = new LocalProject(); project.register({ access: true }); });
  afterEach(async () => { for (const close of closers.splice(0)) await close(); project.dispose(); });

  async function connect(answer?: ElicitResult) {
    const composition = await loadHostComposition();
    const server = createMcpServer(composition.options);
    const client = new Client({ name: 'sin-rol', version: '1' }, { capabilities: { roots: {} } });
    client.setRequestHandler(ListRootsRequestSchema, () => ({ roots: [{ uri: pathToFileURL(project.root).href }] }));
    const questions = answer ? answersDeletion(client, () => answer) : [];
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    closers.push(async () => { await client.close(); await server.close(); composition.close(); });
    const call = async (name: string, args: Answer): Promise<Answer> => JSON.parse(toolText(await client.callTool({ name, arguments: args }))) as Answer;
    return { call, questions };
  }
  const projectId = () => project.withService(service => service.findActiveProjectByRoot(project.root)?.project_id);
  const erase = async (call: Awaited<ReturnType<typeof connect>>['call']) => {
    const args = { project_id: projectId(), purge_workspace_qa: true };
    const { preview } = await call('qap_project', { action: 'delete_preview', ...args });
    return call('qap_project', { action: 'delete_confirm', ...args, confirmation_token: preview.confirmation_token, decision: 'confirm_delete' });
  };

  it.each(NO)('el proyecto sigue si la persona %s', async (_name, answer) => {
    const { call, questions } = await connect(answer);
    const id = projectId();
    expect(await erase(call)).toMatchObject({ status: 'blocked', code: expect.stringMatching(/^project_delete_(?:declined|not_answered)$/) });
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain(project.root);
    expect(questions[0]).toContain('También borrará la carpeta .qa');
    expect(projectId()).toBe(id);
    expect(existsSync(join(project.root, '.qa'))).toBe(true);
  });

  it('un programa que no puede preguntar no borra nada', async () => {
    const { call } = await connect();
    expect(await erase(call)).toMatchObject({ status: 'blocked', code: 'chat_form_unavailable' });
    expect(projectId()).toBeDefined();
    project.write('.qa/executions/vieja.json', '{}', 90);
    expect(await call('qap_prune', { targetPath: project.root, includeExecutions: true, olderThanDays: 30 })).toMatchObject({ code: 'chat_form_unavailable' });
    expect(existsSync(project.path('.qa/executions/vieja.json'))).toBe(true);
  });

  it('se borra cuando la persona dice que sí', async () => {
    const { call, questions } = await connect({ action: 'accept', content: { borrar: true } });
    expect(await erase(call)).toMatchObject({ status: 'deleted' });
    expect(questions).toHaveLength(1);
    expect(projectId()).toBeUndefined();
  });

  it('limpiar archivos antiguos pregunta con la cantidad y respeta el no', async () => {
    for (const id of ['una', 'dos']) project.write(`.qa/executions/${id}.json`, '{}', 90);
    const args = { targetPath: project.root, includeExecutions: true, olderThanDays: 30 };
    const no = await connect({ action: 'decline' });
    expect(await no.call('qap_prune', { ...args, dryRun: true })).toMatchObject({ status: 'success', dryRun: true });
    expect(no.questions).toEqual([]);
    expect(await no.call('qap_prune', args)).toMatchObject({ code: 'prune_declined' });
    expect(no.questions).toEqual([expect.stringContaining('2 resultados guardados')]);
    expect(existsSync(project.path('.qa/executions/una.json'))).toBe(true);
    const yes = await connect({ action: 'accept', content: { borrar: true } });
    expect(await yes.call('qap_prune', args)).toMatchObject({ status: 'success', candidateExecutionsCount: 2 });
    expect(existsSync(project.path('.qa/executions/una.json'))).toBe(false);
  });
});
