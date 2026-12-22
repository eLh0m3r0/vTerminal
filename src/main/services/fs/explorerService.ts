/**
 * Main-process side of the explorer IPC service. Everything goes through the workspace's Host;
 * OS integration (dialogs, Trash, drag, clipboard) is injected so this class stays testable
 * without Electron. Paths are confined by `PathAccess` (ARCHITECTURE.md "Path access"): reads at
 * or below the workspace root, changes only where the real folder is inside the real root,
 * import sources only when granted (Finder drop / clipboard) or inside a local workspace,
 * download targets only folders main itself asked the user for.
 */
import type { ServiceImpl } from '@shared/ipc/define';
import type { Services } from '@shared/ipc/contract';
import { HostError, type Host, type HostFs } from '@shared/host/types';
import {
  EMPTY_EXPLORER_STATE,
  explorerStateSchema,
  type ExplorerState,
} from '@shared/explorer/state';
import {
  basename,
  dirname,
  isWorkInProgressPath,
  join,
  nameProblem,
  normalizePath,
} from '@shared/explorer/paths';
import { canonicalPathProblem } from '@shared/schema';
import type { GitSnapshot, PathResult, RootStatus, TransferProgress } from '@shared/explorer/types';
import * as v from '@shared/schema';
import { IpcError } from '../../ipc/register';
import type { Logger } from '../../log';
import { openWithDefaultApp } from '../access/launchable';
import type { PathAccess } from '../access/pathAccess';
import { GitMonitor, readGitStatus } from '../git/gitStatus';
import { listDirectory, type Roots } from './listing';
import { itemError, runTransfer, type ConflictChoice, type ConflictQuestion } from './transfer';
import type { RootWatchers } from './rootWatchers';
import { WatchHub } from './watchHub';

export interface ExplorerEvents {
  readonly changed: (workspaceId: string, paths: string[]) => void;
  readonly root: (workspaceId: string, status: RootStatus) => void;
  readonly git: (workspaceId: string, snapshot: GitSnapshot) => void;
  readonly progress: (progress: TransferProgress) => void;
}

export interface ExplorerDeps {
  readonly hostFor: (workspaceId: string) => Host;
  /** The shared per-root watchers (also used by the quick-open file list). */
  readonly watchers: RootWatchers;
  /** Path confinement and grants (roots of the workspaces, grants for outside paths). */
  readonly access: PathAccess;
  readonly localFs: HostFs;
  /** The local machine has a Trash (it always has; false only in tests). */
  readonly localTrash: boolean;
  /** Asks for a local folder to download into (native sheet); null when cancelled. */
  readonly pickFolder: () => Promise<string | null>;
  readonly events: ExplorerEvents;
  readonly askConflict: (
    question: ConflictQuestion,
  ) => Promise<{ choice: ConflictChoice; all: boolean }>;
  readonly confirmDelete: (names: readonly string[], permanent: boolean) => Promise<boolean>;
  readonly confirmTrash: () => boolean;
  /** "May run a program — open anyway?" before opening such a file with its default app. */
  readonly confirmLaunch: (name: string) => Promise<boolean>;
  readonly openPath: (path: string) => Promise<void>;
  readonly startDrag: (paths: readonly string[]) => void;
  readonly writeClipboardFiles: (paths: readonly string[]) => void;
  readonly readClipboardFiles: () => Promise<string[]>;
  readonly loadState: () => unknown;
  readonly saveState: (state: ExplorerState) => void;
  readonly logger: Logger;
}

type Impl = ServiceImpl<Services['explorer']>;

/** Trashed items remembered for Undo (the renderer's undo stack holds 20 operations). */
const MAX_RESTORABLE = 500;

/** Remembers where an item of a workspace went in the Trash; the oldest are forgotten first. */
function remember(
  map: Map<string, string>,
  workspaceId: string,
  path: string,
  resulting: string,
): void {
  const key = `${workspaceId}\0${path}`;
  map.delete(key);
  map.set(key, resulting);
  while (map.size > MAX_RESTORABLE) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

async function exists(fs: HostFs, path: string): Promise<boolean> {
  try {
    await fs.lstat(path);
    return true;
  } catch (error) {
    if (error instanceof HostError && error.code === 'not-found') return false;
    throw error;
  }
}

/**
 * Folders saved by older versions may be spelled non-canonically ("..", trailing "/"); every path
 * the renderer sends back must be canonical, so they are normalised (and deduplicated) on load.
 */
export function canonicalExplorerState(state: ExplorerState): ExplorerState {
  const workspaces: Record<string, { expanded: string[] }> = {};
  for (const [id, view] of Object.entries(state.workspaces))
    workspaces[id] = { expanded: [...new Set(view.expanded.map(normalizePath))] };
  return { ...state, workspaces };
}

export class ExplorerService implements Impl {
  private readonly hub: WatchHub;
  private readonly monitors = new Map<string, { root: string; monitor: GitMonitor }>();
  private readonly realRoots = new Map<string, Roots>();
  private readonly jobs = new Map<string, AbortController>();
  /** Called once no transfer runs any more (see `stopAll`). */
  private readonly whenIdle: (() => void)[] = [];
  private closing = false;
  /**
   * Where this service put trashed items (key: workspace id + NUL + original path), so Undo can
   * move them back. Only paths it trashed itself can be restored: the renderer never names a
   * source outside the workspace. Bounded; the oldest entries are forgotten first.
   */
  private readonly trashed = new Map<string, string>();
  /** Same for items a transfer's Replace moved to the Trash (key: workspace id + NUL + path). */
  private readonly replaced = new Map<string, string>();
  /** Folders the user picked in the download sheet, each good for one export job. */
  private readonly exportTargets = new Set<string>();

  constructor(private readonly deps: ExplorerDeps) {
    this.hub = new WatchHub(deps.watchers);
  }

  // --- helpers ---

  private root(workspaceId: string): string {
    return this.deps.access.rootOf(workspaceId);
  }

  private inside(workspaceId: string, path: string): string {
    return this.deps.access.inside(workspaceId, path);
  }

  private async roots(workspaceId: string, host: Host): Promise<Roots> {
    const logical = this.root(workspaceId);
    const cached = this.realRoots.get(workspaceId);
    if (cached?.logical === logical) return cached;
    const roots = { logical, real: await host.fs.realpath(logical) };
    this.realRoots.set(workspaceId, roots);
    return roots;
  }

  private monitor(workspaceId: string): GitMonitor {
    const root = this.root(workspaceId);
    const existing = this.monitors.get(workspaceId);
    if (existing?.root === root) return existing.monitor;
    existing?.monitor.dispose();
    const host = this.deps.hostFor(workspaceId);
    const monitor = new GitMonitor(
      () => readGitStatus(host, root),
      (snapshot) => {
        this.deps.events.git(workspaceId, snapshot);
      },
    );
    this.monitors.set(workspaceId, { root, monitor });
    return monitor;
  }

  /** Hosts without a watcher: our own changes refresh git (watched hosts do it on events). */
  private changedByUs(workspaceId: string): void {
    if (!this.deps.hostFor(workspaceId).capabilities.watch) this.monitor(workspaceId).schedule();
  }

  private static checkName(name: string): void {
    const problem = nameProblem(name);
    if (problem) throw new IpcError('invalid-name', `invalid name (${problem})`);
  }

  // --- IPC methods ---

  list: Impl['list'] = async (workspaceId, path, dates) => {
    this.inside(workspaceId, path);
    const host = this.deps.hostFor(workspaceId);
    return listDirectory(host.fs, path, await this.roots(workspaceId, host), dates);
  };

  watch: Impl['watch'] = async (workspaceId) => {
    const host = this.deps.hostFor(workspaceId);
    const root = this.root(workspaceId);
    this.realRoots.delete(workspaceId);
    return this.hub.watch(workspaceId, host, root, {
      changed: (paths) => {
        const visible = paths.filter((path) => !isWorkInProgressPath(path));
        if (visible.length === 0) return;
        this.deps.events.changed(workspaceId, visible);
        this.monitor(workspaceId).schedule();
      },
      root: (status) => {
        this.realRoots.delete(workspaceId);
        this.deps.events.root(workspaceId, status);
      },
    });
  };

  unwatch: Impl['unwatch'] = (workspaceId) => {
    this.hub.unwatch(workspaceId);
  };

  create: Impl['create'] = async (workspaceId, path, kind) => {
    ExplorerService.checkName(basename(path));
    await this.deps.access.writableEntry(workspaceId, path);
    const host = this.deps.hostFor(workspaceId);
    if (kind === 'directory') await host.fs.mkdir(path);
    else await host.fs.writeFile(path, new Uint8Array(), { exclusive: true, atomic: false });
    this.changedByUs(workspaceId);
    return null;
  };

  rename: Impl['rename'] = async (workspaceId, path, name) => {
    const root = this.inside(workspaceId, path);
    if (path === root)
      throw new IpcError('invalid-arguments', 'the workspace root cannot be renamed here');
    ExplorerService.checkName(name);
    await this.deps.access.writableEntry(workspaceId, path);
    const target = join(dirname(path), name);
    if (target !== path) await this.deps.hostFor(workspaceId).fs.rename(path, target);
    this.changedByUs(workspaceId);
    return target;
  };

  transfer: Impl['transfer'] = async (request) => {
    if (this.jobs.has(request.jobId)) throw new IpcError('invalid-arguments', 'duplicate job id');
    // Registered before the (asynchronous) checks, so a cancel sent right away is not lost.
    const controller = new AbortController();
    this.jobs.set(request.jobId, controller);
    if (this.closing) controller.abort();
    try {
      await this.checkTransfer(request);
      const host = this.deps.hostFor(request.workspaceId);
      return await runTransfer(request, {
        host,
        localFs: this.deps.localFs,
        localTrash: this.deps.localTrash,
        ask: this.deps.askConflict,
        signal: controller.signal,
        onProgress: this.deps.events.progress,
        // Downloads replace local files outside the workspace: those stay in the Trash.
        ...(request.kind !== 'export'
          ? {
              onReplaced: (target: string, trashedTo: string) => {
                remember(this.replaced, request.workspaceId, target, trashedTo);
              },
            }
          : {}),
      });
    } finally {
      this.jobs.delete(request.jobId);
      if (this.jobs.size === 0) for (const done of this.whenIdle.splice(0)) done();
      this.realRoots.delete(request.workspaceId);
      if (request.kind !== 'export') this.changedByUs(request.workspaceId);
    }
  };

  /**
   * Sources and target of a transfer. Copy/move/duplicate/export sources lie below the root (a
   * moved or duplicated one changes its real parent folder, so that must be inside the real
   * root); import sources come from Finder (granted) or another local workspace. The target
   * folder must be writable inside the root, or — for a download — a folder the user just
   * picked in the download sheet (used up by this job).
   */
  private async checkTransfer(request: Parameters<Impl['transfer']>[0]): Promise<void> {
    const { workspaceId, kind } = request;
    const root = this.root(workspaceId);
    for (const source of request.sources) {
      if (kind === 'import') {
        if (request.move === true) await this.deps.access.movableImportSource(source);
        else this.deps.access.importable(source);
        continue;
      }
      this.inside(workspaceId, source);
      if (source === root)
        throw new IpcError('outside-workspace', 'the workspace root cannot be transferred');
      if (kind === 'move' || kind === 'duplicate')
        await this.deps.access.writableEntry(workspaceId, source);
    }
    if (kind === 'export') {
      if (
        canonicalPathProblem(request.targetDir) !== null ||
        !this.exportTargets.delete(request.targetDir)
      )
        throw new IpcError('outside-workspace', 'downloads go only to a folder picked for them');
    } else if (kind !== 'duplicate') {
      await this.deps.access.writableDirectory(workspaceId, request.targetDir);
    }
  }

  pickDownloadFolder: Impl['pickDownloadFolder'] = async () => {
    const folder = await this.deps.pickFolder();
    if (folder !== null && canonicalPathProblem(folder) === null) {
      this.exportTargets.clear();
      this.exportTargets.add(folder);
    }
    return folder;
  };

  cancel: Impl['cancel'] = (jobId) => {
    this.jobs.get(jobId)?.abort();
  };

  /** Transfers running now. */
  runningJobs(): number {
    return this.jobs.size;
  }

  /**
   * Stops every transfer (each rolls back what it had not finished) — when the page that
   * started them goes away: nothing would show their progress, conflicts or results.
   */
  cancelAll(): void {
    for (const controller of this.jobs.values()) controller.abort();
  }

  /**
   * Before the app quits: stops every transfer (and any that would still start) and waits until
   * each has rolled back, but not for ever — a lost connection must not keep the app open.
   */
  async stopAll(timeoutMs = 10_000): Promise<void> {
    this.closing = true;
    this.cancelAll();
    if (this.jobs.size === 0) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      this.whenIdle.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  delete: Impl['delete'] = async (workspaceId, paths) => {
    for (const path of paths) await this.deps.access.writableEntry(workspaceId, path);
    const host = this.deps.hostFor(workspaceId);
    const permanent = !host.capabilities.trash;
    const names = paths.map(basename);
    if (
      (permanent || this.deps.confirmTrash()) &&
      !(await this.deps.confirmDelete(names, permanent))
    )
      return { cancelled: true, items: [] };
    const items: PathResult[] = [];
    for (const path of paths) {
      try {
        if (permanent) {
          await host.fs.remove(path, { recursive: true });
          items.push({ path });
        } else {
          const resulting = await host.fs.trash(path);
          if (resulting) remember(this.trashed, workspaceId, path, resulting);
          items.push(resulting ? { path, restorable: true } : { path });
        }
      } catch (error) {
        items.push({ path, error: itemError(error) });
      }
    }
    this.changedByUs(workspaceId);
    return { cancelled: false, items };
  };

  restore: Impl['restore'] = async (workspaceId, paths) => {
    for (const path of paths) this.inside(workspaceId, path);
    for (const path of paths) {
      // A folder replaced by a link to elsewhere since the delete: never restore through it.
      if (this.trashed.has(`${workspaceId}\0${path}`))
        await this.deps.access.writableEntry(workspaceId, path);
    }
    const host = this.deps.hostFor(workspaceId);
    const items: PathResult[] = [];
    for (const path of paths) {
      const key = `${workspaceId}\0${path}`;
      const resulting = this.trashed.get(key);
      try {
        if (!resulting)
          throw new HostError('not-found', `${basename(path)} cannot be put back`, path);
        // Never overwrites: something new at the original path keeps its place.
        await host.fs.rename(resulting, path);
        this.trashed.delete(key);
        items.push({ path });
      } catch (error) {
        items.push({ path, error: itemError(error) });
      }
    }
    this.changedByUs(workspaceId);
    return items;
  };

  restoreReplaced: Impl['restoreReplaced'] = async (workspaceId, paths) => {
    for (const path of paths) this.inside(workspaceId, path);
    for (const path of paths) {
      // It trashes what is there now and moves the old item back: a change of the tree, so the
      // real folder must still be inside the workspace (no link to elsewhere since the job).
      if (this.replaced.has(`${workspaceId}\0${path}`))
        await this.deps.access.writableEntry(workspaceId, path);
    }
    const host = this.deps.hostFor(workspaceId);
    const items: PathResult[] = [];
    for (const path of paths) {
      const key = `${workspaceId}\0${path}`;
      const resulting = this.replaced.get(key);
      try {
        if (!resulting)
          throw new HostError('not-found', `${basename(path)} cannot be put back`, path);
        // The replacement (if it is still there) makes room by going to the Trash itself.
        let replacement: string | null = null;
        if (await exists(host.fs, path)) {
          replacement = await host.fs.trash(path);
          if (replacement === null)
            throw new HostError('unavailable', `${basename(path)} cannot be swapped back`, path);
        }
        try {
          await host.fs.rename(resulting, path);
        } catch (error) {
          if (replacement !== null) await host.fs.rename(replacement, path).catch(() => undefined);
          throw error;
        }
        this.replaced.delete(key);
        items.push({ path });
      } catch (error) {
        items.push({ path, error: itemError(error) });
      }
    }
    this.changedByUs(workspaceId);
    return items;
  };

  openDefault: Impl['openDefault'] = async (workspaceId, path) => {
    this.inside(workspaceId, path);
    const host = this.deps.hostFor(workspaceId);
    if (!host.capabilities.openWithDefaultApp)
      throw new IpcError('unsupported', 'not available for this workspace');
    await openWithDefaultApp(host.fs, path, this.deps);
    return null;
  };

  startDrag: Impl['startDrag'] = (workspaceId, paths) => {
    if (paths.length === 0) return;
    for (const path of paths) this.inside(workspaceId, path);
    // Only local paths can become a native file drag (remote trees drag inside the app).
    if (!this.deps.hostFor(workspaceId).capabilities.localPaths) return;
    this.deps.startDrag(paths);
  };

  git: Impl['git'] = (workspaceId) => this.monitor(workspaceId).refresh();

  /** Only entries of local workspaces (or granted files) become Finder file copies. */
  writeClipboardFiles: Impl['writeClipboardFiles'] = (paths) => {
    const known = paths.filter((path) => this.deps.access.isLocalKnown(path));
    if (known.length < paths.length)
      this.deps.logger.warn('clipboard: refused paths outside the local workspaces', {
        refused: paths.length - known.length,
      });
    this.deps.writeClipboardFiles(known);
  };

  /** Files copied in Finder: granted, so pasting them is an import main accepts. */
  readClipboardFiles: Impl['readClipboardFiles'] = async () => {
    // Folder URLs end in "/"; the system's paths are taken as they are, only normalised.
    const paths = (await this.deps.readClipboardFiles())
      .filter((path) => path.startsWith('/') && !path.includes('\0'))
      .map(normalizePath);
    for (const path of paths) this.deps.access.grantLocal(path);
    return paths;
  };

  loadState: Impl['loadState'] = () => {
    const raw = this.deps.loadState();
    if (raw === undefined) return EMPTY_EXPLORER_STATE;
    const parsed = v.parse(explorerStateSchema, raw);
    if (parsed.ok) return canonicalExplorerState(parsed.value);
    this.deps.logger.warn(
      'explorer state unreadable, using defaults',
      v.formatIssues(parsed.issues),
    );
    return EMPTY_EXPLORER_STATE;
  };

  saveState: Impl['saveState'] = (value) => {
    const parsed = v.parse(explorerStateSchema, value);
    if (!parsed.ok) {
      this.deps.logger.error(
        'rejected invalid explorer state',
        v.formatIssues(parsed.issues.slice(0, 5)),
      );
      return;
    }
    this.deps.saveState(parsed.value);
  };

  dispose(): void {
    this.hub.dispose();
    for (const { monitor } of this.monitors.values()) monitor.dispose();
    for (const controller of this.jobs.values()) controller.abort();
  }
}
