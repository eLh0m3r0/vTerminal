/**
 * The `test` of every E2E spec: Playwright's, plus an automatic per-test cleanup. A test that
 * fails or times out never reaches its own `finally`; fixture teardown still runs, and it quits
 * the apps and ends the daemons (with their shells) the test left (helpers/app.ts). The global
 * teardown remains the last line of defence for processes started outside these helpers.
 */
import { test as base } from '@playwright/test';
import { cleanUpAfterTest } from './app';

export const test = base.extend<{ cleanup: undefined }>({
  cleanup: [
    // eslint-disable-next-line no-empty-pattern -- Playwright requires the fixtures argument.
    async ({}, use) => {
      await use(undefined);
      await cleanUpAfterTest();
    },
    { auto: true },
  ],
});

export { expect } from '@playwright/test';
