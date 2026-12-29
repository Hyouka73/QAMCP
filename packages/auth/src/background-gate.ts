import type { Browser, CDPSession, Page } from 'playwright-core';

/**
 * A page can start processes that do not belong to it: shared workers, pages loaded in advance, windows. The guard of the page never
 * sees what they ask for, so the whole browser is watched and only what that guard has just let through goes out.
 */
interface Gate { readonly passes: Map<string, number>; readonly session: Promise<CDPSession>; users: number }
const gates = new WeakMap<Browser, Gate>();
type Sent = { readonly url: string; readonly method: string; readonly postData?: string };
const key = ({ method, url, postData }: Sent) => JSON.stringify([method, url, postData ?? '']);

function open(browser: Browser): Gate {
  const passes = new Map<string, number>();
  const session = (async () => {
    const watch = await browser.newBrowserCDPSession();
    watch.on('Fetch.requestPaused', ({ requestId, request }) => {
      const known = key(request);
      const left = passes.get(known) ?? 0;
      if (left > 1) passes.set(known, left - 1); else passes.delete(known);
      void (left ? watch.send('Fetch.continueRequest', { requestId }) : watch.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }))
        // Whoever asked may be gone, and then nothing goes out. If the watch itself is lost, no page may go on.
        .catch((error: unknown) => {
          if (gates.get(browser)?.passes === passes && !/Invalid InterceptionId/i.test(String(error))) void browser.close().catch(() => undefined);
        });
    });
    await watch.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    return watch;
  })();
  return { passes, session, users: 0 };
}

/** Returns how to let one request of the page through. Until then nothing of this browser reaches the network. */
export async function watchWholeBrowser(page: Page): Promise<(request: Sent) => void> {
  const browser = page.context().browser();
  if (!browser) throw new Error('BROWSER_GUARD_UNAVAILABLE');
  const gate = gates.get(browser) ?? open(browser);
  gates.set(browser, gate);
  gate.users++;
  page.context().once('close', () => {
    if (--gate.users || gates.get(browser) !== gate) return;
    gates.delete(browser);
    void gate.session.then(session => session.detach()).catch(() => undefined);
  });
  await gate.session;
  return request => { gate.passes.set(key(request), (gate.passes.get(key(request)) ?? 0) + 1); };
}

/** Permanent connections and more processes: nothing in the browser lets QAP watch them inside a worker. */
const without = (...names: string[]) => `for(const n of ${JSON.stringify(names)})for(let o=globalThis;o;o=Object.getPrototypeOf(o))delete o[n];`;
const CLOSED_IN_WORKER = `if(typeof WorkerGlobalScope!=='undefined'){${without('WebSocket', 'WebSocketStream', 'WebTransport', 'RTCPeerConnection', 'Worker', 'SharedWorker')}}`;

/** While someone signs in, a worker may compute but not ask for anything: only the page has a reason to talk to the system. */
const SILENT_WORKER = `if(typeof WorkerGlobalScope!=='undefined'){${without('fetch', 'fetchLater', 'XMLHttpRequest', 'EventSource')}`
  + `if(typeof importScripts==='function'){const load=importScripts.bind(globalThis),base=location.href;${without('importScripts')}globalThis.importScripts=(...urls)=>load(...urls.map(url=>{`
  + `const to=/^(?:blob|data):/i.test(url)?null:new URL(url,/^(?:blob|data):/i.test(base)?undefined:base);if(to&&!/\\.m?js$/i.test(to.pathname))throw new TypeError('blocked');return to?to.href:url}))}}`;

export const workerGuard = (silent: boolean): string => CLOSED_IN_WORKER + (silent ? SILENT_WORKER : '');

/** Before any code of the page, in every frame. */
function closeBackground(guard: string): void {
  const scope = globalThis as unknown as Record<string, unknown> & { Worker?: new (url: string | URL, options?: { type?: string }) => object };
  for (const name of ['SharedWorker', 'WebTransport', 'WebSocketStream', 'RTCPeerConnection', 'webkitRTCPeerConnection']) delete scope[name];
  const Native = scope.Worker;
  if (Native) {
    const { URL: Address, Blob: Piece } = globalThis;
    // A worker that is a file gets its guard when the file arrives. One that the page writes itself gets it here.
    scope.Worker = new Proxy(Native, { construct(target, [address, options]: [string | URL, { type?: string }?], made) {
      let url = String(address);
      if (/^\s*(?:blob|data):/i.test(url)) {
        const quoted = JSON.stringify(url);
        const code = options?.type === 'module' ? `import ${JSON.stringify('data:text/javascript,' + encodeURIComponent(guard))};import ${quoted};` : `${guard}importScripts(${quoted});`;
        url = Address.createObjectURL(new Piece([code], { type: 'text/javascript' }));
      }
      return Reflect.construct(target, [url, options], made) as object;
    } });
    (Native as unknown as { prototype: { constructor: unknown } }).prototype.constructor = scope.Worker;
  }
  // Rules to load pages in advance: they leave before anyone can stop them. The observer runs before the browser reads them.
  const drop = (node: Node) => {
    const rules = (item: Element) => { if (item.localName === 'script' && /^\s*speculationrules\s*$/i.test(item.getAttribute('type') ?? '')) item.remove(); };
    if (node instanceof Element) { rules(node); node.querySelectorAll('script').forEach(rules); }
  };
  const watch = (root: Node) => new MutationObserver(records => { for (const record of records) { record.addedNodes.forEach(drop); drop(record.target); } })
    .observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['type'] });
  watch(document);
  Element.prototype.attachShadow = new Proxy(Reflect.get(Element.prototype, 'attachShadow'), { apply: (attach, host, args) => {
    const root = Reflect.apply(attach, host, args) as ShadowRoot; watch(root); return root;
  } });
}

export const closeBackgroundOf = (page: Page, guard: string): Promise<unknown> => page.context().addInitScript(closeBackground, guard);

/** The file of a worker, with its guard first. Undefined if it is not code. */
export async function guardedWorkerFile(session: CDPSession, requestId: string, headers: ReadonlyArray<{ name: string; value: string }>, guard: string): Promise<string | undefined> {
  if (!/(?:java|ecma)script/i.test(headers.find(item => item.name.toLowerCase() === 'content-type')?.value ?? '')) return undefined;
  const { body, base64Encoded } = await session.send('Fetch.getResponseBody', { requestId });
  const module = `import ${JSON.stringify('data:text/javascript,' + encodeURIComponent(guard))};`;
  const text = Buffer.from(body, base64Encoded ? 'base64' : 'utf8').toString('utf8');
  return Buffer.from((/^\s*(?:import\b(?!\s*\()|export\b)/m.test(text) ? module : '') + guard + text).toString('base64');
}
