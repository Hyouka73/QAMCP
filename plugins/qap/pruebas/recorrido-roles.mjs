// Recorrido con los cuatro roles del plugin contra una aplicación local de ejemplo. No abre ventanas ni usa los
// datos de QAP del equipo. La respuesta de la persona al formulario se simula; Claude Code no interviene.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PLUGIN = resolve(fileURLToPath(new URL('..', import.meta.url)));
const requerir = createRequire(join(PLUGIN, '../../packages/mcp/package.json'));
const sdk = ruta => import(pathToFileURL(requerir.resolve(`@modelcontextprotocol/sdk/${ruta}`)).href);
const { Client } = await sdk('client/index.js');
const { StdioClientTransport } = await sdk('client/stdio.js');
const { ElicitRequestSchema } = await sdk('types.js');

const base = realpathSync(mkdtempSync(join(tmpdir(), 'qap-plugin-')));
const proyecto = join(base, 'tienda');
mkdirSync(proyecto);
const servidores = JSON.parse(readFileSync(join(PLUGIN, '.mcp.json'), 'utf8')).mcpServers;

// Garantía de que ninguna ventana de Windows sale en la pantalla: se impide abrirlas y se cuenta el intento.
const intentos = join(base, 'ventanas.log');
const guarda = join(base, 'sin-ventanas.mjs');
writeFileSync(guarda, `import cp from 'node:child_process'; import { appendFileSync } from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const original = cp.spawn;
cp.spawn = (orden, ...resto) => { if (/powershell/i.test(String(orden))) { appendFileSync(${JSON.stringify(intentos)}, process.env.QAP_ROLE + '\\n'); throw new Error('ventana impedida'); } return original(orden, ...resto); };
syncBuiltinESMExports();`);

const pagina = `<!doctype html><html lang="es"><head><title>Pedidos</title></head><body><main><h1>Pedidos</h1>
<p>ORD-101 - En camino</p><a href="/pedidos">Ver pedidos</a> <button id="nuevo" type="button">Nuevo pedido</button></main></body></html>`;
const web = createServer((_, r) => { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); r.end(pagina); });
await new Promise(ok => web.listen(0, '127.0.0.1', ok));
const sistema = `http://127.0.0.1:${web.address().port}`;

let formularios = 0;
let respuesta = { action: 'decline' };
const clientes = {};
async function conectar(rol) {
  const { command, args, env } = servidores[rol];
  const t = new StdioClientTransport({
    command, args: args.map(a => a.replace('${CLAUDE_PLUGIN_ROOT}', PLUGIN)), cwd: proyecto, stderr: 'ignore',
    env: { ...process.env, ...env, QAP_CLI_ENTRYPOINT: '', NODE_NO_WARNINGS: '1', QAP_MCP_HOST_DATA_DIR: join(base, 'datos'),
      NODE_OPTIONS: `--import=${pathToFileURL(guarda).href}` },
  });
  const c = new Client({ name: 'recorrido-roles', version: '1' }, { capabilities: { elicitation: { form: {} } } });
  c.setRequestHandler(ElicitRequestSchema, peticion => {
    const campos = Object.keys(peticion.params.requestedSchema?.properties ?? {});
    console.log(`  ??  [${rol}] pregunta en el chat: ${peticion.params.message.split('\n')[0]}`);
    if (campos.includes('authorize')) return { action: 'accept', content: { authorize: true } };
    if (campos.includes('ejecutar')) return { action: 'accept', content: { ejecutar: true } };
    if (campos.includes('decision')) return { action: 'accept', content: { decision: 'confirm' } };
    formularios += 1;
    return respuesta;
  });
  await c.connect(t);
  clientes[rol] = c;
  return async (name, argumentos = {}) => {
    const r = await c.callTool({ name, arguments: { targetPath: proyecto, ...argumentos } }, undefined, { timeout: 120_000 });
    const d = JSON.parse(r.content[0].text);
    if (process.argv.includes('--detalle')) console.log(`\n[${rol}] ${name}`, JSON.stringify(d).slice(0, 1800));
    return { ...d, fallo: Boolean(r.isError) };
  };
}
const ok = texto => console.log(`  OK  ${texto}`);
const bien = (r, texto) => { assert.equal(r.fallo, false, `${texto}: ${JSON.stringify(r).slice(0, 600)}`); ok(texto); return r; };
const negado = (r, texto) => { assert.equal(r.code, 'role_forbids_operation', JSON.stringify(r).slice(0, 600)); ok(texto); };

try {
  const inicio = Date.now();
  const [orquestador, explorador, ejecutor, documentador] = await Promise.all(['orquestador', 'explorador', 'ejecutor', 'documentador'].map(conectar));
  ok(`Cuatro conexiones listas en ${((Date.now() - inicio) / 1000).toFixed(1)} s`);
  for (const [rol, c] of Object.entries(clientes)) console.log(`      ${rol}: ${(await c.listTools()).tools.length} herramientas`);

  const { project_id } = bien(await orquestador('qap_start', { base_url: sistema }), 'Orquestador: abre el proyecto');
  negado(await orquestador('qap_discover', { name: 'pedidos', path: '/pedidos' }), 'Orquestador: no puede explorar él mismo');
  negado(await explorador('qap_test', { module: 'pedidos' }), 'Explorador: no puede ejecutar pruebas');
  bien(await orquestador('qap_context_set', { base_url: sistema, objective: 'Comprobar que se ven los pedidos', roles: [{ name: 'visitante', source: 'user' }],
    critical_flows: [{ name: 'Consultar pedidos', source: 'user' }], source_of_truth: { type: 'none', declared: true, source: 'user' } }), 'Orquestador: guarda el objetivo');
  bien(await orquestador('qap_session_plan', { modules: [{ module: 'pedidos', path: '/pedidos', priority: 'high', flujos: ['Consultar pedidos'] }], auth: { required: false } }), 'Orquestador: reparte el trabajo por módulos');
  for (const rol of [explorador, ejecutor, documentador]) bien(await rol('qap_project', { action: 'select', project_id }), 'Subagente: elige la carpeta ya autorizada');
  // Se planifica antes de explorar el módulo a propósito: después, la ficha nueva sale sin controles y QAP ya no
  // puede proponer ni aprobar la comprobación. Es un límite del motor actual, no de los roles.
  const plan = (extra = {}) => orquestador('qap_plan', { module: 'pedidos', ...extra });
  const p = bien(await plan({ case_workflow: { action: 'propose_from_observations' } }), 'Orquestador: propone un caso con lo observado');
  const caso = [p, p.siguiente_accion, p.siguiente_accion?.parametros, p.pending_decision].map(x => x?.suggested_oracle).find(Boolean);
  assert.ok(caso, 'QAP no propuso ninguna comprobación');
  bien(await plan({ case_workflow: { action: 'decide_oracles', decisions: [{ case_id: caso.case_id, expected_outcome: caso.expected_outcome, assert_selector: caso.assert_selector, assert_type: 'visible' }] } }), 'Orquestador: fija lo que se espera');
  bien(await plan({ case_workflow: { action: 'approve_batch' } }), 'La persona aprueba el caso en el chat');
  bien(await plan(), 'Orquestador: deja listo el plan');
  const prueba = await ejecutor('qap_test', { module: 'pedidos' });
  assert.notEqual(prueba.code, 'role_forbids_operation');
  console.log(`  --  Ejecutor: ejecuta la prueba: QAP responde ${prueba.code ?? prueba.status}`);

  bien(await explorador('qap_discover', { name: 'pedidos', path: '/pedidos' }), 'Explorador: recorre la pantalla');
  negado(await documentador('qap_rules_set', { module: 'pedidos', rules: [{ id: 'r1', description: 'Se ve el pedido', category: 'proposito', status: 'confirmed', source: 'user' }] }), 'Documentador: no puede confirmar una regla');
  const regla = await documentador('qap_rules_set', { module: 'pedidos', canonical_interview: { action: 'next' } });
  console.log(`  --  Documentador: guardar reglas del módulo: QAP responde ${regla.fallo ? regla.code : regla.status}`);
  const apunte = await documentador('qap_context_ingest', { docContent: '# Pedidos\n\nLa pantalla de pedidos muestra el estado de cada pedido.\n', propuesta: { objetivo: 'Comprobar que se ven los pedidos', roles: ['visitante'], flujos_criticos: [{ name: 'Consultar pedidos' }] } });
  console.log(`  --  Documentador: guardar un texto aprendido: QAP responde ${apunte.code ?? apunte.status}`);
  const ficha = bien(await orquestador('qap_project', { action: 'discovery_dossier', project_id, module_key: 'pedidos' }), 'Orquestador: lee la ficha de lo explorado');
  assert.match(JSON.stringify(ficha), /pedidos/i, 'La ficha no contiene lo que vio el explorador');

  const pedir = { accion: 'pedir', sistema, efectos: ['crear', 'borrar'] };
  negado(await ejecutor('qap_permisos', pedir), 'Ejecutor: no puede pedirse permisos');
  assert.equal((await orquestador('qap_permisos', pedir)).code, 'permission_declined');
  ok('La persona dice que no: no se concede nada');
  respuesta = { action: 'accept', content: { crear: true, borrar: false, duracion: '8 horas' } };
  bien(await orquestador('qap_permisos', pedir), 'La persona autoriza solo crear');
  const consultar = { accion: 'consultar', sistema };
  assert.deepEqual((await ejecutor('qap_permisos', consultar)).disponible_para_este_rol, ['crear']);
  assert.deepEqual((await explorador('qap_permisos', consultar)).disponible_para_este_rol, []);
  ok('El ejecutor puede crear y no borrar; el explorador, nada');
  bien(await orquestador('qap_permisos', { accion: 'revocar', sistema }), 'La persona lo retira');
  assert.deepEqual((await ejecutor('qap_permisos', consultar)).disponible_para_este_rol, []);
  ok('El ejecutor lo pierde al instante');
  assert.equal(formularios, 2);
  console.log(`  Ventanas de Windows que QAP intentó abrir: ${existsSync(intentos) ? readFileSync(intentos, 'utf8').trim().split('\n').join(', ') : 'ninguna'}`);
} finally {
  await Promise.all(Object.values(clientes).map(c => c.close()));
  web.close(); web.closeAllConnections();
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
