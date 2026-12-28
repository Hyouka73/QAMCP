import { defineConfig } from 'vitest/config';

// Tests open the Chromium of Playwright, never the installed Chrome or Edge.
export default defineConfig({ test: { setupFiles: ['../../scripts/bundled-browser.mjs'] } });
