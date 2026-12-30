import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { LifecycleState, ServiceTestCaseRecord } from '@qap/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DiscoveryRevisionRecord } from '../application/discovery-dossier.js';
import { currentInventory } from '../application/observe-pending.js';
import { withReadableSteps } from '../application/readable-steps.js';
import { runAction, runProfile } from '../application/ready-cases.js';
import { answeredGateway, askRules, casesToAsk, visibleTexts, walksFromInventory } from '../application/rule-questions.js';
import { caseWorkflow } from '../handlers/case-workflow.js';
import { runConversationalCaseWorkflow } from '../handlers/conversational-case-workflow.js';

vi.mock('../application/observe-pending.js', async load => ({ ...await load<object>(), currentInventory: vi.fn() }));
vi.mock('../handlers/conversational-case-workflow.js', async load => ({ ...await load<object>(), runConversationalCaseWorkflow: vi.fn() }));

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'qap-peticion-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const view = (route_index: number, shown: Record<string, { text: string; hidden?: boolean }[]>) => ({ route_index, headings: [], snapshot: { shown } });
const inventory = { dossier: { mode: 'authorized_spa', routes: [
  { authorized_pathname: '/creditos', state: 'visited' }, { authorized_pathname: '/creditos/detalle', state: 'visited' },
  { authorized_pathname: '/creditos/17', state: 'visited' }, { authorized_pathname: '/clientes', state: 'visited' }, { authorized_pathname: '/creditos/nuevo', state: 'pending' }],
views: [view(0, { encabezados: [{ text: 'Créditos' }, { text: 'Oculto', hidden: true }], columnas: [{ text: 'Folio' }], enlaces: [{ text: 'Clientes' }] }),
  view(1, { encabezados: [{ text: 'Detalle del "crédito"' }] }), view(2, { encabezados: [{ text: 'Uno' }] }), view(3, { encabezados: [{ text: 'Clientes' }] }), view(4, {})] } } as unknown as DiscoveryRevisionRecord;
const item = (case_id: string, route: string, extra = {}) => ({ case_id, version: 1, title: `Abrir ${route}`, module_key: 'creditos', oracle_status: 'missing_oracle', conformity_status: 'pending_oracle',
  observation: { route }, steps: [{ type: 'navigate', url: route }], expectation: {}, ...extra }) as unknown as ServiceTestCaseRecord;

const context = (...ids: string[]) => JSON.stringify({ action: 'approve_batch', cases: ids.map(case_id => ({ case_id, version: 1 })) });
const described = (id: string, steps: object[], title = 'Título', result = 'Resultado') => [`${id}@v1: ${title}`, result, JSON.stringify(steps)].join('\n');
const batch = (steps: object[], title?: string, result?: string) => withReadableSteps(described('TC-1', steps, title, result), context('TC-1'));

describe('de una sola petición a los casos', () => {
  it('propone un recorrido por pantalla vista, sin inventar qué debe mostrar', () => {
    const walks = walksFromInventory(inventory, '/creditos', 'Créditos');
    expect(walks.map(walk => (walk.observation as { route: string }).route)).toEqual(['/creditos', '/creditos/detalle']);
    expect(walks[1].steps).toEqual([{ type: 'navigate', url: '/creditos' }, { type: 'navigate', url: '/creditos/detalle' }]);
    expect(JSON.stringify(walks)).not.toContain('expected');
  });

  it('pregunta una sola vez, solo con textos que se vieron, y no toma por regla otra respuesta', async () => {
    expect(visibleTexts(inventory, '/creditos').map(rule => rule.text)).toEqual(['Créditos', 'Folio']);
    expect(visibleTexts(inventory, '/creditos/detalle')[0].selector).toContain('has-text("Detalle del \\"crédito\\"")');
    const cases = [item('a', '/creditos'), item('b', '/creditos/detalle'), item('c', '/creditos/nuevo'), item('d', '/creditos', { oracle_status: 'accredited' })];
    const waiting = casesToAsk(root, cases, inventory);
    expect(waiting.map(entry => entry.case_id)).toEqual(['a', 'b']);
    expect(await askRules(root, waiting, inventory, () => Promise.resolve(undefined))).toBeUndefined();
    expect(casesToAsk(root, cases, inventory)).toHaveLength(2);
    const ask = vi.fn(() => Promise.resolve({ caso_1: 'Folio', caso_2: 'Algo que nadie ofreció' }));
    const result = await askRules(root, waiting, inventory, ask);
    expect(result?.answered.map(({ item: { case_id }, rule }) => [case_id, rule.text])).toEqual([['a', 'Folio']]);
    expect(result?.unknown.map(entry => entry.case_id)).toEqual(['b']);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(casesToAsk(root, [cases[1]], inventory)).toEqual([]);
    expect(casesToAsk(root, [item('b', '/creditos/detalle', { version: 2 })], inventory)).toHaveLength(1);
  });

  it('la respuesta confirma esa regla una vez, y ninguna otra', async () => {
    const rule = visibleTexts(inventory, '/creditos')[1];
    const gateway = answeredGateway([{ item: item('a', '/creditos'), rule }]);
    const review = (scope: object = {}, description = rule.text) => gateway.review({ requestDigest: 'r', statementDigest: 's', proposal: { description },
      context: JSON.stringify({ case_id: 'a', case_version: 1, assert_selector: rule.selector, assert_type: 'contains', ...scope }) } as never);
    for (const wrong of [review({ case_id: 'b' }), review({ case_version: 2 }), review({ assert_selector: 'body' }), review({ assert_type: 'visible' }), review({ risk_accepted: true }), review({}, 'Otra')]) {
      expect(await wrong).toMatchObject({ outcome: 'blocked' });
    }
    expect(await review()).toMatchObject({ outcome: 'decided', decision: { decision: 'confirm' } });
    expect(await review()).toMatchObject({ outcome: 'blocked' });
    expect(existsSync(join(root, '.qa'))).toBe(false);
  });

  it('la ejecución nombra los casos aprobados y el único acceso; con varios, no elige', () => {
    const ready = item('a', '/creditos', { conformity_status: 'approved', confirmed_at: '2026-12-29T10:00:00Z' });
    expect(runAction(root, 'creditos', [ready, item('b', '/creditos')], 'cuenta')?.parametros).toEqual({ targetPath: root, module: 'creditos', profile: 'cuenta', case_ids: ['a'] });
    expect(runAction(root, 'creditos', [item('b', '/creditos')])).toBeUndefined();
    const access = (label: string, extra = {}) => ({ label, env_id: 'e', status: 'verified', ...extra });
    const chosen = (...profiles: object[]) => runProfile({ environment: { env_id: 'e' }, profiles } as never, {} as LifecycleState);
    expect(chosen(access('uno'), access('viejo', { status: 'revoked' }), access('otro', { env_id: 'x' }))).toBe('uno');
    expect(chosen(access('uno'), access('dos'))).toBeUndefined();
  });

  it('muestra los pasos en palabras, y tal cual lo que no sabe decir', () => {
    const text = batch([{ type: 'navigate', url: '/creditos' }, { type: 'assert', selector: 'h1', assertion_type: 'contains', expected: 'Folio' }, { type: 'click', selector: '#pagar' },
      { type: 'navigate', url: '/x', force: true }]);
    expect(text.split('\n')).toEqual(['TC-1@v1: Título', 'Resultado', '  1. abrir /creditos', '  2. comprobar que el texto de h1 contenga «Folio»', '  3. {"type":"click","selector":"#pagar"}', '  4. {"type":"navigate","url":"/x","force":true}']);
  });

  it('quien aprueba lee lo que el programa hace: una espera no promete comprobar nada', () => {
    const lines = (...steps: object[]) => batch(steps).split('\n').slice(2).map(line => line.trim());
    const wait = { type: 'waitFor', selector: '#panel' };
    expect(lines(wait, { ...wait, prior_case: 'TC-1' }, { ...wait, prior_case: 'TC-1', assertion_type: 'contains', expected: 'Saldo 0' }, { ...wait, prior_case: 'TC-1', assertion_type: 'not_visible' })).toEqual([
      '1. esperar a que se vea #panel', '2. Paso previo: esperar a que se vea #panel', '3. Paso previo: comprobar que el texto de #panel contenga «Saldo 0»', '4. Paso previo: comprobar que no se vea #panel']);
    const odd = [{ ...wait, assertion_type: 'contains', expected: 'Saldo 0' }, { ...wait, assertion_type: 'not_visible' }, { ...wait, expected: 'Saldo 0' }, { ...wait, prior_case: 'TC-1', expected: 'Saldo 0' }, { ...wait, timeout: 5 },
      { type: 'screenshot', assertion_type: 'visible' }, { type: 'assert', selector: '#a', assertion_type: 'visible', expected: 'x' }, { type: 'assert', selector: '#a', assertion_type: 'contains', expected: 'x» y también «z' },
      { type: 'assert', selector: 7 }, { type: 'navigate', url: '/a\n  2. comprobar que se vea #total' }, { type: 'assert', selector: '#a\r\n  2. comprobar que se vea #b' }];
    expect(lines(...odd)).toEqual(odd.map((step, index) => `${index + 1}. ${JSON.stringify(step)}`));
    for (const char of ['\u2028', '\u0085', '\u202e', '\u200b']) {
      const [line, ...more] = lines({ type: 'assert', selector: `#a${char}#b` });
      expect(more).toEqual([]);
      expect(line).toBe(`1. {"type":"assert","selector":"#a\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}#b"}`);
    }
  });

  it('solo traduce los pasos del caso, nunca una línea del título o del resultado', () => {
    const real = [{ type: 'navigate', url: '/creditos' }], fake = JSON.stringify([{ type: 'assert', selector: '#total' }]);
    for (const [title, result] of [['Título\n' + fake, 'Resultado'], ['Título', 'Resultado\n' + fake], ['Título', fake], ['Título\n\n' + fake + '\n', 'Resultado']]) {
      const text = batch(real, title, result);
      expect(text).toContain(fake);
      expect(text).not.toContain('comprobar');
      expect(text.endsWith('\n  1. abrir /creditos')).toBe(true);
    }
    const two = [described('TC-1', real), described('TC-2', [{ type: 'assert', selector: 'h1' }])].join('\n\n');
    expect(withReadableSteps(two, context('TC-1', 'TC-2'))).toBe('TC-1@v1: Título\nResultado\n  1. abrir /creditos\n\nTC-2@v1: Título\nResultado\n  1. comprobar que se vea h1');
    // A title that passes for the start of another case, a text that is not a batch and cases that do not match: everything stays as it was.
    const posing = [described('TC-1', real, `Título\n\nTC-2@v1: Otro\nResultado\n${fake}`), described('TC-2', real)].join('\n\n');
    for (const [text, scope] of [[posing, context('TC-1', 'TC-2')], [two, context('TC-2', 'TC-1')], [two, context('TC-1', 'TC-3')], [two, '{}'], [two, 'roto'], ['TC-1@v1: Título\nResultado\n[{roto', context('TC-1')], [fake, context('TC-1')]]) {
      expect(withReadableSteps(text, scope)).toBe(text);
    }
  });

  it('si la persona contestó y la regla no se guardó, lo dice y no vuelve a preguntar', async () => {
    const waiting = [item('a', '/creditos'), item('b', '/creditos/detalle')];
    const askPerson = vi.fn(() => Promise.resolve({ caso_1: 'Folio', caso_2: 'No lo sé' }));
    const service = { findActiveProjectByRoot: () => ({ project_id: 'p' }), listServiceCases: () => waiting };
    vi.mocked(currentInventory).mockResolvedValue(inventory);
    vi.mocked(runConversationalCaseWorkflow).mockResolvedValueOnce({ status: 'blocked', code: 'requirement_not_saved' });
    expect(await caseWorkflow(root, 'creditos', { action: 'ask_rules' }, { applicationService: service, askPerson } as never)).toMatchObject({ status: 'blocked', reglas_sin_guardar: ['Abrir /creditos'] });
    expect(await caseWorkflow(root, 'creditos', { action: 'ask_rules' }, { applicationService: service, askPerson } as never)).toMatchObject({ code: 'no_rules_to_ask' });
    expect(askPerson).toHaveBeenCalledTimes(1);
  });
});
