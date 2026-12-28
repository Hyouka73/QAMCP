import { createServer } from 'node:net';

import { launchOwnBrowser } from '@qap/shared';
import type { Browser } from 'playwright-core';

import type { CrawlerDependencies, CrawlerLimits } from './types.js';

/**
 * Launching is not navigating: a cold browser start is paid once per run and depends on the
 * host, not on the target route, so a short per-route deadline must not starve it.
 */
export const MIN_LAUNCH_TIMEOUT_MS = 5000;

/**
 * Browser launch deadline for a crawl: the per-route deadline raised to the launch floor,
 * always bounded by the global deadline. Never shorter than min(navigation, total).
 */
export function launchTimeoutMs(limits: Pick<CrawlerLimits, 'navigation_timeout_ms' | 'total_timeout_ms'>): number {
  return Math.min(Math.max(limits.navigation_timeout_ms, MIN_LAUNCH_TIMEOUT_MS), limits.total_timeout_ms);
}

/** Deny-only loopback proxy: never resolves or forwards any target, including CONNECT. */
export async function startDenyProxy(onConnection: () => void) {
  const proxy = createServer(socket => { onConnection(); socket.destroy(); });
  await new Promise<void>((resolve, reject) => {
    proxy.once('error', reject);
    proxy.listen(0, '127.0.0.1', () => { proxy.removeListener('error', reject); resolve(); });
  });
  const address = proxy.address();
  if (!address || typeof address === 'string') throw new Error('PROXY_UNAVAILABLE');
  return { url: `http://127.0.0.1:${address.port}`, close: () => new Promise<void>((resolve, reject) =>
    proxy.close(error => error ? reject(new Error('PROXY_CLEANUP_FAILED')) : resolve())) };
}

export async function launchIsolated(proxy: string, choice: CrawlerDependencies['browser'], timeout: number): Promise<Browser> {
  const { chromium } = await import('playwright-core');
  const deadline = Date.now() + timeout;
  const launch = (selected: NonNullable<CrawlerDependencies['browser']>) => {
    if (Date.now() >= deadline) throw new Error('BROWSER_UNAVAILABLE');
    return chromium.launch({ headless: true, timeout: Math.max(1, deadline - Date.now()),
      ...(selected.channel ? { channel: selected.channel } : {}),
      ...(selected.executable_path ? { executablePath: selected.executable_path } : {}),
      proxy: { server: proxy, bypass: '<-loopback>' },
      args: ['--disable-background-networking', '--disable-component-update', '--disable-sync',
        '--dns-prefetch-disable', '--disable-quic', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        // Older content-shell and current Chrome use different switch names. Both are
        // required here; the dynamic egress test verifies STUN at a real UDP receiver.
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--webrtc-ip-handling-policy=disable_non_proxied_udp'] });
  };
  try {
    return await (choice ? launch(choice) : launchOwnBrowser(async channel => launch(channel ? { channel } : {})));
  } catch { /* The person gets the way to install the browser; never a user profile. */ }
  throw new Error('BROWSER_UNAVAILABLE');
}
