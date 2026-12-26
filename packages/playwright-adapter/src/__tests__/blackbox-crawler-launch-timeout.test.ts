import type { IKnowledgeStore } from '@qap/engine';
import type { EnvironmentPolicy } from '@qap/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { launchIsolated, launchTimeoutMs, MIN_LAUNCH_TIMEOUT_MS } from '../crawler/browser.js';
import { BlackBoxCrawler } from '../crawler/service.js';
import type { BlackBoxCrawlerInput } from '../crawler/types.js';

// Only the browser launch is replaced: no real browser starts here. The deny proxy and the
// deadline rule stay real, so this file never competes with the real-Chromium crawler suite.
vi.mock('../crawler/browser.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../crawler/browser.js')>()),
  launchIsolated: vi.fn(),
}));

const cases = [
  { navigation_timeout_ms: 1000, total_timeout_ms: 10000, expected: 5000 },
  { navigation_timeout_ms: 1000, total_timeout_ms: 2000, expected: 2000 },
  { navigation_timeout_ms: 30000, total_timeout_ms: 120000, expected: 30000 },
] as const;

const origin = 'http://127.0.0.1:9';
const environment: EnvironmentPolicy = { application_id: 'crawler-launch', environment_id: 'local', name: 'synthetic',
  base_url: origin, is_production: false, destructive_actions_allowed: false, safe_domains: ['127.0.0.1'] };

/** Minimal context-only store: a failed launch observes nothing, so nothing is ever committed. */
function contextStore(): { store: IKnowledgeStore; commit: ReturnType<typeof vi.fn> } {
  const commit = vi.fn();
  const get = async (_applicationId: string, kind: string) =>
    ({ revision: 1, entity: kind === 'environment' ? environment : { application_id: environment.application_id } });
  return { store: { contract_version: 1, get, commit } as unknown as IKnowledgeStore, commit };
}

function input(limits: BlackBoxCrawlerInput['limits']): BlackBoxCrawlerInput {
  return { application_id: environment.application_id, environment, target_url: `${origin}/`,
    authorization: { read_only_acknowledged: true, navigation_urls: [`${origin}/`], allowed_ips: ['127.0.0.1'] }, limits };
}

describe('crawler browser launch deadline', () => {
  beforeEach(() => {
    vi.mocked(launchIsolated).mockReset();
    vi.mocked(launchIsolated).mockRejectedValue(new Error('BROWSER_UNAVAILABLE'));
  });

  it.each(cases)('derives $expected ms from navigation $navigation_timeout_ms / total $total_timeout_ms',
    ({ expected, ...limits }) => {
      expect(launchTimeoutMs(limits)).toBe(expected);
    });

  it('never shortens the previous deadline, never exceeds the total and grants the floor to short routes', () => {
    const samples = [1, 999, 1000, 4999, 5000, 5001, 15000, 30000, 120000];
    for (const navigation_timeout_ms of samples) {
      for (const total_timeout_ms of samples) {
        const timeout = launchTimeoutMs({ navigation_timeout_ms, total_timeout_ms });
        expect(timeout).toBeGreaterThanOrEqual(Math.min(navigation_timeout_ms, total_timeout_ms));
        expect(timeout).toBeLessThanOrEqual(total_timeout_ms);
        if (navigation_timeout_ms < MIN_LAUNCH_TIMEOUT_MS) {
          expect(timeout).toBe(Math.min(MIN_LAUNCH_TIMEOUT_MS, total_timeout_ms));
        }
      }
    }
  });

  it.each(cases)('launches with $expected ms for navigation $navigation_timeout_ms / total $total_timeout_ms',
    async ({ expected, ...limits }) => {
      const { store, commit } = contextStore();
      const result = await new BlackBoxCrawler(store, { browser: { channel: 'chrome' } }).run(input(limits));
      expect(launchIsolated).toHaveBeenCalledTimes(1);
      expect(launchIsolated).toHaveBeenCalledWith(
        expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/), { channel: 'chrome' }, expected);
      // The route deadline itself is untouched: only the launch gets the floor.
      expect(result.limits).toMatchObject(limits);
      expect(result.warnings).toContain('BROWSER_OR_PROXY_UNAVAILABLE');
      expect(result.routes).toEqual([expect.objectContaining({ state: 'candidate', reason: 'BROWSER_OR_PROXY_UNAVAILABLE' })]);
      expect(result.status).toBe('indeterminate');
      expect(result.cleanup).toEqual({ browser_closed: true, proxy_closed: true });
      expect(commit).not.toHaveBeenCalled();
    });
});
