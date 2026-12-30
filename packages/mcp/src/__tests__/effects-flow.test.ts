import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ElicitRequestSchema, ListToolsRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { SchemaValidator, type ExecutionResult, type ServiceTestCaseRecord } from '@qap/shared';
import { chromium } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { executionOf } from '../effects/flow-record.js';
import { openBrowser, reducedBrowser } from '../effects/flow-runner.js';
import { effectsEnabled, handleFlow, type FlowSource } from '../effects/flow-tool.js';
import { OperationLog } from '../effects/operation-log.js';
import { readRisk } from '../effects/read-guard.js';
import { hideSecretsInOutput } from '../output-redaction.js';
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
  requests: [{ method: 'POST', path: '/api/pagos', amountField: 'importe', destinationField: 'destino', referenceField: 'referencia' }],
  result: { selector: '#resultado', success: 'Pago aplicado', failure: 'No se pudo', receipt: '#folio' }, reference: '#referencia', lookup: { url: '/pagos', rows: 'tr.pago', status: '.estado', success: 'Aplicado' }, ...extra,
});
const PAY_REQUEST = { method: 'POST', path: '/api/pagos', amountField: 'importe', destinationField: 'destino' };
const open = (url: string): Step => ({ type: 'navigate', url });
const see = (selector: string, expected: string): Step => ({ type: 'assert', selector, assertion_type: 'contains', expected });
const PAYMENT = [open('/pagar'), pay(), see('#resultado', 'Pago aplicado')];
const DISPERSAL = [open('/dispersar'), {
  type: 'effect', effect: 'dispersar', selector: '#dispersar', label: 'Dispersar', amount: { selector: '#total', value: '500.00', currency: 'MXN' },
  recipients: { selector: 'tr.fila', list: [{ destination: ACCOUNTS[0], amount: '100.00' }, { destination: ACCOUNTS[1], amount: '150.50' }, { destination: ACCOUNTS[2], amount: '249.50' }] },
  requests: [{ method: 'POST', path: '/api/dispersiones', listField: 'pagos', itemAmountField: 'importe', itemDestinationField: 'cuenta' }],
  result: { selector: '#resultado', success: 'Pagado', rows: '#filas li', rowStatus: '.estado' },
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
    const server = hideSecretsInOutput(new Server({ name: 's', version: '1' }, { capabilities: { tools: {} } }));
    const client = new Client({ name: 'c', version: '1' }, { capabilities: { elicitation: { form: {} } } });
    client.setRequestHandler(ElicitRequestSchema, ({ params }) => { forms.push(params.message); expect(params.message).not.toContain('REDACTED'); return answer(); });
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
    expect(forms[0]).toContain('Suma de los importes: 1000.00 MXN');
    expect(forms[0]).toContain('Envía POST /api/pagos: importe = 500.00; destino = «CR-20451»; referencia = la referencia que pone QAP');
    expect(forms[0]).toContain('Abre «/pagar», «/dispersar»');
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

  it.each<[string, Mischief, string]>([
    ['un céntimo más de lo que enseña', 'centimo', 'campo «importe»'], ['el dinero a otro destino', 'otro_destino', 'campo «destino»'], ['un campo repetido con otro importe', 'campo_repetido', 'campo «importe»'],
    ['otra moneda, repeticiones y una comisión', 'campos_extra', 'campo «moneda»'], ['un dato en una cabecera', 'cabecera_extra', 'cabecera «x-moneda»'], ['dos importes en el mismo cuerpo', 'campo_doble', 'contenido que QAP no sabe leer'],
  ])('no deja salir la petición si la aplicación manda %s', async (_name, mischief, what) => {
    const run = await prepare();
    bank.mischief = mischief;
    const result = await flow('ejecutor', run);
    expect(states(result)).toEqual(['rechazada']);
    expect(result.cambios_impedidos).toEqual([`POST /api/pagos · ${what}`]);
    expect(recorded[0].cases[0].steps![1].message).toContain(`Se impidió: POST /api/pagos · ${what}.`);
    expect(bank.changes).toEqual([]);
  });

  it('una segunda petición solo sale con lo que enseñó la lista', async () => {
    const second = (extra: Step) => pay({ requests: [{ ...PAY_REQUEST, referenceField: 'referencia' }, { method: 'POST', path: '/api/avisos', ...extra }] });
    cases = { pago: [open('/pagar'), second({}), see('#resultado', 'Pago aplicado')] };
    const run = await prepare();
    expect(forms[0]).toContain('Envía POST /api/avisos, sin datos');
    bank.mischief = 'segunda';
    const result = await flow('ejecutor', run);
    expect(result.cambios_impedidos).toEqual(['POST /api/avisos · campo «importe»']);
    expect(bank.changes).toEqual(['POST /api/pagos']);
    // Escribir el otro pago aparte, como datos sueltos, no lo cuela.
    cases.pago = [open('/pagar'), second({ fields: { importe: '80000.00', destino: 'CR-666' } })];
    expect(await flow('orquestador', { accion: 'preparar', casos: ['pago'] })).toMatchObject({ code: 'flow_step_invalid' });
  });

  it('un «Guardar» que en realidad paga no sale, ni se puede presentar como un simple cambio', async () => {
    const save = (request: Step, extra: Step = {}): Step => ({ type: 'effect', effect: 'modificar', selector: '#guardar', label: 'Guardar', requests: [{ method: 'POST', path: '/api/ajustes', ...request }], result: { selector: '#resultado', success: 'Guardado' }, ...extra });
    cases = { ajuste: [open('/ajustes'), save({ fields: { tema: 'claro' } }), see('#resultado', 'Guardado')] };
    const run = await prepare();
    expect(forms[0]).toContain('Envía POST /api/ajustes: tema = «claro»');
    const result = await flow('ejecutor', run);
    expect(result.cambios_impedidos).toEqual(['POST /api/ajustes · campo «importe»']);
    expect(bank.changes).toEqual([]);
    cases.ajuste = [open('/ajustes'), save({ fields: { tema: 'claro', importe: '500.00', destino: 'CR-20451' } })];
    expect(await flow('orquestador', { accion: 'preparar', casos: ['ajuste'] })).toMatchObject({ code: 'flow_step_invalid' });
    cases.ajuste = [open('/ajustes'), save({ fields: { tema: 'claro' }, amountField: 'importe', destinationField: 'destino' }, { amount: { selector: 'h1', value: '500.00', currency: 'MXN' }, destination: { selector: 'h1', value: 'CR-20451' } })];
    expect(await flow('orquestador', { accion: 'preparar', casos: ['ajuste'] })).toMatchObject({ code: 'effect_kind_mismatch' });
  });

  it('con solo «$» en pantalla no paga: no se sabe la moneda', async () => {
    const run = await prepare();
    bank.mischief = 'solo_signo';
    expect(reasons(await flow('ejecutor', run))).toEqual(['currency_unknown']);
    expect(bank.changes).toEqual([]);
  });

  it('si la acción se hace con una lectura, no dice que se impidió: la busca y avisa al repetir', async () => {
    const run = await prepare();
    bank.mischief = 'paga_por_lectura';
    const result = await flow('ejecutor', run);
    expect((result.operaciones as Array<{ historial: Answer[] }>)[0].historial.map(item => [item.estado, item.motivo])).toEqual([['preparada', undefined], ['enviada', undefined], ['incierta', 'only_reads_sent'], ['confirmada', 'found_by_reference']]);
    expect(told()).toEqual([['Sin folio · hecha']]);
    await prepare();
    expect(forms[1]).toContain('CUIDADO');
    expect(bank.changes).toEqual(['GET /api/ficha']);
  });

  it('una lectura cuyo nombre es una acción no sale, ni desde un botón ni como paso', async () => {
    const run = await prepare();
    bank.mischief = 'paga_por_accion';
    const result = await flow('ejecutor', run);
    expect(states(result)).toEqual(['rechazada']);
    expect(result.cambios_impedidos).toEqual(['GET /pagos/ejecutar · su dirección parece una acción']);
    for (const url of ['/pagos/ejecutar?importe=900', '/pagos/7/ejecutar', '/ver?importe=900&cuenta=1']) {
      cases.pago = [open('/pagar'), open(url), pay()];
      expect(await flow('orquestador', { accion: 'preparar', casos: ['pago'] })).toMatchObject({ code: 'address_changes_data' });
    }
    expect(bank.changes).toEqual([]);
  });

  it('avisa antes de repetir algo ya hecho, aunque venga de otro caso, y lo deja decidir', async () => {
    cases = { uno: PAYMENT, dos: PAYMENT };
    const [first, late] = [await prepare(['uno']), await prepare(['dos'])];
    expect(forms.join()).not.toContain('CUIDADO');
    await flow('ejecutor', first);
    // El segundo permiso se dio antes de que el pago existiera: nadie pudo avisar.
    expect(await flow('ejecutor', late)).toMatchObject({ casos: [{ motivo: 'repeated_meanwhile' }] });
    expect(bank.payments).toHaveLength(1);
    now = Date.now();
    const again = await prepare(['dos']);
    expect(forms[2]).toContain('CUIDADO: esto ya se hizo o pudo hacerse antes. Si aceptas, se hará otra vez: pagar 500.00 MXN a CR-20451, hecha');
    expect(states(await flow('ejecutor', again))).toEqual(['confirmada']);
    expect(bank.payments).toHaveLength(2);
    await prepare(['uno', 'dos']);
    expect(forms[3]).toContain('OJO: parece igual que la acción 1. Se harán las dos.');
  });

  it('una operación que el banco muestra rechazada no consta como hecha', async () => {
    const run = await prepare();
    bank.mischief = 'anota_rechazo';
    const result = await flow('ejecutor', run);
    expect(states(result)).toEqual(['incierta']);
    expect(reasons(result)).toEqual(['found_not_done']);
    expect(told()).toEqual([['Sin folio · dudosa']]);
    expect(reasons(await flow('ejecutor', { accion: 'comprobar' }))).toEqual(['found_not_done']);
  });

  const REVERSAL = (extra: Step = {}, request: Step = {}): Step => ({ type: 'effect', effect: 'revertir', selector: '#revertir', label: 'Revertir pago', object: { selector: '#cual', value: '{{folio}}' }, reverts: 'folio',
    requests: [{ method: 'POST', path: '/api/pagos/{{folio}}/reversa', ...request }], result: { selector: '#resultado', success: 'Pago revertido' }, ...extra });
  const money = { amount: { selector: '#importe', value: '500.00', currency: 'MXN' } };
  const paidThen = (step: Step) => ({ pago: [open('/pagar'), pay({ capture: { name: 'folio', selector: '#folio' } })], otro: [open('/pagos/{{folio}}'), step] });

  it.each<[string, Step]>([
    ['el destino de una reversa', REVERSAL({ ...money, destination: { selector: '#cual', value: '{{folio}}' } }, { amountField: 'importe', destinationField: 'destino' })],
    ['el destino como campo suelto', REVERSAL({}, { fields: { destino: '{{folio}}' } })],
    ['un campo con nombre raro', REVERSAL({}, { fields: { rfc: '{{folio}}' } })],
    ['un trozo de otro valor', REVERSAL({}, { fields: { folio: 'CTA-{{folio}}' } })],
    ['una cuenta en la dirección', REVERSAL({}, { path: '/api/cuentas/{{folio}}/reversa' })],
    ['una reversa sin decir qué revierte', REVERSAL({ reverts: undefined })],
    ['un cambio con importe', REVERSAL({ effect: 'crear', label: 'Crear crédito', reverts: undefined, object: undefined, result: { selector: '#resultado', success: 'Creado' }, requests: [{ method: 'POST', path: '/api/creditos', fields: { monto: '500.00', cliente: '{{folio}}' } }] })],
  ])('donde hay dinero, no puede venir de otra acción %s', async (_name, step) => {
    cases = paidThen(step);
    expect(await flow('orquestador', { accion: 'preparar', casos: ['pago', 'otro'] })).toMatchObject({ code: 'payment_not_fixed' });
  });

  it('una reversa puede llevar el folio que revierte, con importe y destino fijos, y nada más', async () => {
    cases = paidThen(REVERSAL({}, { fields: { pago_id: '{{folio}}' } }));
    bank.reversal = { pago_id: 'P-1001' };
    expect(states(await flow('ejecutor', await prepare()))).toEqual(['confirmada', 'confirmada']);
    now = Date.now();
    bank.reversal = { pago_id: 'P-1002', destino: 'CR-666' };
    const result = await flow('ejecutor', await prepare());
    expect(result.cambios_impedidos).toEqual(['POST /api/pagos/P-1002/reversa · campo «destino»']);
    expect(bank.payments.map(item => item.estado)).toEqual(['Revertido', 'Aplicado']);
  });

  it.each<[string, Step]>([
    ['moneda', { fields: { moneda: 'USD' } }], ['moneda, aunque sea la buena', { fields: { moneda: 'MXN' } }], ['currency con número', { fields: { currency: '840' } }], ['currencyCode', { fields: { currencyCode: 'usd' } }],
    ['un nombre inocente', { fields: { tipo: 'USD' } }], ['un número con nombre inocente', { fields: { clave: '978' } }], ['una palabra', { fields: { unidad: 'dólares' } }],
    ['la dirección', { path: '/api/pagos/USD' }],
  ])('la moneda no se puede colar por %s', async (_name, request) => {
    cases.pago = [open('/pagar'), pay({ requests: [{ ...PAY_REQUEST, referenceField: 'referencia', ...request }] })];
    expect(await flow('orquestador', { accion: 'preparar', casos: ['pago'] })).toMatchObject({ code: 'currency_not_declared' });
  });

  it.each<[unknown, boolean]>([['MXN', true], ['484', true], [484, true], ['USD', false], [840, false], ['', false]])('con currencyField, la moneda %j sale: %s', async (moneda, passes) => {
    cases = { pago: [open('/pagar'), pay({ requests: [{ ...PAY_REQUEST, referenceField: 'referencia', currencyField: 'moneda' }] }), see('#resultado', 'Pago aplicado')] };
    const run = await prepare();
    bank.extra = { moneda };
    const result = await flow('ejecutor', run);
    expect(bank.payments).toHaveLength(passes ? 1 : 0);
    expect(result.cambios_impedidos).toEqual(passes ? [] : ['POST /api/pagos · campo «moneda»']);
  });

  it.each<[string, Step]>([
    ['otro objeto', { object: { selector: 'h1', value: 'Pago' } }], ['otra petición y otro resultado', { requests: [{ method: 'POST', path: '/api/abonos', amountField: 'monto', destinationField: 'cuenta', fields: { nota: 'x' } }], result: { selector: 'h1', success: 'Listo' }, reference: undefined, lookup: undefined }],
    ['otro botón', { label: 'Pagar ahora' }], ['el importe sin decimales', { amount: { selector: '#importe', value: '500', currency: 'MXN' } }], ['el destino escrito de otra forma', { destination: { selector: '#destino', value: 'cr 20451' } }],
  ])('avisa de que un pago se repite aunque cambie %s', async (_name, change) => {
    await flow('ejecutor', await prepare());
    cases = { otro: [open('/pagar'), pay(change)] };
    await prepare();
    expect(forms[1]).toContain('CUIDADO: esto ya se hizo');
    // Otro importe u otro destino sí es otro pago.
    for (const other of [{ amount: { selector: '#importe', value: '500.01', currency: 'MXN' } }, { destination: { selector: '#destino', value: 'CR-20452' } }]) {
      cases = { otro: [open('/pagar'), pay(other)] };
      await prepare();
      expect(forms.at(-1)).not.toContain('CUIDADO');
    }
  });

  it.each<[string, string]>([
    ['reversado', 'Aplicado (reversado)'], ['retenido', 'Aplicado - retenido'], ['parcial', 'Aplicado parcialmente'], ['una palabra que QAP no conoce', 'Aplicado y observado'], ['otro caso', 'APLICADO'],
    ['un trozo de la celda', '<span class="estado">Aplicado</span> (reversado)'], ['dos estados', '<b class="estado">Aplicado</b><b class="estado">Aplicado</b>'], ['vacía', ''],
  ])('una dudosa sigue dudosa si la celda del estado no dice exactamente lo declarado: %s', async (_name, text) => {
    const run = await prepare();
    expect(forms[0]).toContain('si queda en duda, vale como hecha si su estado dice «Aplicado»');
    bank.mischief = 'corta';
    // Con un trozo marcado, el selector apunta solo al trozo.
    bank.cell = () => text;
    if (text.startsWith('<span')) cases.pago = [open('/pagar'), pay({ lookup: { url: '/pagos', rows: 'tr.pago', status: 'span.estado', success: 'Aplicado' } }), see('#resultado', 'Pago aplicado')];
    const result = await flow('ejecutor', text.startsWith('<span') ? await prepare() : run);
    expect(states(result)).toEqual(['incierta']);
    expect(reasons(result)).toEqual(['found_not_done']);
  });

  it.each<[string, string]>([
    ['Reversado', 'incierta'], ['Contracargo', 'incierta'], ['<b>Extornado</b> por caja', 'incierta'], ['<a>Pago rechazado</a>', 'incierta'], ['<button>Revertir</button> reversado', 'incierta'],
    ['No aplicado', 'incierta'], ['Desaplicado', 'incierta'], ['NO APLICADO', 'incierta'], ['Reembolsado', 'incierta'], ['Refunded', 'incierta'], ['Por aplicar', 'incierta'], ['Fondos insuficientes', 'incierta'],
    ['Regresado', 'incierta'], ['Estornado', 'incierta'], ['Nulo', 'incierta'], ['Not applied', 'incierta'], ['No se aplicó', 'incierta'], ['Aplicado', 'confirmada'],
    ['<button>Cancelar</button> <button>Revertir</button>', 'confirmada'], ['Caja 3', 'confirmada'],
  ])('con el estado «Aplicado» y otra celda que dice «%s», queda %s', async (note, state) => {
    const run = await prepare();
    bank.mischief = 'corta';
    bank.note = note;
    expect(states(await flow('ejecutor', run))).toEqual([state]);
    // El informe enseña la fila entera, para que la persona juzgue.
    expect(recorded.at(-1)!.cases[0].steps!.map(step => step.message).join()).toMatch(/Su fila dice: «P-1001 500\.00 QAP-[\dA-F]{8} Aplicado/);
  });

  it('no abre otro navegador si falta el reducido, y lo dice', async () => {
    const browsers = join(base, 'navegadores');
    const full = join(browsers, 'chromium-77', 'chrome-win64', 'chrome.exe');
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, '');
    expect(reducedBrowser(full)).toBeUndefined();
    await expect(openBrowser(new AbortController().signal, full)).rejects.toMatchObject({ code: 'browser_not_available' });
    const reduced = join(browsers, 'chromium_headless_shell-77', 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
    mkdirSync(join(reduced, '..'), { recursive: true });
    writeFileSync(reduced, '');
    expect(reducedBrowser(full)).toBe(reduced);
    for (const other of ['', 'C:/Program Files/Google/Chrome/Application/chrome.exe']) expect(reducedBrowser(other)).toBeUndefined();
    const own = reducedBrowser(chromium.executablePath())!;
    expect(own).toMatch(/headless.shell(?:\.exe)?$/);
  });

  it.each<[string, Step]>([
    ...['correo', 'email', 'telefono', 'para', 'cc', 'celularCliente', 'cliente', 'id', 'numero', 'uuid', 'id_original'].map((name): [string, Step] => [`el campo «${name}»`, { requests: [{ method: 'POST', path: '/api/avisos', fields: { [name]: '{{folio}}' } }] }]),
    ['el registro', { object: { selector: '#cual', value: '{{folio}}' } }], ['la dirección', { requests: [{ method: 'POST', path: '/api/clientes/{{folio}}/avisos' }] }],
  ])('en un envío no puede venir de la página %s', async (_name, extra) => {
    const send = (more: Step) => paidThen({ type: 'effect', effect: 'enviar', selector: '#enviar', label: 'Enviar aviso', object: { selector: '#cual', value: 'Ana' }, requests: [{ method: 'POST', path: '/api/avisos' }], result: { selector: '#resultado', success: 'Listo' }, ...more });
    cases = send(extra);
    expect(await flow('orquestador', { accion: 'preparar', casos: ['pago', 'otro'] })).toMatchObject({ code: 'payment_not_fixed' });
    cases = send({ requests: [{ method: 'POST', path: '/api/avisos', fields: { correo: 'ana.prueba', folio: '{{folio}}' } }] });
    expect(await flow('orquestador', { accion: 'preparar', casos: ['pago', 'otro'] })).toMatchObject({ status: 'ok' });
    expect(forms.at(-1)).toContain('OJO: «correo» parece otro destino');
  });

  it('en una dispersión tampoco cuenta un «Pagado» con un «Contracargo» al lado', async () => {
    cases = { dispersion: DISPERSAL };
    const run = await prepare();
    bank.note = 'Contracargo';
    expect(states(await flow('ejecutor', run))).toEqual(['incierta']);
  });

  it.each<[string, Step]>([
    ['un destino', { destination: { selector: '#cual', value: '{{folio}}' } }], ['una cuenta abreviada', { requests: [{ method: 'POST', path: '/api/ajustes', fields: { cta: '{{folio}}' } }] }],
    ['un trozo de beneficiario', { requests: [{ method: 'POST', path: '/api/ajustes', fields: { benef: 'CR-{{folio}}' } }] }], ['un importe abreviado con un dato de la página', { requests: [{ method: 'POST', path: '/api/ajustes', fields: { mto: '500', x: '{{folio}}' } }] }],
  ])('ni en un simple cambio puede venir de la página %s', async (_name, extra) => {
    cases = paidThen({ type: 'effect', effect: 'modificar', selector: '#guardar', label: 'Guardar', requests: [{ method: 'POST', path: '/api/ajustes' }], result: { selector: '#resultado', success: 'Guardado' }, ...extra });
    expect(await flow('orquestador', { accion: 'preparar', casos: ['pago', 'otro'] })).toMatchObject({ code: 'payment_not_fixed' });
  });

  it.each(['mto', 'mtoPago', 'impte', 'amt'])('un importe llamado «%s» se avisa como dinero, y con una cuenta es un pago', async name => {
    const save = (fields: Step) => [open('/ajustes'), { type: 'effect', effect: 'modificar', selector: '#guardar', label: 'Guardar', requests: [{ method: 'POST', path: '/api/ajustes', fields }], result: { selector: '#resultado', success: 'Guardado' } }];
    cases = { ajuste: save({ [name]: '500' }) };
    await prepare();
    expect(forms[0]).toContain(`OJO: «${name}» también parece un importe`);
    cases = { ajuste: save({ [name]: '500', cta: 'CR-7' }) };
    expect(await flow('orquestador', { accion: 'preparar', casos: ['ajuste'] })).toMatchObject({ code: 'flow_step_invalid' });
  });

  it('en una dispersión, un destinatario «Pagado (reversado)» no cuenta como hecho', async () => {
    cases = { dispersion: DISPERSAL };
    const run = await prepare();
    bank.cell = estado => `${estado} (reversado)`;
    expect(states(await flow('ejecutor', run))).toEqual(['incierta']);
  });

  it('un código técnico solo sale si es el que la página ya tenía', async () => {
    const good = 'k3J9sQ0xZr71LmPq8VtB';
    cases = { pago: [open('/pagar'), pay({ requests: [{ ...PAY_REQUEST, referenceField: 'referencia', tokenFields: ['_token'] }] }), see('#resultado', 'Pago aplicado')] };
    bank.hidden = `<input type="hidden" name="_token" value="${good}"><input type="hidden" name="nota" value="CR-66666-9000000-XYZ"><input type="hidden" name="csrf" value="CR-66666-importe-90000">`;
    for (const bad of ['Zr71LmPq8VtBk3J9sQ0x', 'CR-66666-9000000-XYZ', 'CR-66666-importe-90000']) {
      const run = await prepare();
      bank.extra = { _token: bad };
      expect((await flow('ejecutor', run)).cambios_impedidos).toEqual(['POST /api/pagos · campo «_token»']);
    }
    expect(forms[0]).toContain('el campo técnico «_token», tal como ya venía en la página');
    expect(bank.payments).toHaveLength(0);
    const run = await prepare();
    bank.extra = { _token: good };
    expect(states(await flow('ejecutor', run))).toEqual(['confirmada']);
    for (const name of ['token_cuenta', 'tokenImporte', 'csrf_destino', 'card_token', 'token_moneda']) {
      cases.pago = [open('/pagar'), pay({ requests: [{ ...PAY_REQUEST, tokenFields: [name] }] })];
      expect(await flow('orquestador', { accion: 'preparar', casos: ['pago'] })).toMatchObject({ code: 'flow_step_invalid' });
    }
  });

  it('«cuenta_abono» se avisa como otro destino, y «comision» como otro importe', async () => {
    cases = { pago: [open('/pagar'), pay({ requests: [{ ...PAY_REQUEST, referenceField: 'referencia', fields: { cuenta_abono: 'CR-7', comision: '9.00' } }] })] };
    await prepare();
    expect(forms[0]).toContain('OJO: «cuenta_abono» parece otro destino.');
    expect(forms[0]).toContain('OJO: «comision» también parece un importe');
    expect(forms[0]).not.toContain('«cuenta_abono» también parece un importe');
  });

  it.each(['/api/ficha.png', '/api/ficha.css', '/api/ficha/1.svg'])('una lectura llamada %s también cuenta como salida', async image => {
    const run = await prepare();
    bank.mischief = 'paga_por_lectura';
    bank.image = image;
    bank.cell = () => 'En revisión';
    const result = await flow('ejecutor', run);
    expect(states(result)).toEqual(['incierta']);
    expect(JSON.stringify(result)).not.toContain('nothing_sent');
  });

  it('una dirección con algo entre la sección y la acción no se abre nunca', () => {
    const risk = (path: string) => readRisk(`https://ejemplo.test${path}`);
    for (const path of ['/pagar', '/pagos/pagar', '/registrar-pago', '/cr%C3%A9ditos/pagar']) expect(risk(path), path).toBe('con_aviso');
    for (const path of ['/clientes/ana/eliminar', '/pagos/ABCDEF/ejecutar', '/pagos/ana-lopez/ejecutar', '/pagos/ABCDEF/eliminar/', '/eliminar/ana', '/ABCDEF/eliminar', '/pagos/%41na/eliminar', '/pagos//ana/eliminar', '/pagar?cuenta=ana', '/pagos/ejecutar.png/ana/pagar']) expect(risk(path), path).toBe('no');
    expect(risk('/pagos')).toBe('libre');
    expect(readRisk('https://ejemplo.test/pagos/ejecutar.js', 'fetch')).toBe('no');
  });

  it('enseña los 40 destinatarios de una dispersión, y si no caben no se puede aceptar', async () => {
    const list = (count: number) => Array.from({ length: count }, (_, at) => ({ destination: `00218070000000${String(1000 + at)}`, amount: at === 37 ? '9000.00' : '1.00' }));
    const many = (count: number) => [open('/dispersar'), { ...DISPERSAL[1], amount: { selector: '#total', value: `${8999 + count}.00`, currency: 'MXN' }, recipients: { selector: 'tr.fila', list: list(count) } }];
    cases = { muchos: many(40) };
    await prepare();
    for (let at = 0; at < 40; at += 1) expect(forms[0]).toContain(`${at + 1}) «••••${1000 + at} (18 cifras)» ${at === 37 ? '9000.00' : '1.00'}\n`);
    cases = { uno: many(100), dos: many(100), tres: many(100) };
    expect(await flow('orquestador', { accion: 'preparar', casos: ['uno', 'dos', 'tres'] })).toMatchObject({ code: 'flow_too_long' });
    expect(forms).toHaveLength(1);
  });

  it('un permiso retirado entre gastarlo y pulsar detiene el pago', async () => {
    const run = await prepare();
    const reserve = store.reserve.bind(store);
    store.reserve = async (...args) => { await reserve(...args); await new PermissionStore(join(base, 'host'), vault, () => now).revokeFlow(run.flujo); };
    const result = await flow('ejecutor', run);
    expect(states(result)).toEqual(['rechazada']);
    expect(reasons(result)).toEqual(['flow_not_authorized']);
    expect(await store.list(scope())).toEqual([]);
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
    cases = { pago: [open('/pagar'), pay({ reference: undefined, lookup: undefined, requests: [{ ...PAY_REQUEST, fields: { referencia: '' } }] }), see('#resultado', 'Pago aplicado')] };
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
    ['un pago disfrazado de guardado', pay({ effect: 'modificar' }), 'effect_kind_mismatch'], ['un botón que no se reconoce', { ...pay({ effect: 'modificar', label: 'Aplicar', requests: [{ method: 'POST', path: '/x' }], amount: undefined, destination: undefined }) }, 'effect_kind_mismatch'],
    ['un pago a lo que diga la página', pay({ destination: { selector: '#destino', value: '{{folio}}' } }), 'payment_not_fixed'],
    ['un campo con pinta de secreto', pay({ requests: [{ ...PAY_REQUEST, fields: { password: 'girasol123' } }] }), 'case_text_hidden'],
    ['un campo sin comprobar que no es un código técnico', pay({ requests: [{ ...PAY_REQUEST, tokenFields: ['comision'] }] }), 'flow_step_invalid'],
    ['un «rechazado» como señal de éxito', pay({ lookup: { url: '/pagos', rows: 'tr.pago', status: '.estado', success: 'RECHAZADO' } }), 'flow_step_invalid'],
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
