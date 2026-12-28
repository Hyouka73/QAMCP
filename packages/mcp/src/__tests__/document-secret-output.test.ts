import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { it } from 'vitest';

import { createMcpServer } from '../server.js';
import { AuthorizedTestHost } from './fixtures/authorized-host.js';

const S = (k: string) => `Ficticio${k}9x7`;
it('sonda', async () => {
  const base = mkdtempSync(join(tmpdir(), 'qap-secretos-'));
  const root = join(base, 'w'); mkdirSync(root);
  const host = new AuthorizedTestHost(join(base, 'h')); host.authorize(root);
  const server = createMcpServer({ projectRoots: [root], workspaceBootstrap: host.bootstrap, hostRegistryPath: host.registryPath });
  const client = new Client({ name: 't', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { text: string }[])[0]!.text;
    let data: any; try { data = JSON.parse(text); } catch { data = text; }
    const found: string[] = [];
    const walk = (v: unknown, p: string) => { if (typeof v === 'string') { for (const m of v.matchAll(/Ficticio(\w+?)9x7/g)) found.push(`${p} <${m[1]}>`); } else if (v && typeof v === 'object') for (const [k, w] of Object.entries(v)) { if (/Ficticio/.test(k)) found.push(`${p}.KEY`); walk(w, `${p}.${k}`); } };
    walk(data, '');
    console.log(`SONDA ${name} ${JSON.stringify(args).slice(0, 60)} err=${r.isError ?? false} ${r.isError ? text.slice(0, 200).replace(/\s+/g, ' ') : ''}\n   ${found.join('\n   ')}`);
    return data;
  };
  await call('qap_status');
  await call('qap_context_set', { base_url: 'http://127.0.0.1:9', objective: 'Validar la facturación de pedidos', source: 'user', roles: [{ name: 'operador', source: 'user' }] });
  await call('qap_context_ingest', { docContent: `# Objetivo\nAdministrar pedidos. password: ${S('Obj')}\n\n## Usuarios\n- operador token=${S('User')}\n\n## Rutas\n- /pedidos?token=${S('Ruta')}\n- /clientes\n\n## Flujos\n- Emitir factura con contraseña: ${S('Flujo')}\n\n## Notas\nBearer ${S('Nota')}\n\n- [RULE key=total route=/pedidos] Acceso password=${S('ReglaT')}: Entrar con password: ${S('Regla')}\n` });
  const st = await call('qap_status');
  const project_id = st.project_id;
  for (const action of ['list', 'resume', 'select', 'candidates', 'discrepancies', 'permissions', 'discovery_dossier', 'continuity']) await call('qap_project', { action, ...(action === 'list' ? {} : { project_id }) });
  for (const d of st.discrepancies ?? []) await call('qap_project', { action: 'resolve_discrepancy', project_id, discrepancy_id: d.discrepancy_id, discrepancy_choice: 'kept_source_b' });
  const sel = (st.module_candidates ?? []).map((c: any) => c.candidate_id);
  if (sel[0]) await call('qap_project', { action: 'review_candidate', project_id, candidate_id: sel[0], candidate_decision: 'approved' });
  if (sel.length) await call('qap_project', { action: 'promote_candidates', project_id, selected_candidates: sel });
  await call('qap_context_set', { objective: `Validar pedidos password: ${S('Set')}`, source: 'user' });
  await call('qap_start'); await call('qap_start', {}); 
  await call('qap_context_ingest', {});
  const m = join(root, '.qa/modules/pedidos'); mkdirSync(m, { recursive: true });
  writeFileSync(join(m, 'context.yaml'), `_version: "2"\nmodule: pedidos\ndescription: "Pedidos password: ${S('ModDesc')}"\nobjective: "token=${S('ModObj')}"\nbase_url: "http://u:${S('ModUrl')}@h/"\nroutes: ["/p?token=${S('ModRoute')}"]\nrules:\n  - id: R1\n    description: "password: ${S('ModRule')}"\nvariables:\n  password: ${S('ModVar')}\n`);
  writeFileSync(join(m, 'selectors.json'), JSON.stringify({ _version: '2', module: 'pedidos', selectors: { a: `[href="/x?token=${S('Selector')}"]` } }));
  writeFileSync(join(m, 'rules.yaml'), `_version: "2"\nmodule: pedidos\nrules:\n  - id: R1\n    description: "Entrar con password: ${S('Rules')}"\n    source: prd\n    status: confirmed\n    category: validation\n`);
  await call('qap_session_plan', { modules: [{ module: 'pedidos', path: '/pedidos', priority: 'high' }] });
  await call('qap_session_plan', { plan: [{ module: 'pedidos', path: '/pedidos', priority: 'high' }] });
  await call('qap_status');
  for (const action of ['module_context', 'search_selectors', 'module_update_preview', 'module_backups']) await call('qap_project', { action, module_key: 'pedidos', ...(action === 'search_selectors' ? { query: 'a' } : {}) });
  await call('qap_plan', { module: 'pedidos' }); await call('qap_validate'); await call('qap_test', { module: 'pedidos' }); await call('qap_report');
  await call('qap_module_close', { module: 'pedidos' }); await call('qap_session_close'); await call('qap_auth_list'); await call('qap_prune', {});
  await client.close(); await server.close(); host.close(); rmSync(base, { recursive: true, force: true });
}, 300_000);
