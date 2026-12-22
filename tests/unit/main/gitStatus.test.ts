import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GitSnapshot } from '@shared/explorer/types';
import { GitMonitor, readGitStatus } from '../../../src/main/services/git/gitStatus';
import { tempDir, testHost } from './helpers/host';

const host = testHost();
let dir: string;
let repo: string;

function git(...args: string[]): void {
  execFileSync('git', args, {
    cwd: repo,
    env: {
      PATH: '/usr/bin:/bin',
      HOME: dir,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.invalid',
    },
    stdio: 'ignore',
  });
}

beforeEach(() => {
  dir = tempDir('vt-git-');
  repo = join(dir, 'repo');
  mkdirSync(join(repo, 'pkg', 'src'), { recursive: true });
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n*.log\n');
  writeFileSync(join(repo, 'pkg', 'src', 'tracked.ts'), 'one\n');
  writeFileSync(join(repo, 'pkg', 'remove.ts'), 'bye\n');
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('readGitStatus', () => {
  it('reports branch, changes, untracked folders and ignored entries', async () => {
    writeFileSync(join(repo, 'pkg', 'src', 'tracked.ts'), 'two\n');
    rmSync(join(repo, 'pkg', 'remove.ts'));
    writeFileSync(join(repo, 'new.txt'), 'n');
    mkdirSync(join(repo, 'fresh', 'deep'), { recursive: true });
    writeFileSync(join(repo, 'fresh', 'deep', 'x.ts'), 'x');
    mkdirSync(join(repo, 'node_modules', 'lib'), { recursive: true });
    writeFileSync(join(repo, 'node_modules', 'lib', 'i.js'), '');
    writeFileSync(join(repo, 'debug.log'), '');
    const snapshot = await readGitStatus(host, repo);
    expect(snapshot).toMatchObject({ repo: true, branch: 'main', detached: false, dirty: true });
    expect(snapshot.changes).toEqual({
      [join(repo, 'pkg', 'src', 'tracked.ts')]: 'modified',
      [join(repo, 'pkg', 'remove.ts')]: 'deleted',
      [join(repo, 'new.txt')]: 'untracked',
      [join(repo, 'fresh')]: 'untracked',
    });
    expect([...snapshot.ignored].sort()).toEqual([
      join(repo, 'debug.log'),
      join(repo, 'node_modules'),
    ]);
  });

  it('works in a sub-directory of a repository opened through a symlink', async () => {
    writeFileSync(join(repo, 'pkg', 'src', 'tracked.ts'), 'changed\n');
    writeFileSync(join(repo, 'outside.txt'), 'not in the workspace');
    const link = join(dir, 'ws-link');
    symlinkSync(join(repo, 'pkg'), link);
    const snapshot = await readGitStatus(host, link);
    expect(snapshot.changes).toEqual({ [join(link, 'src', 'tracked.ts')]: 'modified' });
  });

  it('reports a clean repository and a plain folder', async () => {
    expect(await readGitStatus(host, repo)).toMatchObject({
      repo: true,
      dirty: false,
      changes: {},
    });
    const plain = join(dir, 'plain');
    mkdirSync(plain);
    expect(await readGitStatus(host, plain)).toMatchObject({ repo: false, branch: null });
  });

  it('shows a detached HEAD by its short commit', async () => {
    git('checkout', '-q', '--detach');
    const snapshot = await readGitStatus(host, repo);
    expect(snapshot.detached).toBe(true);
    expect(snapshot.branch).toMatch(/^[0-9a-f]{7}$/);
  });

  it('handles thousands of changed files', async () => {
    mkdirSync(join(repo, 'many'));
    for (let i = 0; i < 3000; i += 1) writeFileSync(join(repo, 'many', `f${i}.txt`), String(i));
    git('add', 'many');
    const started = performance.now();
    const snapshot = await readGitStatus(host, repo);
    console.info(
      `[perf] git status with 3000 added files: ${(performance.now() - started).toFixed(0)} ms`,
    );
    expect(Object.keys(snapshot.changes)).toHaveLength(3000);
    // Writing and `git add`ing 3000 files dominates (status itself is ~50 ms); on a loaded
    // machine that setup alone can pass the 5 s default.
  }, 30_000);
});

describe('GitMonitor', () => {
  it('coalesces refreshes: one running, at most one queued', async () => {
    let reads = 0;
    let release: (() => void) | null = null;
    const published: GitSnapshot[] = [];
    const monitor = new GitMonitor(
      () =>
        new Promise((resolve) => {
          reads += 1;
          release = () => {
            resolve({
              repo: true,
              branch: `b${reads}`,
              detached: false,
              dirty: false,
              changes: {},
              ignored: [],
              truncated: false,
            });
          };
        }),
      (snapshot) => published.push(snapshot),
      10,
    );
    const first = monitor.refresh();
    const second = monitor.refresh();
    const third = monitor.refresh();
    expect(reads).toBe(1);
    (release as unknown as () => void)();
    expect((await first).branch).toBe('b1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reads).toBe(2);
    (release as unknown as () => void)();
    expect((await second).branch).toBe('b2');
    expect((await third).branch).toBe('b2');
    expect(published.map((s) => s.branch)).toEqual(['b1', 'b2']);
    monitor.dispose();
  });

  it('turns read failures into an error snapshot', async () => {
    const published: GitSnapshot[] = [];
    const monitor = new GitMonitor(
      () => Promise.reject(new Error('boom')),
      (snapshot) => published.push(snapshot),
    );
    expect(await monitor.refresh()).toMatchObject({ repo: false, error: 'boom' });
    expect(published).toHaveLength(1);
  });
});

describe('GitMonitor under constant changes', () => {
  it('refreshes every now and then, not only once things settle', async () => {
    const snapshots: GitSnapshot[] = [];
    const monitor = new GitMonitor(
      () => readGitStatus(host, repo),
      (snapshot) => snapshots.push(snapshot),
      100,
      300,
    );
    writeFileSync(join(repo, 'new.txt'), 'n');
    const events = setInterval(() => {
      monitor.schedule();
    }, 20);
    try {
      await expect.poll(() => snapshots.length, { timeout: 10_000 }).toBeGreaterThan(0);
    } finally {
      clearInterval(events);
      monitor.dispose();
    }
  });
});
