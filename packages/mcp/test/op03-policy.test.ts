import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { loadHostComposition } from '../src/host-composition.js';
import { investigateReadme } from '../src/handlers/onboarding.js';

it('U09 U16 rejects invalid synthetic policies as a whole, including nonlocal and production inputs', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'op03-policy-')));
  const root = join(base,'root');
  mkdirSync(root);
  const pin = { projectId: 'proj-test', confirmationDigest: 'a'.repeat(64), url: 'http://127.0.0.1:43161/list' };
  const item = { pin, selector: '#title', requirement: 'list' };
  const cases = [
    ['test', [item], true], ['production', [item], false], ['test', [item,item], false],
    ['test', [{ ...item, expected: 'fabricated' }], false],
    ['test', [{ ...item, selector: 'body' }], false],
    ['test', [{ ...item, pin: { ...pin, url: 'https://example.invalid/' } }], false],
    ['test', [{ ...item, pin: { ...pin, url: pin.url + '?other' } }], false],
    ['test', [{ ...item, pin: { ...pin, confirmationDigest: 'stale' } }], false],
  ] as const;
  for (const [mode, list, allowed] of cases) {
    const host = await loadHostComposition({ NODE_ENV: mode, QAP_DISABLE_INTERACTIVE_AUTH: '1',
      QAP_MCP_WORKSPACE_ROOT: root, QAP_MCP_HOST_DATA_DIR: join(base,'host'),
      QAP_MCP_SYNTHETIC_READS: JSON.stringify(list) });
    try { expect(host.options.syntheticReads).toEqual(allowed ? [item] : undefined); }
    finally { host.close(); }
  }
  writeFileSync(join(root,'README.md'), 'No requiere cuenta. Requiere iniciar sesión.\n' + pin.url + '\n' + pin.url + '/two');
  expect(investigateReadme(root)).toMatchObject({ access_hint: 'conflict', location: undefined });
});
