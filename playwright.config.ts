import { randomBytes } from 'node:crypto';
import { defineConfig } from '@playwright/test';

// One tag per run (workers inherit it): test homes are /tmp/vte-<tag>-*, and the global teardown
// only ends stray daemons of this run, so parallel runs (other checkouts) never interfere.
process.env.VTE_RUN ??= randomBytes(3).toString('hex');

/**
 * Playwright drives only our own Electron app through `_electron.launch()`; no browsers are
 * installed or used. Every test launches the app with its own temporary VTERM_HOME and daemon.
 */
export default defineConfig({
  // A liveness bound, not a budget: tests that quit and relaunch the app two or three times need
  // well over a minute when the machine is heavily loaded (load ≈ 150 measured); every wait
  // inside a test is event-driven, budgets are asserted where they are measured.
  timeout: 120_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  workers: 4,
  reporter: [['list']],
  outputDir: 'test-results',
  globalTeardown: './tests/e2e/helpers/globalTeardown.ts',
  projects: [
    {
      name: 'e2e',
      testDir: 'tests/e2e',
      testMatch: /.*\.spec\.ts$/,
      testIgnore: /screenshots\.spec\.ts$/,
      // Four app windows run side by side. Measured over 13 full runs: about one test in 300
      // fails once — always a pointer- or focus-driven one (pane/explorer drags, ⌘-click on a
      // terminal link), a different one each time, and each passes 30/30 on its own. One retry
      // keeps a run from failing on that; such tests are still reported as "flaky".
      retries: 1,
    },
    { name: 'screenshots', testDir: 'tests/e2e', testMatch: /screenshots\.spec\.ts$/, workers: 1 },
    {
      name: 'packaged',
      testDir: 'tests/packaged',
      testMatch: /.*\.spec\.ts$/,
      workers: 1,
      timeout: 120_000,
    },
    {
      name: 'perf',
      testDir: 'tests/perf',
      testMatch: /.*\.spec\.ts$/,
      workers: 1,
      timeout: 180_000,
    },
  ],
});
