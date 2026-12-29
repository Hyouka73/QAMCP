import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { LifecycleState, ServiceTestCaseRecord } from '@qap/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DiscoveryRevisionRecord } from '../application/discovery-dossier.js';
import { withReadableSteps } from '../application/readable-steps.js';
import { runAction, runProfile } from '../application/ready-cases.js';
import { answeredGateway, askRules, casesToAsk, visibleTexts, walksFromInventory } from '../application/rule-questions.js';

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
    const text = withReadableSteps(`Pasos:\n${JSON.stringify([{ type: 'navigate', url: '/creditos' }, { type: 'assert', selector: 'h1', assertion_type: 'contains', expected: 'Folio' }, { type: 'click', selector: '#pagar' },
      { type: 'navigate', url: '/x', force: true }])}\n[{roto`);
    expect(text.split('\n')).toEqual(['Pasos:', '  1. abrir /creditos', '  2. comprobar que se lea «Folio» en h1', '  3. {"type":"click","selector":"#pagar"}', '  4. {"type":"navigate","url":"/x","force":true}', '[{roto']);
  });
});
