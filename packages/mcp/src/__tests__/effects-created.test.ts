import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { ExecutionResult, ServiceTestCaseRecord } from '@qap/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readCreated } from '../effects/browser-gate.js';
import { classifyEffect, safeKeeping, saysNoPayments } from '../effects/flow-plan.js';
import { executionOf } from '../effects/flow-record.js';
import { handleFlow, type FlowSource } from '../effects/flow-tool.js';
import { hideSecretsInOutput } from '../output-redaction.js';
import { PermissionStore } from '../roles/permission-store.js';
import type { QapRole } from '../roles/policy.js';

import { EffectsBank } from './helpers/effects-bank.js';
import type { Answer } from './helpers/local-project.js';
import { memoryVault } from './helpers/memory-vault.js';
import { toolText } from './helpers/tool-result.js';

type Step = Record<string, unknown>;
const RECORD = { url: '/creditos/{id}', id: '#folio', reference: '#ref', holder: '#titular', payments: { selector: '#movimientos', value: 'Sin pagos' } };
const CREATES = { name: 'credito', what: 'crédito', idField: 'id', referenceField: 'referencia', format: 'CR-#####', record: RECORD };
const ASK = { method: 'POST', path: '/api/creditos', referenceField: 'referencia', fields: { titular: 'Ana Prueba', plazo: '12' } };
const create = (creates: Step = {}, extra: Step = {}): Step => ({
  type: 'effect', effect: 'crear', selector: '#crear', label: 'Crear crédito', object: { selector: '#titular', value: 'Ana Prueba' }, reference: '#referencia',
  requests: [ASK],
  result: { selector: '#resultado', success: 'Crédito creado' }, creates: { ...CREATES, ...creates }, ...extra,
});
const REQUEST = { method: 'POST', path: '/api/pagos', amountField: 'importe', destinationField: 'credito_id', referenceField: 'referencia' };
const pay = (extra: Step = {}): Step => ({
  type: 'effect', effect: 'pagar', selector: '#pagar', label: 'Registrar pago', amount: { selector: '#importe', value: '500.00', currency: 'MXN' },
  destination: { selector: '#credito', created: 'credito' }, reference: '#referencia', requests: [REQUEST], result: { selector: '#resultado', success: 'Pago aplicado', receipt: '#recibo' }, ...extra,
});
const ALTA: Step = { type: 'navigate', url: '/creditos/alta' };
const CAJA: Step[] = [{ type: 'navigate', url: '/caja' }, { type: 'fill', selector: '#numero', value: '{{credito}}' }];
const PAID: Step = { type: 'assert', selector: '#resultado', assertion_type: 'contains', expected: 'Pago aplicado' };

describe('pagar algo creado en la misma prueba', { timeout: 90_000 }, () => {
  let base: string, folder: string, bank: EffectsBank, store: PermissionStore, forms: string[], recorded: ExecutionResult[], cases: Record<string, Step[]>;
  const closers: Array<() => Promise<void>> = [];
  const source: FlowSource = {
    caseById: (_project, id) => (cases[id] ? { case_id: id, version: 1, title: id, steps: cases[id], conformity_status: 'approved', confirmed_at: '2026-12-28T00:00:00Z' } as unknown as ServiceTestCaseRecord : null),
    session: () => undefined,
    record(_project, _folder, items, operations) { recorded.push(executionOf('pagos', 'local', items, operations, new Map())); return Promise.resolve(['x']); },
  };
  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), 'qap-creado-'));
    folder = join(base, 'proyecto');
    mkdirSync(folder);
    mkdirSync(join(base, 'host'));
    store = new PermissionStore(join(base, 'host'), memoryVault(), Date.now);
    bank = await new EffectsBank().start();
    forms = [];
    recorded = [];
    cases = { alta: [ALTA, create(), ...CAJA, pay(), PAID] };
  });
  afterEach(async () => { for (const close of closers.splice(0)) await close(); bank.stop(); rmSync(base, { recursive: true, force: true, maxRetries: 5 }); });

  async function flow(role: QapRole, args: Step, signal = new AbortController().signal): Promise<Answer> {
    const server = hideSecretsInOutput(new Server({ name: 's', version: '1' }, { capabilities: { tools: {} } }));
    const client = new Client({ name: 'c', version: '1' }, { capabilities: { elicitation: { form: {} } } });
    client.setRequestHandler(ElicitRequestSchema, ({ params }) => { forms.push(params.message); expect(params.message).not.toContain('REDACTED'); return { action: 'accept', content: { pruebas: true, autorizar: true } }; });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    closers.push(() => client.close());
    return JSON.parse(toolText(await handleFlow({ role, store, server, source, scope: { projectId: 'proj-1', origin: bank.origin, account: null }, folder, signal, answerMs: 1500 }, args))) as Answer;
  }
  const ask = () => flow('orquestador', { accion: 'preparar', casos: Object.keys(cases) });
  const prepare = async () => {
    const ready = await ask();
    expect(ready, JSON.stringify(ready)).toMatchObject({ status: 'ok' });
    return { accion: 'ejecutar', flujo: ready.flujo as string, casos: Object.keys(cases) };
  };
  const run = async (signal?: AbortSignal) => flow('ejecutor', await prepare(), signal);
  const operations = (result: Answer) => result.operaciones as Array<{ estado: string; operacion: string; historial: Array<Record<string, unknown>> }>;
  /** Se creó, no se pagó y se dice por qué. */
  const unpaid = (result: Answer, motivo: string) => {
    expect(result.casos, JSON.stringify(result)).toMatchObject([{ resultado: 'sin_comprobar', motivo }]);
    expect(operations(result)[0].estado).toBe('confirmada');
    expect(bank.payments).toEqual([]);
    expect(bank.changes).toEqual(['POST /api/creditos']);
  };

  it('crea, comprueba la ficha y paga con una sola pregunta', async () => {
    const result = await run();
    expect(result.casos, JSON.stringify(result)).toEqual([{ caso: 'alta', resultado: 'pasa' }]);
    expect(bank.changes).toEqual(['POST /api/creditos', 'POST /api/pagos']);
    expect(bank.payments).toMatchObject([{ importe: '500.00', destino: 'CR-30012' }]);
    expect(bank.opened).toBe(1);
    expect(forms).toHaveLength(1);
    expect(forms[0]).toContain('con la forma CR-#####');
    expect(forms[0]).toContain('500.00 MXN · a lo creado en la acción 1 (crédito), a nombre de «Ana Prueba» · 1 pago');
    expect(forms[0]).toContain('credito_id = lo creado en la acción 1 (crédito)');
    expect(forms[0]).toContain('También tiene que decir «Sin pagos»');
    expect(forms[0]).not.toContain('CUIDADO');
    const [first, second] = operations(result);
    expect(first.historial.at(-1)).toMatchObject({ creado: 'CR-30012' });
    expect(second).toMatchObject({ datos: { destino: 'CR-30012', paga_lo_creado_en: first.operacion } });
    const steps = recorded[0].cases[0].steps!;
    expect(steps.find(step => step.action === 'crear')!.observed).toContain('Creado CR-30012');
    expect(steps.find(step => step.action === 'pagar')!.expected).toContain('a CR-30012, creado en la acción 1');
  });

  it('repetir la orden no crea ni paga otra vez', async () => {
    const args = await prepare();
    await flow('ejecutor', args);
    expect((await flow('ejecutor', args)).casos).toMatchObject([{ motivo: 'action_already_used' }]);
    expect(bank.changes).toEqual(['POST /api/creditos', 'POST /api/pagos']);
  });

  it.each<[string, (credit: { id: string; titular: string; referencia: string }) => { status?: number; type?: string; body: string }, string]>([
    ['sin identificador', c => ({ body: JSON.stringify({ referencia: c.referencia }) }), 'created_id_invalid'],
    ['con otra forma', c => ({ body: JSON.stringify({ ...c, id: 'CR-300125' }) }), 'created_id_invalid'],
    ['con el campo repetido', c => ({ body: `{"id":"CR-10001",${JSON.stringify(c).slice(1)}` }), 'created_id_invalid'],
    ['que no es JSON', c => ({ type: 'text/plain', body: JSON.stringify(c) }), 'created_id_invalid'],
    ['con otra referencia', c => ({ body: JSON.stringify({ ...c, referencia: 'QAP-00000000' }) }), 'created_reference_mismatch'],
    ['sin referencia', c => ({ body: JSON.stringify({ id: c.id }) }), 'created_reference_mismatch'],
  ])('no paga si la respuesta llega %s', async (_name, answer, motive) => {
    bank.creditAnswer = answer;
    unpaid(await run(), motive);
    expect(bank.opened).toBe(0);
  });

  it('no paga a un identificador que ya constaba, aunque el sistema diga que es nuevo', async () => {
    await run();
    bank.payments.length = 0;
    bank.changes.length = 0;
    unpaid(await run(), 'created_id_known');
    expect(forms[1]).toContain('CUIDADO');
  });

  it('una creación dudosa no se paga, tampoco si el caso siguiente lo pide', async () => {
    cases = { alta: [ALTA, create()], cobro: [...CAJA, pay(), PAID] };
    bank.creditLost = true;
    const result = await run();
    expect(result.casos).toMatchObject([{ motivo: 'operation_incierta' }, { motivo: 'previous_action_missing' }]);
    expect(bank.changes).toEqual(['POST /api/creditos']);
  });

  it.each<[string, EffectsBank['file'], string]>([
    ['otro titular', { titular: 'Luis Prueba' }, 'created_record_mismatch'], ['otra referencia', { referencia: 'QAP-00000000' }, 'created_record_mismatch'],
    ['otro identificador', { id: 'CR-10001' }, 'created_record_mismatch'], ['el identificador y algo más', { id: 'CR-30012 (cerrado)' }, 'created_record_mismatch'],
    ['una redirección', { redirect: true }, 'created_record_mismatch'], ['el titular en dos sitios', { extra: '<p id="movimientos">Sin pagos</p><p id="titular">Ana Prueba</p>' }, 'created_record_mismatch'],
    ['un pago anterior', { extra: '<p id="movimientos">1 pago</p>' }, 'created_has_payments'], ['nada sobre sus pagos', { extra: ' ' }, 'created_record_mismatch'],
  ])('no paga si la ficha enseña %s', async (_name, file, motive) => {
    bank.file = file;
    const result = await run();
    unpaid(result, motive);
    expect(operations(result)[1].estado).toBe('rechazada');
  });

  it('el saldo de la ficha también sirve, si es el importe del alta', async () => {
    const balance = (value: string, monto: string) => [ALTA, create({ record: { ...RECORD, payments: undefined, balance: { selector: '#saldo', value } } }, { requests: [{ ...ASK, fields: { ...ASK.fields, monto } }] }), ...CAJA, pay(), PAID];
    for (const [value, monto] of [['$9,500.00', '10000.00'], ['$0.00', '0.00'], ['Saldo al corriente', '10000.00']]) {
      cases = { alta: balance(value, monto) };
      expect(await ask()).toMatchObject({ code: 'created_payments_unknown' });
    }
    bank.creditExtra = { monto: '10000.00' };
    bank.file = { extra: '<p id="saldo">$9,500.00</p>' };
    cases = { alta: balance('$10,000.00', '10000.00') };
    unpaid(await run(), 'created_has_payments');
    bank.creditId = 'CR-30013';
    bank.file = { extra: '<p id="saldo">$10,000.00</p>' };
    await run();
    expect(bank.payments).toHaveLength(1);
  });

  it.each<[string, string, boolean]>([
    ['la comisión', '$500.00', false], ['el importe principal', '$10,000.00', true], ['el saldo por pagar', 'Por pagar: $10,000.00', true],
    ['lo pagado', 'Pagado: $10,000.00', false], ['lo abonado', '$10,000.00 abonado', false], ['lo liquidado', 'Liquidado $10,000.00', false], ['el último pago', 'Último pago: $10,000.00', false],
    ['lo saldado', 'Saldado: $10,000.00', false], ['lo amortizado', 'Amortizado $10,000.00', false], ['lo finiquitado', 'Finiquitado: $10,000.00', false], ['lo cancelado', 'Cancelado $10,000.00', false],
  ])('como saldo, %s', async (_name, value, good) => {
    cases = { alta: [ALTA, create({ record: { ...RECORD, payments: undefined, balance: { selector: '#saldo', value } } }, { requests: [{ ...ASK, fields: { ...ASK.fields, comision: '500.00', monto: '10000.00' } }] }), ...CAJA, pay()] };
    expect(await ask()).toMatchObject(good ? { status: 'ok' } : { code: 'created_payments_unknown' });
  });

  it.each(['diez mil', '10000.005', '10,000', ''])('el saldo no vale si no se entiende uno de los importes («%s»)', async monto => {
    cases = { alta: [ALTA, create({ record: { ...RECORD, payments: undefined, balance: { selector: '#saldo', value: '$500.00' } } }, { requests: [{ ...ASK, fields: { ...ASK.fields, comision: '500.00', monto } }] }), ...CAJA, pay()] };
    expect(await ask()).toMatchObject({ code: 'created_payments_unknown' });
  });

  it.each(['registrarpago', 'nuevopago', 'newpayment', 'crearpagos', 'creditarCuenta', 'creditarcuenta', 'acreditSaldo', 'acreditsaldo', 'acreditarPago', 'acreditarSaldo', 'acreditaSaldo', 'acreditarpago', 'hacerPago', 'nuevoAbono'])('«%s» es un pago, aunque el botón diga crear', async name => {
    cases = { alta: [ALTA, create({}, { requests: [{ ...ASK, path: `/api/creditos/7/${name}`, fields: { ...ASK.fields, monto: '500.00' } }] })] };
    expect(await ask()).toMatchObject({ code: 'effect_kind_mismatch' });
    for (const noun of ['acreditado', 'acreditada', 'crédito', 'solicitud']) expect(classifyEffect(`Crear ${noun}`, `/api/${noun}s`, '/api/creditType', '/api/credits'), noun).toBe('crear');
  });

  const SEND = { method: 'POST', path: '/api/creditos/{{credito}}/enviar' };
  const send = (extra: Step = {}): Step => ({ type: 'effect', effect: 'enviar', selector: '#enviar', label: 'Enviar a aprobación', object: { selector: '#cual', created: 'credito' }, requests: [SEND], result: { selector: '#resultado', success: 'Solicitud enviada' }, ...extra });
  const BANDEJA: Step[] = [{ type: 'navigate', url: '/bandeja' }, { type: 'fill', selector: '#numero', value: '{{credito}}' }];
  const SENT: Step = { type: 'assert', selector: '#resultado', assertion_type: 'contains', expected: 'Solicitud enviada' };
  const bare = { record: { ...RECORD, payments: undefined } };

  it('crea una solicitud y la envía a aprobación, con una sola pregunta', async () => {
    cases = { alta: [ALTA, create(bare), ...BANDEJA, send(), SENT] };
    bank.file = { extra: '<p>Saldo: 500.00</p>' };
    const result = await run();
    expect(result.casos, JSON.stringify(result)).toEqual([{ caso: 'alta', resultado: 'pasa' }]);
    expect(bank.changes).toEqual(['POST /api/creditos', 'POST /api/creditos/CR-30012/enviar']);
    expect(bank.opened).toBe(1);
    expect(forms).toHaveLength(1);
    expect(forms[0]).toContain('2. ENVIAR · botón «Enviar a aprobación» · sobre lo creado en la acción 1 (crédito), a nombre de «Ana Prueba»');
    expect(forms[0]).toContain('Envía POST /api/creditos/[lo creado en la acción 1]/enviar');
    expect(forms[0]).toContain('OJO: quién lo recibe lo decide el sistema');
    expect(operations(result)[1]).toMatchObject({ datos: { objeto: 'CR-30012', envia_lo_creado_en: operations(result)[0].operacion } });
    expect(recorded[0].cases[0].steps!.find(step => step.action === 'enviar')!.expected).toContain('sobre CR-30012, creado en la acción 1');
    // La siguiente solicitud es otra: del envío anterior no avisa, del alta sí.
    bank.creditId = 'CR-30013';
    await prepare();
    expect(forms[1]).toContain('CUIDADO');
    expect(forms[1].split('CUIDADO')[1]).not.toContain('enviar');
  });

  it('crea, envía y paga lo mismo en una prueba', async () => {
    cases = { alta: [ALTA, create(), ...BANDEJA, send(), ...CAJA, pay(), PAID] };
    expect((await run()).casos).toEqual([{ caso: 'alta', resultado: 'pasa' }]);
    expect(bank.changes).toEqual(['POST /api/creditos', 'POST /api/creditos/CR-30012/enviar', 'POST /api/pagos']);
    expect(bank.opened).toBe(2);
  });

  it.each<[string, () => void, string]>([
    ['la ficha es de otro titular', () => { bank.file = { titular: 'Luis Prueba' }; }, 'created_record_mismatch'], ['la ficha no trae la referencia', () => { bank.file = { referencia: '' }; }, 'created_record_mismatch'],
    ['la pantalla enseña otra', () => { bank.tray = { shown: 'CR-99999' }; }, 'object_changed'], ['la petición nombra otra', () => { bank.tray = { path: '/api/creditos/CR-99999/enviar' }; }, 'request_not_allowed'],
    ['la petición añade a quién', () => { bank.tray = { body: { correo: 'otra' } }; }, 'request_not_allowed'], ['el alta no devolvió la referencia', () => { bank.creditAnswer = item => ({ body: JSON.stringify({ id: item.id }) }); }, 'created_reference_mismatch'],
  ])('no la envía si %s', async (_name, prepareBank, motive) => {
    cases = { alta: [ALTA, create(bare), ...BANDEJA, send(), SENT] };
    prepareBank();
    const result = await run();
    expect(result.casos, JSON.stringify(result)).toMatchObject([{ resultado: 'sin_comprobar', motivo: motive }]);
    expect(bank.changes).toEqual(['POST /api/creditos']);
  });

  it.each<[string, Step[], string]>([
    ['dos veces', [send(), send()], 'created_sent_twice'],
    ['sin nombrarla en la petición', [send({ requests: [{ method: 'POST', path: '/api/enviar' }] })], 'flow_step_invalid'],
    ['con el identificador en un campo «id»', [send({ requests: [{ ...SEND, fields: { id: '{{credito}}' } }] })], 'payment_not_fixed'],
    ['con el identificador en «numero»', [send({ requests: [{ ...SEND, fields: { numero: '{{credito}}' } }] })], 'payment_not_fixed'],
    ['con el identificador en «correo»', [send({ requests: [{ ...SEND, fields: { correo: '{{credito}}' } }] })], 'payment_not_fixed'],
    ['con el identificador pegado a otra cosa', [send({ requests: [{ method: 'POST', path: '/api/creditos/x{{credito}}/enviar' }] })], 'payment_not_fixed'],
    ['sin decir que es lo creado', [send({ object: { selector: '#cual', value: 'CR-30012' } })], 'payment_not_fixed'],
    ['con un importe', [send({ requests: [{ ...SEND, fields: { monto: '500.00' } }] })], 'payment_not_fixed'],
    ['y luego la paga sin decir dónde se ven los pagos', [send(), ...CAJA, pay()], 'created_payments_unknown'],
  ])('ni pregunta si se envía %s', async (_name, steps, code) => {
    cases = { alta: [ALTA, create(bare), ...BANDEJA, ...steps] };
    expect(await ask()).toMatchObject({ code });
    expect(forms).toEqual([]);
  });

  it.each(['/api/clientes/{{credito}}/enviar', '/api/asesores/{{credito}}/enviar', '/api/leads/{{credito}}/enviar', '/api/clientes//{{credito}}/enviar', '/api/clientes/id/{{credito}}/enviar',
    '/api/%63lientes/{{credito}}/enviar', '/api/clientes/creditos/{{credito}}/enviar', '/api/creditos//{{credito}}/enviar', '/api/creditos/{{credito}}//enviar', '/api/%63reditos/{{credito}}/enviar',
    '/api/creditos/{{credito}}/../../asesores/enviar', '/api/creditos/{{credito}}/avisar/{{credito}}', '/api/creditos/{{credito}}/%2e%2e/enviar', '/{{credito}}/enviar', '/api/{{credito}}/enviar',
  ])('no envía a «%s», que no es donde se creó ni su ficha', async path => {
    cases = { alta: [ALTA, create(bare), ...BANDEJA, send({ requests: [{ method: 'POST', path }] })] };
    expect(await ask()).toMatchObject({ code: 'created_other_place' });
    expect(forms).toEqual([]);
  });

  it.each<[string, string, string, boolean]>([
    ['la de su ficha', '/api/creditos/alta', '/api/v2/creditos/{{credito}}/enviar', true], ['la del alta', '/api/clientes/7/creditos', '/api/clientes/7/creditos/{{credito}}/enviar', true],
    ['la de otro cliente', '/api/clientes/7/creditos', '/api/clientes/8/creditos/{{credito}}/enviar', false], ['un verbo del alta en otro sitio', '/api/creditos/alta', '/api/clientes/alta/{{credito}}/enviar', false],
  ])('al enviar, la dirección es %s', async (_name, from, path, good) => {
    cases = { alta: [ALTA, create(bare, { requests: [{ ...ASK, path: from }] }), ...BANDEJA, send({ requests: [{ method: 'POST', path }] })] };
    expect(await ask()).toMatchObject(good ? { status: 'ok' } : { code: 'created_other_place' });
  });

  it('en un campo que nombra el folio sí puede ir', async () => {
    cases = { alta: [ALTA, create(bare), ...BANDEJA, send({ requests: [{ method: 'POST', path: '/api/envios', fields: { folio: '{{credito}}' } }] }), SENT] };
    bank.tray = { path: '/api/envios', body: { folio: 'CR-30012' } };
    expect((await run()).casos).toEqual([{ caso: 'alta', resultado: 'pasa' }]);
    expect(forms[0]).toContain('folio = lo creado en la acción 1');
  });

  it('un cero o una negación prueban que no hay pagos, y nada más', () => {
    for (const text of ['Sin pagos', 'SIN PAGOS.', 'Ningún pago', 'No hay pagos registrados', 'Aún no hay abonos', 'No tiene pagos', '0', '$0.00', '0.00 MXN', 'Pagos: 0', 'Total pagado: $0.00', '0 pagos', 'No payments yet']) expect(saysNoPayments(text), text).toBe(true);
    for (const text of ['No disponible', 'No se pudieron cargar los pagos', 'Sin conexión', 'No hay pagos pendientes', 'Sin pagos vencidos', 'No', 'Sin datos', '1 pago', '10', 'Pagos: 10', '0 errores', 'Error 0', '-0', 'Saldo: 0.00', 'Pagos', 'No hay datos de pagos', 'Pago no reconocido']) expect(saysNoPayments(text), text).toBe(false);
  });

  it.each(['/api/creditoEditar', '/api/btnEdit/7', '/api/creditEdit', '/api/editarCredito', '/api/reeditar', '/api/creditos/edit', '/api/preedicion'])('una edición en «%s» no pasa por un alta', async path => {
    cases = { alta: [ALTA, create({}, { requests: [{ ...ASK, path }] })] };
    expect(await ask()).toMatchObject({ code: 'effect_kind_mismatch' });
  });

  it('reconoce por su nombre crédito, edición y acreditación', () => {
    for (const text of ['Reeditar', 'Preedición', 'Editar crédito', 'creditoEditar', 'btnEdit']) expect(classifyEffect(text, '/api/creditos'), text).toBe('modificar');
    expect(classifyEffect('Crear crédito', '/api/credit')).toBe('crear');
    expect(classifyEffect('Acreditar')).toBe('pagar');
    expect(classifyEffect('Crear expedición')).toBe('crear');
  });

  it('un alta con importe y tipo de crédito no es un pago; con una cuenta, sí', async () => {
    const alta = (fields: Step) => [ALTA, create({}, { requests: [{ ...ASK, fields: { ...ASK.fields, monto: '10000.00', ...fields } }] }), ...CAJA, pay(), PAID];
    bank.creditExtra = { monto: '10000.00', tipo_credito: 'personal' };
    cases = { alta: alta({ tipo_credito: 'personal' }) };
    const result = await run();
    expect(result.casos, JSON.stringify(result)).toEqual([{ caso: 'alta', resultado: 'pasa' }]);
    expect(forms[0]).toContain('«monto» también parece un importe');
    expect(forms[0]).not.toContain('parece otro destino');
    for (const fields of [{ cuenta: 'CR-7' }, { tipo_cuenta: '002180700000000011' }, { credito: 'personal' }]) {
      cases = { alta: alta(fields) };
      expect(['flow_step_invalid', 'effect_kind_mismatch']).toContain((await ask()).code);
    }
  });

  it('el informe deja leer la referencia de QAP y tapa los demás números largos', () => {
    const own = 'QAP-12345678';
    expect(safeKeeping(`P-1 ${own} 4152 3136 9999 0011`, [own])).toBe(`P-1 ${own} ••••0011`);
    for (const other of ['QAP-87654321', `${own}9`, `X${own}`, '12345678']) expect(safeKeeping(other, [own]), other).toContain('••••');
  });

  it('no paga si la pantalla enseña otro crédito', async () => {
    bank.till = { shown: 'CR-99999' };
    unpaid(await run(), 'destination_changed');
    expect(bank.opened).toBe(0);
  });

  it('vuelve a mirar el identificador después de cerrar la ficha', async () => {
    bank.till = { later: 'CR-99999' };
    unpaid(await run(), 'destination_changed');
    expect(bank.opened).toBe(1);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['otro crédito', { credito_id: 'CR-99999' }, 'credito_id'], ['además otro destino', { cuenta: 'CR-99999' }, 'cuenta'], ['otro importe', { importe: '900.00' }, 'importe'],
  ])('frena una petición de pago que lleva %s', async (_name, sent, field) => {
    bank.till = { sent };
    const result = await run();
    unpaid(result, 'request_not_allowed');
    expect(JSON.stringify(result)).toContain(`campo «${field}»`);
  });

  it.each<[string, Step[], string]>([
    ['una cuenta', [ALTA, create(), ...CAJA, pay({ requests: [{ ...REQUEST, destinationField: 'cuenta_destino' }] })], 'created_not_account'],
    ['una CLABE', [ALTA, create(), ...CAJA, pay({ requests: [{ ...REQUEST, destinationField: 'clabe' }] })], 'created_not_account'],
    ['una tarjeta', [ALTA, create(), ...CAJA, pay({ requests: [{ ...REQUEST, destinationField: 'numeroTarjeta' }] })], 'created_not_account'],
    ['un beneficiario', [ALTA, create(), ...CAJA, pay({ requests: [{ ...REQUEST, destinationField: 'beneficiario' }] })], 'created_not_account'],
    ['un campo suelto', [ALTA, create(), ...CAJA, pay({ requests: [{ ...REQUEST, fields: { nota: '{{credito}}' } }] })], 'payment_not_fixed'],
    ['la dirección de la petición', [ALTA, create(), ...CAJA, pay({ requests: [{ ...REQUEST, path: '/api/creditos/{{credito}}/pagos' }] })], 'payment_not_fixed'],
    ['otra acción sobre él', [ALTA, create(), { type: 'effect', effect: 'modificar', selector: '#x', label: 'Guardar', object: { selector: '#credito', value: '{{credito}}' }, requests: [{ method: 'POST', path: '/api/ajustes' }], result: { selector: '#r', success: 'Listo' } }], 'created_not_here'],
    ['el valor del destino', [ALTA, create(), ...CAJA, pay({ destination: { selector: '#credito', value: '{{credito}}' } })], 'payment_not_fixed'],
    ['dos pagos', [ALTA, create(), ...CAJA, pay(), pay()], 'created_paid_twice'],
    ['un pago en dos peticiones', [ALTA, create(), ...CAJA, pay({ requests: [REQUEST, { ...REQUEST, path: '/api/pagos/otro' }] })], 'created_paid_twice'],
    ['un envío', [ALTA, create(), { type: 'effect', effect: 'enviar', selector: '#x', label: 'Enviar aviso', destination: { selector: '#credito', created: 'credito' }, requests: [{ method: 'POST', path: '/api/avisos' }], result: { selector: '#r', success: 'Listo' } }], 'flow_step_invalid'],
    ['un pago antes del alta', [CAJA[0], pay(), ALTA, create()], 'flow_value_unknown'],
    ['tres cifras', [ALTA, create({ format: 'CR-###' }), ...CAJA, pay()], 'created_id_too_short'],
    ['una expresión como forma', [ALTA, create({ format: '.*####' }), ...CAJA, pay()], 'flow_step_invalid'],
    ['una ficha con parámetros', [ALTA, create({ record: { ...RECORD, url: '/ficha?id={id}' } }), ...CAJA, pay()], 'flow_step_invalid'],
    ['una ficha que parece una acción', [ALTA, create({ record: { ...RECORD, url: '/creditos/{id}/pagar' } }), ...CAJA, pay()], 'address_changes_data'],
    ['«1 pago» como prueba de que no hay pagos', [ALTA, create({ record: { ...RECORD, payments: { selector: '#movimientos', value: '1 pago' } } }), ...CAJA, pay()], 'created_payments_unknown'],
    ['«No disponible» como prueba', [ALTA, create({ record: { ...RECORD, payments: { selector: '#movimientos', value: 'No disponible' } } }), ...CAJA, pay()], 'created_payments_unknown'],
    ['una ficha que no dice dónde se ven los pagos', [ALTA, create({ record: { ...RECORD, payments: undefined } }), ...CAJA, pay()], 'created_payments_unknown'],
    ['un alta sin referencia', [ALTA, create({}, { reference: undefined, requests: [{ method: 'POST', path: '/api/creditos', fields: { titular: 'Ana Prueba' } }] }), ...CAJA, pay()], 'flow_step_invalid'],
  ])('ni pregunta si el caso lleva %s', async (_name, steps, code) => {
    cases = { alta: steps };
    expect(await ask()).toMatchObject({ code });
    expect(forms).toEqual([]);
  });

  it('dice con claridad por qué no vale un identificador corto', async () => {
    cases = { alta: [ALTA, create({ format: '###' }), ...CAJA, pay()] };
    expect((await ask()).mensaje).toContain('menos de cuatro cifras');
  });

  it('retirar el permiso o cancelar entre crear y pagar deja el pago sin hacer, también al volver', async () => {
    const args = await prepare();
    bank.onCredit = () => store.revokeFlow(args.flujo);
    expect((await flow('ejecutor', args)).casos).toMatchObject([{ motivo: 'flow_not_authorized' }]);
    const again = await prepare();
    const cancel = new AbortController();
    bank.creditId = 'CR-30013';
    bank.onCredit = () => cancel.abort();
    await flow('ejecutor', again, cancel.signal).catch(() => undefined);
    bank.onCredit = () => undefined;
    expect((await flow('ejecutor', again)).casos).toMatchObject([{ motivo: 'action_already_used' }]);
    expect(bank.payments).toEqual([]);
    expect(bank.credits).toHaveLength(2);
  });

  it('lee la respuesta con cuidado: número, anidado, repetido y demasiado grande', () => {
    const read = (body: string, creates: Step = {}, status = 201) => readCreated({ ...CREATES, ...creates }, 'QAP-1', status, 'application/json', Buffer.from(body));
    expect(read('{"id":30012,"referencia":"QAP-1"}', { format: '#####' })).toEqual({ id: '30012' });
    expect(read('{"data":{"id":"CR-30012","ref":"QAP-1"}}', { idField: 'data.id', referenceField: 'data.ref' })).toEqual({ id: 'CR-30012' });
    for (const body of ['{"data":{"id":"CR-30012"},"data.id":"CR-10001","referencia":"QAP-1"}', '[]', '"CR-30012"', '{', '']) expect(read(body, { idField: 'data.id' })).toEqual({ problem: 'created_id_invalid' });
    expect(read('{"id":"CR-30012","referencia":"QAP-1"}', {}, 302)).toEqual({ problem: 'created_id_invalid' });
    expect(read(`{"id":"CR-30012","referencia":"QAP-1","x":"${'a'.repeat(300_000)}"}`)).toEqual({ problem: 'created_id_invalid' });
  });
});
