/**
 * Read-only git status of a workspace through its Host (`git` via exec, never a shell):
 * `rev-parse --show-toplevel` finds the repository, then one porcelain-v2 status limited to the
 * workspace's subtree. `--no-optional-locks` keeps us from ever contending with the user's own
 * git commands for index.lock. Every call goes through `safeGit` (no fsmonitor, hooks or
 * repository-defined filter programs). Refreshes are coalesced: at most one runs, one more is queued.
 */
import { EMPTY_GIT, parsePorcelainV2, toSnapshot } from '@shared/explorer/git';
import type { GitSnapshot } from '@shared/explorer/types';
import { HostError, type Host } from '@shared/host/types';
import { safeGit, safeGitInWorkTree } from './safeGit';

const STATUS_TIMEOUT_MS = 20_000;
const MAX_OUTPUT = 64 * 1024 * 1024;

const decoder = new TextDecoder();

export async function readGitStatus(host: Host, root: string): Promise<GitSnapshot> {
  let top;
  try {
    top = await safeGit(host, ['rev-parse', '--show-toplevel'], {
      cwd: root,
      timeoutMs: 5000,
    });
  } catch (error) {
    // `git` itself is missing (not the workspace folder: that error names the directory).
    if (error instanceof HostError && error.code === 'not-found' && error.path !== root)
      return { ...EMPTY_GIT, gitMissing: true };
    throw error;
  }
  if (top.exitCode !== 0) return EMPTY_GIT;
  const repoRoot = decoder.decode(top.stdout).trim();
  const status = await safeGitInWorkTree(
    host,
    [
      '--no-optional-locks',
      'status',
      '--porcelain=v2',
      '--branch',
      '-z',
      '--untracked-files=normal',
      '--ignored=traditional',
      // Never run git inside submodules: their config is the repository's, too (safeGit.ts).
      '--ignore-submodules=all',
      '--',
      '.',
    ],
    { cwd: root, timeoutMs: STATUS_TIMEOUT_MS, maxOutputBytes: MAX_OUTPUT },
  );
  if (status.exitCode !== 0) {
    return { ...EMPTY_GIT, repo: true, error: decoder.decode(status.stderr).trim().slice(0, 500) };
  }
  const realRoot = await host.fs.realpath(root);
  return toSnapshot(parsePorcelainV2(decoder.decode(status.stdout)), repoRoot, realRoot, root);
}

/** Debounced, coalesced git refreshes for one workspace. */
export class GitMonitor {
  private running: Promise<GitSnapshot> | null = null;
  private queued = false;
  private timer: NodeJS.Timeout | null = null;
  /** When the refresh now waiting was first asked for (monotonic). */
  private waitingSince = 0;
  private disposed = false;

  constructor(
    private readonly read: () => Promise<GitSnapshot>,
    private readonly publish: (snapshot: GitSnapshot) => void,
    private readonly debounceMs = 300,
    private readonly maxWaitMs = 2000,
  ) {}

  /** Refreshes now (or right after the running refresh) and resolves with the result. */
  refresh(): Promise<GitSnapshot> {
    if (this.running) {
      this.queued = true;
      return this.running.then(() => this.running ?? this.refresh());
    }
    const run = this.read()
      .catch((error: unknown) => ({
        ...EMPTY_GIT,
        error: error instanceof Error ? error.message : String(error),
      }))
      .then((snapshot) => {
        if (!this.disposed) this.publish(snapshot);
        return snapshot;
      })
      .finally(() => {
        this.running = null;
        if (this.queued && !this.disposed) {
          this.queued = false;
          void this.refresh();
        }
      });
    this.running = run;
    return run;
  }

  /** Called on file-system events: one refresh after things settle, or while they do not. */
  schedule(): void {
    if (this.disposed) return;
    const now = performance.now();
    if (this.timer) clearTimeout(this.timer);
    else this.waitingSince = now;
    const left = this.waitingSince + this.maxWaitMs - now;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        void this.refresh();
      },
      Math.max(0, Math.min(this.debounceMs, left)),
    );
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
  }
}
