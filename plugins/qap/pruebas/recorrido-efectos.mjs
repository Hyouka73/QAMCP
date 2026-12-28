// Acciones con efecto, con los programas de verdad: dos conexiones del plugin y un banco de ejemplo en este equipo.
// Mata al ejecutor a mitad de un pago. No abre ventanas, no usa los datos de QAP ni el almacén de contraseñas del equipo.
import assert from 'node:assert/strict';
import console from 'node:console';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { setTimeout } from 'node:timers';
import { URL, fileURLToPath, pathToFileURL } from 'node:url';

const PLUGIN = resolve(fileURLToPath(new URL('..', import.meta.url)));
const MCP = join(PLUGIN, '../../packages/mcp');
const requerir = createRequire(join(MCP, 'package.json'));
const sdk = ruta => import(pathToFileURL(requerir.resolve(`@modelcontextprotocol/sdk/${ruta}`)).href);
const { Client } = await sdk('client/index.js');
const { StdioClientTransport } = await sdk('client/stdio.js');
const { ElicitRequestSchema, ListRootsRequestSchema } = await sdk('types.js');
const { EffectsBank } = await import(pathToFileURL(join(MCP, 'src/__tests__/helpers/effects-bank.ts')).href);

const base = realpathSync(mkdtempSync(join(tmpdir(), 'qap-efectos-')));
const proyecto = join(base, 'banco');
const datos = join(base, 'datos');
mkdirSync(proyecto);
mkdirSync(join(datos, 'synthetic-keychain'), { recursive: true });
const servidores = JSON.parse(readFileSync(join(PLUGIN, '.mcp.json'), 'utf8')).mcpServers;
const banco = await new EffectsBank().start();

const preguntas = [];
const clientes = [];
async function conectar(rol, activo = true) {
  const { command, args, env } = servidores[rol];
  const t = new StdioClientTransport({
    command, args: args.map(a => a.replace('${CLAUDE_PLUGIN_ROOT}', PLUGIN)), cwd: proyecto, stderr: 'ignore',
    env: { ...process.env, ...env, QAP_CLI_ENTRYPOINT: process.env.QAP_CLI_ENTRYPOINT ?? join(PLUGIN, '../../packages/cli/dist/entrypoint.js'), NODE_NO_WARNINGS: '1',
      QAP_MCP_HOST_DATA_DIR: datos, QAP_EFECTOS_LOCAL: activo ? '1' : '', NODE_OPTIONS: `--import=${pathToFileURL(join(MCP, 'src/__tests__/fixtures/test-keychain.mjs')).href}` },
  });
  const c = new Client({ name: 'recorrido-efectos', version: '1' }, { capabilities: { roots: {}, elicitation: { form: {} } } });
  c.setRequestHandler(ListRootsRequestSchema, () => ({ roots: [{ uri: pathToFileURL(proyecto).href }] }));
  c.setRequestHandler(ElicitRequestSchema, ({ params }) => {
    const campos = Object.keys(params.requestedSchema?.properties ?? {});
    if (campos.includes('pruebas')) { preguntas.push(params.message); return { action: 'accept', content: { pruebas: true, autorizar: true } }; }
    if (campos.includes('authorize')) return { action: 'accept', content: { authorize: true } };
    if (campos.includes('decision')) return { action: 'accept', content: { decision: 'confirm' } };
    return { action: 'decline' };
  });
  await c.connect(t);
  clientes.push(c);
  const llamar = async (name, argumentos = {}) => {
    const r = await c.callTool({ name, arguments: { targetPath: proyecto, ...argumentos } }, undefined, { timeout: 180_000 });
    const d = JSON.parse(r.content[0].text);
    if (process.argv.includes('--detalle')) console.log(`\n[${rol}] ${name}`, JSON.stringify(d).slice(0, 2500));
    return { ...d, fallo: Boolean(r.isError) };
  };
  return Object.assign(llamar, { pid: t.pid, herramientas: async () => (await c.listTools()).tools.map(x => x.name) });
}
const ok = texto => console.log(`  OK  ${texto}`);
const bien = (r, texto) => { assert.equal(r.fallo, false, `${texto}: ${JSON.stringify(r).slice(0, 900)}`); if (texto) ok(texto); return r; };

try {
  const apagado = await conectar('orquestador', false);
  assert.ok(!(await apagado.herramientas()).includes('qap_flujo'));
  ok('Sin activarlo a propósito, la herramienta no existe');

  const orquestador = await conectar('orquestador');
  let ejecutor = await conectar('ejecutor');
  const { project_id } = bien(await orquestador('qap_start', { base_url: banco.origin }), 'Abre el proyecto');
  const explorador = await conectar('explorador');
  bien(await explorador('qap_project', { action: 'select', project_id }));
  bien(await explorador('qap_discover', { name: 'inventario-provisional', path: banco.origin, visit: [{ path: '/pagos', reason: 'Los pagos que se van a probar' }] }), 'El explorador mira la sección elegida');
  bien(await orquestador('qap_context_set', { base_url: banco.origin, objective: 'Probar pagos, reversas y dispersión', roles: [{ name: 'visitante', source: 'user' }],
    critical_flows: [{ name: 'Pagar un crédito', source: 'user' }], source_of_truth: { type: 'none', declared: true, source: 'user' } }));
  bien(await orquestador('qap_session_plan', { modules: [{ module: 'pagos', path: '/pagar', priority: 'high', flujos: ['Pagar un crédito'] }], auth: { required: false } }));
  bien(await ejecutor('qap_project', { action: 'select', project_id }));

  const pago = {
    type: 'effect', effect: 'pagar', selector: '#pagar', label: 'Registrar pago', amount: { selector: '#importe', value: '500.00', currency: 'MXN' }, destination: { selector: '#destino', value: 'CR-20451' },
    requests: [{ method: 'POST', path: '/api/pagos', amountField: 'importe', destinationField: 'destino', referenceField: 'referencia' }], result: { selector: '#resultado', success: 'Pago aplicado', failure: 'No se pudo', receipt: '#folio' },
    reference: '#referencia', lookup: { url: '/pagos', rows: 'tr.pago', status: '.estado', success: 'Aplicado' }, capture: { name: 'folio', selector: '#folio' },
  };
  const reversa = { type: 'effect', effect: 'revertir', selector: '#revertir', label: 'Revertir pago', object: { selector: '#cual', value: '{{folio}}' }, reverts: 'folio',
    requests: [{ method: 'POST', path: '/api/pagos/{{folio}}/reversa' }], result: { selector: '#resultado', success: 'Pago revertido' } };
  const plan = case_workflow => orquestador('qap_plan', { module: 'pagos', case_workflow });
  const propuesto = bien(await plan({ action: 'propose_from_observations', proposals: [{ title: 'Pagar un crédito y revertirlo', risk_level: 'high', steps: [{ type: 'navigate', url: '/pagar' }, pago, { type: 'navigate', url: '/pagos/{{folio}}' }, reversa] }] }), 'Propone el caso con sus acciones');
  const caso = JSON.stringify(propuesto).match(/"case_id":"([^"]+)"/)?.[1];
  assert.ok(caso);
  bien(await plan({ action: 'decide_oracles', decisions: [{ case_id: caso, expected_outcome: 'Pago revertido', assert_selector: '#resultado', assert_type: 'contains', risk_accepted: true, risk_note: 'Banco de ejemplo' }] }), 'La persona fija lo que se espera');
  bien(await plan({ action: 'approve_batch' }), 'La persona aprueba el caso');
  const tapado = JSON.stringify(bien(await plan({ action: 'propose_from_observations', proposals: [{ title: 'Pagar a [REDACTED]', steps: [{ type: 'navigate', url: '/pagar' }, { ...pago, destination: { selector: '#destino', value: '[REDACTED]' } }] }] }))).match(/"case_id":"([^"]+)"/)[1];
  bien(await plan({ action: 'decide_oracles', decisions: [{ case_id: tapado, expected_outcome: 'Pago aplicado', assert_selector: '#resultado', assert_type: 'contains' }] }));
  assert.equal((await plan({ action: 'approve_batch', case_ids: [tapado] })).code, 'case_text_hidden');
  assert.equal((await orquestador('qap_flujo', { accion: 'preparar', casos: [tapado] })).code, 'case_not_approved');
  ok('Un caso con texto tapado no se puede aprobar');
  await orquestador('qap_plan', { module: 'pagos' });
  await ejecutor('qap_test', { module: 'pagos' });
  assert.deepEqual(banco.changes, []);
  ok('Una prueba normal no hace ninguna de esas acciones');

  const preparar = async () => { const r = bien(await orquestador('qap_flujo', { accion: 'preparar', casos: [caso] })); return { accion: 'ejecutar', flujo: r.flujo, casos: r.casos }; };
  const estados = r => r.operaciones.map(x => x.estado);
  assert.equal((await ejecutor('qap_flujo', { accion: 'preparar', casos: [caso] })).code, 'role_forbids_operation');
  const primero = await preparar();
  const hecho = bien(await ejecutor('qap_flujo', primero));
  assert.deepEqual(hecho.casos, [{ caso, resultado: 'pasa' }], JSON.stringify(hecho));
  assert.deepEqual(estados(hecho), ['confirmada', 'confirmada']);
  assert.deepEqual(banco.changes, ['POST /api/pagos', 'POST /api/pagos/P-1001/reversa']);
  assert.equal(preguntas.length, 1);
  ok('Paga y revierte con una sola pregunta; el banco cuenta un pago y una reversa');
  const informe = async id => { const r = bien(await orquestador('qap_report', { executionId: id, format: 'all' })); return { ...r, html: readFileSync(r.reports.html, 'utf8') }; };
  assert.equal(hecho.informes?.length, 1, JSON.stringify(hecho));
  const visto = await informe(hecho.informes[0]);
  assert.equal(visto.result, 'passed');
  for (const texto of ['Folio P-1001 · revertida', 'Sin folio · hecha', '500.00 MXN']) assert.ok(visto.html.includes(texto), texto);
  assert.equal(visto.html.split('src="data:image/png').length - 1, 2);
  ok('El informe de la prueba enseña cada operación con su folio, su estado y su imagen');
  assert.equal((await ejecutor('qap_flujo', primero)).informes, undefined);
  assert.equal(banco.changes.length, 2);
  ok('Repetir la misma orden no vuelve a pagar');

  const segundo = await preparar();
  const copia = join(base, 'copia');
  cpSync(datos, copia, { recursive: true, filter: ruta => !/synthetic-keychain|\.lock/.test(ruta) });
  const pagado = new Promise(listo => { banco.onPayment = () => { process.kill(ejecutor.pid, 'SIGKILL'); listo(); return new Promise(sigue => setTimeout(sigue, 300)); }; });
  await Promise.all([pagado, ejecutor('qap_flujo', segundo).catch(() => undefined)]);
  banco.onPayment = () => undefined;
  assert.equal(banco.payments.length, 2);
  ejecutor = await conectar('ejecutor');
  bien(await ejecutor('qap_project', { action: 'select', project_id }));
  const dudosa = await ejecutor('qap_flujo', { accion: 'consultar', flujo: segundo.flujo });
  assert.deepEqual(estados(dudosa), ['incierta'], JSON.stringify(dudosa));
  ok('Muerto a mitad de un pago: al volver, la operación está en duda');
  assert.ok((await informe(dudosa.informes[0])).html.includes('Sin folio · dudosa'));
  const cortado = await informe(dudosa.informes[0]);
  assert.deepEqual(cortado.operations, { done: 0, reversed: 0, doubtful: 1, not_done: 0, unverified_cases: [caso] });
  for (const texto of ['Ejecutado sin comprobar: <strong>1', 'No ejecutados: <strong>0', 'Dudosas: <strong>1']) assert.ok(cortado.html.includes(texto), texto);
  if (process.env.QAP_GUARDAR_INFORME) cpSync(cortado.reports.html, process.env.QAP_GUARDAR_INFORME);
  ok('El informe del pago cortado también lo enseña como dudoso');
  const vuelta = await ejecutor('qap_flujo', segundo);
  assert.equal(banco.payments.length, 2);
  assert.deepEqual(vuelta.casos.map(x => x.motivo), ['action_already_used'], JSON.stringify(vuelta));
  assert.deepEqual(estados(vuelta), ['confirmada'], JSON.stringify(vuelta));
  assert.ok((await informe(vuelta.informes[0])).html.includes('Sin folio · hecha'));
  ok('No lo repite: lo encuentra en el banco por su referencia y lo da por hecho, también en el informe');

  bien(await orquestador('qap_flujo', { accion: 'retirar', flujo: segundo.flujo }));
  const tercero = await preparar();
  bien(await orquestador('qap_flujo', { accion: 'retirar', flujo: tercero.flujo }));
  for (const nombre of ['role-permissions.json']) cpSync(join(copia, 'workspaces', nombre), join(datos, 'workspaces', nombre));
  for (const orden of [segundo, tercero]) assert.equal((await ejecutor('qap_flujo', orden)).code, 'flow_not_authorized');
  assert.equal(banco.payments.length, 2);
  ok('Un permiso retirado no vuelve al reponer el archivo anterior');

  const enDisco = readdirSync(join(datos, 'workspaces'), { recursive: true }).join(' ');
  assert.match(enDisco, /effect-operations\.sqlite/);
  console.log(`  Peticiones de cambio que recibió el banco: ${banco.changes.join(', ')}`);
} finally {
  await Promise.all(clientes.map(c => c.close().catch(() => undefined)));
  banco.stop();
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
