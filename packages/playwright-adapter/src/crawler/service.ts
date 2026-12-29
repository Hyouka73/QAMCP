import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

import type { IKnowledgeStore, KnowledgeTrace, KnowledgeWrite } from '@qap/engine';
import { addressKey, addressRisk, assetNameAllowed, isAuthPath, linkRisk, restoreTabStorage, type ApplicationObservation, type MultimodalEvidenceRef } from '@qap/shared';
import type { Browser, BrowserContext } from 'playwright-core';

import { parseUrl, ReconScope } from '../reconnaissance/network.js';
import { acquire } from '../reconnaissance/transport.js';
import { ReconnaissanceError, type ReconLimits, type ReconnaissanceInput } from '../reconnaissance/types.js';

import { launchIsolated, launchTimeoutMs, startDenyProxy } from './browser.js';
import { extractDom } from './dom.js';
import { heldData, PageData } from './page-data.js';
import { activePagePolicy, pageCodePolicy, unreadablePolicy } from './page-policy.js';
import { takeSnapshot } from './page-snapshot.js';
import { isPlainScreenText, namesScreenPart, ScreenTexts } from './screen-words.js';
import { BlockedPageRequests, emptyBudget, pageRequestRefusal, readHeaders, requestLimits, sectionAssetLimits } from './page-requests.js';
import { BlackBoxCrawlerError, type BlackBoxCrawlerInput, type BlackBoxCrawlerResult,
  type CrawlerDependencies, type CrawlerLimits, type CrawlerRoute, type ObservedView, type UnopenedMenu, type UnopenedMenuItem } from './types.js';

const MAX_UNOPENED_ITEMS = 100;

const defaults: CrawlerLimits = { max_pages: 10, max_depth: 3, total_timeout_ms: 30000,
  navigation_timeout_ms: 5000, max_requests: 20, max_bytes: 524288, max_redirects: 3, max_elements: 250 };
const caps: CrawlerLimits = { max_pages: 32, max_depth: 10, total_timeout_ms: 120000,
  navigation_timeout_ms: 30000, max_requests: 128, max_bytes: 1048576, max_redirects: 5, max_elements: 500 };

function limitsFor(input: BlackBoxCrawlerInput): CrawlerLimits {
  if (input.limits !== undefined && (!input.limits || typeof input.limits !== 'object' || Array.isArray(input.limits) ||
    Object.keys(input.limits).some(key => !Object.hasOwn(defaults, key)))) throw new BlackBoxCrawlerError('INVALID_INPUT');
  const limits = { ...defaults, ...input.limits };
  for (const key of Object.keys(caps) as Array<keyof CrawlerLimits>) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] < (['max_depth', 'max_redirects'].includes(key) ? 0 : 1) || limits[key] > caps[key]) {
      throw new BlackBoxCrawlerError('INVALID_INPUT');
    }
  }
  return limits;
}

/** Publish only simple navigation paths. Avoid parameters, opaque IDs and session identifiers. */
function publicPath(url: URL): boolean {
  return (url.pathname === '/' || /^(?:\/[a-z][a-z0-9_-]{0,48}(?:\.(?:html?|php|aspx?|jsp))?)+\/?$/i.test(url.pathname)) &&
    url.pathname.length <= 200 && !url.search &&
    !/(?:\d{5,}|[a-f\d]{16,})/i.test(url.pathname);
}

function inventoryPath(url: URL): boolean {
  return publicPath(url) && safeNavigation(url) && !addressRisk(url.pathname);
}

/** Conservative denylist supplements explicit read-only consent; it cannot prove GET semantics. */
function safeNavigation(url: URL, allowed = (path: string) => addressRisk(path) !== 'ACTION_LINK_NOT_VISITED'): boolean {
  let path = url.pathname;
  try { for (let i = 0; i < 4 && path.includes('%'); i++) path = decodeURIComponent(path); }
  catch { return false; }
  return !url.search && !path.includes('%') && allowed(path);
}

/** "app.js?1.3.8" and "app.css?v=20" are how a system tells the browser that a file changed. Anything else in there may be an order. */
export function isVersion(search: string): boolean {
  const value = /^\?(?:(?:v|ver|version|rev|r|t|ts|_|cb|h|hash|build)=)?([\w.-]{1,64})$/i.exec(search)?.[1];
  return value !== undefined && /\d/.test(value) && !addressRisk('/' + value);
}

/** Same structure with every text passed through the redaction of the host. */
function redacted<T>(value: T, redact: (text: string) => string): T {
  if (typeof value === 'string') return redact(value) as T;
  if (Array.isArray(value)) return value.map(item => redacted<unknown>(item, redact)) as T;
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redacted<unknown>(item, redact)])) as T;
}

/** Static, anonymous observation only. Chromium never performs the application's HTTP transport. */
export class BlackBoxCrawler {
  constructor(private readonly store: IKnowledgeStore, private readonly dependencies: CrawlerDependencies = {}) {}

  async run(request: BlackBoxCrawlerInput): Promise<BlackBoxCrawlerResult> {
    let input: BlackBoxCrawlerInput;
    try {
      input = structuredClone({ ...request, signal: undefined });
    } catch { throw new BlackBoxCrawlerError('INVALID_INPUT'); }
    const requestedIsolation = input.isolation ?? (input.authenticated_session ? 'fresh_authenticated_static' : 'fresh_anonymous_static');
    const spaMode = requestedIsolation.endsWith('_spa_readonly');
    const expectsAuth = requestedIsolation.startsWith('fresh_authenticated_');
    const hasSessionCreds = Boolean(
      input.authenticated_session?.cookies?.length ||
      input.authenticated_session?.origins?.some((o) => o.localStorage.length > 0 || o.sessionStorage?.length),
    );
    if (!input?.environment || input.application_id !== input.environment.application_id ||
      !/^[a-zA-Z0-9_.:-]{1,128}$/.test(input.application_id) ||
      !/^[a-zA-Z0-9_.:-]{1,128}$/.test(input.environment.environment_id) ||
      input.authorization?.read_only_acknowledged !== true ||
      !['fresh_anonymous_static', 'fresh_authenticated_static', 'fresh_anonymous_spa_readonly', 'fresh_authenticated_spa_readonly'].includes(requestedIsolation) ||
      (expectsAuth !== !!input.authenticated_session) ||
      (input.authenticated_session !== undefined && (!hasSessionCreds ||
        (!spaMode && !input.authenticated_session.validation_selector) || input.authenticated_session.origin !== new URL(input.environment.base_url).origin)) ||
      (input.tls_ca !== undefined && (typeof input.tls_ca !== 'string' || input.tls_ca.length > 65536)) ||
      (input.environment.rate_limit_ms !== undefined && (!Number.isSafeInteger(input.environment.rate_limit_ms) ||
        input.environment.rate_limit_ms < 0 || input.environment.rate_limit_ms > 60000))) throw new BlackBoxCrawlerError('INVALID_INPUT');
    const limits = limitsFor(input);
    const recon: ReconnaissanceInput = { application_id: input.application_id, environment: input.environment,
      target_url: input.target_url, authorization: { ...input.authorization, allowed_urls: input.authorization.navigation_urls },
      tls_ca: input.tls_ca };
    let scope: ReconScope, target: URL, allowed: string[];
    try {
      if (this.dependencies.allowCanonicalOrigin) {
        const base = parseUrl(input.environment.base_url);
        if (input.authorization.navigation_urls.every(value => parseUrl(value).origin === base.origin)) {
          recon.environment = { ...input.environment, safe_domains: [...new Set([...input.environment.safe_domains, base.hostname])] };
        }
      }
      scope = new ReconScope(recon, this.dependencies.resolver);
      target = parseUrl(input.target_url); scope.authorize(target);
      allowed = input.authorization.navigation_urls.map(value => parseUrl(value).href);
    } catch { throw new BlackBoxCrawlerError('INVALID_INPUT'); }
    const originalContext = await this.context(input);
    const started = Date.now();
    const signal = AbortSignal.any([AbortSignal.timeout(limits.total_timeout_ms), ...(request.signal ? [request.signal] : [])]);
    const result: BlackBoxCrawlerResult = { execution_id: randomUUID(), status: 'indeterminate',
      mode: requestedIsolation, routes: [], views: [], relations: [], observations: [], evidence: [],
      derived_entities_deferred: true,
      warnings: [spaMode ? 'SPA_READONLY_SAME_ORIGIN_GET_ONLY' : 'STATIC_MODE_NO_APPLICATION_JAVASCRIPT',
        'NO_GENERAL_BROWSER_SSRF_CERTIFICATION',
        'EXTERNAL_RESOURCES_FRAMES_DOWNLOADS_BLOCKED', 'ROUTE_REFERENCES_ARE_OPAQUE_PER_EXECUTION',
        'GET_SAFETY_REQUIRES_CALLER_CONSENT', 'DOMAIN_IDENTITIES_DEFERRED'],
      limits, budget: { pages: 0, requests: 0, received_bytes: 0, decoded_bytes: 0, retained_bytes: 0,
        elapsed_ms: 0, concurrency: 1, retries: 0, blocked_browser_requests: 0, deny_proxy_connections: 0 },
      cleanup: { browser_closed: true, proxy_closed: true } };
    const salt = randomBytes(32);
    const reference = (value: string) => `urn:qap:route:${createHmac('sha256', salt).update(value).digest('hex')}`;
    const records = new Map<string, CrawlerRoute>();
    const record = (url: string, depth: number): CrawlerRoute => {
      let found = records.get(url);
      if (!found) {
        const index = allowed.indexOf(url);
        found = { route: reference(url), depth, state: 'candidate', ...(index >= 0 ? { authorized_index: index } : {}) };
        records.set(url, found); result.routes.push(found);
      }
      return found;
    };
    const inventory = this.dependencies.inventory;
    const discoveredNavigation = new Set<string>();
    const entryRedirects = new Set<string>();
    const unsafeLinks = new Set<string>();
    const linkKey = (url: URL) => addressKey(url.pathname);
    const knownActions = new Set((inventory?.actionPathnames ?? []).map(addressKey));
    const authorize = (url: URL) => {
      if (knownActions.has(linkKey(url)) || (url.href !== target.href && unsafeLinks.has(linkKey(url)))) throw new ReconnaissanceError('SCOPE_BLOCKED');
      if (!entryRedirects.has(url.href) && !discoveredNavigation.has(url.href)) scope.authorize(url);
      if ((input.authenticated_session && url.origin !== input.authenticated_session.origin) || !safeNavigation(url)) {
        throw new ReconnaissanceError('SCOPE_BLOCKED');
      }
    };
    const queue = inventory?.frontier?.flatMap(({ pathname, depth }) => {
      const url = new URL(pathname, target.origin);
      if (url.origin !== target.origin || !inventoryPath(url)) return [];
      if (inventory.followObservedNavigation) discoveredNavigation.add(url.href);
      try { authorize(url); } catch { return []; }
      return [{ url: url.href, depth }];
    }) ?? [{ url: target.href, depth: 0 }];
    const enqueued = new Set(queue.map(item => item.url));
    const attempted = new Set((inventory?.inspectedPathnames ?? []).map(path => new URL(path, target.origin).href));
    const redact = this.dependencies.redact ?? ((text: string) => text);
    const refused = new BlockedPageRequests(target.origin, redact);
    refused.names.learnSection(target.pathname);
    for (const item of queue) refused.names.learnSection(new URL(item.url).pathname);
    /** The host already knows these addresses: it asked for them. */
    const asked = new Set([target.href, ...enqueued, ...attempted]);
    const pageData = new PageData();
    const screenTexts = new ScreenTexts();
    // An address that contains a known secret, that leads to one record or that holds something that came as data is counted but never written down.
    const printable = (url: URL) => {
      try { const path = decodeURIComponent(url.pathname); return redact(path) === path && !(inventory && (refused.names.leadsToRecord(path) || (!asked.has(url.href) && pageData.coverAddress(path, screenTexts) !== path))); } catch { return false; }
    };
    const recordNavigation = (url: URL, depth: number) => {
      const route = record(url.href, depth);
      if (inventory && url.origin === target.origin && publicPath(url) && printable(url)) route.observed_public_pathname = url.pathname;
      return route;
    };
    for (const item of queue) {
      const route = recordNavigation(new URL(item.url), item.depth);
      if (inventory) route.resumable = true;
    }
    const transportLimits: ReconLimits = { max_requests: limits.max_requests, max_received_bytes: limits.max_bytes,
      max_decoded_bytes: limits.max_bytes, max_retained_bytes: limits.max_bytes, max_redirects: limits.max_redirects,
      request_timeout_ms: limits.navigation_timeout_ms, total_timeout_ms: limits.total_timeout_ms };
    refused.cover = path => pageData.coverAddress(path, screenTexts);
    // What the session keeps in the browser also came from the system.
    for (const { localStorage } of input.authenticated_session?.origins ?? []) for (const { value } of localStorage) pageData.collect(value);
    const isScreenText = (text: string) => isPlainScreenText(text) || screenTexts.has(text);
    /** The name that may be the one of the person who is signed in is written down only if it is a text of the screen. */
    const menuName = (link: { text: string; name: { names: readonly string[] }; account: boolean }) => {
      const name = link.text || link.name.names[0];
      return name && link.account && !isScreenText(name) ? undefined : name;
    };
    /** "/clientes/rosalba" in a common submenu: nothing in its name nor in its address says that it is a section. */
    const mayBeRecord = (link: { text: string }, url: URL) => {
      try {
        const path = decodeURIComponent(url.pathname);
        if (pageData.coverAddress(path, screenTexts) !== path) return true;
        return !isScreenText(link.text) && path.split('/').filter(Boolean).slice(1).some(part => refused.names.showPart(part) !== part && !namesScreenPart(part));
      } catch { return true; }
    };
    /** One for each section, the last one for the section that is open. */
    const assetBudgets = [emptyBudget()];
    const dataBudget = emptyBudget();
    let browser: Browser | undefined;
    let context: BrowserContext | undefined;
    let proxy: Awaited<ReturnType<typeof startDenyProxy>> | undefined;
    const pending = new Set<Promise<void>>();
    const closeOnAbort = () => { if (context) void context.close().catch(() => undefined); };
    try {
      if (signal.aborted) throw new Error('CANCELLED_OR_DEADLINE');
      proxy = await startDenyProxy(() => result.budget.deny_proxy_connections++);
      result.cleanup.proxy_closed = false;
      browser = await launchIsolated(proxy.url, this.dependencies.browser, launchTimeoutMs(limits));
      result.cleanup.browser_closed = false;
      context = await browser.newContext({
        javaScriptEnabled: spaMode,
        offline: !spaMode,
        serviceWorkers: 'block',
        acceptDownloads: false,
        permissions: [],
        ignoreHTTPSErrors: false,
        ...(spaMode && input.authenticated_session
          ? {
              storageState: {
                cookies: input.authenticated_session.cookies,
                origins: (input.authenticated_session.origins ?? []).map((o) => ({
                  origin: o.origin,
                  localStorage: o.localStorage,
                })),
              },
            }
          : {}),
      });
      if (spaMode) await restoreTabStorage(context, input.authenticated_session?.origins);
      signal.addEventListener('abort', closeOnAbort, { once: true });
      if (signal.aborted) closeOnAbort();
      await context.routeWebSocket('**/*', socket => { if (inventory) refused.add('GET', socket.url(), 'conexion_permanente'); return socket.close(); });
      let document: { url: string; body: string; status: number; policy: string } | undefined;
      let codeStopped = false;
      let spaAuthFailed = false;
      const page = await context.newPage();
      if (inventory && spaMode) {
        // The policy of the page stops other domains before they become requests. It stays; the browser only says what it stopped.
        const audits = await context.newCDPSession(page);
        audits.on('Audits.issueAdded', ({ issue }) => {
          const detail = issue.details.contentSecurityPolicyIssueDetails;
          // The system forbids it. Without this the page looks empty and nothing says why.
          if (detail?.contentSecurityPolicyViolationType === 'kEvalViolation' && !detail.isReportOnly) codeStopped = true;
          if (!detail?.blockedURL || detail.isReportOnly || !/^(?:connect|script|style|frame|worker)-src/.test(detail.violatedDirective)) return;
          let address: URL;
          try { address = new URL(detail.blockedURL); } catch { return; }
          if (address.origin === target.origin || !/^(?:https?|wss?):$/.test(address.protocol)) return;
          refused.add('?', address.href, 'otro_dominio');
          if (!result.warnings.includes('INVENTORY_RESOURCE_OUTSIDE_ALLOWLIST')) result.warnings.push('INVENTORY_RESOURCE_OUTSIDE_ALLOWLIST');
        });
        await audits.send('Audits.enable');
      }
      context.on('page', extra => { if (extra !== page) void extra.close().catch(() => undefined); });
      page.on('download', download => { void download.cancel().catch(() => undefined); });
      await context.route('**/*', route => {
        const task = (async () => {
          const req = route.request();
          if (document && req.method() === 'GET' && req.isNavigationRequest() && req.frame() === page.mainFrame() && req.url() === document.url) {
            const response = document; document = undefined; // One-use document; meta refresh cannot repeat it.
            await route.fulfill({ status: response.status, body: response.body,
              headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
                ...(spaMode
                  ? { 'content-security-policy': response.policy }
                  : { 'content-security-policy': "sandbox allow-same-origin; default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; frame-src 'none'; connect-src 'none'; base-uri 'none'" }) } });
            return;
          }
          if (inventory && spaMode && !req.isNavigationRequest() && !(req.method() === 'GET' && allowed.includes(req.url()))) {
            // Without an exact host grant: conventional script and stylesheet assets, and the reads of the page to its own system.
            const resource = req.resourceType();
            const pathname = new URL(req.url()).pathname;
            const staticAsset = req.method() === 'GET' && new URL(req.url()).origin === target.origin && ((resource === 'script' && /\.(?:js|mjs)$/i.test(pathname)) ||
              (resource === 'stylesheet' && /\.css$/i.test(pathname)));
            if (!staticAsset) {
              const refuse = async (reason: Parameters<typeof refused.add>[2]) => {
                // Images and fonts do not hold data, so leaving them out is not worth a notice.
                if (!['image', 'font', 'media'].includes(resource) || req.method() !== 'GET') {
                  refused.add(req.method(), req.url(), reason, req.method() === 'GET' || req.method() === 'HEAD' ? undefined : { data: req.postData(), type: req.headers()['content-type'] });
                  if (!result.warnings.includes('INVENTORY_RESOURCE_OUTSIDE_ALLOWLIST')) result.warnings.push('INVENTORY_RESOURCE_OUTSIDE_ALLOWLIST');
                }
                result.budget.blocked_browser_requests++;
                await route.abort('blockedbyclient');
              };
              const { writes } = this.dependencies;
              if (writes && req.method() === 'POST') {
                const [url, body, headers] = [new URL(req.url()), req.postDataBuffer(), req.headers()];
                // Only what reads exactly as text is shown to the host and sent.
                const text = body && Buffer.from(body.toString('utf8')).equals(body) ? body.toString('utf8') : null;
                const budgetLeft = dataBudget.requests < requestLimits(transportLimits, 'data').max_requests;
                const answer = budgetLeft ? await writes.pass({ method: 'POST', url: url.href, resource, headers, body: text }, refused.page, async () => {
                  const sent = await acquire(url, scope, recon, requestLimits(transportLimits, 'data'), dataBudget, signal, target.origin, input.authenticated_session, target.origin,
                    { method: 'POST', headers: { ...readHeaders(headers), 'content-type': headers['content-type'] ?? '' }, body: text ?? '' });
                  // A cut answer still says what the system did.
                  return { ...sent, location: sent.headers.location !== undefined };
                }, (name, inAddress) => refused.names.show(name) === name || (inAddress === true && refused.names.showPart(name) === name && !pageData.partMayName(name))) : undefined;
                if (!answer) { await refuse('puede_cambiar_datos'); return; }
                if (answer.issue) { await refuse('limite'); return; }
                if (answer.status === 401) spaAuthFailed = true;
                if (answer.status === 403) refused.add('POST', req.url(), 'sin_permiso', { data: text, type: headers['content-type'] });
                // The same as a read: what it brings is a record, and the image covers it.
                pageData.add(answer.body);
                await route.fulfill({ status: answer.status, body: answer.body,
                  headers: { 'content-type': answer.headers['content-type'] ?? 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
                return;
              }
              const reason = pageRequestRefusal({ method: req.method(), url: req.url(), resource }, target.origin);
              if (reason) { await refuse(reason); return; }
              let data: Awaited<ReturnType<typeof acquire>>;
              try {
                data = await acquire(new URL(req.url()), scope, recon, requestLimits(transportLimits, 'data'), dataBudget, signal, undefined,
                  input.authenticated_session, target.origin, { method: req.method() as 'GET' | 'HEAD', headers: readHeaders(req.headers()) });
                if (data.issue) throw new ReconnaissanceError(data.issue);
              } catch (error) {
                await refuse(error instanceof ReconnaissanceError && ['REQUEST_LIMIT', 'BODY_LIMIT'].includes(error.code) ? 'limite' : 'sin_respuesta');
                return;
              }
              if (data.status >= 300 && data.status < 400) {
                // An expired session sends its data requests to the login page.
                try { if (isAuthPath(new URL(data.headers.location ?? '', req.url()).pathname)) spaAuthFailed = true; } catch { /* Not an address. */ }
                await refuse('redireccion');
                return;
              }
              if (data.status === 401) spaAuthFailed = true;
              // One forbidden list is a missing permission, not a lost session.
              if (data.status === 403) refused.add(req.method(), req.url(), 'sin_permiso');
              if (req.method() === 'GET' && !['script', 'stylesheet'].includes(resource)) pageData.add(data.body.toString());
              await route.fulfill({ status: data.status, body: data.body,
                headers: { 'content-type': data.headers['content-type'] ?? 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
              return;
            }
          }
          if (spaMode && req.method() === 'GET' && !req.isNavigationRequest()) {
            let failure: 'limite' | 'sin_respuesta' | undefined;
            try {
              const reqUrl = parseUrl(req.url());
              // A background request may act as well: only page assets keep the narrower filter.
              const asset = ['script', 'stylesheet'].includes(req.resourceType()) && /\.(?:js|mjs|css)$/i.test(reqUrl.pathname);
              const plain = new URL(reqUrl);
              if (asset && isVersion(plain.search)) plain.search = '';
              if (reqUrl.origin === target.origin && safeNavigation(plain, asset ? assetNameAllowed : path => !addressRisk(path))) {
                const subCapture = await acquire(
                  reqUrl,
                  scope,
                  recon,
                  inventory ? sectionAssetLimits(transportLimits, assetBudgets.slice(0, -1)) : transportLimits,
                  inventory ? assetBudgets.at(-1)! : result.budget,
                  signal,
                  target.origin,
                  input.authenticated_session,
                  target.origin,
                );
                if (inventory && subCapture.issue) {
                  if (asset) refused.names.learnFile(reqUrl.pathname);
                  refused.add('GET', req.url(), subCapture.issue === 'BODY_LIMIT' ? 'limite' : 'sin_respuesta');
                  if (!result.warnings.includes('INVENTORY_RESOURCE_OUTSIDE_ALLOWLIST')) result.warnings.push('INVENTORY_RESOURCE_OUTSIDE_ALLOWLIST');
                }
                if (subCapture.status === 401 || subCapture.status === 403) {
                  spaAuthFailed = true;
                }
                const ct = typeof subCapture.headers['content-type'] === 'string'
                  ? subCapture.headers['content-type']
                  : (reqUrl.pathname.endsWith('.js') ? 'application/javascript; charset=utf-8'
                    : reqUrl.pathname.endsWith('.json') ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8');
                if (inventory && subCapture.status === 200 && req.resourceType() === 'script' && /\.(?:js|mjs)$/i.test(reqUrl.pathname)) {
                  const source = subCapture.body.toString();
                  refused.names.learn(source);
                  screenTexts.learn(source);
                }
                await route.fulfill({
                  status: subCapture.status,
                  body: subCapture.body,
                  headers: { 'content-type': ct, 'cache-control': 'no-store' },
                });
                return;
              }
            } catch (error) {
              // Fall through to blocked abort below
              failure = error instanceof ReconnaissanceError && ['REQUEST_LIMIT', 'BODY_LIMIT'].includes(error.code) ? 'limite' : 'sin_respuesta';
            }
            // A page without part of its code may ask for nothing, and it would look like an empty section.
            if (inventory && ['script', 'stylesheet'].includes(req.resourceType())) {
              const file = new URL(req.url());
              if (file.origin === target.origin) refused.names.learnFile(file.pathname);
              refused.add('GET', file.href, file.origin === target.origin ? failure ?? 'parece_accion' : 'otro_dominio');
              if (!result.warnings.includes('INVENTORY_RESOURCE_OUTSIDE_ALLOWLIST')) result.warnings.push('INVENTORY_RESOURCE_OUTSIDE_ALLOWLIST');
            }
          }
          if (inventory && req.isNavigationRequest() && req.frame() === page.mainFrame()) {
            const reason = req.method() !== 'GET' ? 'puede_cambiar_datos' : new URL(req.url()).origin !== target.origin ? 'otro_dominio' : undefined;
            if (reason) refused.add(req.method(), req.url(), reason);
          }
          result.budget.blocked_browser_requests++;
          await route.abort('blockedbyclient');
        })().catch(() => undefined);
        pending.add(task); void task.finally(() => pending.delete(task));
        return task;
      });
      // When a page opens something by itself and QAP blocks it, the browser shows its own error page: the section was not seen.
      const onErrorPage = () => page.url().startsWith('chrome-error:');
      navigation: while (queue.length && !signal.aborted) {
        const item = queue.shift()!;
        let current = parseUrl(item.url);
        let route = recordNavigation(current, item.depth);
        if (attempted.has(current.href) || route.state === 'blocked') continue;
        if (result.budget.pages >= limits.max_pages || result.budget.requests >= limits.max_requests) {
          route.reason = result.budget.pages >= limits.max_pages ? 'PAGE_LIMIT' : 'REQUEST_LIMIT';
          break;
        }
        if (item.depth > limits.max_depth) { route.reason = 'DEPTH_LIMIT'; delete route.resumable; continue; }
        attempted.add(current.href);
        const navigationSignal = AbortSignal.any([signal, AbortSignal.timeout(limits.navigation_timeout_ms)]);
        let stopped = false;
        const stopNavigation = () => { stopped = true; void page.close().catch(() => undefined); };
        try {
          let redirects = 0;
          let capture: Awaited<ReturnType<typeof acquire>>;
          for (;;) {
            authorize(current);
            if (navigationSignal.aborted) throw new ReconnaissanceError('TIMEOUT');
            if (result.budget.requests && input.environment.rate_limit_ms) await delay(input.environment.rate_limit_ms, undefined, { signal: navigationSignal });
            capture = await acquire(current, scope, recon, transportLimits, result.budget, navigationSignal, undefined,
              input.authenticated_session,
              entryRedirects.has(current.href) || discoveredNavigation.has(current.href) ? target.origin : undefined);
            route.http_status = capture.status;
            if (capture.issue) throw new ReconnaissanceError(capture.issue);
            if (![301, 302, 303, 307, 308].includes(capture.status)) break;
            if (redirects++ >= limits.max_redirects) throw new ReconnaissanceError('REDIRECT_LIMIT');
            if (!capture.headers.location) throw new ReconnaissanceError('SCOPE_BLOCKED');
            const next = parseUrl(new URL(capture.headers.location, current).href);
            const allowEntryRedirect = this.dependencies.followEntryRedirects && item.depth === 0 &&
              item.url === target.href && next.origin === target.origin && !next.search;
            if (allowEntryRedirect) {
              // Servlet containers may include a session ID before the client has cookies.
              next.pathname = next.pathname.replace(/;jsessionid=[a-z\d._-]+(?=\/|$)/gi, '');
              if (/^\/[a-z\d/_.~-]*$/i.test(next.pathname) && safeNavigation(next, path => !addressRisk(path))) { entryRedirects.add(next.href); refused.names.learnSection(next.pathname); }
            }
            const destination = recordNavigation(next, item.depth);
            if (entryRedirects.has(next.href) && destination.authorized_index === undefined) {
              destination.observed_public_pathname = next.pathname;
            }
            if (inventory && input.authenticated_session && next.origin === target.origin && isAuthPath(next.pathname)) {
              result.relations.push({ from: route.route, to: destination.route, kind: 'http_redirect' });
              route.state = 'redirected';
              destination.state = 'blocked';
              destination.reason = 'AUTH_SESSION_INVALID';
              result.warnings.push('AUTH_SESSION_INVALID');
              break navigation;
            }
            if (inventory?.noteLinksOnly && !allowEntryRedirect && next.origin === target.origin && !next.search && !enqueued.has(next.href)) {
              if (linkKey(next) === linkKey(current)) discoveredNavigation.add(next.href); // Only the final slash or the case changed.
              else if (inventoryPath(next) && printable(next) && !knownActions.has(linkKey(next)) && !unsafeLinks.has(linkKey(next))) {
                // The chosen section leads to another page: note it instead of following.
                result.relations.push({ from: route.route, to: destination.route, kind: 'http_redirect' });
                route.state = 'redirected';
                if (destination.state === 'candidate') {
                  destination.reason = 'OBSERVED_LINK_NOT_VISITED';
                  destination.link_place ??= 'redireccion';
                }
                continue navigation;
              }
            }
            try { authorize(next); } catch { destination.state = 'blocked'; destination.reason = 'SCOPE_BLOCKED'; throw new ReconnaissanceError('SCOPE_BLOCKED'); }
            result.relations.push({ from: route.route, to: destination.route, kind: 'http_redirect' });
            route.state = 'redirected';
            if (attempted.has(next.href)) throw new ReconnaissanceError('REDIRECT_LIMIT');
            attempted.add(next.href); current = next; route = destination;
          }
          if (capture.status === 401 || capture.status === 403) {
            route.state = 'blocked';
            route.reason = inventory && capture.status === 403 ? 'ACCESS_DENIED'
              : input.authenticated_session ? 'AUTH_SESSION_INVALID' : 'AUTH_REQUIRED';
            if (route.reason !== 'ACCESS_DENIED') result.warnings.push(route.reason);
            if (inventory && route.reason === 'AUTH_SESSION_INVALID') break;
            continue;
          }
          if (capture.status < 200 || capture.status >= 300) { route.state = 'unavailable'; route.reason = 'HTTP_UNAVAILABLE'; continue; }
          if (capture.headers['content-disposition'] || !/^text\/html(?:\s*;|$)/i.test(capture.headers['content-type'] ?? '')) {
            route.state = 'blocked'; route.reason = 'NON_HTML_OR_DOWNLOAD'; continue;
          }
          document = { url: current.href, body: capture.body, status: capture.status, policy: activePagePolicy(capture.headers) };
          if (spaMode) route.page_code = pageCodePolicy(capture.headers);
          refused.page = current.href;
          assetBudgets.push(emptyBudget());
          codeStopped = spaMode && unreadablePolicy(capture.headers);
          pageData.startSection();
          spaAuthFailed = false;
          result.budget.pages++;
          navigationSignal.addEventListener('abort', stopNavigation, { once: true });
          await page.goto(current.href, { waitUntil: 'domcontentloaded', timeout: limits.navigation_timeout_ms });
          if (spaMode) {
            await page.waitForLoadState('networkidle', { timeout: inventory ? Math.min(5000, limits.navigation_timeout_ms / 3) : Math.min(1500, limits.navigation_timeout_ms) }).catch(() => undefined);
          }
          if (navigationSignal.aborted) throw new ReconnaissanceError('TIMEOUT');
          const navigatedUrl = page.url();
          if (onErrorPage()) throw new Error('NAVIGATION_FAILED');
          if (!spaMode && navigatedUrl !== current.href) throw new ReconnaissanceError('TIMEOUT');
          const redirectedToLogin = ((spaMode || inventory) && /\/login(?:[;/?#]|$)/i.test(new URL(navigatedUrl).pathname)) ||
            (inventory && isAuthPath(navigatedUrl));
          if (input.authenticated_session && (
            spaAuthFailed ||
            redirectedToLogin ||
            await page.locator('input[type="password"]:visible').count() > 0 ||
            (input.authenticated_session.validation_selector
              ? (!inventory || (item.depth === 0 && !inventory.frontier)) &&
                await page.locator(input.authenticated_session.validation_selector).count() === 0
              : false)
          )) {
            route.state = 'blocked'; route.reason = 'AUTH_SESSION_INVALID'; result.warnings.push('AUTH_SESSION_INVALID'); break;
          }
          if (!input.authenticated_session && (spaAuthFailed || redirectedToLogin || await page.locator('input[type="password"]').count() > 0)) {
            route.state = 'blocked'; route.reason = 'AUTH_REQUIRED';
            if (this.dependencies.followEntryRedirects && !result.warnings.includes('AUTH_REQUIRED')) {
              result.warnings.push('AUTH_REQUIRED');
            }
            if (inventory) continue;
          }
          if (inventory) for (const held of await page.evaluate(heldData)) pageData.add(held);
          const dom = await extractDom(page, limits.max_elements);
          // The entry page keeps its links: one card without permission does not take the menu away.
          if (inventory && dom.denied && !(item.depth === 0 && !inventory.frontier && dom.links.length)) { route.state = 'blocked'; route.reason = 'ACCESS_DENIED'; continue; }
          Object.assign(dom, redacted({ controls: dom.controls, menus: dom.menus, headings: dom.headings, forms: dom.forms }, redact));
          if (navigationSignal.aborted) throw new ReconnaissanceError('TIMEOUT');
          if (onErrorPage()) throw new Error('NAVIGATION_FAILED');
          const evidenceId = randomUUID();
          const view: ObservedView = { id: randomUUID(), route: route.route,
            state: spaMode ? 'spa_rendered' : (dom.script_dependent ? 'loading_or_script_dependent' : 'static_snapshot'),
            evidence_id: evidenceId, controls: dom.controls, links: [], menus: dom.menus,
            headings: dom.headings, forms: dom.forms, truncated: dom.truncated };
          route.state = 'visited'; route.view_id = view.id; result.views.push(view);
          // The menu names the sections of the system. Any other link is compared with them.
          if (inventory) for (const link of dom.links) {
            if (link.part !== 'seccion') continue;
            try { const url = new URL(link.href); if (url.origin === target.origin && publicPath(url) && !mayBeRecord(link, url)) refused.names.learnSection(url.pathname); } catch { /* Not an address. */ }
          }
          const candidates = new Map<string, number>();
          // One risky name is enough, even if another link to the same address looks harmless.
          const risks = new Map<string, NonNullable<ReturnType<typeof linkRisk>>>();
          for (const link of dom.links) {
            let url: URL;
            try { url = new URL(link.href); url.hash = ''; url = parseUrl(url.href); } catch { continue; }
            // Links with parameters are never opened, and "#" controls stay on the current page.
            if (url.origin !== target.origin || url.search || url.href === current.href) continue;
            let path = url.pathname;
            try { path = decodeURIComponent(path); } catch { /* safeNavigation rejects it. */ }
            const risk = linkRisk(path, link.name);
            if (!risk) continue;
            // An address the host listed one by one is opened unless it suggests an action.
            if (allowed.includes(url.href) && risk !== 'ACTION_LINK_NOT_VISITED') continue;
            const key = linkKey(url);
            if (risks.get(key) !== 'ACTION_LINK_NOT_VISITED') risks.set(key, risk);
            unsafeLinks.add(key);
          }
          const unopened: UnopenedMenu = { ...dom.unopened, items: [] };
          const leaveOut = (name: string | undefined, kind: UnopenedMenuItem['kind'], isNew = true) => {
            if (isNew) unopened.total++;
            if (unopened.items.length >= MAX_UNOPENED_ITEMS) return;
            // Long numbers and addresses usually are accounts or people, and what an answer brought is a record.
            const shown = name && !/\d{4}|@/.test(name) && !pageData.mayName(name) ? redact(name).slice(0, 120) : undefined;
            unopened.items.push({ kind, ...(shown ? { name: shown } : {}), ...(name && addressRisk(name) === 'ACTION_LINK_NOT_VISITED' ? { action: true } : {}) });
          };
          if (inventory) for (const item of dom.unopened.items) leaveOut(item.account && !isScreenText(item.name) ? undefined : item.name, item.kind, false);
          for (const link of dom.links) {
            let linked: URL;
            try { linked = new URL(link.href); linked.hash = ''; linked = parseUrl(linked.href); }
            catch {
              const denied = record(link.href, item.depth + 1);
              denied.state = 'blocked'; denied.reason = 'UNSAFE_OR_INVALID_URL';
              view.links.push({ target: denied.route, control_index: link.control_index, authorized: false });
              result.relations.push({ from: route.route, to: denied.route, kind: 'link_candidate' });
              continue;
            }
            if (inventory && linked.origin === target.origin && isAuthPath(linked.pathname)) continue;
            const samePage = linked.href === current.href;
            if (inventory && link.menu && samePage && link.hash) leaveOut(link.part === 'rastro' ? undefined : menuName(link), link.hash === '#' ? 'sin_direccion' : 'direccion_interna');
            const candidate = inventory && link.row ? record(linked.href, item.depth + 1) : recordNavigation(linked, item.depth + 1);
            if (inventory && !link.row && link.part !== 'rastro' && linked.origin === target.origin && printable(linked)) {
              const name = menuName(link);
              // "/clientes/17" is one record: its name may belong to a person.
              if (name && !/\d/.test(linked.pathname) && !pageData.mayName(name)) candidate.link_name ??= redact(name).slice(0, 120);
              if (link.place && !link.download && (!candidate.link_place || link.place === 'menu')) candidate.link_place = link.place;
            }
            if (inventory?.followObservedNavigation && !inventory.noteLinksOnly && link.navigation && !link.download &&
              linked.origin === target.origin && inventoryPath(linked) && printable(linked) && !unsafeLinks.has(linkKey(linked))) discoveredNavigation.add(linked.href);
            const risk = linked.origin === target.origin && !linked.search && linked.href !== target.href ? risks.get(linkKey(linked)) : undefined;
            if (risk && candidate.state === 'candidate') {
              candidate.state = 'blocked'; candidate.reason = risk; delete candidate.resumable;
              // Later visits need the address to refuse it, also outside the initial inventory.
              if (publicPath(linked) && printable(linked) && !(inventory && link.row)) candidate.observed_public_pathname = linked.pathname;
            }
            let permitted = true;
            try { authorize(linked); if (link.download) throw new ReconnaissanceError('SCOPE_BLOCKED'); }
            catch {
              permitted = false;
              if (candidate.state === 'candidate') {
                const publicLink = (inventory || this.dependencies.followEntryRedirects) && linked.origin === target.origin &&
                  !link.download && /^\/[a-z\d/_.~-]*$/i.test(linked.pathname) && safeNavigation(linked) && printable(linked) && !(inventory && link.row);
                if (publicLink && (!inventory || inventoryPath(linked))) {
                  candidate.observed_public_pathname = linked.pathname;
                  candidate.reason = 'OBSERVED_LINK_NOT_VISITED';
                } else {
                  candidate.state = 'blocked'; candidate.reason = 'SCOPE_OR_UNSAFE_LINK';
                }
              }
            }
            if (inventory?.noteLinksOnly && !enqueued.has(linked.href)) {
              permitted = false;
              if (candidate.state === 'candidate') candidate.reason = 'OBSERVED_LINK_NOT_VISITED';
            }
            const offered = candidate.state !== 'candidate' ? candidate.observed_public_pathname !== undefined || candidate.authorized_index !== undefined
              : candidate.observed_public_pathname !== undefined && (candidate.link_place !== undefined || permitted);
            if (inventory && link.menu && !samePage && !offered) {
              const kind = linked.origin !== target.origin ? 'otro_sitio' : linked.search ? 'con_parametros' : 'no_publicable';
              leaveOut(kind === 'no_publicable' || link.part === 'rastro' ? undefined : menuName(link), kind);
            }
            view.links.push({ target: candidate.route, control_index: link.control_index, authorized: permitted,
              ...(link.label ? { label: redact(link.label) } : {}) });
            if (!result.relations.some(r => r.from === route.route && r.to === candidate.route && r.kind === 'link_candidate')) {
              result.relations.push({ from: route.route, to: candidate.route, kind: 'link_candidate' });
            }
            if (permitted && !enqueued.has(linked.href) && !attempted.has(linked.href)) {
              candidates.set(linked.href, Math.max(candidates.get(linked.href) ?? 0, link.navigation));
            }
          }
          if (inventory) view.unopened = unopened;
          for (const [value] of [...candidates].sort(([left, main], [right, other]) =>
            (inventory ? other - main : 0) || left.localeCompare(right))) {
            enqueued.add(value);
            const candidate = record(value, item.depth + 1);
            if (item.depth + 1 > limits.max_depth) candidate.reason = 'DEPTH_LIMIT';
            else {
              if (inventory) candidate.resumable = true;
              queue.push({ url: value, depth: item.depth + 1 });
            }
          }
          if (inventory && codeStopped) {
            route.page_code = 'prohibe';
            if (!result.warnings.includes('INVENTORY_PAGE_CODE_NOT_RUN')) result.warnings.push('INVENTORY_PAGE_CODE_NOT_RUN');
            // Its links are kept, but the section does not count as seen. The entry page does: without it there is no menu.
            if (item.depth > 0 || inventory.frontier) { route.state = 'inconclusive'; route.reason = 'PAGE_CODE_FORBIDDEN'; }
          }
          this.observe(input, result, view, evidenceId);
          // Last, because it leaves the page covered.
          if (inventory && route.state === 'visited' && !navigationSignal.aborted) {
            const snapshot = await takeSnapshot(page, pageData, redact, Math.min(5000, limits.navigation_timeout_ms), screenTexts).catch(() => undefined);
            if (snapshot) (result.snapshots ??= []).push({ view_id: view.id, ...snapshot });
          }
        } catch (error) {
          route.state = 'inconclusive';
          route.reason = error instanceof ReconnaissanceError ? error.code : navigationSignal.aborted ? 'TIMEOUT'
            : onErrorPage() ? 'PAGE_LEFT_BY_BLOCKED_NAVIGATION' : 'NAVIGATION_FAILED';
          // The next section starts from an empty page, so nothing of this one reaches it.
          if (onErrorPage()) await page.goto('about:blank', { timeout: 5000 }).catch(() => undefined);
          if (['SCOPE_BLOCKED', 'NETWORK_BLOCKED', 'PEER_MISMATCH'].includes(route.reason)) route.state = 'blocked';
          if (inventory && (signal.aborted || route.reason === 'REQUEST_LIMIT')) {
            route.state = 'candidate'; route.resumable = true;
          }
          // The page may still be closing: another section must not start in it and look like a failure of its own.
          if (stopped || page.isClosed() || (inventory && route.reason === 'REQUEST_LIMIT')) break;
        } finally {
          document = undefined;
          navigationSignal.removeEventListener('abort', stopNavigation);
        }
      }
      if (signal.aborted) result.warnings.push('CANCELLED_OR_DEADLINE');
      if (inventory) {
        if (refused.total) result.blocked_requests = { total: refused.total, items: refused.list() };
        for (const item of queue) {
          const pendingRoute = records.get(item.url);
          if (pendingRoute?.state === 'candidate' && !attempted.has(item.url)) pendingRoute.resumable = true;
        }
        for (const route of result.routes) {
          if (route.state !== 'candidate') delete route.resumable;
        }
      }
      for (const route of result.routes) if (route.state === 'candidate' && !route.reason) {
        route.reason = signal.aborted ? 'CANCELLED_OR_DEADLINE' : 'PAGE_LIMIT';
      }
    } catch {
      result.warnings.push(signal.aborted ? 'CANCELLED_OR_DEADLINE' : 'BROWSER_OR_PROXY_UNAVAILABLE');
    } finally {
      signal.removeEventListener('abort', closeOnAbort);
      try { if (context) await context.close(); } catch { /* Browser close below is authoritative. */ }
      try { if (browser) await browser.close(); result.cleanup.browser_closed = true; }
      catch { result.cleanup.browser_closed = false; }
      await Promise.allSettled([...pending]);
      try { if (proxy) await proxy.close(); result.cleanup.proxy_closed = true; }
      catch { result.cleanup.proxy_closed = false; }
      result.budget.elapsed_ms = Date.now() - started;
    }
    if (!result.cleanup.browser_closed || !result.cleanup.proxy_closed) throw new BlackBoxCrawlerError('CLEANUP_FAILED');
    for (const route of result.routes) if (route.state === 'candidate' && !route.reason) {
      route.reason = signal.aborted ? 'CANCELLED_OR_DEADLINE' : 'BROWSER_OR_PROXY_UNAVAILABLE';
    }
    result.status = result.views.length ? (result.routes.some(r => !['visited', 'redirected'].includes(r.state)) ||
      result.views.some(v => !['static_snapshot', 'spa_rendered'].includes(v.state) || v.truncated) || signal.aborted ? 'partial' : 'completed')
      : result.routes.some(r => r.state === 'blocked') ? 'blocked' : 'indeterminate';
    // An inventory batch with lost authentication cannot replace the previous checkpoint.
    if (inventory && result.warnings.includes('AUTH_SESSION_INVALID')) result.status = 'blocked';
    else if (result.observations.length) await this.persist(input, result, originalContext);
    result.budget.elapsed_ms = Date.now() - started;
    return result;
  }

  private async context(input: BlackBoxCrawlerInput): Promise<string> {
    try {
      const app = await this.store.get(input.application_id, 'application', input.application_id);
      const env = await this.store.get(input.application_id, 'environment', input.environment.environment_id);
      if (!app || !env || !isDeepStrictEqual(env.entity, input.environment)) throw new Error('CONTEXT_REQUIRED');
      return `${app.revision}:${env.revision}`;
    } catch { throw new BlackBoxCrawlerError('CONTEXT_REQUIRED'); }
  }

  private observe(input: BlackBoxCrawlerInput, result: BlackBoxCrawlerResult, view: ObservedView, evidenceId: string): void {
    const now = new Date().toISOString();
    const evidence: MultimodalEvidenceRef = { id: evidenceId, kind: 'dom_snippet',
      uri: `urn:qap:crawler:${result.execution_id}:${evidenceId}`, pii_masked: true, captured_at: now,
      session_id: result.execution_id, metadata: { source: 'static_dom_structure', acquisition_mode: result.mode, ...(input.authenticated_session ? { auth_profile_id: input.authenticated_session.profile_id } : {}), view: structuredClone(view) } };
    result.evidence.push(evidence);
    const base = { application_id: input.application_id, environment_id: input.environment.environment_id,
      observed_by: 'crawler' as const, observed_at: now, session_id: result.execution_id, evidence };
    result.observations.push({ ...base, id: randomUUID(), kind: 'navigation_route',
      raw_payload: { route: view.route, view_id: view.id, state: view.state } });
    // Port v1 accepts at most 100 writes. Two facts + one evidence per page => <=96,
    // keeping the entire run atomic even at the 32-page cap without changing the port.
    const structure: ApplicationObservation = { ...base, id: randomUUID(), kind: 'dom_element', selector: 'body',
      raw_payload: { view_id: view.id, controls: structuredClone(view.controls), forms: structuredClone(view.forms),
        menus: view.menus, headings: view.headings, truncated: view.truncated } };
    result.observations.push(structure);
  }

  private async persist(input: BlackBoxCrawlerInput, result: BlackBoxCrawlerResult, context: string): Promise<void> {
    if (await this.context(input) !== context) throw new BlackBoxCrawlerError('CONTEXT_CHANGED');
    const trace: KnowledgeTrace = { source: 'blackbox_crawler', recorded_by: 'crawler',
      recorded_at: new Date().toISOString(), reason: 'Authorized static DOM observation', review: 'unreviewed',
      environment_id: input.environment.environment_id, ...(input.authenticated_session ? { auth_profile_id: input.authenticated_session.profile_id } : {}), evidence_refs: [] };
    const writes: KnowledgeWrite[] = result.evidence.map(entity => ({ kind: 'evidence', entity, expected_revision: 0, trace }));
    for (const entity of result.observations) writes.push({ kind: 'observation', entity, expected_revision: 0,
      trace: { ...trace, evidence_refs: [{ kind: 'evidence', id: entity.evidence.id, revision: 1 }] } });
    try { await this.store.commit(input.application_id, writes); }
    catch { throw new BlackBoxCrawlerError('PERSISTENCE_FAILED'); }
  }
}
