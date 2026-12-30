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
// to abort with 0xc0000409. It is a libuv bug fixed in Node 24.16.0; see packages/utcp/docs/caida-connect-windows.md.
const execArgv = process.platform === 'win32' ? ['--random-seed=1'] : [];

// Time budget of every test and hook that does not declare its own (vitest's defaults are 5 s and 10 s).
//
// These suites do real, durable disk work in every test (SQLite in WAL mode with synchronous=FULL,
// lock directories, .qa trees created and deleted, child Node processes), so how long a test takes
// follows whatever else is using the CPUs and the disk, not our code. The 5 s default was only
// checked on the 8 core / 16 thread machine above. The CI runner has 4 vCPUs for two workers, the
// processes and browsers they start, and the antivirus; there, three canonical-coverage tests that
// take 0.1-1.0 s locally exceeded 5 s in one run after passing in the previous one with the same
// code. Measured on that 16 thread machine for canonical-coverage.test.ts (slowest test without a
// budget of its own, hooks included / sum of the file):
//   nothing else running; 16 threads, or pinned to 4 or 2     1.9-2.5 s / 20-26 s
//   pinned to 4 CPUs kept busy by 4 other processes           3.8 s / 35 s
//   pinned to 4 CPUs, 8 loops writing and syncing files       3.0-4.1 s / 40-51 s
//   pinned to 4 CPUs while other mcp suites ran               2.6-4.2 s / 37-56 s
//   pinned to 2 CPUs, 2 workers, while other mcp suites ran   over 5 s, timed out / 67 s
// and, in that last setup with this budget, 6.9 s for a canonical-interview.test.ts test. So it is
// contention, not the number of cores alone, that multiplies a test's time, and which test falls is
// a matter of chance. On the runner two of the three were consecutive tests of 0.1 s and 0.3 s, which
// points to a process that barely advanced for some 10 s: 15-20 s would leave little room for that.
// 30 s is about 4 times the slowest test measured above, and it is the budget this package already
// gives by hand to its slow tests (`SLOW`, `{ timeout: 30_000 }`, `vi.setConfig`). It also covers
// the longest wait a passing test can legitimately make: FileSystemStorage retries its lifecycle
// lock for up to 3.75 s, and one test waits for it four times in a row. A test that really hangs is
// still reported, 25 s later than before. Hooks get the same budget because they do the same kind
// of work (fixtures built in beforeEach, whole trees deleted in afterEach) and the same stall would
// reach them. Tests, suites and files that set a budget keep theirs.
const defaultTimeoutMs = 30_000;

export default defineConfig({
  test: {
    setupFiles: ['../../scripts/vitest-setup.mjs'],
    pool: 'forks',
    isolate: true,
    fileParallelism: true,
    maxWorkers,
    execArgv,
    testTimeout: defaultTimeoutMs,
    hookTimeout: defaultTimeoutMs,
  },
});
