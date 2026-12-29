import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { FileSystemStorage } from '@qap/knowledge';
import { normalizeSlug } from '@qap/shared';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import type { McpInvocationContext } from '../dispatcher.js';
import { binding, result, type StateDependencies } from '../handlers/state-services.js';

import type { QapApplicationService } from './application-service.js';
import { keepDiscoveryOutOfGit } from './discovery-images.js';
import type { DiscoveryDossierView, DiscoveryRevisionRecord } from './discovery-dossier.js';
import { inventoryName, selectInitialInventory } from './initial-inventory.js';

type ServiceCase = ReturnType<QapApplicationService['listServiceCases']>[number];

/** What was seen of one address in this visit. Its texts already went through the sanitizer of the dossier. */
export interface RevisitedPage { readonly path: string; readonly opened: boolean; readonly reason?: string; readonly view?: DiscoveryDossierView }
export type Revisit = (args: Record<string, unknown>, context: McpInvocationContext, paths: readonly string[]) =>
  Promise<{ readonly answer: CallToolResult; readonly pages?: readonly RevisitedPage[] }>;

/** None of these is a verdict: they compare the page of today with the one that was explored. */
type Seen = 'sigue_igual' | 'cambian_cantidades' | 'cambio' | 'no_se_pudo_comparar' | 'no_se_pudo_ver';
interface ObservedCase {
  readonly case_id: string; readonly version: number; readonly titulo: string; readonly direccion: string; readonly estado: Seen;
  readonly pasos: readonly { readonly paso: string; readonly resultado: string }[];
  readonly ya_no_hay?: readonly string[]; readonly ahora_hay?: readonly string[]; readonly motivo?: string;
}

const FOLDER = '.qa/observaciones';
const READS = new Set(['navigate', 'waitFor', 'screenshot', 'capture']);
export const OBSERVED_NOTICE = 'Observado, por confirmar: QAP vio la pantalla y la comparó con la que ya conocía. ' +
  'Sin una regla que diga qué debe pasar, no cuenta como prueba aprobada ni como fallida.';

const ROLES: Record<string, string> = { button: 'botón', link: 'enlace', textbox: 'campo de texto', combobox: 'lista de opciones', checkbox: 'casilla',
  radio: 'opción', tab: 'pestaña', menuitem: 'opción de menú', dialog: 'ventana' };
const TAGS: Record<string, string> = { a: 'enlace', button: 'botón', select: 'lista de opciones', textarea: 'campo de texto', form: 'formulario', dialog: 'ventana' };
const INPUTS: Record<string, string> = { text: 'campo de texto', submit: 'botón', button: 'botón', reset: 'botón', checkbox: 'casilla', radio: 'opción',
  search: 'campo de búsqueda', date: 'campo de fecha', number: 'campo de número', password: 'campo de contraseña', email: 'campo de correo', file: 'campo de archivo' };

const REASONS: Record<string, string> = {
  not_explored: 'La sección no está entre las que QAP ya exploró.',
  has_actions: 'El caso tiene pasos que escriben o pulsan algo. Aquí solo se mira.',
  not_opened: 'La página no abrió.',
  not_loaded: 'La página no terminó de cargar.',
  nothing_to_compare: 'No se anotó ningún elemento con el que comparar.',
  cut: 'La página es muy larga y no se leyó entera.',
};

/** The inventory in use, chosen the same way as when the plan was made. */
export async function currentInventory(root: string, deps: StateDependencies): Promise<DiscoveryRevisionRecord | undefined> {
  const service = deps.applicationService;
  const project = service?.findActiveProjectByRoot(root);
  const bound = binding(root, deps);
  if (!service || !project || !bound || !deps.provisionalInventory || bound.moduleBindings?.length) return undefined;
  const snapshot = service.resumeProject(project.project_id, { readOnly: true });
  const policy = await bound.store.get(bound.applicationId, 'environment', bound.environmentId);
  if (!policy || !snapshot.environment || snapshot.environment.is_production) return undefined;
  const tenant = service.validateTenantScope(project.project_id);
  return selectInitialInventory(service.listLatestDiscoveryRevisionsByScope(project.project_id), snapshot.environment.env_id,
    policy.revision, tenant.ok ? tenant.tenant_id ?? null : null, undefined, snapshot.profiles);
}

const wasVisited = (inventory: DiscoveryRevisionRecord, path: string): boolean =>
  inventory.dossier.routes.some(route => route.state === 'visited' && route.authorized_pathname === path);

const isPending = (item: ServiceCase): boolean => item.oracle_status === 'missing_oracle' && item.conformity_status === 'pending_oracle';

/** Versions already looked at. A record gives no permission and no verdict, so an unreadable one is only ignored. */
function observedVersions(root: string): Set<string> {
  const folder = join(root, FOLDER);
  const seen = new Set<string>();
  if (!existsSync(folder)) return seen;
  for (const name of readdirSync(folder).filter(file => file.endsWith('.json'))) {
    try {
      const record = JSON.parse(readFileSync(join(folder, name), 'utf-8')) as { casos?: { case_id?: unknown; version?: unknown }[] };
      for (const item of record.casos ?? []) seen.add(`${String(item.case_id)}:${String(item.version)}`);
    } catch { /* Not a record of QAP. */ }
  }
  return seen;
}

/** Pending cases that can be looked at now and nobody has looked at yet. */
export function unobservedCases(root: string, cases: readonly ServiceCase[], inventory: DiscoveryRevisionRecord | undefined): ServiceCase[] {
  if (!inventory) return [];
  const seen = observedVersions(root);
  return cases.filter(item => isPending(item) && wasVisited(inventory, item.observation.route) && !seen.has(`${item.case_id}:${item.version}`));
}

/** The dossier keeps what each element is, not its text, so this tells what kinds of elements there are and how many. */
function elements(view: DiscoveryDossierView): Map<string, number> {
  const found = new Map<string, number>();
  const add = (name: string) => found.set(name, (found.get(name) ?? 0) + 1);
  for (const heading of view.headings) add(`título «${heading}»`);
  for (const control of view.controls.filter(item => item.visibility !== 'hidden')) {
    const role = control.role && control.role !== control.tag ? ROLES[control.role] : undefined;
    const name = role ?? (control.tag === 'input' ? INPUTS[control.input_type ?? 'text'] ?? 'campo' : TAGS[control.tag] ?? 'otro elemento');
    add(control.label ? `${name} «${control.label}»` : name);
  }
  return found;
}

function compare(item: ServiceCase, inventory: DiscoveryRevisionRecord, pages: readonly RevisitedPage[]): ObservedCase {
  const path = item.observation.route;
  const base = { case_id: item.case_id, version: item.version, titulo: item.title, direccion: path };
  const unseen = (estado: Seen, reason: string, detail?: string): ObservedCase => ({ ...base, estado,
    pasos: [{ paso: `Abrir ${path}`, resultado: reason === 'has_actions' || reason === 'not_explored' ? 'no se hizo' : 'no se pudo ver' }],
    motivo: REASONS[reason] + (detail ? ` (${detail})` : '') });
  if (item.steps.some(step => !READS.has(String(step.type)))) return unseen('no_se_pudo_ver', 'has_actions');
  if (!wasVisited(inventory, path)) return unseen('no_se_pudo_ver', 'not_explored');
  const page = pages.find(entry => entry.path === path);
  if (!page?.opened) return unseen('no_se_pudo_ver', 'not_opened', page?.reason);
  if (!page.view || page.view.state === 'loading_or_script_dependent') return unseen('no_se_pudo_comparar', 'not_loaded');
  const known = inventory.dossier.views.find(view => inventory.dossier.routes[view.route_index ?? -1]?.authorized_pathname === path);
  const before = known ? elements(known) : new Map<string, number>();
  const now = elements(page.view);
  const seen = [{ paso: `Abrir ${path}`, resultado: 'se vio' }];
  if (!before.size && !now.size) return { ...unseen('no_se_pudo_comparar', 'nothing_to_compare'), pasos: seen };
  const names = [...new Set([...before.keys(), ...now.keys()])];
  const gone = names.filter(name => !now.has(name));
  const added = names.filter(name => !before.has(name));
  const pasos = [...seen, ...names.map(name => ({ paso: `Comparar: ${name}`, resultado: `antes ${before.get(name) ?? 0}, ahora ${now.get(name) ?? 0}` }))];
  // What seems gone or new may be in the part that was not read.
  if ((known?.truncated || page.view.truncated) && (gone.length || added.length)) return { ...unseen('no_se_pudo_comparar', 'cut'), pasos };
  const estado: Seen = gone.length || added.length ? 'cambio' : names.some(name => before.get(name) !== now.get(name)) ? 'cambian_cantidades' : 'sigue_igual';
  return { ...base, estado, pasos, ...(gone.length ? { ya_no_hay: gone } : {}), ...(added.length ? { ahora_hay: added } : {}) };
}

/** Looks again at the sections of the cases that have no business rule. Same permission and limits as exploring: it only opens and reads. */
export async function observePendingCases(root: string, moduleName: string, deps: StateDependencies, revisit: Revisit,
  context: McpInvocationContext): Promise<CallToolResult> {
  const service = deps.applicationService;
  const project = service?.findActiveProjectByRoot(root);
  const blocked = (code: string, message: string, tool = 'qap_status') => result({ status: 'blocked', code, module: moduleName, message,
    desbloquear_con: { tool, descripcion: message } }, true);
  if (!service || !project) return blocked('execution_project_required', 'Abre o retoma el proyecto antes de observar sus casos.', 'qap_start');
  const snapshot = service.resumeProject(project.project_id, { readOnly: true });
  const module = snapshot.modules.find(item => item.key === moduleName || item.title === moduleName || item.key === normalizeSlug(moduleName));
  if (!module) return blocked('module_not_found', `El módulo '${moduleName}' no está en el proyecto.`);
  const inventory = await currentInventory(root, deps);
  const origin = snapshot.environment?.base_url;
  if (!inventory || !origin) return blocked('initial_inventory_required', 'Explora primero la entrada y las secciones que pide la persona.');
  const cases = service.listServiceCases(project.project_id, module.key).filter(isPending);
  if (!cases.length) return blocked('no_pending_cases', 'No hay casos sin regla de negocio en este módulo.');

  const paths = [...new Set(cases.filter(item => item.steps.every(step => READS.has(String(step.type))) && wasVisited(inventory, item.observation.route))
    .map(item => item.observation.route))];
  const profile = snapshot.profiles.find(item => item.profile_id === inventory.profile_id);
  const startedAt = new Date().toISOString();
  let pages: readonly RevisitedPage[] = [];
  if (paths.length) {
    const visit = await revisit({ targetPath: root, name: inventoryName, path: new URL(inventory.dossier.target_pathname, origin).href,
      ...(profile ? { profile: profile.label } : {}), ...(inventory.tenant_id ? { tenant_id: inventory.tenant_id } : {}) }, context, paths);
    // Without access, permission or browser nothing was looked at, so nothing is recorded.
    if (!visit.pages) return visit.answer;
    pages = visit.pages;
  }
  const casos = cases.map(item => compare(item, inventory, pages));
  const id = `obs_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const registro = `${FOLDER}/${id}.json`;
  keepDiscoveryOutOfGit(root);
  await new FileSystemStorage({ rootDir: root }).writeJson(registro, { _version: '1', id, modulo: module.key, inicio: startedAt,
    fin: new Date().toISOString(), estado: 'observado_por_confirmar', aviso: OBSERVED_NOTICE, casos });
  return result({ status: 'completed', code: 'observed_to_confirm', functional_verdict: 'indeterminate', module: module.key, registro,
    aviso: OBSERVED_NOTICE, casos: casos.map(item => ({ ...item, version: undefined })),
    siguiente_accion: { tipo: 'trabajo', tool: 'qap_status', descripcion: 'Continúa con lo que falta del plan.', parametros: { targetPath: root } } });
}
