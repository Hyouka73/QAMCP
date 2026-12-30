import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

import type { ServiceTestCaseRecord } from '@qap/shared';

import type { VerifiableRuleReviewGateway } from '../client-elicitation-authorizers.js';
import { oneLine } from '../form-text.js';

import { keepDiscoveryOutOfGit } from './discovery-images.js';
import type { DiscoveryDossierView, DiscoveryRevisionRecord } from './discovery-dossier.js';
import { atomicWritePrivateFile, resolveContainedPath } from './safe-storage.js';

/** A form in the chat of the person. Nothing is returned if they did not answer it. */
export type AskPerson = (message: string, fields: Record<string, FormField>, signal?: AbortSignal) => Promise<Record<string, unknown> | undefined>;
export interface FormField { readonly type: 'string'; readonly title: string; readonly description?: string; readonly enum?: string[]; readonly maxLength?: number }

const ASKED = '.qa/observaciones/preguntado.json';
const UNKNOWN = 'No lo sé';
const PER_FORM = 8;
const OPTIONS = 8;
/** Where each kind of text is looked for. A menu repeats the name of every section, so it proves nothing about this one. */
const PLACES: ReadonlyArray<readonly [kind: string, selector: string]> = [
  ['encabezados', ':is(h1,h2,h3,h4,h5,h6,[role="heading"],legend,caption)'],
  ['columnas', ':is(th,[role="columnheader"])'],
  ['etiquetas', 'label'],
  ['botones', ':is(button,[role="button"])'],
];

const pathOf = (inventory: DiscoveryRevisionRecord, view: DiscoveryDossierView) => inventory.dossier.routes[view.route_index ?? -1]?.authorized_pathname;
const viewOf = (inventory: DiscoveryRevisionRecord, path: string) => inventory.dossier.views.find(view => pathOf(inventory, view) === path);
const quoted = (text: string) => text.replace(/["\\]/g, '\\$&');

export interface Rule { readonly text: string; readonly selector: string }
/** Texts of the screen itself that were in sight when it was explored. They are what the person may choose, never a rule by themselves. */
export function visibleTexts(inventory: DiscoveryRevisionRecord, path: string): Rule[] {
  const shown = viewOf(inventory, path)?.snapshot?.shown ?? {};
  const found: Rule[] = [];
  for (const [kind, place] of PLACES) {
    for (const { text, hidden } of shown[kind] ?? []) {
      // The person chooses what they read: a text that would reach them changed is not offered.
      if (!hidden && text.length >= 3 && text !== UNKNOWN && oneLine(text) === text && !found.some(item => item.text === text)) {
        found.push({ text, selector: `${place}:has-text("${quoted(text)}") >> visible=true >> nth=0` });
      }
    }
  }
  return found.slice(0, OPTIONS);
}

/**
 * One walk for each explored screen of the section, from its entry. They have no expected result: only the person knows it.
 * An address with a number may lead to one record, so it is left out.
 */
export function walksFromInventory(inventory: DiscoveryRevisionRecord, entry: string, title: string): Record<string, unknown>[] {
  const inside = inventory.dossier.views.flatMap(view => {
    const path = pathOf(inventory, view);
    const visited = inventory.dossier.routes[view.route_index ?? -1]?.state === 'visited';
    return path && visited && (path === entry || (entry !== '/' && path.startsWith(`${entry.replace(/\/$/, '')}/`) && !/\d/.test(path.slice(entry.length)))) ? [{ path, view }] : [];
  }).filter((item, index, all) => all.findIndex(other => other.path === item.path) === index).sort((a, b) => a.path.length - b.path.length);
  return inside.map(({ path, view }) => {
    const name = view.snapshot?.shown.encabezados?.find(item => !item.hidden)?.text ?? view.headings[0];
    return {
      title: path === entry ? `Abrir ${title}` : `Abrir ${title} y entrar en ${name ?? path.slice(entry.length).replace(/^\//, '')}`,
      steps: [{ type: 'navigate', url: entry }, ...(path === entry ? [] : [{ type: 'navigate', url: path }])],
      observation: { source_kind: inventory.dossier.mode.includes('spa') ? 'spa_dom' : 'observed_dom', route: path,
        observed_headings: view.headings.slice(0, 10), evidence_refs: view.evidence_id ? [view.evidence_id] : [] },
      inference: { rationale: 'La pantalla existe y se vio. Qué debe mostrar lo dice la persona.', proposed_flow: `Abrir ${path} y comprobar lo que indique la persona.`, proposed_by: 'qap' },
    };
  });
}

const key = (item: Pick<ServiceTestCaseRecord, 'case_id' | 'version'>) => `${item.case_id}:${item.version}`;
function askedBefore(root: string): string[] {
  const file = resolveContainedPath(root, ASKED);
  try {
    const saved = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { casos?: unknown }).casos : [];
    return Array.isArray(saved) ? saved.filter(item => typeof item === 'string') : [];
  } catch { return []; }
}

/** They are not asked again by QAP: a question without an answer would come back forever. The person may still say the rule in the chat. */
export function markAsked(root: string, cases: readonly ServiceTestCaseRecord[]): void {
  keepDiscoveryOutOfGit(root);
  atomicWritePrivateFile(resolveContainedPath(root, ASKED), JSON.stringify({ casos: [...new Set([...askedBefore(root), ...cases.map(key)])].slice(-2000) }));
}

/** Cases that wait for their rule, whose screen is known and that the person was not asked about yet. */
export function casesToAsk(root: string, cases: readonly ServiceTestCaseRecord[], inventory: DiscoveryRevisionRecord | undefined): ServiceTestCaseRecord[] {
  if (!inventory) return [];
  const asked = new Set(askedBefore(root));
  return cases.filter(item => item.oracle_status === 'missing_oracle' && item.conformity_status === 'pending_oracle' && !asked.has(key(item)) &&
    item.steps.every(step => ['navigate', 'waitFor', 'screenshot'].includes(String(step.type))) && visibleTexts(inventory, item.observation.route).length > 0);
}

export interface Answered { readonly item: ServiceTestCaseRecord; readonly rule: Rule }
/** Asks in one form what each screen has to show. An answer that was not offered is not an answer. */
export async function askRules(root: string, cases: readonly ServiceTestCaseRecord[], inventory: DiscoveryRevisionRecord, ask: AskPerson, signal?: AbortSignal):
  Promise<{ readonly answered: Answered[]; readonly unknown: ServiceTestCaseRecord[]; readonly left: number } | undefined> {
  const batch = cases.slice(0, PER_FORM);
  const fields = Object.fromEntries(batch.map((item, index) => [`caso_${index + 1}`, { type: 'string' as const, title: oneLine(`${item.title} (${item.observation.route})`),
    enum: [...visibleTexts(inventory, item.observation.route).map(rule => rule.text), UNKNOWN] }]));
  const answer = await ask([
    '¿Qué tiene que mostrar cada pantalla para que esté bien?',
    '',
    'QAP ya las vio, pero no sabe si lo que muestran es lo correcto. Elige en cada una el texto que nunca debe faltar.',
    `Lo que elijas queda como regla confirmada por ti. Con «${UNKNOWN}», el caso queda por confirmar y no cuenta como prueba.`,
  ].join('\n'), fields, signal);
  if (!answer) return undefined;
  const answered: Answered[] = [];
  const unknown: ServiceTestCaseRecord[] = [];
  for (const [index, item] of batch.entries()) {
    const rule = visibleTexts(inventory, item.observation.route).find(option => option.text === answer[`caso_${index + 1}`]);
    if (rule) answered.push({ item, rule }); else unknown.push(item);
  }
  markAsked(root, unknown);
  return { answered, unknown, left: cases.length - batch.length };
}

/** The person has just answered in their chat. It confirms exactly those rules, each one once, and nothing else. */
export function answeredGateway(answered: readonly Answered[]): VerifiableRuleReviewGateway {
  const open = new Map(answered.map(entry => [entry.item.case_id, entry]));
  return {
    isAvailable: () => true,
    review: request => {
      const scope = JSON.parse(request.context) as { case_id?: string; case_version?: number; assert_selector?: string; assert_type?: string; risk_accepted?: boolean };
      const entry = open.get(scope.case_id ?? '');
      if (!entry || scope.case_version !== entry.item.version || scope.assert_selector !== entry.rule.selector || scope.assert_type !== 'contains' ||
        scope.risk_accepted || request.proposal.description !== entry.rule.text) return Promise.resolve({ outcome: 'blocked', code: 'human_review_not_authorized' });
      open.delete(entry.item.case_id);
      const now = Date.now();
      return Promise.resolve({ outcome: 'decided', mechanism: 'client_elicitation', decision: { requestDigest: request.requestDigest, approvalId: randomUUID(), decision: 'confirm',
        presentedStatementDigest: request.statementDigest, reviewer: 'mcp_client_elicitation', decidedAt: new Date(now).toISOString(), expiresAt: new Date(now + 10 * 60_000).toISOString() } });
    },
  };
}
