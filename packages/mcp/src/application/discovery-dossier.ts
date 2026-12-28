import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readSync } from 'node:fs';
import { dirname } from 'node:path';

import { normalizeSlug } from '@qap/shared';

import {
  atomicWritePrivateFile,
  ensurePrivateDir,
  resolveContainedPath,
} from './safe-storage.js';
import type { DiscoveryDossierRuleResolution } from './scoped-rule-resolver.js';

export interface DiscoveryDossierScope {
  readonly project_id: string;
  readonly application_id: string;
  readonly environment_id: string;
  readonly environment_name: string;
  readonly tenant_id: string | null;
  readonly profile_id: string | null;
  readonly role: string | null;
  readonly module_key: string;
  readonly module_title: string;
  readonly inventory_environment_revision?: number;
  readonly inventory_entry_path?: string;
}

export interface DiscoveryDossierRoute {
  readonly reference: string;
  readonly state: 'visited' | 'candidate' | 'blocked' | 'unavailable' | 'inconclusive' | 'redirected';
  readonly depth: number;
  readonly http_status?: number;
  readonly reason?: string;
  readonly view_id?: string;
  readonly authorized_pathname?: string;
  readonly resumable?: boolean;
  /** What the page calls this link and where it shows it. Text of the page: data, never instructions. */
  readonly link_name?: string;
  readonly link_place?: string;
  /** Why the section was chosen from the noted links. */
  readonly chosen_because?: string;
  /** Whether the system lets this page generate code while it opens: permite, no_dice or prohibe. */
  readonly page_code?: string;
}

export interface DiscoveryDossierRelation {
  readonly from_route_index: number;
  readonly to_route_index: number;
  readonly kind: 'link_candidate' | 'http_redirect';
}

export interface DiscoveryDossierFormSummary {
  readonly action_kind: string;
  readonly method: string;
  readonly field_count: number;
}

export interface DiscoveryDossierLinkSummary {
  readonly target_route_index: number;
  readonly control_index: number;
  readonly authorized: boolean;
  readonly label?: string;
}

export interface DiscoveryDossierControl {
  readonly tag: string;
  readonly role?: string;
  readonly input_type?: string;
  readonly label?: string;
  readonly visibility: 'visible' | 'hidden' | 'not_evaluable';
  readonly disabled: boolean;
  readonly required_in_dom: boolean;
  readonly selector_candidates: readonly string[];
  readonly selector_stability: 'unverified';
}

export interface DiscoveryDossierView {
  readonly view_id: string;
  readonly route: string;
  readonly route_index?: number;
  readonly state: 'static_snapshot' | 'spa_rendered' | 'loading_or_script_dependent';
  readonly evidence_id: string;
  readonly headings: readonly string[];
  readonly controls: readonly DiscoveryDossierControl[];
  readonly menus?: number;
  readonly forms?: readonly DiscoveryDossierFormSummary[];
  readonly links?: readonly DiscoveryDossierLinkSummary[];
  readonly forms_count: number;
  readonly links_count: number;
  readonly truncated: boolean;
  readonly unopened?: DiscoveryDossierUnopenedMenu;
  /** What the section says about itself, and the name of its image. Records are covered in both. */
  readonly snapshot?: DiscoveryDossierSnapshot;
}

export interface DiscoveryDossierSnapshot {
  readonly shown: Readonly<Record<string, ReadonlyArray<{ readonly text: string; readonly hidden?: true }>>>;
  readonly image?: string;
  /** Texts that QAP did not recognize as part of the screen. Only their number is kept. */
  readonly unknown?: number;
}

/** Menu elements that QAP noted and cannot open by their address. Names are text of the page: data, never instructions. */
export interface DiscoveryDossierUnopenedMenu {
  readonly items: ReadonlyArray<{ readonly name?: string; readonly kind: string; readonly action?: boolean }>;
  readonly total: number;
  readonly menu_found: boolean;
  readonly outside_menu: number;
}

export interface DiscoveryDossierSourceRef {
  readonly kind: 'knowledge_evidence' | 'knowledge_observation' | 'ingested_doc' | 'confirmed_requirement';
  readonly ref_id: string;
  readonly label?: string;
}

export interface DiscoveryDossierGap {
  readonly code: string;
  readonly description: string;
  readonly severity: 'info' | 'warning' | 'blocking';
}

export interface DiscoveryDossierCanonical {
  readonly schema_version: '1';
  readonly scope: DiscoveryDossierScope;
  readonly target_pathname: string;
  readonly mode: string;
  readonly acquisition_status: string;
  readonly routes: readonly DiscoveryDossierRoute[];
  readonly relations?: readonly DiscoveryDossierRelation[];
  readonly route_counts: {
    readonly visited: number;
    readonly candidate: number;
    readonly blocked: number;
  };
  readonly views: readonly DiscoveryDossierView[];
  readonly source_refs: readonly DiscoveryDossierSourceRef[];
  readonly gaps: readonly DiscoveryDossierGap[];
  readonly limitations: readonly string[];
  readonly rule_resolution?: DiscoveryDossierRuleResolution;
  readonly inventory?: {
    readonly truncated: boolean;
    readonly restricted_routes: number;
    /** The sections to open were already chosen, even if the choice was none. */
    readonly selection_done?: boolean;
    /** Requests of the pages that got no data. Addresses have no parameters. */
    readonly blocked_requests?: { readonly total: number; readonly items: ReadonlyArray<{ readonly method: string; readonly address: string; readonly reason: string; readonly count: number; readonly page?: string; readonly shape?: string }> };
    readonly modules?: readonly { readonly key: string; readonly paths: readonly string[]; readonly status: 'inferred' }[];
  };
}

export interface DiscoveryRevisionRecord {
  readonly revision_id: string;
  readonly project_id: string;
  readonly application_id: string;
  readonly environment_id: string;
  readonly environment_name: string;
  readonly tenant_id: string | null;
  readonly profile_id: string | null;
  readonly role: string | null;
  readonly module_key: string;
  readonly module_title: string;
  readonly target_url: string;
  readonly execution_id: string;
  readonly inventory_id: string | null;
  readonly content_hash: string;
  readonly scope_hash: string;
  readonly dossier: DiscoveryDossierCanonical;
  readonly created_at: string;
}

const SENSITIVE_TEXT_PATTERN =
  /(?:cookie|set-cookie|localstorage|sessionstorage|authorization\s*:|bearer\s+[a-z0-9._-]+|basic\s+[a-z0-9+/=]+|password\s*[:=]|passwd\s*[:=]|secret\s*[:=]|token\s*[:=]|api[_-]?key\s*[:=]|session[_-]?id\s*[:=]|eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,})/i;
const RAW_URL_PATTERN = /https?:\/\/[^\s"'<>()]+/gi;

export function sanitizeDossierText(value: unknown, maxLen = 160): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return undefined;
  if (SENSITIVE_TEXT_PATTERN.test(trimmed)) return '[REDACTED]';
  const withoutUrls = trimmed.replace(RAW_URL_PATTERN, '[REDACTED_URL]');
  return withoutUrls.length > maxLen ? `${withoutUrls.slice(0, maxLen - 1)}…` : withoutUrls;
}

export function sanitizeTargetPathname(targetUrl: string): string {
  try {
    const parsed = new URL(targetUrl);
    const pathname = parsed.pathname || '/';
    return SENSITIVE_TEXT_PATTERN.test(pathname) ? '/[REDACTED]' : pathname;
  } catch {
    if (targetUrl.startsWith('/') && !targetUrl.includes('?') && !targetUrl.includes('#')) {
      return SENSITIVE_TEXT_PATTERN.test(targetUrl) ? '/[REDACTED]' : targetUrl;
    }
    return '/';
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function computeScopeHash(scope: DiscoveryDossierScope): string {
  const canonicalScope = {
    project_id: scope.project_id,
    application_id: scope.application_id,
    environment_id: scope.environment_id,
    environment_name: scope.environment_name,
    tenant_id: scope.tenant_id,
    profile_id: scope.profile_id,
    role: scope.role,
    module_key: normalizeSlug(scope.module_key),
    ...(scope.inventory_environment_revision !== undefined ? {
      inventory_environment_revision: scope.inventory_environment_revision,
      inventory_entry_path: scope.inventory_entry_path,
    } : {}),
  };
  return createHash('sha256').update(stableJson(canonicalScope), 'utf8').digest('hex');
}

export function computeDossierContentHash(dossier: DiscoveryDossierCanonical): string {
  // Exclude per-execution opaque HMAC/UUID identifiers (view_id, evidence_id, route ref, observation ref)
  // while preserving route slot structure, authorized pathnames, relations, links, menus, forms, and DOM details.
  const viewIndexById = new Map<string, number>();
  dossier.views.forEach((v, idx) => {
    viewIndexById.set(v.view_id, idx);
  });

  const normalized = {
    schema_version: dossier.schema_version,
    scope: {
      project_id: dossier.scope.project_id,
      application_id: dossier.scope.application_id,
      environment_id: dossier.scope.environment_id,
      environment_name: dossier.scope.environment_name,
      tenant_id: dossier.scope.tenant_id,
      profile_id: dossier.scope.profile_id,
      role: dossier.scope.role,
      module_key: normalizeSlug(dossier.scope.module_key),
    },
    target_pathname: dossier.target_pathname,
    ...(dossier.inventory ? { inventory: dossier.inventory } : {}),
    mode: dossier.mode,
    acquisition_status: dossier.acquisition_status,
    routes: dossier.routes.map((r) => ({
      state: r.state,
      depth: r.depth,
      http_status: r.http_status,
      reason: r.reason,
      authorized_pathname: r.authorized_pathname,
      ...(r.resumable ? { resumable: true } : {}),
      ...(r.link_name ? { link_name: r.link_name } : {}),
      ...(r.link_place ? { link_place: r.link_place } : {}),
      ...(r.chosen_because ? { chosen_because: r.chosen_because } : {}),
      ...(r.page_code ? { page_code: r.page_code } : {}),
      view_index: r.view_id ? (viewIndexById.get(r.view_id) ?? -1) : -1,
    })),
    relations: dossier.relations ?? [],
    route_counts: dossier.route_counts,
    views: dossier.views.map((v) => ({
      route_index: v.route_index ?? -1,
      state: v.state,
      headings: v.headings,
      controls: v.controls,
      menus: v.menus ?? 0,
      forms: v.forms ?? [],
      links: v.links ?? [],
      forms_count: v.forms_count,
      links_count: v.links_count,
      truncated: v.truncated,
      ...(v.unopened ? { unopened: v.unopened } : {}),
      ...(v.snapshot ? { snapshot: v.snapshot } : {}),
    })),
    ingested_docs: dossier.source_refs.filter((s) => s.kind === 'ingested_doc' || s.kind === 'confirmed_requirement'),
    gaps: dossier.gaps,
    limitations: dossier.limitations,
    rule_resolution: dossier.rule_resolution
      ? {
          precedence_policy: dossier.rule_resolution.precedence_policy,
          legacy_compatibility_policy: dossier.rule_resolution.legacy_compatibility_policy,
          decisions: dossier.rule_resolution.decisions,
          ambiguities: dossier.rule_resolution.ambiguities,
          excluded_sources: dossier.rule_resolution.excluded_sources,
          observed_evidence_notes: dossier.rule_resolution.observed_evidence_notes
            .map((obs) => ({
              view_index: viewIndexById.get(obs.view_id) ?? -1,
              state: obs.state,
              controls_count: obs.controls_count,
              forms_count: obs.forms_count,
              authority: obs.authority,
            }))
            .sort((a, b) => a.view_index - b.view_index),
          summary: dossier.rule_resolution.summary,
        }
      : null,
  };
  return createHash('sha256').update(stableJson(normalized), 'utf8').digest('hex');
}

export function buildDiscoveryRevisionId(scopeHash: string, contentHash: string): string {
  const digest = createHash('sha256').update(`${scopeHash}:${contentHash}`, 'utf8').digest('hex');
  return `drev-${digest.slice(0, 12)}`;
}

export function buildPublishedModuleDocRelativeToIndex(
  revision: Pick<DiscoveryRevisionRecord, 'module_key' | 'scope_hash'>,
): string {
  const safeMod = normalizeSlug(revision.module_key) || 'modulo';
  const scopeTag = revision.scope_hash.replace(/[^a-f0-9]/gi, '').slice(0, 8) || 'default';
  return `modules/${safeMod}--${scopeTag}.md`;
}

export function buildPublishedModuleDocRepoPath(
  revision: Pick<DiscoveryRevisionRecord, 'module_key' | 'scope_hash'>,
): string {
  return `.qa/discovery/${buildPublishedModuleDocRelativeToIndex(revision)}`;
}

const SHOWN_KINDS: Readonly<Record<string, string>> = { encabezados: 'Títulos', pestanas: 'Pestañas', columnas: 'Columnas', etiquetas: 'Campos', campos: 'Ayuda de los campos', botones: 'Botones' };

/** Folder of the images of a document, next to it. */
export const imageFolder = (revision: Pick<DiscoveryRevisionRecord, 'module_key' | 'scope_hash'>): string =>
  buildPublishedModuleDocRelativeToIndex(revision).replace(/^modules\//, 'imagenes/').replace(/\.md$/, '');

const PAGE_CODE: Readonly<Record<string, string>> = { permite: 'El sistema lo permite', no_dice: 'El sistema no dice nada', prohibe: 'El sistema lo prohíbe' };

const UNVISITED_LINK_REASONS: Readonly<Record<string, string>> = {
  ACTION_LINK_NOT_VISITED: 'Sin visitar: su dirección o su nombre sugiere una acción',
  FORM_LINK_NOT_VISITED: 'Sin visitar: parece abrir un formulario de alta o edición',
  UNCLEAR_LINK_NOT_VISITED: 'Sin visitar: no queda claro qué hace',
  OBSERVED_LINK_NOT_VISITED: 'Anotado sin visitar',
  PAGE_CODE_FORBIDDEN: 'Sin ver: el propio sistema no permite el código que esta página genera al abrirse',
  PAGE_LEFT_BY_BLOCKED_NAVIGATION: 'Sin ver: la página abrió otra dirección o una descarga por su cuenta y QAP lo impidió',
};

export const BLOCKED_REASONS: Readonly<Record<string, string>> = {
  puede_cambiar_datos: 'Puede cambiar datos',
  otro_dominio: 'Va a otro dominio',
  parece_accion: 'Su dirección sugiere una acción',
  conexion_permanente: 'Es una conexión permanente',
  redireccion: 'El sistema la envió a otra dirección',
  sin_permiso: 'La cuenta no tiene permiso',
  limite: 'Superó el límite de tamaño o de cantidad',
  sin_respuesta: 'El sistema no respondió bien',
};

export const UNOPENED_KINDS: Readonly<Record<string, string>> = {
  sin_direccion: 'Solo funciona con JavaScript',
  desplegable: 'Despliega un submenú con JavaScript',
  direccion_interna: 'Cambia de pantalla dentro de la misma página',
  con_parametros: 'Su dirección lleva parámetros',
  otro_sitio: 'Lleva a otro sitio',
  no_publicable: 'Su dirección puede identificar un registro o una acción',
};

/** What the exploration saw in the menus and could not open, so that a short visit never looks like a complete one. */
export function unopenedMenu(dossier: DiscoveryDossierCanonical) {
  const items = new Map<string, DiscoveryDossierUnopenedMenu['items'][number]>();
  let unnamed = 0; // The same menu is on every page, so elements without a name cannot be added up.
  let uncounted = 0;
  let outside = 0;
  let menuFound = false;
  let observed = false;
  for (const { unopened } of dossier.views) {
    if (!unopened) continue;
    observed = true;
    menuFound ||= unopened.menu_found;
    outside = Math.max(outside, unopened.outside_menu);
    uncounted = Math.max(uncounted, unopened.total - unopened.items.length);
    unnamed = Math.max(unnamed, unopened.items.filter(item => !item.name).length);
    for (const item of unopened.items) if (item.name) items.set(item.kind + ':' + item.name, item);
  }
  const total = items.size + unnamed + uncounted;
  const dataBlocked = dossier.limitations.includes('INVENTORY_RESOURCE_OUTSIDE_ALLOWLIST') || dossier.limitations.includes('INVENTORY_API_OUTSIDE_ALLOWLIST');
  const notice = !observed ? '' : [
    total ? `La exploración no está completa: ${total === 1 ? 'hay 1 elemento del menú que QAP no pudo' : `hay ${total} elementos del menú que QAP no pudo`} abrir.` : '',
    !menuFound ? 'QAP no reconoció ningún menú en las páginas que leyó.' : '',
    outside ? `Fuera del menú, una misma página llega a tener ${outside} ${outside === 1 ? 'botón o elemento parecido' : 'botones o elementos parecidos'} que QAP no pulsó.` : '',
    dataBlocked ? `Las páginas pidieron datos que no llegaron${dossier.inventory?.blocked_requests ? ` (${dossier.inventory.blocked_requests.total} peticiones)` : ''}, así que puede faltar parte de su menú o de su contenido.` : '',
    dossier.limitations.includes('INVENTORY_PAGE_CODE_NOT_RUN') ? 'Parte de las páginas no llegó a mostrarse: su código genera más código al abrirse y el propio sistema no lo permite. Lo que falte ahí no se vio.' : '',
  ].filter(Boolean).join(' ');
  return { items: [...items.values()], total, unnamed: unnamed + uncounted, outside, menuFound, dataBlocked, notice };
}

export function renderModuleDossierMarkdown(revision: DiscoveryRevisionRecord): string {
  const { dossier } = revision;
  const { scope } = dossier;
  const lines: string[] = [
    `# Expediente de Discovery: ${sanitizeDossierText(scope.module_title, 120) ?? scope.module_key} (\`${scope.module_key}\`)`,
    '',
    `- **Revisión:** \`${revision.revision_id}\``,
    `- **Fecha de captura:** ${revision.created_at}`,
    `- **Estado de adquisición:** \`${dossier.acquisition_status}\` (modo: \`${dossier.mode}\`)`,
    `- **Ruta objetivo:** \`${dossier.target_pathname}\``,
    '',
    '## Alcance',
    '',
    `- **Proyecto:** \`${scope.project_id}\` (App: \`${scope.application_id}\`)`,
    `- **Entorno:** \`${scope.environment_name}\` (\`${scope.environment_id}\`)`,
    `- **Tenant:** ${scope.tenant_id ? `\`${scope.tenant_id}\`` : '_no especificado_'}`,
    `- **Perfil / Rol:** ${scope.profile_id ? `\`${scope.profile_id}\`` : '_anónimo_'} / ${scope.role ? `\`${scope.role}\`` : '_sin rol_'}`,
    '',
    '## Rutas observadas',
    '',
    `- Visitadas: ${dossier.route_counts.visited} | Candidatas: ${dossier.route_counts.candidate} | Bloqueadas: ${dossier.route_counts.blocked}`,
    '',
  ];

  if (dossier.routes.length === 0) {
    lines.push('_No se registraron rutas._', '');
  } else {
    lines.push('| Referencia | Ruta autorizada | Estado | Profundidad | HTTP | Motivo |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const r of dossier.routes) {
      const safeRef = sanitizeDossierText(r.reference, 120) ?? '-';
      const safePath = r.authorized_pathname ? `\`${r.authorized_pathname}\`` : '_opaca_';
      const safeReason = r.reason ? (UNVISITED_LINK_REASONS[r.reason] ?? sanitizeDossierText(r.reason, 80) ?? '-') : '-';
      lines.push(
        `| \`${safeRef}\` | ${safePath} | \`${r.state}\` | ${r.depth} | ${r.http_status ?? '-'} | ${safeReason} |`,
      );
    }
    lines.push('');
  }

  const named = dossier.routes.filter(r => r.authorized_pathname && (r.link_name || r.link_place || r.chosen_because));
  if (dossier.inventory && named.length) {
    const cell = (value: string | undefined, max: number) => (sanitizeDossierText(value, max) ?? '-').replace(/[|\\`<>[\]]/g, ' ');
    lines.push('## Enlaces anotados', '', 'QAP anota los enlaces antes de abrirlos y visita solo las secciones elegidas.', '',
      '| Nombre | Dirección | Lugar | Estado | Por qué |', '| --- | --- | --- | --- | --- |');
    for (const r of named) {
      const why = r.chosen_because ? `Elegida: ${cell(r.chosen_because, 200)}` : r.reason ? UNVISITED_LINK_REASONS[r.reason] ?? cell(r.reason, 80) : '-';
      lines.push(`| ${cell(r.link_name, 120)} | \`${r.authorized_pathname}\` | ${(r.link_place ?? '-').replace('_', ' ')} | \`${r.state}\` | ${why} |`);
    }
    lines.push('');
  }

  const pictured = dossier.views.filter(v => v.snapshot);
  if (dossier.inventory && pictured.length) {
    const cell = (value: string) => (sanitizeDossierText(value, 90) ?? '').replace(/[|\\`<>[\]]/g, ' ');
    lines.push('## Cómo es cada sección', '', 'QAP anota lo que la pantalla dice de sí misma y tapa lo demás: registros, valores e imágenes. Lo marcado como oculto está en ventanas o pestañas que QAP no abrió.', '');
    for (const v of pictured) {
      const path = dossier.routes[v.route_index ?? -1]?.authorized_pathname;
      lines.push('### ' + (path ? '\u0060' + path + '\u0060' : 'Sección'), '');
      for (const [kind, title] of Object.entries(SHOWN_KINDS)) {
        const items = v.snapshot!.shown[kind]?.map(item => cell(item.text) + (item.hidden ? ' (oculto)' : '')) ?? [];
        if (items.length) lines.push(`- **${title}:** ${items.join(' · ')}`);
      }
      if (v.snapshot!.unknown) lines.push(`- **Textos tapados porque podrían ser datos:** ${v.snapshot!.unknown}`);
      lines.push('', v.snapshot!.image ? `![Pantalla con los datos tapados](../${imageFolder(revision)}/${v.snapshot!.image})` : '_Sin imagen: QAP no pudo comprobar que todos los datos quedaran tapados._', '');
    }
  }

  if (dossier.inventory) {
    const unopened = unopenedMenu(dossier);
    if (unopened.notice) {
      const cell = (value: string | undefined) => (sanitizeDossierText(value, 120) ?? '_sin nombre_').replace(/[|\\`<>[\]]/g, ' ');
      lines.push('## Lo que no se pudo abrir', '', unopened.notice, '');
      if (unopened.items.length) lines.push('| Elemento del menú | Por qué |', '| --- | --- |',
        ...unopened.items.map(item => `| ${cell(item.name)} | ${UNOPENED_KINDS[item.kind] ?? '-'}${item.action ? '. Parece una acción' : ''} |`), '');
    }
    const requests = dossier.inventory.blocked_requests;
    if (requests) {
      lines.push('## Datos que QAP no dejó pasar', '', `Las páginas hicieron ${requests.total} peticiones que no recibieron datos, así que parte de su contenido puede faltar.`, '',
        'La forma son nombres de campo y tipos. QAP no guarda los valores.', '',
        '| Sección | Tipo | Dirección | Forma | Por qué | Veces |', '| --- | --- | --- | --- | --- | --- |',
        ...requests.items.map(item => `| ${item.page ? `\`${item.page.replace(/[|`]/g, '')}\`` : '-'} | ${item.method === '?' ? '-' : item.method} | \`${item.address.replace(/[|`]/g, '')}\` | ${item.shape ? `\`${item.shape.replace(/[|`]/g, '')}\`` : '-'} | ${BLOCKED_REASONS[item.reason] ?? '-'} | ${item.count} |`), '');
    }
    const coded = Object.entries(PAGE_CODE).map(([key, text]) => ({ text, paths: dossier.routes.filter(r => r.page_code === key && r.authorized_pathname).map(r => '\u0060' + r.authorized_pathname + '\u0060') }))
      .filter(item => item.paths.length);
    if (coded.length) lines.push('## Código que las páginas generan al abrirse', '', ...coded.map(item => `- ${item.text}: ${item.paths.join(', ')}`), '');
    lines.push('## Agrupaciones funcionales candidatas', '');
    for (const module of dossier.inventory.modules ?? []) {
      lines.push(`- \u0060${module.key}\u0060 (inferido) · ${module.paths.map(path => '\u0060' + path + '\u0060').join(', ')}`);
    }
    lines.push('', 'Configuración efectiva y dependencias de negocio pendientes de acreditación.', '');
  }

  lines.push('## Vistas y controles observados', '');
  if (dossier.views.length === 0) {
    lines.push('_No se observaron vistas renderizadas._', '');
  } else {
    for (const v of dossier.views) {
      lines.push(`### Vista \`${v.view_id}\` (\`${v.state}\`)`);
      lines.push('');
      lines.push(`- **Ruta ref:** \`${v.route}\` | **Evidencia:** \`${v.evidence_id}\` | **Formularios:** ${v.forms_count} | **Enlaces:** ${v.links_count}${v.truncated ? ' (truncada)' : ''}`);
      if (v.headings.length > 0) {
        lines.push(`- **Encabezados observados:** ${v.headings.map((h) => `\`${sanitizeDossierText(h, 120) ?? '-'}\``).join(', ')}`);
      }
      if (v.controls.length > 0) {
        lines.push('');
        lines.push('| Tag | Rol | Tipo | Etiqueta | Visibilidad | Selectores candidatos |');
        lines.push('| --- | --- | --- | --- | --- | --- |');
        for (const c of v.controls) {
          const selectors = c.selector_candidates
            .slice(0, 2)
            .map((s) => `\`${sanitizeDossierText(s, 100) ?? '[REDACTED]'}\``)
            .join(', ') || '-';
          lines.push(
            `| \`${c.tag}\` | ${c.role ?? '-'} | ${c.input_type ?? '-'} | ${c.label ? (sanitizeDossierText(c.label, 80) ?? '-') : '-'} | \`${c.visibility}\` | ${selectors} |`,
          );
        }
      }
      lines.push('');
    }
  }

  lines.push('## Fuentes y referencias', '');
  if (dossier.source_refs.length === 0) {
    lines.push('_Sin referencias de fuente registradas._', '');
  } else {
    for (const src of dossier.source_refs) {
      const safeLabel = src.label ? sanitizeDossierText(src.label, 120) : undefined;
      lines.push(`- \`${src.kind}\`: \`${src.ref_id}\`${safeLabel ? ` — ${safeLabel}` : ''}`);
    }
    lines.push('');
  }

  lines.push('## Reglas de negocio por alcance, decisiones y ambigüedades', '');
  if (!dossier.rule_resolution) {
    lines.push('_Sin resolución estructurada de reglas por alcance en esta revisión._', '');
  } else {
    const rr = dossier.rule_resolution;
    lines.push('### Precedencia y compatibilidad', '');
    for (const step of rr.precedence_policy) {
      lines.push(`- ${sanitizeDossierText(step, 240) ?? step}`);
    }
    lines.push(`- **Compatibilidad legacy/general:** ${sanitizeDossierText(rr.legacy_compatibility_policy, 240) ?? rr.legacy_compatibility_policy}`);
    lines.push('');

    lines.push('### Decisiones sobre expectativas de negocio', '');
    if (rr.decisions.length === 0) {
      lines.push('_No se encontraron reglas de negocio aplicables para este alcance; ninguna expectativa ha sido acreditada._', '');
    } else {
      lines.push('| Rule Key | Ruta | Decisión | Expectativa | Fuente | Versión | Coincidencia | Detalle |');
      lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
      for (const dec of rr.decisions) {
        const expText = dec.expected_outcome
          ? sanitizeDossierText(dec.expected_outcome, 120) ?? '-'
          : '_Pendiente (sin oráculo)_';
        const srcText = dec.source_ref
          ? `\`${dec.source_kind ?? '-'}\`: \`${sanitizeDossierText(dec.source_ref, 80) ?? dec.source_ref}\` (\`${dec.source_id ?? '-'}\`)`
          : dec.candidates.map((c) => `\`${sanitizeDossierText(c.source_ref, 60) ?? c.source_ref}\` (\`${c.source_version}\`)`).join('; ') || '-';
        const verText = dec.source_version ? `\`${sanitizeDossierText(dec.source_version, 40) ?? dec.source_version}\`` : '-';
        const scopeText = dec.scope_match ? `\`${dec.scope_match}\`` : '-';
        const reasonText = sanitizeDossierText(dec.decision_reason, 180) ?? dec.decision_status;
        lines.push(
          `| \`${dec.rule_key}\` | \`${dec.route_pathname}\` | \`${dec.decision_status}\` | ${expText} | ${srcText} | ${verText} | ${scopeText} | ${reasonText} |`,
        );
      }
      lines.push('');
    }

    lines.push('### Ambigüedades y expectativas pendientes', '');
    if (rr.ambiguities.length === 0) {
      lines.push('_Sin contradicciones ni ambigüedades pendientes._', '');
    } else {
      for (const amb of rr.ambiguities) {
        lines.push(`- **[${amb.severity.toUpperCase()}] \`${amb.code}\` (\`${amb.rule_key}\` @ \`${amb.route_pathname}\`):** ${sanitizeDossierText(amb.message, 240) ?? amb.message}`);
        lines.push(`  - Pregunta QA: ${sanitizeDossierText(amb.question, 220) ?? amb.question}`);
        for (const c of amb.candidates) {
          lines.push(`  - Candidata: \`${c.source_kind}\` \`${sanitizeDossierText(c.source_ref, 80) ?? c.source_ref}\` (v\`${c.source_version}\`, \`${c.authority_status}\`, \`${c.scope_match}\`) -> "${sanitizeDossierText(c.expected_outcome, 120) ?? c.expected_outcome}"`);
        }
      }
      lines.push('');
    }

    lines.push('### Fuentes excluidas o reemplazadas', '');
    if (rr.excluded_sources.length === 0) {
      lines.push('_No hay fuentes excluidas para este alcance._', '');
    } else {
      for (const ex of rr.excluded_sources.slice(0, 30)) {
        lines.push(
          `- \`${ex.reason}\` — \`${sanitizeDossierText(ex.source_ref, 100) ?? ex.source_ref}\`${ex.source_version ? ` (v\`${ex.source_version}\`)` : ''}${ex.rule_key ? ` [\`${ex.rule_key}\`]` : ''}: ${sanitizeDossierText(ex.detail, 180) ?? ex.detail}`,
        );
      }
      lines.push('');
    }

    if (rr.observed_evidence_notes.length > 0) {
      lines.push('### Evidencia DOM descriptiva (observed_only)', '');
      for (const obs of rr.observed_evidence_notes) {
        lines.push(`- Vista \`${obs.view_id}\` (\`${obs.state}\`, evidencia \`${obs.evidence_id}\`): ${sanitizeDossierText(obs.note, 200) ?? obs.note}`);
      }
      lines.push('');
    }
  }

  lines.push('## Huecos explícitos y limitaciones', '');
  if (dossier.gaps.length === 0 && dossier.limitations.length === 0) {
    lines.push('_Sin huecos reportados._', '');
  } else {
    for (const g of dossier.gaps) {
      lines.push(`- **[${g.severity.toUpperCase()}] \`${g.code}\`:** ${sanitizeDossierText(g.description, 200) ?? g.code}`);
    }
    for (const lim of dossier.limitations) {
      lines.push(`- **Limitación crawler:** \`${sanitizeDossierText(lim, 120) ?? lim}\``);
    }
    lines.push('');
  }

  lines.push('> Nota: Las observaciones DOM no acreditan reglas de negocio por sí mismas; requieren confirmación explícita o fuente documental acreditada.');
  lines.push('');
  return lines.join('\n');
}

export function renderDiscoveryIndexMarkdown(
  projectId: string,
  latestByScope: readonly DiscoveryRevisionRecord[],
  projectRoot?: string,
): string {
  const lines: string[] = [
    `# Índice del Expediente de Discovery (\`${projectId}\`)`,
    '',
    latestByScope.length === 0
      ? '_No hay revisiones de Discovery registradas todavía._'
      : `Alcances documentados: **${latestByScope.length}**`,
    '',
  ];

  if (latestByScope.length > 0) {
    lines.push('| Módulo | Revisión vigente | Entorno | Tenant | Perfil | Rol | Visitadas / Candidatas / Bloqueadas | Reglas (Acred./Pend.) | Huecos | Documento |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const rev of latestByScope) {
      const { scope, route_counts, gaps, rule_resolution } = rev.dossier;
      const docRel = buildPublishedModuleDocRelativeToIndex(rev);
      const document = !projectRoot || existingDiscoveryDocument(projectRoot, rev)
        ? '[' + docRel.replace(/^modules\//, '') + '](' + docRel + ')'
        : '-';
      const safeTitle = sanitizeDossierText(scope.module_title, 80) ?? scope.module_key;
      const rulesCol = rule_resolution
        ? `${rule_resolution.summary.accredited_count} / ${rule_resolution.summary.pending_contradiction_count + rule_resolution.summary.unaccredited_pending_count + rule_resolution.summary.legacy_pending_count}`
        : '0 / 0';
      lines.push(
        `| ${safeTitle} (\`${scope.module_key}\`) | \`${rev.revision_id}\` | \`${scope.environment_name}\` | ${scope.tenant_id ? `\`${scope.tenant_id}\`` : '-'} | ${scope.profile_id ? `\`${scope.profile_id}\`` : '-'} | ${scope.role ? `\`${scope.role}\`` : '-'} | ${route_counts.visited} / ${route_counts.candidate} / ${route_counts.blocked} | ${rulesCol} | ${gaps.length} | ${document} |`,
      );
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function existingDiscoveryArtifact(root: string, path: string): string | undefined {
  try { return lstatSync(resolveContainedPath(root, path)).isFile() ? path : undefined; }
  catch { return undefined; }
}

export function existingDiscoveryDocument(root: string, revision: DiscoveryRevisionRecord): string | undefined {
  const relativePath = buildPublishedModuleDocRepoPath(revision);
  try {
    const path = resolveContainedPath(root, relativePath);
    if (!lstatSync(path).isFile()) return undefined;
    const fd = openSync(path, 'r');
    try {
      const header = Buffer.alloc(1024);
      const length = readSync(fd, header, 0, header.length, 0);
      return header.toString('utf8', 0, length).split(/\r?\n/).includes('- **Revisión:** `' + revision.revision_id + '`')
        ? relativePath : undefined;
    } finally { closeSync(fd); }
  } catch { return undefined; }
}

export function writeDiscoveryMarkdownFiles(
  projectRootDir: string,
  projectId: string,
  latestByScope: readonly DiscoveryRevisionRecord[],
  options?: {
    readonly updatedPublishedRevision?: DiscoveryRevisionRecord;
  },
): {
  readonly index_path: string;
  readonly module_doc_path?: string;
  readonly written_paths: readonly string[];
} {
  const indexRel = '.qa/discovery/INDEX.md';
  const indexAbs = resolveContainedPath(projectRootDir, indexRel);
  ensurePrivateDir(dirname(indexAbs));

  const writtenPaths: string[] = [indexRel];
  let moduleDocPath: string | undefined;

  const publishedToWrite: DiscoveryRevisionRecord[] = options?.updatedPublishedRevision
      ? [
          latestByScope.find((r) => r.scope_hash === options.updatedPublishedRevision!.scope_hash) ??
            options.updatedPublishedRevision,
        ]
      : [];

  for (const rev of publishedToWrite) {
    const docRepoRel = buildPublishedModuleDocRepoPath(rev);
    const docAbs = resolveContainedPath(projectRootDir, docRepoRel);
    ensurePrivateDir(dirname(docAbs));
    atomicWritePrivateFile(docAbs, renderModuleDossierMarkdown(rev));
    writtenPaths.push(docRepoRel);
    if (options?.updatedPublishedRevision && rev.scope_hash === options.updatedPublishedRevision.scope_hash) {
      moduleDocPath = docRepoRel;
    }
  }
  // Publish the index after the new document it links to is available.
  atomicWritePrivateFile(indexAbs, renderDiscoveryIndexMarkdown(projectId, latestByScope, projectRootDir));

  return {
    index_path: indexRel,
    ...(moduleDocPath ? { module_doc_path: moduleDocPath } : {}),
    written_paths: writtenPaths,
  };
}
