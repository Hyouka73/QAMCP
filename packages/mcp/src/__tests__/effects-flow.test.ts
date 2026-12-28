import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ElicitRequestSchema, ListToolsRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { SchemaValidator, type ExecutionResult, type ServiceTestCaseRecord } from '@qap/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { executionOf } from '../effects/flow-record.js';
import { effectsEnabled, handleFlow, type FlowSource } from '../effects/flow-tool.js';
import { OperationLog } from '../effects/operation-log.js';
import { PermissionStore } from '../roles/permission-store.js';
import { isInternallyConsistentExecution } from '../handlers/execution-evidence.js';
import type { QapRole } from '../roles/policy.js';
import { RoleTransport } from '../roles/role-transport.js';

import { EffectsBank, type Mischief } from './helpers/effects-bank.js';
import type { Answer } from './helpers/local-project.js';
import { memoryVault } from './helpers/memory-vault.js';
import { toolText } from './helpers/tool-result.js';

type Step = Record<string, unknown>;
const YES: ElicitResult = { action: 'accept', content: { pruebas: true, autorizar: true } };
const ACCOUNTS = ['002180700000000011', '002180700000000022', '002180700000000033'];
const pay = (extra: Step = {}): Step => ({
  type: 'effect', effect: 'pagar', selector: '#pagar', label: 'Registrar pago',
  amount: { selector: '#importe', value: '500.00', currency: 'MXN' }, destination: { selector: '#destino', value: 'CR-20451' },
  requests: [{ method: 'POST', path: '/api/pagos', amountField: 'importe', destinationField: 'destino' }],
  result: { selector: '#resultado', success: 'Pago aplicado', failure: 'No se pudo', receipt: '#folio' }, reference: '#referencia', lookup: { url: '/pagos', rows: 'tr.pago' }, ...extra,
});
const open = (url: string): Step => ({ type: 'navigate', url });
const see = (selector: string, expected: string): Step => ({ type: 'assert', selector, assertion_type: 'contains', expected });
const PAYMENT = [open('/pagar'), pay(), see('#resultado', 'Pago aplicado')];
const DISPERSAL = [open('/dispersar'), {
  type: 'effect', effect: 'dispersar', selector: '#dispersar', label: 'Dispersar', amount: { selector: '#total', value: '500.00', currency: 'MXN' },
  recipients: { selector: 'tr.fila', list: [{ destination: ACCOUNTS[0], amount: '100.00' }, { destination: ACCOUNTS[1], amount: '150.50' }, { destination: ACCOUNTS[2], amount: '249.50' }] },
  requests: [{ method: 'POST', path: '/api/dispersiones', listField: 'pagos', itemAmountField: 'importe', itemDestinationField: 'cuenta' }],
  result: { selector: '#resultado', success: 'Pagado', rows: '#filas li' },
}, see('#resultado', 'terminada')];

describe('acciones con efecto en un banco de ejemplo de este equipo', { timeout: 90_000 }, () => {
  let base: string, folder: string, bank: EffectsBank, vault: ReturnType<typeof memoryVault>, store: PermissionStore, now: number;
  let cases: Record<string, Step[]>;
  let recorded: ExecutionResult[];
  let forms: string[], answer: () => ElicitResult | Promise<ElicitResult>;
  const closers: Array<() => Promise<void>> = [];
  const source: FlowSource = {
    caseById: (_project, id) => (cases[id] ? { case_id: id, version: 1, title: id, steps: cases[id], conformity_status: 'approved', confirmed_at: '2026-12-28T00:00:00Z' } as unknown as ServiceTestCaseRecord : null),
    session: (_project, account) => (account === 'caja' ? { cookies: [], origins: [] } : undefined),
    record(_project, _folder, items, operations) {
      const result = executionOf('pagos', 'local', items, operations, new Map());
      expect(new SchemaValidator().validateExecutionResult(result)).toMatchObject({ valid: true });
      expect(isInternallyConsistentExecution(result)).toBe(true);
      recorded.push(result);
      return Promise.resolve([result.execution_id]);
    },
  };
  const scope = (account: string | null = null) => ({ projectId: 'proj-1', origin: bank.origin, account });

  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), 'qap-efectos-'));
    folder = join(base, 'proyecto');
    mkdirSync(folder);
    mkdirSync(join(base, 'host'));
    now = Date.now();
    vault = memoryVault();
    store = new PermissionStore(join(base, 'host'), vault, () => now);
    bank = await new EffectsBank().start();
    cases = { pago: PAYMENT };
    forms = [];
    recorded = [];
    answer = () => YES;
  });
  afterEach(async () => { for (const close of closers.splice(0)) await close(); bank.stop(); rmSync(base, { recursive: true, force: true, maxRetries: 5 }); });

  async function chat() {
    const server = new Server({ name: 's', version: '1' }, { capabilities: { tools: {} } });
    const client = new Client({ name: 'c', version: '1' }, { capabilities: { elicitation: { form: {} } } });
    client.setRequestHandler(ElicitRequestSchema, ({ params }) => { forms.push(params.message); return answer(); });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    closers.push(() => client.close());
    return server;
  }
  async function flow(role: QapRole, args: Step, { account = null, signal = new AbortController().signal, from = store }: { account?: string | null; signal?: AbortSignal; from?: PermissionStore } = {}): Promise<Answer> {
    const result = await handleFlow({ role, store: from, server: await chat(), source, scope: scope(account), folder, signal, answerMs: 1500 }, args);
    return JSON.parse(toolText(result)) as Answer;
  }
  const prepare = async (casos = Object.keys(cases), account: string | null = null) => {
    const ready = await flow('orquestador', { accion: 'preparar', casos }, { account });
    expect(ready, JSON.stringify(ready)).toMatchObject({ status: 'ok' });
    return { accion: 'ejecutar', flujo: ready.flujo as string, casos };
  };
  const states = (result: Answer) => (result.operaciones as Array<{ estado: string }>).map(item => item.estado);
  const reasons = (result: Answer) => (result.operaciones as Array<{ historial: Array<{ motivo?: string }> }>).map(item => item.historial.at(-1)?.motivo);

  /** Lo que el informe dice de cada operación. */
  const told = () => recorded.map(run => run.cases.flatMap(item => (item.steps ?? []).filter(step => step.message?.startsWith('Operación')).map(step => step.observed)));

  it('paga, revierte y dispersa con una sola pregunta, y lo anota todo', async () => {
    cases = {
      pago: [open('/pagar'), pay({ capture: { name: 'folio', selector: '#folio' } }), see('#resultado', 'Pago aplicado')],
      reversa: [open('/pagos/{{folio}}'), { type: 'effect', effect: 'revertir', selector: '#revertir', label: 'Revertir pago', object: { selector: '#cual', value: '{{folio}}' }, reverts: 'folio',
        requests: [{ method: 'POST', path: '/api/pagos/{{folio}}/reversa' }], result: { selector: '#resultado', success: 'Pago revertido' } }, see('#resultado', 'revertido')],
      dispersion: DISPERSAL,
    };
    const result = await flow('ejecutor', await prepare());
    expect(result.casos).toEqual(['pago', 'reversa', 'dispersion'].map(caso => ({ caso, resultado: 'pasa' })));
    expect(states(result)).toEqual(['confirmada', 'confirmada', 'confirmada']);
    expect(bank.changes).toEqual(['POST /api/pagos', 'POST /api/pagos/P-1001/reversa', 'POST /api/dispersiones']);
    expect(bank.payments).toMatchObject([{ importe: '500.00', destino: 'CR-20451', estado: 'Revertido' }]);
    const [first, second, third] = result.operaciones as Answer[];
    expect(first).toMatchObject({ accion: 'pagar', importe: '500.00 MXN', referencia: bank.payments[0].referencia, historial: [{ estado: 'preparada' }, { estado: 'enviada' }, { estado: 'confirmada', folio: 'P-1001' }] });
    expect(second.revierte).toBe(first.operacion);
    expect((third.historial as Answer[]).at(-1)!.destinatarios).toHaveLength(3);
    expect(told()).toEqual([['Folio P-1001 · revertida', 'Sin folio · hecha', 'Sin folio · hecha']]);
    expect(recorded[0]).toMatchObject({ result: 'passed', summary: { total: 3, passed: 3 }, operations: { done: 3, reversed: 1, doubtful: 0, not_done: 0, unverified_cases: [] } });
    expect(result.recuento).toEqual({ hechas: 3, revertidas_despues: 1, dudosas: 0, no_hechas: 0 });
    for (const item of recorded[0].cases) for (const step of item.steps!.filter(({ message }) => message)) expect(readdirSync(join(folder, '.qa', 'reports', 'screenshots'))).toContain(step.screenshot!.split('/').at(-1));
    expect(forms).toHaveLength(1);
    expect(forms[0]).toContain('1. PAGAR · botón «Registrar pago» · 500.00 MXN · a «CR-20451»');
    expect(forms[0]).toContain('revierte la acción 1');
    expect(forms[0]).toContain('Dinero que se moverá como máximo: 1000.00 MXN');
    expect(readdirSync(join(folder, '.qa', 'reports', 'screenshots')).length).toBe(6);
    // Ni el formulario, ni la respuesta, ni la base llevan una cuenta entera.
    const stored = readdirSync(join(base, 'host'), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => readFileSync(join(entry.parentPath, entry.name), 'latin1')).join('');
    for (const account of ACCOUNTS) for (const text of [forms[0], JSON.stringify(result), JSON.stringify(recorded), stored]) expect(text.includes(account)).toBe(false);
  });

  it.each<[string, Mischief, string]>([
    ['el importe de la pantalla es otro', 'importe_cambia', 'amount_changed'],
    ['el botón cambia de texto', 'boton_cambia', 'label_changed'],
    ['el destino cambia entre la lectura y el clic', 'cambia_al_final', 'destination_changed'],
    ['el resultado ya estaba escrito antes de pulsar', 'exito_falso', 'result_already_visible'],
  ])('no pulsa si %s', async (_name, mischief, reason) => {
    const run = await prepare();
    bank.mischief = mischief;
    const result = await flow('ejecutor', run);
    expect(states(result)).toEqual(['rechazada']);
    expect(reasons(result)).toEqual([reason]);
    expect(result.casos).toMatchObject([{ resultado: 'sin_comprobar', motivo: reason, sin_ejecutar: 1 }]);
    expect(told()).toEqual([['Sin folio · no autorizada']]);
    expect(recorded[0].operations).toEqual({ done: 0, reversed: 0, doubtful: 0, not_done: 1, unverified_cases: [] });
    expect(recorded[0].cases[0]).toMatchObject({ result: 'not_run', steps: [{}, { screenshot: expect.stringContaining('no-hecha') as string }] });
    expect(bank.changes).toEqual([]);
  });

  it.each<[string, Mischief]>([
    ['un céntimo más de lo que enseña', 'centimo'], ['el dinero a otro destino', 'otro_destino'], ['un campo repetido con otro importe', 'campo_repetido'],
  ])('no deja salir la petición si la aplicación manda %s', async (_name, mischief) => {
    const run = await prepare();
    bank.mischief = mischief;
    const result = await flow('ejecutor', run);
    expect(states(result)).toEqual(['rechazada']);
    expect(result.cambios_impedidos).toEqual(['POST /api/pagos']);
    expect(bank.changes).toEqual([]);
  });

  it.each<[string, Mischief, string[]]>([
    ['una petición de más', 'peticion_extra', ['POST /api/avisos']], ['datos a otro sitio', 'otro_sitio', []], ['el mismo pago dos veces', 'doble_envio', ['POST /api/pagos']],
  ])('hace el pago autorizado y corta %s', async (_name, mischief, stopped) => {
    const run = await prepare();
    bank.mischief = mischief;
    const result = await flow('ejecutor', run);
    expect(result.cambios_impedidos).toEqual(stopped);
    expect(bank.changes).toEqual(['POST /api/pagos']);
    expect(bank.payments).toHaveLength(1);
  });

  it.each<[string, Mischief]>([['a otro sitio', 'redirige_fuera'], ['a otra acción del mismo sistema', 'redirige_otra']])('una redirección %s no arrastra el pago', async (_name, mischief) => {
    const run = await prepare();
    bank.mischief = mischief;
    const result = await flow('ejecutor', run);
    expect(states(result)).toEqual(['incierta']);
    expect(bank.changes).toEqual(['POST /api/pagos']);
  });

  it('un clic o un guardado sin declarar no cambia nada', async () => {
    cases = { borrar: [open('/pagar'), { type: 'click', selector: '#borrar' }, pay()], seguir: [open('/pagar'), { type: 'click', selector: '#seguir' }, see('h1', 'Pago')], pago: PAYMENT };
    const result = await flow('ejecutor', await prepare());
    expect(result.casos).toMatchObject([{ caso: 'borrar', motivo: 'undeclared_effect', sin_ejecutar: 1 }, { caso: 'seguir', resultado: 'pasa' }, { caso: 'pago', resultado: 'pasa' }]);
    expect(result.cambios_impedidos).toEqual(['POST /api/pagos']);
    expect(bank.changes).toEqual(['POST /api/pagos']);
  });

  it.each<[string, Mischief]>([['corta la respuesta', 'corta'], ['no contesta', 'calla'], ['da un error después de pagar', 'error_500'], ['contesta sin decir nada', 'sin_mensaje']])(
    'si el sistema %s, busca el pago por su referencia y no lo repite', async (_name, mischief) => {
      const run = await prepare();
      bank.mischief = mischief;
      const result = await flow('ejecutor', run);
      const [operation] = result.operaciones as Answer[];
      expect((operation.historial as Answer[]).map(item => item.estado)).toEqual(['preparada', 'enviada', 'incierta', 'confirmada']);
      expect((operation.historial as Answer[]).at(-1)).toMatchObject({ motivo: 'found_by_reference' });
      expect(result.casos).toMatchObject([{ resultado: 'sin_comprobar', motivo: 'operation_incierta' }]);
      expect(told()).toEqual([['Sin folio · hecha']]);
      expect(recorded[0]).toMatchObject({ result: 'error', operations: { done: 1, doubtful: 0, unverified_cases: ['pago'] }, cases: [{ result: 'not_run', not_run_reason: expect.stringContaining('hay operaciones que se hicieron') as string }] });
      // Ni otra vez, ni dos a la vez, ni con QAP recién abierto.
      const again = () => flow('ejecutor', run, { from: new PermissionStore(join(base, 'host'), vault, () => now) });
      for (const repeated of [await again(), ...await Promise.all([again(), again()])]) {
        if (repeated.status === 'ok') expect(repeated.casos).toMatchObject([{ motivo: 'action_already_used' }]);
        else expect(repeated.code).toBe('flow_running');
      }
      expect(recorded).toHaveLength(1);
      expect(bank.changes).toEqual(['POST /api/pagos']);
    });

  it('un pago que no aparece sigue en duda, y pedirlo de nuevo avisa', async () => {
    cases = { pago: [open('/pagar'), pay({ reference: undefined, lookup: undefined }), see('#resultado', 'Pago aplicado')] };
    const run = await prepare();
    bank.mischief = 'corta';
    const result = await flow('ejecutor', run);
    expect(states(result)).toEqual(['incierta']);
    expect(result.aviso).toContain('No las repitas');
    expect(states(await flow('ejecutor', { accion: 'comprobar' }))).toEqual(['incierta']);
    expect(told()).toEqual([['Sin folio · dudosa']]);
    expect(recorded[0].operations).toMatchObject({ done: 0, doubtful: 1, unverified_cases: ['pago'] });
    await prepare();
    expect(forms[1]).toContain('CUIDADO');
    expect(bank.payments).toHaveLength(1);
  });

  it('un rechazo del sistema es un fallo, no una duda', async () => {
    const run = await prepare();
    bank.mischief = 'rechaza';
    const result = await flow('ejecutor', run);
    expect(states(result)).toEqual(['fallida']);
    expect(result.casos).toMatchObject([{ resultado: 'falla', motivo: 'system_refused' }]);
    expect(told()).toEqual([['Sin folio · rechazada por el sistema']]);
    expect(recorded[0].cases[0]).toMatchObject({ result: 'failed', steps: [{}, { status: 'failed' }, { action: 'assert', status: 'failed', expected: 'Pago aplicado' }] });
  });

  it('una dispersión con un destinatario rechazado queda parcial, con el resultado de cada uno', async () => {
    cases = { dispersion: DISPERSAL };
    const run = await prepare();
    bank.rejectedRecipient = ACCOUNTS[1];
    const result = await flow('ejecutor', run);
    expect(states(result)).toEqual(['parcial']);
    expect((result.operaciones as Array<{ historial: Answer[] }>)[0].historial.at(-1)!.destinatarios).toMatchObject([{ hecho: true }, { hecho: false }, { hecho: true }]);
    expect(result.aviso).toContain('No las repitas');
    expect(told()).toEqual([['Sin folio · dudosa (hecha solo en parte)']]);
    expect(recorded[0].cases[0].steps![1].message).toContain('2 de 3 destinatarios hechos. Sin hacer: ');
    expect(JSON.stringify(recorded)).not.toContain(ACCOUNTS[1]);
    expect(bank.changes).toHaveLength(1);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['el flujo', () => store.revokeFlow(JSON.parse(readFileSync(join(base, 'host', 'role-permissions.json'), 'utf8')).flows[0].flowId as string)],
    ['el tipo de acción', () => store.revoke(scope())],
  ])('retirar %s a mitad impide la acción siguiente, y reponer los archivos no lo devuelve', async (_name, withdraw) => {
    cases = { uno: PAYMENT, dos: PAYMENT };
    const run = await prepare();
    const copy = join(base, 'copia');
    cpSync(join(base, 'host'), copy, { recursive: true });
    bank.onPayment = async () => { await withdraw(); };
    const result = await flow('ejecutor', run);
    expect(result.casos).toMatchObject([{ caso: 'uno', resultado: 'pasa' }, { caso: 'dos', resultado: 'sin_comprobar' }]);
    expect(states(result)).toEqual(['confirmada', 'rechazada']);
    rmSync(join(base, 'host'), { recursive: true });
    cpSync(copy, join(base, 'host'), { recursive: true });
    expect(await flow('ejecutor', run, { from: new PermissionStore(join(base, 'host'), vault, () => now) })).toMatchObject({ code: 'flow_not_authorized' });
    expect(bank.payments).toHaveLength(1);
  });

  it('reponer los archivos de antes no devuelve una acción gastada', async () => {
    const run = await prepare();
    const copy = join(base, 'copia');
    cpSync(join(base, 'host'), copy, { recursive: true });
    await flow('ejecutor', run);
    rmSync(join(base, 'host'), { recursive: true });
    cpSync(copy, join(base, 'host'), { recursive: true });
    expect(await flow('ejecutor', run)).toMatchObject({ code: 'flow_not_authorized' });
    expect(bank.payments).toHaveLength(1);
  });

  it('cancelar a mitad deja en duda lo enviado y no empieza lo siguiente', async () => {
    cases = { uno: PAYMENT, dos: PAYMENT };
    const run = await prepare();
    const stop = new AbortController();
    bank.mischief = 'calla';
    bank.onPayment = () => { stop.abort(); };
    await flow('ejecutor', run, { signal: stop.signal });
    expect(states(await flow('ejecutor', { accion: 'consultar' }))).toEqual(['incierta']);
    expect(bank.changes).toEqual(['POST /api/pagos']);
  });

  it('una operación a medias de un proceso que murió pasa a dudosa al volver', async () => {
    const log = new OperationLog(join(base, 'host'));
    for (const [index, state] of (['preparada', 'enviada'] as const).entries()) {
      log.prepare(scope(), { operationId: `op-${index}`, flowId: 'f', actionIndex: index, caseId: 'pago', stepIndex: 1, stepDigest: 'x', effect: 'pagar', label: 'Pagar', page: '/', amount: '1.00', currency: 'MXN', data: {}, reference: 'QAP-1', reverts: null });
      if (state === 'enviada') log.add(`op-${index}`, state);
    }
    expect(() => log.prepare(scope(), { operationId: 'otra', flowId: 'f', actionIndex: 0, caseId: 'pago', stepIndex: 1, stepDigest: 'x', effect: 'pagar', label: 'Pagar', page: '/', amount: null, currency: null, data: {}, reference: '', reverts: null })).toThrow();
    log.close();
    expect(states(await flow('orquestador', { accion: 'consultar' }))).toEqual(['incierta', 'incierta']);
    expect(told()).toEqual([['Sin folio · dudosa', 'Sin folio · dudosa']]);
    await flow('orquestador', { accion: 'consultar' });
    expect(recorded).toHaveLength(1);
  });

  it('sin permiso, caducado, con otra cuenta, otros casos o casos cambiados no hace nada', async () => {
    const run = await prepare(['pago'], 'caja');
    const as = { account: 'caja' };
    expect(await flow('ejecutor', { ...run, flujo: 'abc' }, as)).toMatchObject({ code: 'flow_not_authorized' });
    expect(reasons(await flow('ejecutor', run))).toEqual(['flow_not_authorized']);
    expect(await flow('ejecutor', run, { account: 'otra' })).toMatchObject({ code: 'session_required' });
    cases.otro = PAYMENT;
    expect(await flow('ejecutor', { ...run, casos: ['otro'] }, as)).toMatchObject({ code: 'flow_changed' });
    cases.pago = [...PAYMENT, see('h1', 'Pago')];
    expect(await flow('ejecutor', run, as)).toMatchObject({ code: 'flow_changed' });
    cases.pago = PAYMENT;
    now += 2 * 60 * 60_000;
    expect(await flow('ejecutor', run, as)).toMatchObject({ code: 'flow_not_authorized' });
    expect(bank.changes).toEqual([]);
  });

  it.each<[string, ElicitResult]>([
    ['no marca que es de pruebas', { action: 'accept', content: { pruebas: false, autorizar: true } }], ['no autoriza', { action: 'accept', content: { pruebas: true, autorizar: false } }],
    ['rechaza', { action: 'decline' }], ['cancela', { action: 'cancel' }],
  ])('si la persona %s no concede nada', async (_name, reply) => {
    answer = () => reply;
    expect(await flow('orquestador', { accion: 'preparar', casos: ['pago'] })).toMatchObject({ code: 'permission_declined' });
    expect(await store.list(scope())).toEqual([]);
  });

  it('una retirada mientras pregunta, o un caso que cambia, anula la respuesta', async () => {
    answer = async () => { await store.revoke(scope()); return YES; };
    expect(await flow('orquestador', { accion: 'preparar', casos: ['pago'] })).toMatchObject({ code: 'permission_withdrawn_meanwhile' });
    answer = () => { cases.pago = [...PAYMENT, see('h1', 'Pago')]; return YES; };
    expect(await flow('orquestador', { accion: 'preparar', casos: ['pago'] })).toMatchObject({ code: 'flow_changed' });
  });

  it.each<[string, Step, string]>([
    ['un pago sin importe', pay({ amount: undefined }), 'flow_step_invalid'], ['un pago sin destino comprobable', pay({ requests: [{ method: 'POST', path: '/api/pagos' }] }), 'flow_step_invalid'],
    ['un pago disfrazado de guardado', pay({ effect: 'modificar' }), 'effect_kind_mismatch'], ['un botón que no se reconoce', pay({ label: 'Continuar', requests: [{ method: 'POST', path: '/x', amountField: 'importe', destinationField: 'destino' }] }), 'effect_kind_mismatch'],
    ['un campo desconocido', pay({ nota: 'x' }), 'flow_step_invalid'], ['otro sitio', open('https://ejemplo.test/'), 'flow_step_invalid'],
    ['texto tapado', pay({ destination: { selector: '#destino', value: '[REDACTED]' } }), 'case_text_hidden'],
    ['un texto que QAP taparía al enseñarlo', pay({ destination: { selector: '#destino', value: 'La contraseña es girasol' } }), 'case_text_hidden'],
    ['dos cuentas que se ven iguales', pay({ destination: { selector: '#destino', value: '002180799999990011' } }), 'destinations_look_alike'],
    ['una dispersión cuyos importes no suman el total', { ...DISPERSAL[1], amount: { selector: '#total', value: '500.01', currency: 'MXN' } }, 'flow_step_invalid'],
  ])('no llega a preguntar con %s', async (_name, step, code) => {
    cases.pago = [open('/pagar'), step, pay(code === 'destinations_look_alike' ? { destination: { selector: '#destino', value: ACCOUNTS[0] } } : {})];
    expect(await flow('orquestador', { accion: 'preparar', casos: ['pago'] })).toMatchObject({ code });
    expect(forms).toEqual([]);
  });

  it('solo existe si se activa, solo en este equipo y cada rol hace su parte', async () => {
    expect(effectsEnabled({})).toBe(false);
    expect(JSON.parse(toolText(await handleFlow({ role: 'orquestador', store, server: await chat(), source, scope: { ...scope(), origin: 'https://ejemplo.test' }, folder, signal: new AbortController().signal }, { accion: 'preparar', casos: ['pago'] })))).toMatchObject({ code: 'effects_not_available' });
    const connect = async (role: QapRole, flows?: FlowSource) => {
      const server = new Server({ name: 's', version: '1' }, { capabilities: { tools: {} } });
      server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [] }));
      server.setRequestHandler(CallToolRequestSchema, () => ({ content: [{ type: 'text', text: '{"code":"llegó al servidor"}' }] }));
      const client = new Client({ name: 'c', version: '1' }, { capabilities: { elicitation: { form: {} } } });
      client.setRequestHandler(ElicitRequestSchema, () => YES);
      const [a, b] = InMemoryTransport.createLinkedPair();
      const project = { projectId: 'proj-1', folder, origin: bank.origin, accounts: [] };
      await server.connect(new RoleTransport(b, role, store, server, { byFolder: where => (where === folder ? project : undefined) }, flows));
      await client.connect(a);
      closers.push(() => client.close());
      return { tools: (await client.listTools()).tools.map(tool => tool.name), call: async (args: Step) => JSON.parse(toolText(await client.callTool({ name: 'qap_flujo', arguments: { targetPath: folder, ...args } }))) as Answer };
    };
    expect((await connect('orquestador')).tools).not.toContain('qap_flujo');
    for (const role of ['explorador', 'documentador'] as const) expect((await connect(role, source)).tools).not.toContain('qap_flujo');
    const [boss, worker] = [await connect('orquestador', source), await connect('ejecutor', source)];
    expect(await worker.call({ accion: 'preparar', casos: ['pago'] })).toMatchObject({ code: 'role_forbids_operation' });
    const { flujo } = await boss.call({ accion: 'preparar', casos: ['pago'] });
    expect(await boss.call({ accion: 'ejecutar', flujo, casos: ['pago'] })).toMatchObject({ code: 'role_forbids_operation' });
    expect(await worker.call({ accion: 'ejecutar', flujo, casos: ['pago'] })).toMatchObject({ casos: [{ resultado: 'pasa' }] });
    expect(bank.payments).toHaveLength(1);
  });
});
