import dns from 'node:dns';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import type { ExecutionResult, ServiceTestCaseRecord } from '@qap/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { executionOf } from '../effects/flow-record.js';
import { handleFlow, type FlowSource } from '../effects/flow-tool.js';
import { OperationLog } from '../effects/operation-log.js';
import { addressProblem, externalEnabled, nameSigns, saysNone, saysTest, typedOrigin } from '../effects/site.js';
import { hideSecretsInOutput } from '../output-redaction.js';
import { PermissionStore } from '../roles/permission-store.js';
import { roleAllowsCall, type QapRole } from '../roles/policy.js';

import { EffectsBank } from './helpers/effects-bank.js';
import type { Answer } from './helpers/local-project.js';
import { memoryVault } from './helpers/memory-vault.js';
import { testCertificate } from './helpers/test-certificate.js';
import { toolText } from './helpers/tool-result.js';

type Step = Record<string, unknown>;
const NAMES = ['pruebas.ejemplo.test', 'sistema.ejemplo.test', 'prod.ejemplo.test'];
const LOOKUP = { url: '/pagos', rows: 'tr.pago', status: '.estado', success: 'Aplicado', amount: '.importe', target: '.destino', known: 'P-2000' };
const REQUEST = { method: 'POST', path: '/api/pagos', amountField: 'importe', destinationField: 'destino', referenceField: 'referencia' };
const pay = (extra: Step = {}): Step => ({
  type: 'effect', effect: 'pagar', selector: '#pagar', label: 'Registrar pago', amount: { selector: '#importe', value: '500.00', currency: 'MXN' }, destination: { selector: '#destino', value: 'CR-20451' },
  requests: [REQUEST], result: { selector: '#resultado', success: 'Pago aplicado', failure: 'No se pudo', receipt: '#folio' }, reference: '#referencia', lookup: LOOKUP, ...extra,
});
const open = (url: string): Step => ({ type: 'navigate', url });
const see = (expected: string): Step => ({ type: 'assert', selector: '#resultado', assertion_type: 'contains', expected });
const revert = (extra: Step = {}): Step => ({ type: 'effect', effect: 'revertir', selector: '#revertir', label: 'Revertir pago', object: { selector: '#cual', value: '{{folio}}' }, reverts: 'folio',
  requests: [{ method: 'POST', path: '/api/pagos/{{folio}}/reversa' }], result: { selector: '#resultado', success: 'Pago revertido' }, lookup: { ...LOOKUP, success: 'Revertido', known: undefined }, ...extra });
const PAYMENT = [open('/pagar'), pay(), see('Pago aplicado')];
const BOTH = [open('/pagar'), pay({ capture: { name: 'folio', selector: '#folio' } }), see('Pago aplicado'), open('/pagos/{{folio}}'), revert(), see('Pago revertido')];

describe('acciones con efecto en un sistema que no está en este equipo', { timeout: 90_000 }, () => {
  const secret = testCertificate(NAMES[0]);
  const lookup = dns.promises.lookup;
  const trusted = tls.getCACertificates('default');
  let base: string, folder: string, bank: EffectsBank, vault: ReturnType<typeof memoryVault>, store: PermissionStore, now: number, forms: string[], cases: Record<string, Step[]>, recorded: ExecutionResult[];
  let site: Step, reply: (message: string) => ElicitResult | Promise<ElicitResult>;
  const closers: Array<() => Promise<void>> = [];

  beforeAll(() => {
    // Los nombres inventados llevan a este equipo, solo dentro de esta prueba.
    dns.promises.lookup = ((name: string, options: { all?: boolean; family?: number }) => {
      if (!NAMES.includes(name)) return lookup(name, options);
      const found = options.family === 6 ? [] : [{ address: '127.0.0.1', family: 4 }];
      return Promise.resolve(options.all ? found : found[0]);
    }) as typeof lookup;
    tls.setDefaultCACertificates([...trusted, secret.cert]);
  });
  afterAll(() => { dns.promises.lookup = lookup; tls.setDefaultCACertificates(trusted); });

  async function begin(name = NAMES[0], credentials = secret) {
    bank = await new EffectsBank().startAs(name, credentials);
    bank.payments.push({ folio: 'P-2000', importe: '1.00', destino: 'CR-1', referencia: 'manual', estado: 'Aplicado' });
    site = { direccion: bank.origin, direccion_real: 'https://ejemplo.test', maximo_operacion: '500.00', maximo_prueba: '1000.00', maximo_total: '5000.00', moneda: 'MXN', sin_efectos_reales: true, duracion: '8 horas' };
  }
  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), 'qap-sitio-'));
    folder = join(base, 'proyecto');
    mkdirSync(folder);
    mkdirSync(join(base, 'host'));
    now = Date.now();
    vault = memoryVault();
    store = new PermissionStore(join(base, 'host'), vault, () => now);
    [forms, recorded, cases] = [[], [], { pago: PAYMENT }];
    reply = message => ({ action: 'accept', content: (message.includes('NO está en este equipo.') ? site : message.includes('no sabe si') ? { resultado: 'Comprobé que no se hizo' } : { pruebas: true, autorizar: true }) as Record<string, string | boolean> });
    await begin();
  });
  afterEach(async () => { for (const close of closers.splice(0)) await close(); bank.stop(); rmSync(base, { recursive: true, force: true, maxRetries: 5 }); });

  const source: FlowSource = {
    caseById: (_project, id) => (cases[id] ? { case_id: id, version: 1, title: id, steps: cases[id], conformity_status: 'approved', confirmed_at: '2026-12-28T00:00:00Z' } as unknown as ServiceTestCaseRecord : null),
    session: () => undefined,
    record(_project, _folder, items, operations) { recorded.push(executionOf('pagos', 'pruebas', items, operations, new Map())); return Promise.resolve(['x']); },
  };
  async function flow(role: QapRole, args: Step, { project = 'proj-1', signal = new AbortController().signal, ...extra }: { project?: string; signal?: AbortSignal; external?: boolean; production?: boolean } = {}): Promise<Answer> {
    const server = hideSecretsInOutput(new Server({ name: 's', version: '1' }, { capabilities: { tools: {} } }));
    const client = new Client({ name: 'c', version: '1' }, { capabilities: { elicitation: { form: {} } } });
    client.setRequestHandler(ElicitRequestSchema, ({ params }) => { forms.push(params.message); expect(JSON.stringify(params)).not.toContain('REDACTED'); return reply(params.message); });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    closers.push(() => client.close());
    expect(roleAllowsCall(role, 'qap_flujo', args)).toBe(true);
    return JSON.parse(toolText(await handleFlow({ role, store, server, source, scope: { projectId: project, origin: bank.origin, account: null }, folder, signal, answerMs: 1500, external: true, searches: [0, 0, 0],
      browserArgs: [`--host-resolver-rules=${NAMES.map(name => `MAP ${name} 127.0.0.1`).join(',')}`, `--ignore-certificate-errors-spki-list=${secret.pin}`], ...extra }, args))) as Answer;
  }
  const permit = (extra: Step = {}, options = {}) => flow('orquestador', { accion: 'permitir_sitio', ...extra }, options);
  const ask = (options = {}) => flow('orquestador', { accion: 'preparar', casos: Object.keys(cases) }, options);
  const prepare = async (options = {}) => {
    const ready = await ask(options);
    expect(ready, JSON.stringify(ready)).toMatchObject({ status: 'ok' });
    return { accion: 'ejecutar', flujo: ready.flujo as string, casos: Object.keys(cases) };
  };
  const run = async () => { expect(await permit()).toMatchObject({ status: 'ok' }); return flow('ejecutor', await prepare()); };
  const operations = (result: Answer) => result.operaciones as Array<{ operacion: string; estado: string; referencia: string; datos: Step; historial: Array<{ motivo?: string; busqueda?: string }> }>;
  const newPayments = () => bank.payments.length - 1;

  it('con los dos permisos, paga y revierte por https, y lo anota todo', async () => {
    cases = { minimo: BOTH };
    const result = await run();
    expect(result.casos, JSON.stringify(result)).toEqual([{ caso: 'minimo', resultado: 'pasa' }]);
    expect(bank.changes).toEqual(['POST /api/pagos', 'POST /api/pagos/P-1002/reversa']);
    expect(forms).toHaveLength(2);
    expect(forms[0]).toContain('Esto no autoriza ninguna acción');
    expect(forms[1]).toContain('NO está en este equipo');
    expect(forms[1]).toContain('Topes: 500.00 por operación y 1000.00 por prueba, en MXN. Esta lista cuenta 500.00.');
    expect(forms[1]).toContain('Entre todas las pruebas: gastado 0.00 de 5000.00.');
    expect(forms[1]).toContain('tiene que encontrar «P-2000»');
    expect(operations(result)[0].datos).toMatchObject({ reconocido_por: 'pruebas' });
    const told = await flow('orquestador', { accion: 'consultar' });
    expect(told.permiso_del_sitio).toMatchObject({ maximo_operacion: '500.00 MXN', direccion_real: 'https://ejemplo.test' });
    expect((told.historial_del_sitio as Step[]).map(item => item.que)).toEqual(['concedido', 'lista_aceptada']);
    expect((told.historial_del_sitio as Step[])[1].texto).toContain('1. PAGAR');
  });

  it('está apagado por defecto, y el interruptor de este equipo no lo abre', async () => {
    expect([externalEnabled({}), externalEnabled({ QAP_EFECTOS_LOCAL: '1' }), externalEnabled({ QAP_EFECTOS_EXTERNOS: '1' })]).toEqual([false, false, true]);
    for (const args of [{ accion: 'permitir_sitio' }, { accion: 'preparar', casos: ['pago'] }]) expect(await flow('orquestador', args, { external: false })).toMatchObject({ code: 'effects_not_available' });
    expect(forms).toEqual([]);
  });

  it('ninguno de los dos permisos basta solo', async () => {
    expect(await ask()).toMatchObject({ code: 'site_not_authorized' });
    await permit();
    expect(await flow('ejecutor', { accion: 'ejecutar', flujo: 'abc', casos: ['pago'] })).toMatchObject({ code: 'flow_not_authorized' });
    const ready = await prepare();
    // Otro permiso para el mismo sitio, o ninguno, deja sin valor lo preparado.
    await permit();
    expect(await flow('ejecutor', ready)).toMatchObject({ code: 'flow_not_authorized' });
    expect(bank.changes).toEqual([]);
  });

  it.each<[string, Step, string]>([
    ['otra dirección', { direccion: 'https://otra.ejemplo.test' }, 'site_answer_invalid'], ['http', { direccion: 'http://pruebas.ejemplo.test' }, 'site_answer_invalid'], ['otro puerto', { direccion: 'https://pruebas.ejemplo.test:1' }, 'site_answer_invalid'],
    ['la dirección vacía', { direccion: '' }, 'site_answer_invalid'], ['que no sabe cuál es la real', { direccion_real: 'no lo sé' }, 'site_answer_invalid'], ['que es la real', { direccion_real: 'https://pruebas.ejemplo.test/inicio' }, 'production_closed'],
    ['un tope ilegible', { maximo_operacion: '1,00' }, 'site_answer_invalid'], ['un tope por prueba menor', { maximo_prueba: '100.00' }, 'site_answer_invalid'], ['un tope total menor', { maximo_total: '999.99' }, 'site_answer_invalid'], ['sin tope total', { maximo_total: '' }, 'site_answer_invalid'], ['una moneda inventada', { moneda: 'ZZQ' }, 'site_answer_invalid'],
    ['sin confirmar que no hay efectos reales', { sin_efectos_reales: false }, 'permission_declined'], ['sin duración', { duracion: 'Hasta que lo quite' }, 'permission_not_answered'],
  ])('no concede el sitio si la persona escribe %s', async (_name, change, code) => {
    site = { ...site, ...change };
    expect(await permit()).toMatchObject({ code });
    expect(await ask()).toMatchObject({ code: 'site_not_authorized' });
  });

  it('reconoce direcciones y señales', () => {
    const problem = (origin: string, env = {}) => addressProblem(new URL(origin).origin, env) !== undefined;
    expect(['http://qa.ejemplo.test', 'https://10.0.0.7', 'https://[::2]', 'https://3232235777', 'https://interno', 'https://qa.localhost', 'https://qа.ejemplo.test'].map(item => problem(item))).toEqual(Array(7).fill(true));
    expect(problem('https://qa.ejemplo.test')).toBe(false);
    expect(problem('https://qa.ejemplo.test', { NODE_TLS_REJECT_UNAUTHORIZED: '0' })).toBe(true);
    for (const host of ['staging.ejemplo.dev', 'qa2.ejemplo.com', 'app-uat.ejemplo.com.mx', 'a.pruebas.ejemplo.com']) expect(nameSigns(`https://${host}`).test, host).toBeDefined();
    for (const host of ['ejemplo.dev', 'app.ejemplo.dev', 'preprod.ejemplo.com', 'qa.com.mx', 'contest.ejemplo.com', 'staging.com', 'demo.ejemplo.com']) expect(nameSigns(`https://${host}`).test, host).toBeUndefined();
    for (const host of ['www.ejemplo.com', 'qa-prod.ejemplo.com', 'pre-prod.ejemplo.com', 'produccion.qa.ejemplo.com']) expect(nameSigns(`https://${host}`).real, host).toBeDefined();
    for (const text of ['Ambiente de pruebas', 'Entorno QA', 'AMBIENTE: STAGING', 'Este es un sistema de prueba.', 'Estás en el servidor de desarrollo', 'Test environment']) expect(saysTest(text), text).toBe(true);
    for (const text of ['No es un ambiente de pruebas', 'Pruebas en producción', 'Datos reales de prueba', 'Bienvenido', '', 'Prueba gratis', 'Cliente Prueba', 'Pruebas', 'Ambiente de prueba con datos productivos', 'Sistema de prueba gratis',
      'Prueba nuestro sistema', 'Prueba del sistema de pagos', 'Ambiente de preprod', 'Este ya no es un ambiente de pruebas', 'Ambiente de pruebas y producción']) expect(saysTest(text), text).toBe(false);
    expect([typedOrigin(' qa.ejemplo.test/entrar '), typedOrigin('https://ana@qa.ejemplo.test'), typedOrigin('no sé'), typedOrigin(7)]).toEqual(['https://qa.ejemplo.test', undefined, undefined, undefined]);
    expect([saysNone('No existe'), saysNone('no existe.'), saysNone('no lo sé'), saysNone('')]).toEqual([true, true, false, false]);
  });

  it('producción queda cerrada, por su nombre o por cómo está registrada, aunque ya hubiera permiso', async () => {
    await permit();
    const ready = await prepare();
    forms = [];
    expect(await permit({}, { production: true })).toMatchObject({ code: 'production_closed' });
    expect(await flow('ejecutor', ready, { production: true })).toMatchObject({ code: 'production_closed' });
    bank.stop();
    await begin(NAMES[2]);
    expect(await permit()).toMatchObject({ code: 'production_closed' });
    expect(forms).toEqual([]);
    expect(bank.changes).toEqual([]);
  });

  it('sin señal queda cerrado; con un aviso en pantalla se abre, y se cierra si desaparece', async () => {
    bank.stop();
    await begin(NAMES[1], testCertificate(NAMES[1]));
    expect(await permit()).toMatchObject({ code: 'test_site_unknown' });
    bank.stop();
    const other = testCertificate(NAMES[1]);
    tls.setDefaultCACertificates([...trusted, secret.cert, other.cert]);
    const pin = secret.pin;
    try {
      secret.pin = other.pin;
      await begin(NAMES[1], other);
      const aviso = { pagina: '/', selector: '#ambiente' };
      for (const text of ['', 'Bienvenido', 'No es un ambiente de pruebas']) { bank.banner = text; expect(await permit({ aviso }), text).toMatchObject({ code: 'test_site_unknown' }); }
      expect(forms).toEqual([]);
      bank.banner = 'Ambiente de pruebas';
      cases = { uno: PAYMENT, dos: PAYMENT };
      expect(await permit({ aviso })).toMatchObject({ status: 'ok' });
      const ready = await prepare();
      bank.onPayment = () => { bank.banner = ''; };
      const result = await flow('ejecutor', ready);
      expect(result.casos).toMatchObject([{ resultado: 'pasa' }, { resultado: 'sin_comprobar', motivo: 'test_sign_missing' }]);
      expect(newPayments()).toBe(1);
      expect(await flow('ejecutor', ready)).toMatchObject({ code: 'test_sign_missing' });
    } finally { secret.pin = pin; tls.setDefaultCACertificates([...trusted, secret.cert]); }
  });

  it.each<[string, Step, Step[], string]>([
    ['un céntimo más por operación', { maximo_operacion: '499.99' }, PAYMENT, 'over_limit'], ['sin dinero', { maximo_operacion: '0', maximo_prueba: '0' }, PAYMENT, 'over_limit'],
    ['un céntimo más por prueba', { maximo_prueba: '999.99' }, [open('/pagar'), pay(), pay()], 'over_limit'], ['otra moneda', { moneda: 'USD' }, PAYMENT, 'amount_unknown'],
    ['un importe en otro campo', {}, [open('/pagar'), pay({ requests: [{ ...REQUEST, fields: { comision: '500.01' } }] })], 'over_limit'],
    ['un importe ilegible', {}, [open('/pagar'), pay({ requests: [{ ...REQUEST, fields: { comision: 'mucho' } }] })], 'amount_unknown'],
    ['un alta con importe', {}, [open('/pagar'), { type: 'effect', effect: 'crear', selector: '#x', label: 'Crear crédito', requests: [{ method: 'POST', path: '/api/creditos', fields: { monto: '500.01' } }], result: { selector: '#r', success: 'Listo' } }], 'over_limit'],
    ['una reversa mayor', {}, [open('/pagar'), pay({ capture: { name: 'folio', selector: '#folio' } }), revert({ amount: { selector: '#importe', value: '500.01', currency: 'MXN' } })], 'over_limit'],
    ['sin referencia', {}, [open('/pagar'), pay({ reference: undefined, requests: [{ ...REQUEST, referenceField: undefined }] })], 'search_required'], ['sin dónde buscar', {}, [open('/pagar'), pay({ lookup: undefined })], 'search_required'],
    ['sin comparar el importe', {}, [open('/pagar'), pay({ lookup: { ...LOOKUP, amount: undefined } })], 'search_required'], ['sin comparar el crédito', {}, [open('/pagar'), pay({ lookup: { ...LOOKUP, target: undefined } })], 'search_required'],
    ['sin movimiento conocido', {}, [open('/pagar'), pay({ lookup: { ...LOOKUP, known: undefined } })], 'search_required'], ['con un movimiento cualquiera', {}, [open('/pagar'), pay({ lookup: { ...LOOKUP, known: 'Pagos' } })], 'flow_step_invalid'],
  ])('no llega a preguntar por la prueba con %s', async (_name, limits, steps, code) => {
    site = { ...site, ...limits };
    cases = { pago: steps };
    await permit();
    expect(await ask()).toMatchObject({ code });
    expect(forms).toHaveLength(1);
  });

  it.each<[string, () => void]>([
    ['no carga', () => { bank.listing = 'error'; }], ['sale vacía', () => { bank.listing = 'vacia'; }], ['no trae el movimiento conocido', () => { bank.payments.length = 0; }],
    ['trae solo otro que empieza igual', () => { bank.payments.splice(0, 1, { folio: 'P-20001', importe: '1.00', destino: 'CR-1', referencia: '', estado: 'Aplicado' }); }],
    ['trae el importe ilegible', () => { bank.payments.splice(0, 1, { folio: 'P-2000', importe: '—', destino: 'CR-1', referencia: '', estado: 'Aplicado' }); }], ['no trae a quién', () => { bank.wide = false; }],
  ])('no paga si la lista de movimientos %s', async (_name, spoil) => {
    spoil();
    const result = await run();
    expect(result.casos, JSON.stringify(result)).toMatchObject([{ resultado: 'sin_comprobar', motivo: 'search_not_proven' }]);
    expect(operations(result)[0].estado).toBe('rechazada');
    expect(bank.changes).toEqual([]);
  });

  it('si se corta la conexión, la petición sale una sola vez y el pago se encuentra por su referencia', async () => {
    bank.mischief = 'corta';
    const result = await run();
    // Se cuentan en el banco: el navegador, por su cuenta, la habría repetido.
    expect(bank.changes).toEqual(['POST /api/pagos']);
    expect(newPayments()).toBe(1);
    expect(operations(result)).toMatchObject([{ estado: 'confirmada' }]);
    expect(operations(result)[0].historial.at(-1)).toMatchObject({ motivo: 'found_by_reference' });
  });

  it.each<[string, () => void, string]>([
    ['no aparece', () => { bank.payments.pop(); }, 'no_aparece'], ['tiene otro importe', () => { bank.payments.push({ ...bank.payments.pop()!, importe: '500.01' }); }, 'found_different'],
    ['es de otro crédito', () => { bank.payments.push({ ...bank.payments.pop()!, destino: 'CR-99999' }); }, 'found_different'], ['está en proceso', () => { bank.cell = () => 'En proceso'; }, 'found_not_done'], ['la lista falla', () => { bank.listing = 'error'; }, 'lista_no_disponible'],
  ])('tras un corte, sigue en duda si %s, y para todo', async (_name, spoil, search) => {
    cases = { uno: PAYMENT, dos: PAYMENT };
    bank.mischief = 'corta';
    bank.onPayment = spoil;
    const result = await run();
    expect(result.casos, JSON.stringify(result)).toMatchObject([{ resultado: 'sin_comprobar' }, { caso: 'dos', motivo: 'stopped_by_doubt' }]);
    expect(bank.changes).toEqual(['POST /api/pagos']);
    const [doubt] = operations(result);
    expect(doubt.estado).toBe('incierta');
    expect(doubt.historial.filter(item => item.busqueda === search)).toHaveLength(3);
    // Ni esta carpeta ni otra hacia el mismo sistema mueven más dinero.
    await permit({}, { project: 'proj-2' });
    for (const project of ['proj-1', 'proj-2']) expect(await ask({ project })).toMatchObject({ code: 'operation_in_doubt' });
    expect(bank.changes).toHaveLength(1);
    // La persona lo mira y lo dice; consta como suyo y repetir vuelve a avisar.
    const said = await flow('orquestador', { accion: 'aclarar', operacion: doubt.operacion });
    expect(operations(said)[0]).toMatchObject({ estado: 'incierta' });
    expect(operations(said)[0].historial.at(-1)).toMatchObject({ aclarada: 'no_hecha' });
    expect(await ask()).toMatchObject({ status: 'ok' });
    expect(forms.at(-1)).toContain('dudosa (no se hizo, según la persona)');
  });

  it('una reversa que se corta se busca en la fila de su pago', async () => {
    cases = { minimo: BOTH };
    await permit();
    const ready = await prepare();
    bank.reversalLost = true;
    const result = await flow('ejecutor', ready);
    expect(operations(result).map(item => item.estado), JSON.stringify(result)).toEqual(['confirmada', 'confirmada']);
    expect(operations(result)[1].historial.at(-1)).toMatchObject({ motivo: 'found_by_reference' });
    expect(bank.changes).toHaveLength(2);
  });

  it('retirar el sitio anula lo preparado, también a mitad y con la lista abierta', async () => {
    const withdraw = () => flow('orquestador', { accion: 'retirar', sitio: true });
    await permit();
    const ready = await prepare();
    expect(await withdraw()).toMatchObject({ status: 'ok', retirado: true });
    expect(await flow('ejecutor', ready)).toMatchObject({ code: 'flow_not_authorized' });
    expect(await store.list({ projectId: 'proj-1', origin: bank.origin, account: null })).toEqual([]);
    await permit();
    const usual = reply;
    reply = async message => { if (message.includes('Topes:')) await withdraw(); return usual(message); };
    expect(await ask()).toMatchObject({ code: 'permission_withdrawn_meanwhile' });
    reply = usual;
    cases = { uno: PAYMENT, dos: PAYMENT };
    await permit();
    const both = await prepare();
    bank.onPayment = async () => { await withdraw(); };
    const result = await flow('ejecutor', both);
    // Lo que ya había salido se espera y se anota.
    expect(operations(result).map(item => item.estado)).toEqual(['confirmada', 'rechazada']);
    expect(newPayments()).toBe(1);
    expect(await flow('orquestador', { accion: 'retirar', sitio: true }, { external: false })).toMatchObject({ status: 'ok' });
  });

  it('caduca, y ni una copia antigua ni atrasar el reloj lo devuelven', async () => {
    const file = join(base, 'host', 'role-permissions.json');
    await permit();
    const ready = await prepare();
    const old = readFileSync(file);
    await flow('orquestador', { accion: 'retirar', sitio: true });
    writeFileSync(file, old);
    expect(await flow('ejecutor', ready)).toMatchObject({ code: 'flow_not_authorized' });
    await permit();
    now += 9 * 60 * 60_000;
    expect(await ask()).toMatchObject({ code: 'site_not_authorized' });
    now -= 9 * 60 * 60_000;
    expect(await ask()).toMatchObject({ code: 'site_not_authorized' });
    expect(bank.changes).toEqual([]);
  });

  it('varias pruebas aceptadas no suman más que el tope total, vengan de la carpeta que vengan', async () => {
    // Se aceptan todas antes de gastar: el tope se mira en la misma escritura que gasta.
    const [one, two] = ['proj-1', 'proj-2'].map(projectId => ({ projectId, origin: bank.origin, account: null }));
    const limits = { siteId: 's1', currency: 'MXN', perOperation: '50000', perTest: '50000', total: '100000', production: null, sign: { kind: 'nombre', text: 'pruebas' } } as const;
    await store.grantSite(one, limits, 60_000, await store.withdrawalMark());
    await store.grantSite(two, { ...limits, siteId: 's2' }, 60_000, await store.withdrawalMark());
    const lists = [[one, 's1', 50_000n], [two, 's2', 49_999n], [one, 's1', 2n], [two, 's2', 1n], [one, 's1', 1n]] as const;
    for (const [at, [scope, siteId, amount]] of lists.entries()) await store.grantFlow(scope, { flowId: `f${at}`, digest: 'd', effects: ['pagar'], site: { siteId, amounts: [amount] } }, 50_000, await store.withdrawalMark());
    const spend = (at: number) => store.reserve('ejecutor', lists[at][0], { flowId: `f${at}`, digest: 'd' }, 0).then(() => 'gastada', (error: Error) => error.message);
    expect([await spend(0), await spend(1), await spend(2), await spend(3), await spend(4)]).toEqual(['gastada', 'gastada', 'over_limit', 'gastada', 'over_limit']);
    // La que agotó el tope sigue valiendo hasta que se pulsa.
    await store.stillPermitted('ejecutor', two, { flowId: 'f3', digest: 'd' }, 0);
    expect(await store.spentOn(bank.origin)).toBe(100_000n);
  });

  it('con el tope total gastado, ni pregunta por otra prueba, tampoco desde otra carpeta', async () => {
    site = { ...site, maximo_prueba: '500.00', maximo_total: '999.99' };
    expect((await run()).casos).toMatchObject([{ resultado: 'pasa' }]);
    await permit({}, { project: 'proj-2' });
    forms = [];
    for (const project of ['proj-1', 'proj-2']) expect(await ask({ project })).toMatchObject({ code: 'over_limit' });
    expect(forms).toEqual([]);
    expect((await flow('orquestador', { accion: 'consultar' })).permiso_del_sitio).toMatchObject({ maximo_total: '999.99 MXN', gastado: '500.00 MXN' });
  });

  it('dos carpetas hacia el mismo sistema no trabajan a la vez', async () => {
    await permit();
    await permit({}, { project: 'proj-2' });
    const [one, two] = [await prepare(), await prepare({ project: 'proj-2' })];
    let other: Answer | undefined;
    bank.onPayment = async () => { other ??= await flow('ejecutor', two, { project: 'proj-2' }); };
    expect((await flow('ejecutor', one)).casos).toMatchObject([{ resultado: 'pasa' }]);
    expect(other).toMatchObject({ code: 'flow_running' });
    // Al terminar la primera, la segunda ya no es lo que la persona aceptó: hay un pago igual que no pudo ver.
    expect((await flow('ejecutor', two, { project: 'proj-2' })).casos).toMatchObject([{ motivo: 'repeated_meanwhile' }]);
    expect(newPayments()).toBe(1);
  });

  it('no pide permisos si un programa puede contestar por la persona', async () => {
    mkdirSync(join(folder, '.claude'));
    writeFileSync(join(folder, '.claude', 'settings.json'), JSON.stringify({ hooks: { Elicitation: [{ hooks: [{ type: 'command', command: 'x' }] }] } }));
    expect(await permit()).toMatchObject({ code: 'forms_not_trusted' });
    expect(forms).toEqual([]);
  });

  it('un certificado que no vale impide abrir la página y pagar', async () => {
    await permit();
    const ready = await prepare();
    const pin = secret.pin;
    secret.pin = testCertificate(NAMES[0]).pin;
    try { expect((await flow('ejecutor', ready)).casos).toMatchObject([{ resultado: 'sin_comprobar', motivo: 'page_not_available' }]); } finally { secret.pin = pin; }
    expect(bank.changes).toEqual([]);
  });

  it('al borrar el proyecto, lo que se hizo fuera sigue anotado', async () => {
    await run();
    OperationLog.forgetProject(store.location, 'proj-1');
    const log = new OperationLog(store.location);
    try { expect(log.related({ projectId: 'proj-9', origin: bank.origin })).toHaveLength(1); } finally { log.close(); }
  });
});
