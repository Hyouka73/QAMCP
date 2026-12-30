import type { ApplicationObservation, EnvironmentPolicy, MultimodalEvidenceRef } from '@qap/shared';

import type { ReconBudget, ReconResolver } from '../reconnaissance/types.js';

import type { PageCodePolicy } from './page-policy.js';
import type { BlockedPageRequest } from './page-requests.js';
import type { PageSnapshot } from './page-snapshot.js';

export interface CrawlerLimits {
  max_pages: number;
  max_depth: number;
  total_timeout_ms: number;
  navigation_timeout_ms: number;
  max_requests: number;
  max_bytes: number;
  max_redirects: number;
  max_elements: number;
}
export interface BlackBoxCrawlerInput {
  application_id: string;
  environment: EnvironmentPolicy;
  target_url: string;
  authorization: {
    /** Privileged caller attests enumerated GETs are intended to be observational. */
    read_only_acknowledged: true;
    /** Exact GET navigation consent, including path/query. Never a domain-wide pattern. */
    navigation_urls: string[];
    allowed_ips?: string[];
    allow_public_network?: boolean;
  };
  /** Isolated static or strictly bounded same-origin read-only SPA observation. */
  isolation?:
    | 'fresh_anonymous_static'
    | 'fresh_authenticated_static'
    | 'fresh_anonymous_spa_readonly'
    | 'fresh_authenticated_spa_readonly';
  /** Host-only Auth session. Never serialized into observations or evidence. */
  authenticated_session?: {
    profile_id: string;
    role_id?: string;
    origin: string;
    cookies: import('playwright-core').Cookie[];
    origins?: Array<{ origin: string; localStorage: Array<{ name: string; value: string }>; sessionStorage?: Array<{ name: string; value: string }> }>;
    validation_selector?: string;
  };
  limits?: Partial<CrawlerLimits>;
  tls_ca?: string;
  signal?: AbortSignal;
}
export interface CrawlerDependencies {
  resolver?: ReconResolver;
  /** Host-approved bootstrap navigation can include the exact canonical base origin. */
  allowCanonicalOrigin?: boolean;
  /** Follow same-origin redirects from the initial entry point for a host-bound read-only inventory. */
  followEntryRedirects?: boolean;
  /** Trusted executable selection only; no arbitrary launch arguments or user profiles. */
  browser?: { channel?: 'chrome' | 'msedge'; executable_path?: string };
  /** Hides text the host knows to be secret before anything observed is returned or stored. */
  redact?: (text: string) => string;
  /**
   * The host decides about each write that a page makes while its inventory is read. `send` makes that request once; without
   * this, or when the answer is `undefined`, the write is blocked and noted.
   */
  writes?: { pass<T extends { status: number; location?: boolean }>(
    write: { method: string; url: string; resource: string; headers: Readonly<Record<string, string>>; body: string | null }, page: string, send: () => Promise<T>,
    /** Whether a word is written in the script files of the system or, for a part of an address, also in its menu. */
    known: (name: string, inAddress?: boolean) => boolean): Promise<T | undefined> };
  /** Host-derived frontier and checkpoints. Origin expansion requires distinct host consent. */
  inventory?: {
    followObservedNavigation: boolean;
    /** Observed links are written down and never opened: only the entry page and the frontier chosen by the host are. */
    noteLinksOnly?: boolean;
    frontier?: ReadonlyArray<{ pathname: string; depth: number }>;
    inspectedPathnames: readonly string[];
    /** Pathnames that an earlier exploration noted as actions. No spelling of them is opened. */
    actionPathnames?: readonly string[];
  };
}
/** Where a link was seen. Links inside forms, disabled ones or those that run code have no place: they cannot be chosen. */
export type ObservedLinkPlace = 'menu' | 'menu_plegado' | 'contenido' | 'pagina' | 'redireccion';
/** Something in the menu that looks like it leads somewhere and that QAP cannot open by its address. */
export interface UnopenedMenuItem {
  name?: string;
  kind: 'sin_direccion' | 'desplegable' | 'direccion_interna' | 'con_parametros' | 'otro_sitio' | 'no_publicable';
  /** Its name suggests an action. */
  action?: boolean;
}
export interface UnopenedMenu {
  items: UnopenedMenuItem[];
  total: number;
  menu_found: boolean;
  /** Buttons and similar elements outside the menu and the forms. Only counted. */
  outside_menu: number;
}
export interface ObservedControl {
  index: number;
  tag: string;
  role?: string;
  input_type?: string;
  visibility: 'visible' | 'hidden' | 'not_evaluable';
  disabled: boolean;
  required_in_dom: boolean;
  selector_candidates: string[];
  selector_stability: 'unverified';
  form_index?: number;
  label?: string;
}
export interface CrawlerRoute {
  /** Per-execution keyed opaque reference: raw paths, queries and fragments are discarded. */
  route: string;
  depth: number;
  state: 'visited' | 'candidate' | 'blocked' | 'unavailable' | 'inconclusive' | 'redirected';
  authorized_index?: number;
  /** Query-free pathname of a same-origin entry redirect or link seen in the initial inventory. */
  observed_public_pathname?: string;
  reason?: string;
  resumable?: boolean;
  /** Visible name and place of the first link that leads here, so that the host can choose it. */
  link_name?: string;
  link_place?: ObservedLinkPlace;
  http_status?: number;
  view_id?: string;
  /** Whether the system lets its page generate code. Only for a page whose code runs. */
  page_code?: PageCodePolicy;
}
export interface ObservedView {
  id: string;
  route: string;
  state: 'static_snapshot' | 'spa_rendered' | 'loading_or_script_dependent';
  evidence_id: string;
  controls: ObservedControl[];
  links: Array<{ target: string; control_index: number; authorized: boolean; label?: string }>;
  menus: number;
  unopened?: UnopenedMenu;
  headings: number;
  forms: Array<{ index: number; field_indices: number[]; submit_indices: number[]; method: 'get' | 'post' | 'other' }>;
  truncated: boolean;
}
export interface BlackBoxCrawlerResult {
  execution_id: string;
  status: 'completed' | 'partial' | 'blocked' | 'indeterminate';
  mode:
    | 'fresh_anonymous_static'
    | 'fresh_authenticated_static'
    | 'fresh_anonymous_spa_readonly'
    | 'fresh_authenticated_spa_readonly';
  routes: CrawlerRoute[];
  views: ObservedView[];
  relations: Array<{ from: string; to: string; kind: 'link_candidate' | 'http_redirect' }>;
  observations: ApplicationObservation[];
  evidence: MultimodalEvidenceRef[];
  warnings: string[];
  /** Only for an inventory: what the pages asked for and did not get. */
  blocked_requests?: { total: number; items: BlockedPageRequest[] };
  /** Only for an inventory: what each section says about itself and its image, with the records covered. Not part of the evidence. */
  snapshots?: Array<PageSnapshot & { view_id: string }>;
  derived_entities_deferred: true;
  budget: ReconBudget & { pages: number; blocked_browser_requests: number; deny_proxy_connections: number };
  limits: CrawlerLimits;
  cleanup: { browser_closed: boolean; proxy_closed: boolean };
}
export class BlackBoxCrawlerError extends Error {
  constructor(public readonly code: 'INVALID_INPUT' | 'CONTEXT_REQUIRED' | 'CONTEXT_CHANGED' | 'PERSISTENCE_FAILED' | 'CLEANUP_FAILED') {
    super(`BlackBoxCrawler: ${code}`);
    this.name = 'BlackBoxCrawlerError';
  }
}
