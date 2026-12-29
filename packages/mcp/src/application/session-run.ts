import { readProfiles, type SessionSignal, type StorageState } from '@qap/auth';
import type { AuthProfileRecord, EnvironmentRecord, TCCase } from '@qap/shared';

import { holdsSession, scopedState } from '../verified-handoff.js';

/** A session that ends this soon was not old: signing in again would only repeat it. */
const RECENT_MS = 120_000;
const STEPS = new Set(['navigate', 'waitFor', 'assert', 'screenshot']);

/** Without it nobody can tell later whether the session is still open. */
function signalOf(value: unknown, origin: string): SessionSignal | undefined {
  const { url, selector, marks, notices, refused } = (value ?? {}) as Partial<SessionSignal>;
  try {
    return new URL(url ?? '').origin === origin && typeof selector === 'string' && [marks, notices].every(list => Array.isArray(list) && list.every(mark => typeof mark === 'string'))
      ? { url: url!, selector, marks: marks!, notices: notices!, refused: refused === true } : undefined;
  } catch { return undefined; }
}

/** The saved session, only when it was given for this exact address, and without anything that belongs to another one. */
export function sessionForOrigin(root: string, saved: { profile: AuthProfileRecord; session: unknown }, environment: EnvironmentRecord, origin: string):
  { state: StorageState; recent: boolean; signal?: SessionSignal } | undefined {
  if (saved.profile.env_id !== environment.env_id || saved.profile.status !== 'verified') return undefined;
  const local = readProfiles(root).find(item => item.id === saved.profile.label && item.env === environment.name);
  if (!local?.verified || local.login_origin !== origin) return undefined;
  const { cookies = [], origins = [] } = (saved.session ?? {}) as Partial<StorageState>;
  const state = scopedState({ cookies, origins }, origin);
  if (!holdsSession(state)) return undefined;
  const age = Date.now() - Date.parse(local.verified_at ?? '');
  return { state, recent: age >= 0 && age < RECENT_MS, signal: signalOf((saved.session as { signal?: unknown }).signal, origin) };
}

/** Only opening pages of this system, waiting and checking. Reading a value to use it later would keep text of a page. */
export function runsWithSession(testCase: TCCase, origin: string): boolean {
  return testCase.steps[0]?.type === 'navigate' && testCase.steps.some(step => step.type === 'assert') && testCase.steps.every(step => {
    if (!STEPS.has(step.type)) return false;
    if (step.type === 'assert') return Boolean(step.selector?.trim());
    if (step.type !== 'navigate') return true;
    try {
      const url = new URL(step.url ?? '');
      return url.origin === origin && !url.username && !url.password && !/[{}]/.test(step.url ?? '');
    } catch { return false; }
  });
}
