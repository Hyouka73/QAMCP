import { registerHooks } from 'node:module';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

// Loaded explicitly by the synthetic Stdio harness only.
registerHooks({
  resolve(specifier, context, next) {
    return specifier === 'keytar' ? { shortCircuit: true, url: import.meta.url } : next(specifier, context);
  },
});
const dir = join(process.env.QAP_MCP_HOST_DATA_DIR, 'synthetic-keychain');
const file = (service, account) => join(dir, createHash('sha256').update(JSON.stringify([service, account])).digest('hex'));
export default {
  async getPassword(service, account) {
    const stored = file(service, account);
    return existsSync(stored) ? readFileSync(stored, 'utf8') : null;
  },
  async setPassword(service, account, password) {
    writeFileSync(file(service, account), password, { mode: 0o600 });
  },
  async deletePassword(service, account) {
    const stored = file(service, account);
    if (!existsSync(stored)) return false;
    unlinkSync(stored);
    return true;
  },
};
