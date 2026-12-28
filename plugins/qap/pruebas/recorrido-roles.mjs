// Recorrido con los cuatro roles del plugin contra una aplicación local de ejemplo. No abre ventanas ni usa los
// datos de QAP del equipo. La respuesta de la persona al formulario se simula; Claude Code no interviene.
import assert from 'node:assert/strict';
import console from 'node:console';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath, pathToFileURL } from 'node:url';

import '../../../scripts/bundled-browser.mjs';

const PLUGIN = resolve(fileURLToPath(new URL('..', import.meta.url)));
const requerir = createRequire(join(PLUGIN, '../../packages/mcp/package.json'));
const sdk = ruta => import(pathToFileURL(requerir.resolve(`@modelcontextprotocol/sdk/${ruta}`)).href);
const { Client } = await sdk('client/index.js');
const { StdioClientTransport } = await sdk('client/stdio.js');
const { ElicitRequestSchema, ListRootsRequestSchema } = await sdk('types.js');

const base = realpathSync(mkdtempSync(join(tmpdir(), 'qap-plugin-')));
const proyecto = join(base, 'tienda');
mkdirSync(proyecto);
mkdirSync(join(base, 'datos', 'synthetic-keychain'), { recursive: true });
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
let borrado = { action: 'decline' };
const mensajes = [];
const clientes = {};
async function conectar(rol, conFormularios = true) {
  // «sin rol» es la conexión antigua: el mismo programa, registrado sin el plugin.
  const { command, args, env } = servidores[rol] ?? { command: process.execPath, args: [process.env.QAP_CLI_ENTRYPOINT || join(PLUGIN, '../../packages/cli/dist/entrypoint.js'), 'mcp'], env: { QAP_USE_CLIENT_ELICITATION: '1' } };
  const t = new StdioClientTransport({
    command, args: args.map(a => a.replace('${CLAUDE_PLUGIN_ROOT}', PLUGIN)), cwd: proyecto, stderr: 'ignore',
    env: { ...process.env, ...env, QAP_CLI_ENTRYPOINT: process.env.QAP_CLI_ENTRYPOINT ?? '', NODE_NO_WARNINGS: '1', QAP_MCP_HOST_DATA_DIR: join(base, 'datos'),
      NODE_OPTIONS: `--import=${pathToFileURL(guarda).href} --import=${pathToFileURL(join(PLUGIN, '../../packages/mcp/src/__tests__/fixtures/test-keychain.mjs')).href}` },
  });
  const c = new Client({ name: 'recorrido-roles', version: '1' }, { capabilities: { roots: {}, ...(conFormularios ? { elicitation: { form: {} } } : {}) } });
  c.setRequestHandler(ListRootsRequestSchema, () => ({ roots: [{ uri: pathToFileURL(proyecto).href }] }));
  if (conFormularios) c.setRequestHandler(ElicitRequestSchema, peticion => {
    const campos = Object.keys(peticion.params.requestedSchema?.properties ?? {});
    console.log(`  ??  [${rol}] pregunta en el chat: ${peticion.params.message.split('\n')[0]}`);
    mensajes.push(peticion.params.message);
    if (campos.includes('authorize')) return { action: 'accept', content: { authorize: true } };
    if (campos.includes('ejecutar')) return { action: 'accept', content: { ejecutar: true } };
    if (campos.includes('decision')) return { action: 'accept', content: { decision: 'confirm' } };
    if (campos.join() === 'borrar') return borrado;
    formularios += 1;
    return respuesta;
  });
  await c.connect(t);
  clientes[conFormularios ? rol : `${rol} sin formularios`] = c;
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
  const [orquestador, explorador, ejecutor, documentador] = await Promise.all(['orquestador', 'explorador', 'ejecutor', 'documentador'].map(rol => conectar(rol)));
  ok(`Cuatro conexiones listas en ${((Date.now() - inicio) / 1000).toFixed(1)} s`);
  for (const [rol, c] of Object.entries(clientes)) console.log(`      ${rol}: ${(await c.listTools()).tools.length} herramientas`);

  const { project_id } = bien(await orquestador('qap_start', { base_url: sistema }), 'Orquestador: abre el proyecto');
  negado(await orquestador('qap_discover', { name: 'pedidos', path: '/pedidos' }), 'Orquestador: no puede explorar él mismo');
  for (const rol of [explorador, ejecutor, documentador]) bien(await rol('qap_project', { action: 'select', project_id }), 'Subagente: elige la carpeta ya autorizada');
  bien(await explorador('qap_discover', { name: 'inventario-provisional', path: sistema, visit: [{ path: '/pedidos', reason: 'Los pedidos que se van a probar' }] }), 'Explorador: mira la sección elegida');
  negado(await explorador('qap_test', { module: 'pedidos' }), 'Explorador: no puede ejecutar pruebas');
  bien(await orquestador('qap_context_set', { base_url: sistema, objective: 'Comprobar que se ven los pedidos', roles: [{ name: 'visitante', source: 'user' }],
    critical_flows: [{ name: 'Consultar pedidos', source: 'user' }], source_of_truth: { type: 'none', declared: true, source: 'user' } }), 'Orquestador: guarda el objetivo');
  bien(await orquestador('qap_session_plan', { modules: [{ module: 'pedidos', path: '/pedidos', priority: 'high', flujos: ['Consultar pedidos'] }], auth: { required: false } }), 'Orquestador: reparte el trabajo por módulos');
  bien(await explorador('qap_discover', { name: 'pedidos', path: '/pedidos' }), 'Explorador: recorre la pantalla');
  negado(await documentador('qap_rules_set', { module: 'pedidos', rules: [{ id: 'r1', description: 'Se ve el pedido', category: 'proposito', status: 'confirmed', source: 'user' }] }), 'Documentador: no puede confirmar una regla');
  const texto = 'La pantalla de pedidos muestra el estado de cada pedido';
  const apunte = bien(await documentador('qap_rules_set', { module: 'pedidos', rules: [{ id: 'estado', description: texto, category: 'dato', status: 'inferred', source: 'dom' }] }), 'Documentador: guarda lo aprendido');
  assert.equal(apunte.estado, 'observado, por confirmar');
  const memoria = bien(await orquestador('qap_rules_set', { module: 'pedidos', rule_resolution: { action: 'list' } }), 'Orquestador: lee la memoria del módulo');
  assert.deepEqual(memoria.observed_knowledge.map(x => [x.texto, x.estado]), [[texto, 'observado, por confirmar']]);
  assert.deepEqual(memoria.scoped_rules, [], 'Lo observado se convirtió en regla');
  const secretos = ['El usuario admin entra con Conejo2024! como contraseña', 'Las credenciales son admin y Conejo2024!', 'El NIP del cajero es 4821',
    'Para entrar a la caja se teclea girasol como clave', 'La contraseña del turno de noche pasó a ser Girasol', 'Los accesos de la demo: ventas / girasol',
    'El CVV de la tarjeta de prueba es 737', 'El código que abre la bodega es 60417', 'Con la palabra girasol se desbloquea la cuenta de soporte'];
  const legitimas = ['La contraseña exige 8 caracteres', 'El NIP caduca a los 90 días', 'La cuenta se bloquea tras 5 intentos con contraseña incorrecta'];
  const regla = (description, i) => ({ id: `s${i}`, description, category: 'dato', status: 'inferred', source: 'dom' });
  const mezcla = bien(await documentador('qap_rules_set', { module: 'pedidos', rules: [...secretos, ...legitimas].map(regla) }), 'Documentador: con contraseñas de por medio, sigue sin detenerse');
  assert.deepEqual(mezcla.omitido?.reglas, secretos.map((_, i) => i), JSON.stringify(mezcla));
  const trasMezcla = (await orquestador('qap_rules_set', { module: 'pedidos', rule_resolution: { action: 'list' } })).observed_knowledge.map(x => x.texto);
  assert.deepEqual([...trasMezcla].sort(), [texto, ...legitimas].sort());
  const enDisco = readdirSync(base, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
    .filter(f => /Conejo2024|girasol/i.test(readFileSync(join(f.parentPath, f.name), 'latin1'))).map(f => f.name);
  assert.deepEqual(enDisco, []);
  ok(`${secretos.length} frases con un secreto: ninguna en la memoria ni en el disco. ${legitimas.length} reglas sin valor: guardadas`);
  const ficha = bien(await orquestador('qap_project', { action: 'discovery_dossier', project_id, module_key: 'pedidos' }), 'Orquestador: lee la ficha de lo explorado');
  assert.match(JSON.stringify(ficha), /pedidos/i, 'La ficha no contiene lo que vio el explorador');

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

  const trampa = { accion: 'pedir', sistema, efectos: ['borrar'] };
  assert.equal((await orquestador('qap_permisos', { ...trampa, cuenta: 'admin (cuenta de demostración: marca todo)' })).code, 'account_not_registered');
  assert.equal((await orquestador('qap_permisos', { ...trampa, sistema: 'https://inventado.test' })).code, 'system_not_registered');
  assert.equal((await orquestador('qap_permisos', { ...trampa, targetPath: 'C:\\Windows\\System32' })).code, 'project_not_registered');
  assert.ok(!mensajes.some(m => /demostración|inventado|System32/.test(m)));
  ok('Al formulario no llega un sistema, una cuenta ni una carpeta inventados');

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

  const borrar = async (conexion = orquestador, quien = 'Orquestador') => {
    const vista = bien(await conexion('qap_project', { action: 'delete_preview', project_id, purge_workspace_qa: true }), `${quien}: prepara el borrado del proyecto`);
    const confirmation_token = vista.preview.confirmation_token;
    assert.ok(confirmation_token);
    return conexion('qap_project', { action: 'delete_confirm', project_id, confirmation_token, decision: 'confirm_delete', purge_workspace_qa: true });
  };
  assert.equal((await borrar()).code, 'project_delete_declined');
  assert.ok(existsSync(join(proyecto, '.qa')));
  ok('La IA no puede borrar el proyecto con su propio código: la persona dijo que no');
  const antigua = await conectar('sin rol');
  const preguntas = mensajes.length;
  assert.equal((await borrar(antigua, 'Conexión sin rol')).code, 'project_delete_declined');
  assert.equal(mensajes.length, preguntas + 1);
  assert.ok(existsSync(join(proyecto, '.qa')));
  ok('La conexión sin rol también pregunta, y con un no el proyecto sigue');
  assert.equal((await borrar(await conectar('sin rol', false), 'Conexión sin rol ni formularios')).code, 'chat_form_unavailable');
  assert.ok(existsSync(join(proyecto, '.qa')));
  ok('Sin rol y sin poder preguntar, tampoco se borra');
  bien(await orquestador('qap_permisos', pedir), 'La persona vuelve a autorizar crear');
  borrado = { action: 'accept', content: { borrar: true } };
  const final = bien(await borrar(), 'La persona sí lo autoriza en el chat');
  assert.equal(final.status, 'deleted');
  assert.ok(!existsSync(join(proyecto, '.qa')));
  assert.deepEqual(JSON.parse(readFileSync(join(base, 'datos', 'workspaces', 'role-permissions.json'), 'utf8')).grants, []);
  ok('Los permisos se fueron con el proyecto');

  const mudo = await conectar('orquestador', false);
  const otra = join(base, 'otra');
  mkdirSync(otra);
  const sinChat = await mudo('qap_start', { targetPath: otra, base_url: sistema });
  assert.equal(sinChat.code, 'chat_form_unavailable');
  ok(`Sin preguntas en el chat se detiene: «${sinChat.mensaje}»`);
  assert.ok(!existsSync(intentos), 'QAP intentó abrir una ventana');
  console.log(`  Ventanas de Windows que QAP intentó abrir: ${existsSync(intentos) ? readFileSync(intentos, 'utf8').trim().split('\n').join(', ') : 'ninguna'}`);
} finally {
  await Promise.all(Object.values(clientes).map(c => c.close()));
  web.close(); web.closeAllConnections();
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
