import type { CanExitOnboardingContext } from '@qap/engine';
import { isValidRoleName, type AuthProfileRecord, type SessionAuthConfig } from '@qap/shared';

import type { initialInventoryCoverage } from './initial-inventory.js';

type Context = CanExitOnboardingContext;
type Coverage = ReturnType<typeof initialInventoryCoverage>;

const confirmed = (source: unknown): boolean => source === 'user' || source === 'prd';

/** Actions that QAP can name on its own. The name is written by QAP and never copied from the request. */
const ACTIONS: readonly (readonly [name: string, said: RegExp])[] = [
  ['alta', /^(?:altas?|crear|crea|creacion|registrar|registra|registro|nuev[oa]s?)$/],
  ['desembolso', /^(?:desembols(?:o|os|ar|a)|dispersion(?:es)?|dispersar)$/],
  ['pago', /^(?:pagos?|pagar|paga|cobros?|cobrar|cobranza|abonos?|abonar)$/],
  ['reversa', /^(?:revers(?:a|as|o|os|ar|ion|iones)|cancelacion(?:es)?|cancelar)$/],
  ['consulta', /^(?:consult(?:a|as|ar)|revisar|revisa|ver)$/],
];
/** Words that ask for nothing by themselves, so leaving them out hides nothing from the person. */
const FILLER = new Set(('a al con de del desde el en hasta la las lo los para por que se si su sus un una y e o the and of to quiero quisiera necesito puedes prueba pruebas ' +
  'probar pruebalo test testea flujo flujos completo completa completos completas todo toda todos todas modulo modulos seccion secciones sistema pantalla pantallas favor').split(' '));

const words = (text: string): string[] => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * What QAP recognizes in the request. The request may carry a password written in any way, so its words never leave this
 * function: the answer has only names of QAP and whether something was left out.
 */
export function readRequest(request: string, sections: readonly string[]): { readonly actions: string[]; readonly unrecognized: boolean } {
  const said = words(request);
  const known = new Set(sections.flatMap(words));
  const matches = (word: string) => ACTIONS.filter(([, pattern]) => pattern.test(word)).map(([name]) => name);
  return {
    actions: [...new Set(said.flatMap(matches))],
    unrecognized: said.some(word => !FILLER.has(word) && !known.has(word) && !matches(word).length),
  };
}

/** Takes the request out of the arguments of the call, so no log, check or handler sees it. */
export function takePlanRequest(params: { arguments?: Record<string, unknown> }): string | undefined {
  const asked = params.arguments?.desde_inventario;
  if (typeof asked !== 'object' || asked === null || Array.isArray(asked)) return undefined;
  const { peticion, modulos } = asked as { peticion?: unknown; modulos?: unknown };
  params.arguments = { ...params.arguments, desde_inventario: Array.isArray(modulos) ? { modulos: modulos.filter(item => typeof item === 'string') } : {} };
  return typeof peticion === 'string' ? peticion : '';
}

/** Nothing was asked: it is blank, or it is the example of the suggested step. */
export const isEmptyRequest = (request: string): boolean => !/\p{L}{2}/u.test(request) || /^\s*<[^>]*>\s*$/.test(request) || request.includes('lo que pidió la persona');

export interface InventoryPlan {
  readonly context: Context;
  readonly modules: { module: string; path: string; priority: 'high' | 'medium' }[];
  readonly auth: SessionAuthConfig;
}

/**
 * The person asked for one thing and QAP already looked at the system. What they did not say is written as inferred, so it is
 * enough to start and never counts as confirmed. The words of the request are never kept.
 */
export function planFromInventory(input: {
  readonly request: string;
  readonly coverage: Pick<Coverage, 'candidate_modules'>;
  readonly context: Context;
  readonly profile?: Pick<AuthProfileRecord, 'label' | 'role_name' | 'login_mode'>;
  readonly only?: readonly string[];
  /** Where the exploration started. */
  readonly entry?: string;
}): InventoryPlan | { readonly missing: number } {
  const { coverage, profile, only } = input;
  const available = coverage.candidate_modules.map(module => ({ module: module.key, path: module.path }));
  const missing = only?.filter(name => !available.some(item => item.module === name || item.path === name)) ?? [];
  // Only how many: a name that is not a section may be anything that was in the request.
  if (missing.length) return { missing: missing.length };
  // The entry was read to find the sections. It is a module of its own only when there is nothing else.
  const sections = available.filter(item => item.path !== '/' && item.path !== input.entry);
  const chosen = only?.length ? [...new Set(only.map(name => available.find(item => item.module === name || item.path === name)!))] : sections.length ? sections : available;
  const modules = chosen.map((item, index) => ({ ...item, priority: index < 3 ? 'high' as const : 'medium' as const }));

  const context: Context = { ...input.context };
  if (!confirmed(context.objective_source)) {
    const { actions, unrecognized } = readRequest(input.request, available.map(item => item.module));
    const tail = (actions.length ? `. Acciones: ${actions.join(', ')}` : '') + (unrecognized ? '. Hay una parte de la petición que no entendí' : '');
    context.objective = `Probar estas secciones, en este orden: ${modules.map(item => item.module).join(', ')}`.slice(0, 500 - tail.length) + tail;
    context.objective_source = 'inferred';
  }
  if (!context.roles?.some(role => confirmed(role.source))) {
    const name = [profile?.role_name, profile?.label].find(value => value && isValidRoleName(value)) ?? 'usuario';
    context.roles = [{ name, source: 'inferred' }];
  }
  if (!context.critical_flows?.some(flow => confirmed(flow.source))) {
    context.critical_flows = modules.map(item => ({ name: item.module, source: 'inferred' as const }));
  }
  if (!confirmed(context.source_of_truth?.source)) {
    context.source_of_truth = { ...context.source_of_truth, type: context.source_of_truth?.type ?? 'none', declared: false, source: 'inferred' };
  }
  return { context, modules, auth: profile
    ? { required: true, source: 'inferred', method: profile.login_mode === 'handoff' ? 'handoff' : 'credentials', roles: [profile.role_name ?? profile.label], profile: profile.label }
    : { required: false, source: 'inferred' } };
}

/** What QAP took from the system and from the request. It is told together at the end, not asked on the way. */
export function pendingConfirmations(context?: Context | null, auth?: Pick<SessionAuthConfig, 'required' | 'source'> | null) {
  const pending: { tema: string; supuse: string }[] = [];
  if (context?.objective && context.objective_source === 'inferred') pending.push({ tema: 'objetivo', supuse: context.objective });
  const roles = context?.roles?.filter(role => role.source === 'inferred').map(role => role.name) ?? [];
  if (roles.length) pending.push({ tema: 'roles', supuse: roles.join(', ') });
  const flows = context?.critical_flows?.filter(flow => flow.source === 'inferred').map(flow => flow.name) ?? [];
  if (flows.length) pending.push({ tema: 'flujos importantes', supuse: flows.join(', ') });
  if (context?.source_of_truth?.source === 'inferred' && !context.source_of_truth.declared) {
    pending.push({ tema: 'reglas del negocio', supuse: 'No hay un documento que diga qué debe pasar. Lo observado describe cómo funciona hoy, no si está bien.' });
  }
  if (auth?.required === false && auth.source === 'inferred') pending.push({ tema: 'acceso', supuse: 'El sistema no pidió iniciar sesión.' });
  return pending;
}

/** Gaps that only say "nobody confirmed it". */
export const withoutConfirmationGaps = <T extends { campo: string; motivo: string }>(gaps: readonly T[]): T[] =>
  gaps.filter(gap => gap.motivo !== 'sin confirmar' && gap.campo !== 'source_of_truth' && gap.campo !== 'session.auth.source');
