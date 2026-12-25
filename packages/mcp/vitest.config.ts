import { availableParallelism } from 'node:os';

import { defineConfig } from 'vitest/config';

// Each test file always runs in its own forked process: files change process.cwd() and
// process.env, so they must never share one. Only how many run at once is bounded.
//
// On Windows the bottleneck is not our CPU use but the antivirus inspecting every file the
// suites touch (SQLite stores, .qa trees, Chromium profiles), so more workers mostly make each
// file slower. Measured on 8 cores / 16 threads (wall time / sum of file durations):
//   3 workers: 11 min / 1840 s    4 workers: 10-14 min / 2110-3130 s    6 workers: 14 min / 4400 s
// 3 costs ~10% of wall time over the best run with 4 and keeps every test within half its time
// budget; with 4, any other load on the machine was enough to exhaust some 5 s budgets.
const maxWorkers = process.platform === 'win32'
  ? Math.max(1, Math.min(3, Math.floor(availableParallelism() / 2)))
  : 2;

// Mitigation, not a retry: on Windows a Node process that opens TCP connections (utcp-tool.test.ts) has been seen
// to abort with 0xc0000409. The cause is not confirmed; see packages/utcp/docs/caida-connect-windows.md.
const execArgv = process.platform === 'win32' ? ['--random-seed=1'] : [];

export default defineConfig({
  test: {
    setupFiles: ['../../scripts/vitest-setup.mjs'],
    pool: 'forks',
    isolate: true,
    fileParallelism: true,
    maxWorkers,
    execArgv,
  },
});
