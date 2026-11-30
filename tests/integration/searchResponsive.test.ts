/**
 * Review finding #11: searching for "a" in a multi-megabyte single-line file must finish in
 * bounded time without blocking the (main-process) event loop. Real bundled ripgrep.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { SearchFileResult, SearchSummary } from '@shared/ipc/services/search';
import { RootWatchers } from '../../src/main/services/fs/rootWatchers';
import { helperEnv, LocalHost } from '../../src/main/services/hosts/localHost';
import { bundledRgPath } from '../../src/main/services/search/ripgrep';
import { MAX_SEARCH_MATCHES, SearchService } from '../../src/main/services/search/searchService';

let dir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'vt-search-big-')));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

it('a 3 MB minified line matching everywhere stays responsive and stops at the cap', async () => {
  // Deterministic "minified" text: ~300 000 occurrences of "a", multi-byte characters too.
  const unit = 'var aé=b+a;';
  writeFileSync(join(dir, 'bundle.min.js'), `${unit.repeat(Math.ceil(3_000_000 / unit.length))}\n`);
  writeFileSync(join(dir, 'small.txt'), 'a\n');
  const host = new LocalHost({
    launcher: { create: () => Promise.reject(new Error('no terminals')) },
    terminalConfig: () => ({ shell: '', shellIntegration: false }),
    integrationDir: '/nonexistent',
    loginShell: '/bin/zsh',
    baseEnv: () => ({ PATH: '/usr/bin:/bin', HOME: tmpdir() }),
    envOptions: {
      appVersion: '0.0.0',
      fallbackLocale: 'en_US.UTF-8',
      defaults: { HOME: tmpdir(), USER: 'test', SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' },
    },
  });
  const watchers = new RootWatchers();
  const files: SearchFileResult[] = [];
  let resolveDone: (summary: SearchSummary) => void = () => undefined;
  const done = new Promise<SearchSummary>((resolve) => {
    resolveDone = resolve;
  });
  const search = new SearchService({
    rgPath: bundledRgPath(),
    localHost: host,
    env: () => helperEnv(process.env),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    watchers,
    sink: {
      results: (_id, batch) => files.push(...batch),
      done: (_id, summary) => {
        resolveDone(summary);
      },
      filesChanged: () => undefined,
    },
  });

  // Event-loop lag probe: the longest gap between 5 ms ticks while the search runs.
  let last = performance.now();
  let worstGap = 0;
  const probe = setInterval(() => {
    const now = performance.now();
    worstGap = Math.max(worstGap, now - last);
    last = now;
  }, 5);
  const started = performance.now();
  try {
    search.start('s1', host, dir, {
      text: 'a',
      caseSensitive: true,
      wholeWord: false,
      regex: false,
      include: '',
      exclude: '',
      useIgnoreFiles: true,
    });
    const summary = await done;
    const elapsed = performance.now() - started;
    expect(summary.truncated).toBe(true);
    expect(summary.matches).toBe(MAX_SEARCH_MATCHES);
    expect(elapsed).toBeLessThan(3000);
    expect(worstGap).toBeLessThan(250);
    const big = files.find((file) => file.path === join(dir, 'bundle.min.js'));
    const line = big?.lines[0];
    expect(line?.line).toBe(1);
    // The preview is a short window whose ranges point at real "a"s.
    expect(line?.text.length).toBeLessThanOrEqual(402);
    for (const [start, end] of line?.ranges ?? []) expect(line?.text.slice(start, end)).toBe('a');
    expect(line?.ranges.length).toBeGreaterThan(0);
  } finally {
    clearInterval(probe);
    search.dispose();
    watchers.dispose();
  }
}, 30_000);
