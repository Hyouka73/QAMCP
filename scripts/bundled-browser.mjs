/**
 * Tests and development scripts use the headless shell that Playwright installs, never the Chrome or Edge of the person.
 *
 * On Windows, opening the installed Chrome with a new profile was seen to count as a failed sign-in of the
 * Windows account, and ten of them lock it. The full Chromium of Playwright, the one with a window, counts too.
 * Here those starts fail as if the browser were not installed. The product is not changed.
 *
 * A test that really needs the installed browser sets QAP_TEST_INSTALLED_BROWSER=1 only while it runs.
 */
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const INSTALLED = /[\\/](?:Google[\\/]Chrome[^\\/]*|Microsoft[\\/]Edge[^\\/]*|google[\\/]chrome[^\\/]*|microsoft[\\/]msedge[^\\/]*|Google Chrome[^\\/]*\.app|Microsoft Edge[^\\/]*\.app)[\\/]/;
const FULL_CHROMIUM = /[\\/]chromium-\d+[\\/]/;
const QAP_ENTRY = /[\\/]dist[\\/](?:server|entrypoint)\.js$/;
const patched = Symbol.for('qap.test.bundled-browser');

if (!childProcess[patched]) {
  childProcess[patched] = true;
  for (const name of ['spawn', 'spawnSync', 'execFileSync']) {
    const original = childProcess[name];
    childProcess[name] = function (command, args, ...rest) {
      if (process.env.QAP_TEST_INSTALLED_BROWSER !== '1' && (INSTALLED.test(String(command)) || FULL_CHROMIUM.test(String(command)))) {
        throw new Error(`Executable doesn't exist at ${command} (tests use the headless shell of Playwright)`);
      }
      // A server started with its own environment does not inherit NODE_OPTIONS.
      const own = command === process.execPath && Array.isArray(args) && args.some(item => QAP_ENTRY.test(String(item)));
      return original.call(this, command, own ? ['--import', import.meta.url, ...args] : args, ...rest);
    };
  }
  syncBuiltinESMExports();
}
