import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { QapApplicationService } from '../application/application-service.js';
import { renderCanonicalSessionReport } from '../handlers/canonical-session-report.js';
import { createMcpServer } from '../server.js';
import { WorkspaceBootstrap } from '../workspace-bootstrap.js';

import { authorizeRoot } from './fixtures/authorized-host.js';

/** Sin el filtro de entrada, como los datos que guardó una versión anterior: aquí se comprueba solo lo que sale. */
vi.mock('../handlers/memory-guard.js', async (original) => ({
  ...await original<typeof import('../handlers/memory-guard.js')>(),
  withoutCredentials: (_name: string, args: Record<string, unknown>) => Promise.resolve({ args }),
}));

/** Secretos ficticios. Todos comparten esta marca, también cuando QAP los pasa a minúsculas al formar una clave. */
const MARK = 'ficticio9x7';
const secret = (where: string): string => `Ficticio9x7${where}`;

const DOCUMENT = `# Objetivo
Administrar pedidos. password: ${secret('Objetivo')}

## Usuarios
- operador token=${secret('Usuario')}

## Rutas
- /pedidos?token=${secret('Ruta')}
- http://qa:${secret('Credencial')}@127.0.0.1/clientes

## Flujos
- Emitir factura con contraseña: ${secret('Flujo')}

## Notas
Authorization: Bearer ${secret('Nota')}
`;

type Payload = Record<string, any>;

describe('los secretos de un documento o de la memoria no salen en las respuestas', () => {
  let base: string;
  let client: Client;
  let close: () => Promise<void>;
  let projectId: string;
  let ingested: { text: string; payload: Payload };

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ text: string; payload: Payload; isError: boolean }> => {
    const response = await client.callTool({ name, arguments: args });
    const text = (response.content as Array<{ text: string }>)[0].text;
    return { text, payload: JSON.parse(text) as Payload, isError: response.isError === true };
  };
  const expectHidden = ({ text }: { text: string }): void => {
    expect(text.toLowerCase()).not.toContain(MARK);
    expect(text).toContain('[REDACTED]');
  };

  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), 'qap-secretos-'));
    const root = join(base, 'proyecto');
    const module = join(root, '.qa/modules/facturas');
    mkdirSync(root);
    // Un solo host para todo el archivo: `AuthorizedTestHost` se borra después de cada prueba.
    const directory = join(base, 'host');
    const hostRegistryPath = join(directory, 'authorized-roots.json');
    mkdirSync(directory);
    const service = new QapApplicationService({ hostRootDir: join(base, 'aplicacion'), projectOperationDirectory: directory });
    const workspaceBootstrap = new WorkspaceBootstrap(directory, service);
    authorizeRoot(service, hostRegistryPath, root);
    const server = createMcpServer({ projectRoots: [root], workspaceBootstrap, hostRegistryPath });
    client = new Client({ name: 'secretos', version: '1' });
    const [here, there] = InMemoryTransport.createLinkedPair();
    await server.connect(there);
    await client.connect(here);
    close = async () => { await client.close(); await server.close(); workspaceBootstrap.close(); service.close(); };

    await call('qap_status');
    await call('qap_context_set', { base_url: 'http://127.0.0.1:9', objective: 'Validar la facturación de pedidos', source: 'user' });
    ingested = await call('qap_context_ingest', { docContent: DOCUMENT });
    projectId = (await call('qap_status')).payload.project_id as string;

    mkdirSync(module, { recursive: true });
    writeFileSync(join(module, 'context.yaml'), JSON.stringify({
      _version: '2', module: 'facturas', description: `Entrar con password: ${secret('Descripcion')}`,
      base_url: `http://qa:${secret('Base')}@127.0.0.1/`, routes: [`/facturas?token=${secret('Ruta')}`, '/facturas/nueva'],
      rules: [{ id: 'R1', description: `password: ${secret('Regla')}` }, { id: 'R2', description: 'El total incluye impuestos' }],
      variables: { password: secret('Variable') },
    }));
    writeFileSync(join(module, 'selectors.json'), JSON.stringify({
      _version: '2', module: 'facturas', selectors: { enlace: `[href="/x?token=${secret('Selector')}"]`, total: '#total' },
    }));
  }, 120_000);

  afterAll(async () => {
    await close();
    rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  it('qap_context_ingest', () => {
    expectHidden(ingested);
    // Las claves de módulo salen de la ruta: no se pueden ocultar después sin dejarlas inservibles.
    expect(ingested.payload.modulos_sugeridos_para_plan).toEqual(expect.arrayContaining([expect.objectContaining({ module: 'pedidos' })]));
  });

  it.each(['qap_status', 'qap_start'])('%s', async (name) => {
    const status = await call(name);
    expectHidden(status);
    expect(status.payload.ingested_documents[0].extracted).toMatchObject({ objective: 'Administrar pedidos. [REDACTED]', roles: ['[REDACTED]'] });
  }, 60_000);

  it.each(['resume', 'select', 'candidates', 'discrepancies'])('qap_project %s', async (action) => {
    expectHidden(await call('qap_project', { action, project_id: projectId }));
  });

  it('qap_project resolve_discrepancy, review_candidate y promote_candidates', async () => {
    const { discrepancies, module_candidates: candidates } = (await call('qap_project', { action: 'resume', project_id: projectId })).payload;
    const { discrepancy_id } = (discrepancies as Payload[]).find(({ field }) => field === 'objective')!;
    expectHidden(await call('qap_project', { action: 'resolve_discrepancy', project_id: projectId, discrepancy_id, discrepancy_choice: 'dismissed' }));
    const { candidate_id } = (candidates as Payload[]).find(({ key }) => key === 'pedidos')!;
    expectHidden(await call('qap_project', { action: 'review_candidate', project_id: projectId, candidate_id, candidate_decision: 'approved' }));
    expectHidden(await call('qap_project', { action: 'promote_candidates', project_id: projectId, selected_candidates: [candidate_id] }));
  });

  it('qap_project module_context: descripción, dirección, rutas, reglas y variables, sin tocar lo demás', async () => {
    const context = await call('qap_project', { action: 'module_context', module_key: 'facturas' });
    expectHidden(context);
    expect(context.payload).toMatchObject({ description: '[REDACTED]', base_url: '[REDACTED]', routes: ['[REDACTED]', '/facturas/nueva'],
      rules: [{ id: 'R1', description: '[REDACTED]' }, { id: 'R2', description: 'El total incluye impuestos' }] });
  });

  it('qap_project search_selectors', async () => {
    const found = await call('qap_project', { action: 'search_selectors', module_key: 'facturas', query: 't' });
    expectHidden(found);
    expect(found.payload.matches).toContainEqual({ module: 'facturas', key: 'total', selector: '#total' });
  });

  it('qap_plan: el título y la pregunta de un caso', async () => {
    const proposals = [{ title: `Entrar con password: ${secret('Titulo')}`, oracle_source: 'user', risk_level: 'low', steps: [{ action: 'goto', url: '/facturas' }] }];
    expectHidden(await call('qap_plan', { module: 'facturas', case_workflow: { action: 'propose_from_observations', proposals } }));
    const review = await call('qap_plan', { module: 'facturas', case_workflow: { action: 'review' } });
    expectHidden(review);
    expect(review.payload.pending_oracle).toEqual([expect.objectContaining({ title: '[REDACTED]' })]);
  });

  it('qap_context_set', async () => {
    expectHidden(await call('qap_context_set', { objective: `Validar pedidos con password: ${secret('Nuevo')}`, source: 'user' }));
  });

  it('reporte canónico de cierre de sesión', () => {
    const report = renderCanonicalSessionReport([{
      module: 'pedidos', state: 'waived', decision_id: 'd1', reviewer: 'qa', decided_at: '2026-12-28', request_digest: 'r', coverage_digest: 'c',
      waiver_reason: `token=${secret('Motivo')}`, current_pending_requirements_count: 0,
      current_confirmed_requirements: [{ id: 'R1', revision: 1, title: `password: ${secret('Titulo')}`, category: 'validation' }],
      accepted_gaps: [{ id: 'G1', category: 'validation', reason: `password: ${secret('Brecha')}` }],
      closure_accepted_gaps: [], applicability_decisions: [], closure_non_applicable_categories: [],
    }]);
    expect(report.toLowerCase()).not.toContain(MARK);
    expect(report).toContain('REDACTED');
    expect(report).toContain('Módulo: pedidos');
  });
});
