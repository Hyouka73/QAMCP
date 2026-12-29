import { isAuthPath, normalizeSlug, type AuthProfileRecord } from '@qap/shared';

import { unopenedMenu, type DiscoveryDossierCanonical, type DiscoveryRevisionRecord } from './discovery-dossier.js';

export const inventoryName = 'inventario-provisional';

export function initialInventoryTaskId(projectId: string, environmentId: string): string {
  return `task-initial-inventory-${projectId}-${environmentId}`;
}
const maxRoutes = 256;
const maxRelations = 2048;

export function mergeInitialInventory(
  batch: DiscoveryDossierCanonical,
  previous?: DiscoveryDossierCanonical,
  selectionDone = false,
): DiscoveryDossierCanonical {
  const routes: DiscoveryDossierCanonical['routes'][number][] = [];
  const routeSlots = new Map<string, number>();
  const views = new Map<number, DiscoveryDossierCanonical['views'][number]>();
  const relations = new Map<string, NonNullable<DiscoveryDossierCanonical['relations']>[number]>();
  let truncated = previous?.inventory?.truncated ?? false;
  const restricted = batch.routes.filter(route => !route.authorized_pathname || route.authorized_pathname === '/[REDACTED]').length;
  for (const dossier of previous ? [previous, batch] : [batch]) {
    const slots = dossier.routes.map(route => {
      const path = route.authorized_pathname;
      if (!path || path === '/[REDACTED]') return -1;
      const index = routeSlots.get(path);
      if (index !== undefined) {
        const prior = routes[index];
        // What the menu calls a section and why it was chosen outlive its visit.
        const kept = { link_name: route.link_name ?? prior.link_name, link_place: route.link_place ?? prior.link_place,
          chosen_because: route.chosen_because ?? prior.chosen_because };
        const known = Object.fromEntries(Object.entries(kept).filter(([, value]) => value !== undefined));
        // A rediscovered link does not replace an earlier inspection or denial.
        if (route.state !== 'candidate' || (prior.state === 'candidate' && route.resumable)) routes[index] = { ...route, ...known };
        else routes[index] = { ...prior, ...known };
        return index;
      }
      if (routes.length >= maxRoutes) { truncated = true; return -1; }
      routeSlots.set(path, routes.length);
      return routes.push(route) - 1;
    });
    for (const view of dossier.views) {
      const index = slots[view.route_index ?? -1];
      if (index === undefined || index < 0) continue;
      views.set(index, { ...view, route_index: index,
        links: view.links?.map(link => ({ ...link, target_route_index: slots[link.target_route_index] ?? -1 })) });
    }
    for (const relation of dossier.relations ?? []) {
      const from = slots[relation.from_route_index];
      const to = slots[relation.to_route_index];
      if (from === undefined || to === undefined || from < 0 || to < 0) continue;
      const key = `${from}:${to}:${relation.kind}`;
      if (relations.size >= maxRelations && !relations.has(key)) { truncated = true; continue; }
      relations.set(key, { from_route_index: from, to_route_index: to, kind: relation.kind });
    }
  }
  const sourceRefs = new Map((previous?.source_refs ?? []).map(ref => [ref.ref_id, ref]));
  for (const ref of batch.source_refs) sourceRefs.set(ref.ref_id, ref);
  const groups = new Map<string, string[]>();
  for (const route of routes) {
    if (route.state !== 'visited' || !route.authorized_pathname || isAuthPath(route.authorized_pathname)) continue;
    const key = normalizeSlug(route.authorized_pathname.split('/').filter(Boolean)[0] ?? 'inicio');
    const paths = groups.get(key) ?? [];
    paths.push(route.authorized_pathname);
    groups.set(key, paths);
  }
  const blocked = new Map<string, { method: string; address: string; reason: string; count: number; page?: string; shape?: string }>();
  for (const { items } of [previous?.inventory?.blocked_requests, batch.inventory?.blocked_requests].flatMap(item => item ?? [])) {
    for (const item of items) {
      const key = [item.method, item.address, item.reason, item.page, item.shape].join(' ');
      if (blocked.has(key) || blocked.size < 240) blocked.set(key, { ...item, count: item.count + (blocked.get(key)?.count ?? 0) });
    }
  }
  const blockedTotal = (previous?.inventory?.blocked_requests?.total ?? 0) + (batch.inventory?.blocked_requests?.total ?? 0);
  // A section that was just opened may lead to its own screens. They are offered once, when they appear; a number may be a record.
  const before = new Set(previous?.routes.map(route => route.authorized_pathname));
  const opened = previous ? batch.routes.flatMap(route => route.state === 'visited' && route.authorized_pathname && route.authorized_pathname !== '/' &&
    previous.routes.some(prior => prior.authorized_pathname === route.authorized_pathname && prior.state === 'candidate') ? [route.authorized_pathname.replace(/\/$/, '')] : []) : [];
  const foundInside = routes.some(route => isChoosable(route) && !before.has(route.authorized_pathname) &&
    opened.some(path => route.authorized_pathname!.startsWith(path + '/') && !/\d/.test(route.authorized_pathname!.slice(path.length))));
  const inventory = { truncated,
    ...(blockedTotal ? { blocked_requests: { total: blockedTotal, items: [...blocked.values()] } } : {}),
    ...((previous?.inventory?.selection_done || selectionDone) && !foundInside ? { selection_done: true } : {}),
    restricted_routes: Math.max(previous?.inventory?.restricted_routes ?? 0, restricted),
    modules: [...groups].map(([key, paths]) => ({ key, paths, status: 'inferred' as const })) };
  const consolidated = { ...batch, routes, relations: [...relations.values()],
    views: [...views.entries()].filter(([index, view]) => routes[index].view_id === view.view_id).map(([, view]) => view),
    source_refs: [...sourceRefs.values()].slice(-maxRoutes * 4),
    inventory, limitations: [...new Set([...(previous?.limitations ?? []), ...batch.limitations])],
    route_counts: {
      visited: routes.filter(route => route.state === 'visited').length,
      candidate: routes.filter(route => route.state === 'candidate').length,
      blocked: routes.filter(route => route.state === 'blocked').length,
    } };
  const coverage = initialInventoryCoverage(consolidated);
  return { ...consolidated, acquisition_status: coverage.state === 'READY' ? 'completed'
    : coverage.state === 'PARTIAL_READY' ? 'partial' : 'blocked' };
}

type DossierRoute = DiscoveryDossierCanonical['routes'][number];

/** A noted link that the person's request may choose. The filter did not see an action in it, and that is all it says. */
export const isChoosable = (route: DossierRoute): boolean => route.state === 'candidate' && !route.resumable &&
  route.reason === 'OBSERVED_LINK_NOT_VISITED' && Boolean(route.link_place && route.authorized_pathname && route.authorized_pathname !== '/[REDACTED]');

const isExcluded = (route: DossierRoute): boolean => route.state === 'blocked' && /_LINK_NOT_VISITED$/.test(route.reason ?? '') &&
  Boolean(route.authorized_pathname);

const maxListedLinks = 80;
const listed = (route: DossierRoute) => ({ ...(route.link_name ? { nombre: route.link_name } : {}), direccion: route.authorized_pathname!,
  ...(route.link_place ? { lugar: route.link_place } : {}) });

export function hasLoginWall(dossier?: DiscoveryDossierCanonical): boolean {
  return Boolean(dossier?.gaps.some(gap => gap.code === 'auth_required') ||
    dossier?.routes.some(route => route.reason === 'AUTH_REQUIRED') ||
    (dossier?.scope.profile_id === null && dossier.relations?.some(relation =>
      relation.kind === 'http_redirect' && isAuthPath(dossier.routes[relation.to_route_index]?.authorized_pathname ?? ''))));
}

export function initialInventoryCoverage(dossier?: DiscoveryDossierCanonical) {
  const routes = dossier?.routes ?? [];
  const inspected = new Set(dossier?.views.filter(view => view.evidence_id).map(view => view.view_id));
  const visited = routes.filter(route => route.state === 'visited' && route.view_id && inspected.has(route.view_id) &&
    !isAuthPath(route.authorized_pathname ?? '')).length;
  const authRequired = hasLoginWall(dossier);
  const pending = routes.filter(route => route.state === 'candidate' && route.resumable).length;
  const choosable = routes.filter(isChoosable);
  const excluded = routes.filter(isExcluded);
  const choicePending = !authRequired && visited > 0 && choosable.length > 0 && !dossier?.inventory?.selection_done;
  const unopened = dossier && unopenedMenu(dossier);
  const incomplete = Boolean(dossier?.inventory?.truncated || unopened?.total || dossier?.inventory?.restricted_routes ||
    routes.some(route => route.state !== 'visited' && route.state !== 'redirected') ||
    dossier?.views.some(view => view.truncated || view.state === 'loading_or_script_dependent') ||
    dossier?.limitations.some(limitation => limitation === 'INVENTORY_RESOURCE_OUTSIDE_ALLOWLIST' || limitation === 'INVENTORY_PAGE_CODE_NOT_RUN' ||
      limitation === 'INVENTORY_API_OUTSIDE_ALLOWLIST'));
  return {
    state: authRequired || !visited ? 'BLOCKED' as const : incomplete ? 'PARTIAL_READY' as const : 'READY' as const,
    can_scope: !authRequired && visited > 0 && pending === 0 && !choicePending,
    choice_pending: choicePending,
    ...(choosable.length ? { enlaces_anotados: choosable.slice(0, maxListedLinks).map(listed), enlaces_anotados_total: choosable.length } : {}),
    ...(excluded.length ? { enlaces_descartados: excluded.slice(0, maxListedLinks).map(route => ({ ...listed(route), motivo: route.reason })),
      enlaces_descartados_total: excluded.length,
      aviso_descartados: 'Son secciones que QAP no vio: su nombre se parece al de una acción, aunque puede que solo sean un listado o un reporte. Dilo así al contar lo explorado.' } : {}),
    ...(unopened?.total ? { menu_sin_abrir: unopened.items.slice(0, maxListedLinks).map(item => ({ nombre: item.name, motivo: item.kind,
      ...(item.action ? { parece_accion: true } : {}) })), menu_sin_abrir_total: unopened.total } : {}),
    ...(dossier?.inventory?.blocked_requests ? { peticiones_sin_datos: dossier.inventory.blocked_requests.items.slice(0, 40).map(item => ({
      tipo: item.method, direccion: item.address, motivo: item.reason, veces: item.count,
      ...(item.page ? { seccion: item.page } : {}), ...(item.shape ? { forma: item.shape } : {}) })), peticiones_sin_datos_total: dossier.inventory.blocked_requests.total } : {}),
    ...(dossier?.views.some(view => view.snapshot) ? { secciones_vistas: dossier.views.filter(view => view.snapshot).map(view => ({
      direccion: routes[view.route_index ?? -1]?.authorized_pathname, imagen: Boolean(view.snapshot?.image) })) } : {}),
    ...(unopened?.notice ? { aviso_cobertura: unopened.notice } : {}),
    auth_required: authRequired,
    resumable_routes: pending,
    inspected_routes: visited,
    candidate_routes: routes.filter(route => route.state === 'candidate').length,
    blocked_routes: routes.filter(route => route.state === 'blocked').length,
    unavailable_routes: routes.filter(route => route.state === 'unavailable' || route.state === 'inconclusive').length,
    restricted_routes: dossier?.inventory?.restricted_routes ?? 0,
    truncated: dossier?.inventory?.truncated ?? false,
    candidate_modules: dossier?.inventory?.modules?.flatMap(module => {
      const path = module.paths.find(candidate => !isAuthPath(candidate));
      return path ? [{ key: module.key, path, status: module.status }] : [];
    }) ?? [],
  };
}

export function selectInitialInventory(
  revisions: readonly DiscoveryRevisionRecord[], environmentId: string, environmentRevision: number,
  tenantId: string | null, profileId?: string | null,
  profiles?: readonly AuthProfileRecord[],
): DiscoveryRevisionRecord | undefined {
  const scoped = revisions.filter(revision => revision.dossier.inventory &&
    revision.environment_id === environmentId &&
    revision.dossier.scope.inventory_environment_revision === environmentRevision &&
    revision.tenant_id === tenantId && (revision.profile_id === null || !profiles ||
      profiles.some(profile => profile.profile_id === revision.profile_id && (profile.role_name ?? null) === revision.role &&
        profile.status !== 'revoked')));
  if (profileId !== undefined) return scoped.find(revision => revision.profile_id === profileId);
  return scoped.find(revision => revision.profile_id !== null &&
    initialInventoryCoverage(revision.dossier).inspected_routes > 0) ??
    scoped.find(revision => revision.profile_id === null) ?? scoped[0];
}
