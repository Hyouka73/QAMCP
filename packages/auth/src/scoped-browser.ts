import { isActionAddress } from '@qap/shared';
import type { Page } from 'playwright-core';

import { closeBackgroundOf, guardedWorkerFile, watchWholeBrowser, workerGuard } from './background-gate.js';

/**
 * For every browser that sends a password. When a connection is cut, Chromium repeats a request by itself over HTTP/2 and HTTP/3, and one
 * connection per request does not avoid it there.
 */
export const SIGN_IN_BROWSER_ARGS: readonly string[] = ['--disable-http2', '--disable-quic'];

/** Restrict an isolated Chromium context to a single page and exact HTTP origin. */
export async function restrictChromiumPage(page: Page, origin: string, readOnly = false,
  allowedUrls?: ReadonlySet<string>, refusesPage?: (url: string) => boolean,
  /** Chromium sends a request again by itself when a reused connection is cut. One connection per request avoids it. */
  singleUseConnections = false,
  /** Asked once for each request that is about to reach the network, redirects included. */
  refuses?: (request: { url: string; method: string; body?: string; document: boolean; resource: string; headers: Record<string, string> }) => boolean,
  onSocket?: (url: string) => void): Promise<void> {
  const context = page.context();
  const allowed = (value: string, method: string, page: boolean): boolean => {
    if (page && refusesPage?.(value)) return false;
    if (readOnly && method !== 'GET' && method !== 'HEAD') return false;
    if (allowedUrls && !allowedUrls.has(value)) return false;
    try {
      const url = new URL(value);
      return url.origin === origin && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
    } catch { return false; }
  };

  const letThrough = await watchWholeBrowser(page);
  // Whoever asks about each request can judge the ones of a worker too. Nobody else can.
  const silent = !readOnly || !refuses;
  const guard = workerGuard(silent);
  await closeBackgroundOf(page, guard);
  await context.routeWebSocket('**/*', socket => { onSocket?.(socket.url()); return socket.close(); });
  await context.route('**/*', async route => {
    // Block requests from popup windows and requests without a frame.
    const request = route.request();
    let owned = false;
    try { owned = request.frame().page() === page; } catch { /* Deny unowned requests. */ }
    if (owned && allowed(request.url(), request.method(), request.isNavigationRequest())) await route.continue();
    else await route.abort('blockedbyclient');
  });
  context.on('page', popup => { void popup.close().catch(() => undefined); });

  // Playwright only routes the first request of a redirect chain.
  // Chromium Fetch checks every hop before the request goes to the network.
  const network = await context.newCDPSession(page);
  network.on('Fetch.requestPaused', ({ requestId, request, resourceType, responseStatusCode, responseErrorReason, responseHeaders = [] }) => {
    if (responseStatusCode !== undefined || responseErrorReason) {
      void (async () => {
        if (resourceType !== 'Other') {
          // The header that asks to load pages in advance.
          if (!responseHeaders.some(item => /^speculation-rules$/i.test(item.name)) || responseStatusCode === undefined) return network.send('Fetch.continueRequest', { requestId });
          return network.send('Fetch.continueResponse', { requestId, responseCode: responseStatusCode, responseHeaders: responseHeaders.filter(item => !/^speculation-rules$/i.test(item.name)) });
        }
        const body = responseStatusCode === 200 ? await guardedWorkerFile(network, requestId, responseHeaders, guard) : undefined;
        return body === undefined ? network.send('Fetch.continueRequest', { requestId }) : network.send('Fetch.fulfillRequest', { requestId, responseCode: 200, body,
          responseHeaders: responseHeaders.filter(item => !/^(?:content-(?:encoding|length)|transfer-encoding)$/i.test(item.name)) });
      })().catch((error: unknown) => { if (!/Invalid InterceptionId/i.test(String(error))) void context.close().catch(() => undefined); });
      return;
    }
    // Code can be asked for with an import, which cannot be closed.
    const disguised = silent && ['Script', 'Other'].includes(resourceType) && !/\.(?:m?js|css)$/i.test(new URL(request.url).pathname) && isActionAddress(request.url);
    const permitted = !disguised && allowed(request.url, request.method, resourceType === 'Document');
    const repeated = permitted && refuses?.({ url: request.url, method: request.method, body: request.postData, document: resourceType === 'Document',
      resource: resourceType, headers: request.headers });
    if (permitted && !repeated) letThrough(request);
    // An aborted navigation leaves the page as it was.
    const command = repeated ? network.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }) : permitted
      ? network.send('Fetch.continueRequest', { requestId, ...(singleUseConnections
        ? { headers: [...Object.entries(request.headers).map(([name, value]) => ({ name, value })), { name: 'Connection', value: 'close' }] } : {}) })
      : network.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    // A page may drop its own request before the answer. It no longer exists, so it cannot go out. Any other failure closes everything.
    void command.catch((error: unknown) => {
      if (!repeated && !/Invalid InterceptionId/i.test(String(error))) void context.close().catch(() => undefined);
    });
  });
  await network.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' },
    { urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }, { urlPattern: '*', resourceType: 'Other', requestStage: 'Response' }] });
}
