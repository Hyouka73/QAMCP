// Vitest and inherited Node processes never need the native credential backend.
import { registerHooks } from 'node:module';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import './bundled-browser.mjs';

const self = pathToFileURL(fileURLToPath(import.meta.url)).href;
registerHooks({
  resolve(specifier, context, next) {
    return specifier === 'keytar' ? { shortCircuit: true, url: self } : next(specifier, context);
  },
});
const entries = new Map();
export default {
  async setPassword(service, account, value) { entries.set(JSON.stringify([service, account]), value); },
  async getPassword(service, account) { return entries.get(JSON.stringify([service, account])) ?? null; },
  async deletePassword(service, account) { return entries.delete(JSON.stringify([service, account])); },
};

// Only the Vitest setup entrypoint initializes a worker. Child processes keep their explicit host.
export function isolateWorker() {
  const home = mkdtempSync(join(tmpdir(), 'qap-vitest-'));
  if (process.platform === 'win32' && !process.env.PLAYWRIGHT_BROWSERS_PATH && process.env.LOCALAPPDATA)
    process.env.PLAYWRIGHT_BROWSERS_PATH = join(process.env.LOCALAPPDATA, 'ms-playwright');
  for (const key of Object.keys(process.env)) if (key.startsWith('QAP_')) delete process.env[key];
  // Real Windows layout: Chrome/Edge resolve USERPROFILE\AppData\Local and exit at launch if it is missing.
  const local = join(home, 'AppData', 'Local'), roaming = join(home, 'AppData', 'Roaming');
  for (const dir of [local, roaming, join(home, '.qap')]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  Object.assign(process.env, {
    HOME: home, USERPROFILE: home, APPDATA: roaming, LOCALAPPDATA: local,
    ...(process.platform === 'win32' ? { HOMEDRIVE: parse(home).root.slice(0, 2), HOMEPATH: home.slice(2) } : {}),
    QAP_MCP_HOST_DATA_DIR: join(home, '.qap'), QAP_TEST_WORKER_HOME: home,
    NODE_OPTIONS: '--import=' + self,
  });
}
