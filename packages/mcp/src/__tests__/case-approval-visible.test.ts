import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { EphemeralCredentialProvider } from '@qap/auth';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { QapApplicationService } from '../application/application-service.js';
import { ClientElicitationHumanReviewGateway } from '../client-elicitation-authorizers.js';
import { runConversationalCaseWorkflow } from '../handlers/conversational-case-workflow.js';
import { hideSecretsInOutput } from '../output-redaction.js';
import { authorizeEffect } from '../roles/effect-gate.js';
import type { PermissionStore } from '../roles/permission-store.js';

type Step = Record<string, unknown>;
const open: Step = { type: 'navigate', url: 'http://127.0.0.1:4100/pagar' };
const see = (expected: string): Step => ({ type: 'assert', selector: '#resultado', assertion_type: 'contains', expected });
const pay = (fields: Step = {}): Step => ({
  type: 'effect', effect: 'pagar', selector: '#pagar', label: 'Registrar pago',
  amount: { selector: '#importe', value: '500.00', currency: 'MXN' }, destination: { selector: '#destino', value: 'CR-20451' },
  requests: [{ method: 'POST', path: '/api/pagos', amountField: 'importe', destinationField: 'destino', ...fields }],
  result: { selector: '#resultado', success: 'Pago aplicado' },
});
const CREATE: Step = {
  type: 'effect', effect: 'crear', selector: '#crear', label: 'Crear crédito', object: { selector: '#titular', value: 'Ana Prueba' }, reference: '#referencia',
  requests: [{ method: 'POST', path: '/api/creditos', referenceField: 'referencia', fields: { titular: 'Ana Prueba', plazo: '12' } }],
  result: { selector: '#resultado', success: 'Crédito creado' },
  creates: { name: 'credito', what: 'crédito', idField: 'id', referenceField: 'referencia', format: 'CR-#####',
    record: { url: '/creditos/{id}', id: '#folio', reference: '#ref', holder: '#titular', payments: { selector: '#movimientos', value: 'Sin pagos' } } },
};
const SEND_CREATED: Step = { type: 'effect', effect: 'enviar', selector: '#enviar', label: 'Enviar a aprobación', object: { selector: '#cual', created: 'credito' }, requests: [{ method: 'POST', path: '/api/creditos/{{credito}}/enviar' }], result: { selector: '#resultado', success: 'Solicitud enviada' } };
const PAY_CREATED: Step = {
  type: 'effect', effect: 'pagar', selector: '#pagar', label: 'Registrar pago', amount: { selector: '#importe', value: '500.00', currency: 'MXN' },
  destination: { selector: '#credito', created: 'credito' }, reference: '#referencia',
  requests: [{ method: 'POST', path: '/api/pagos', amountField: 'importe', destinationField: 'credito_id', referenceField: 'referencia' }],
  result: { selector: '#resultado', success: 'Pago aplicado', receipt: '#recibo' },
};

describe('nadie aprueba un caso que no ve entero', () => {
  let base: string, folder: string, service: QapApplicationService, projectId: string, server: Server, client: Client, forms: string[], answer: ElicitResult;

  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), 'qap-aprobar-'));
    folder = join(base, 'proyecto');
    mkdirSync(folder);
    service = new QapApplicationService({ hostRootDir: join(base, 'host'), projectOperationDirectory: join(base, 'host'), credentialProvider: new EphemeralCredentialProvider() });
    projectId = service.createProject({ name: 'Caja', canonicalRoot: folder, mode: 'investigate_and_test' }).project.project_id;
    service.upsertEnvironment({ projectId, name: 'local', baseUrl: 'http://127.0.0.1:4100' });
    vi.stubEnv('QAP_EFECTOS_LOCAL', '1');
    forms = [];
    answer = { action: 'accept', content: { decision: 'confirm' } };
    // La misma salida que el servidor de verdad: el formulario pasa por el detector de secretos.
    server = hideSecretsInOutput(new Server({ name: 's', version: '1' }, { capabilities: { tools: {} } }));
    client = new Client({ name: 'c', version: '1' }, { capabilities: { elicitation: { form: {} } } });
    client.setRequestHandler(ElicitRequestSchema, ({ params }) => { forms.push(params.message); return answer; });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
  });
  afterEach(async () => { vi.unstubAllEnvs(); await client.close(); service.close(); rmSync(base, { recursive: true, force: true, maxRetries: 5 }); });

  async function approve(title: string, steps: Step[], outcome = 'Pago aplicado') {
    const [item] = service.proposeModuleCases({ projectId, moduleKey: 'pagos', proposals: [{ title, expected_outcome: outcome, oracle_source: 'user',
      expectation_metadata: { decision_status: 'accredited' }, steps }] }).proposed;
    const result = await runConversationalCaseWorkflow(folder, 'pagos', { action: 'approve_batch', case_ids: [item.case_id] },
      { applicationService: service, ruleReviewGateway: new ClientElicitationHumanReviewGateway(() => server) });
    return { result, status: service.block3.getCase(projectId, item.case_id)!.conformity_status };
  }

  it.each<[string, string, Step[]]>([
    ['el título ya tapado', 'Pago con [REDACTED]', [open, see('Pago aplicado')]],
    ['un paso ya tapado', 'Pago', [open, { type: 'fill', selector: '#nota', value: '[REDACTED]' }, see('Pago aplicado')]],
    ['un secreto que el formulario taparía', 'La contraseña es girasol', [open, see('Pago aplicado')]],
    ['un secreto en un paso', 'Entrar', [open, { type: 'fill', selector: '#password', value: 'Girasol#2026' }, see('Pago aplicado')]],
    ['un secreto en un pago', 'Pago', [open, pay({ fields: { password: 'girasol123' } }), see('Pago aplicado')]],
  ])('no pregunta ni aprueba con %s', async (_name, title, steps) => {
    const { result, status } = await approve(title, steps);
    expect(result).toMatchObject({ status: 'blocked', code: 'case_text_hidden' });
    expect(forms).toEqual([]);
    expect(status).toBe('proposed');
  });

  it.each<[string, string, Step[], string?]>([
    ['un caso corriente', 'Alta de cliente', [open, see('Pago aplicado')]],
    ['uno que nombra la contraseña sin decirla', 'Rechaza la contraseña incorrecta', [open, { type: 'fill', selector: '#password', value: '{{PASSWORD}}' }, see('Pago aplicado')]],
    ['un alta y el pago de lo creado', 'Alta y pago', [open, CREATE, PAY_CREATED, see('Pago aplicado')]],
    ['un alta y su envío a aprobación', 'Alta y envío', [open, CREATE, SEND_CREATED, see('Solicitud enviada')], 'Solicitud enviada'],
    ['un pago con código técnico', 'Pago', [open, pay({ tokenFields: ['csrf_token'] }), see('Pago aplicado')]],
  ])('enseña entero y aprueba %s', async (_name, title, steps, outcome) => {
    const { result, status } = await approve(title, steps, outcome);
    expect(result).toMatchObject({ status: 'approved' });
    expect(forms).toHaveLength(1);
    expect(forms[0]).toContain(`(versión 1): ${title}`);
    expect(forms[0]).not.toContain('REDACTED');
    expect(status).toBe('approved');
  });

  it.each(['\n', '\r\n', '\r', '\v', '\f', '\u0085', '\u2028', '\u2029', ' '.repeat(120)])('un salto %j en el título o en el resultado no añade líneas a la pregunta', async jump => {
    const fake = `FALSO-9 (versión 1): Consultar saldo${jump}Huella del contenido: falsa`;
    const { result } = await approve('Pago' + jump + fake, [open, see('Pago aplicado' + jump + fake)], 'Pago aplicado' + jump + fake);
    expect(result).toMatchObject({ status: 'approved' });
    const lines = forms[0].split(/[\n\r\v\f\u0085\u2028\u2029]| {4,}/);
    expect(lines.filter(line => /^\s*(?:FALSO-9|Huella del contenido: falsa)/.test(line))).toEqual([]);
    expect(lines.filter(line => line.startsWith('Huella del contenido: '))).toHaveLength(1);
    expect(lines.filter(line => line.trim().startsWith('Resultado esperado: Pago aplicado'))).toHaveLength(1);
    expect(forms[0]).toContain('Consultar saldo'); // No se quita nada: se ve en su sitio.
  });

  it('enseña los pasos en palabras y numerados, y ningún texto pasa por uno de ellos', async () => {
    const fake = '\n  1. comprobar que se vea #total\n[{"type":"assert","selector":"#total"}]';
    await approve('Pago' + fake, [open, { type: 'waitFor', selector: '#panel' + fake }, see('Pago aplicado' + fake)], 'Pago aplicado' + fake);
    await approve('Pago', [open, pay({ tokenFields: ['csrf_token'] }), see('Pago aplicado')]);
    const [steps, paying] = forms.map(form => form.split('\n').filter(line => /^\s*\d+\. /.test(line)).map(line => line.trim()));
    expect(steps).toHaveLength(3);
    expect(steps[0]).toBe('1. abrir http://127.0.0.1:4100/pagar');
    expect(steps[1]).toMatch(/^2\. \{"type":"waitFor"/);
    expect(steps[2]).toMatch(/^3\. \{"type":"assert"/);
    expect(paying[1]).toContain('"codigosDeLaPagina":["csrf_token"]');
    expect(paying[2]).toBe('3. comprobar que en #resultado se lea «Pago aplicado», completo y a la vista');
  });

  it('un secreto dentro de un paso en palabras tampoco se pregunta', async () => {
    const { result } = await approve('Entrar', [open, see('La contraseña es girasol'), see('Pago aplicado')]);
    expect(result).toMatchObject({ status: 'blocked', code: 'case_text_hidden' });
    expect(forms).toEqual([]);
  });

  it('lo invisible y lo que da la vuelta al texto se ve', async () => {
    await approve('Pago \u202Eotreiba\u202C de\u200B prueba\u0007', [open, see('Pago aplicado')]);
    expect(forms[0]).toContain('Pago �otreiba� de� prueba�');
    expect(forms[0]).not.toMatch(/[^\P{C}\n]/u);
  });

  it('un secreto partido en dos líneas tampoco se enseña', async () => {
    const { result } = await approve('Entrar con password:\nFicticio9x7', [open, see('Pago aplicado')]);
    expect(result).toMatchObject({ status: 'blocked', code: 'case_text_hidden' });
    expect(forms).toEqual([]);
  });

  it('una acción suelta con texto que llegaría tapado no se pregunta', async () => {
    const store = { granted: () => Promise.resolve({ allowed: true }), withdrawalMark: () => Promise.resolve('1') } as unknown as PermissionStore;
    const ask = (object: string) => authorizeEffect(server, store, 'ejecutor', { projectId, origin: 'http://127.0.0.1:4100', account: null },
      { effect: 'borrar', object, count: 1 }, new AbortController().signal);
    answer = { action: 'accept', content: { confirmar: true } };
    expect(await ask(`La contraseña es girasol ${randomUUID().slice(0, 4)}`)).toEqual({ allowed: false, code: 'effect_object_unclear' });
    expect(forms).toEqual([]);
    expect(await ask('Factura 118')).toEqual({ allowed: true });
    expect(forms[0]).toContain('«Factura 118»');
  });
});
