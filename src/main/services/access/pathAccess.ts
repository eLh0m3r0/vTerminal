/**
 * Which paths the renderer may make main touch (the model is described in ARCHITECTURE.md
 * "Path access"). Every path argument is canonical already (`v.canonicalPath()` in the IPC
 * schemas; checked again here because services are also called directly), so "inside" is a
 * prefix test on the workspace's own POSIX paths — for SSH workspaces the remote paths.
 *
 * - Reading (explorer listings, documents, images, search): at or below the workspace root,
 *   following symlinks wherever they point — or a granted file.
 * - Changing the tree (create, rename, delete, move, copy/import targets, Undo): additionally
 *   the *real* folder that changes must lie inside the real root, so a symlinked folder that
 *   points elsewhere can be browsed but never written through by the explorer.
 * - A terminal-only workspace of this Mac may get a *terminal folder* (`setTerminalFolder`): the
 *   folder one of its shells is in, confirmed by `terminalFolder.ts`. Its explorer then works
 *   there exactly as in a workspace root; it is held in memory only, replaced when the terminal
 *   moves on, and gone with the workspace.
 * - Files outside every root need a grant (grants.ts) that main recorded itself when the path
 *   arrived through a trusted channel: a native open dialog or Finder drop (resolved in the
 *   preload), Finder's file clipboard read by main, or a terminal path link main confirmed to
 *   be an existing regular file when it was ⌘-clicked.
 */
import { HostError, type Host } from '@shared/host/types';
import { isSameOrInside, dirname } from '@shared/explorer/paths';
import { canonicalPathProblem } from '@shared/schema';
import { fileRootOf, isRootless, type WorkspaceKind } from '@shared/state/schema';
import { IpcError } from '../../ipc/register';
import type { GrantStore } from './grants';

export interface AccessWorkspace {
  readonly id: string;
  readonly kind: WorkspaceKind;
  /** Absent for a terminal-only workspace: only a confirmed terminal folder gives it one. */
  readonly root?: string | undefined;
  /** A terminal-only workspace of SSH sessions (never gets a terminal folder). */
  readonly sshHost?: string | undefined;
}

export interface PathAccessDeps {
  readonly workspaces: () => readonly AccessWorkspace[];
  readonly hostFor: (workspaceId: string) => Host;
  readonly localHostId: string;
  readonly grants: GrantStore;
}

function outside(path: string): IpcError {
  return new IpcError('outside-workspace', `${path} is not inside the workspace`);
}

export function assertCanonical(path: string): void {
  const problem = canonicalPathProblem(path);
  if (problem !== null) throw new IpcError('invalid-arguments', `${path}: ${problem}`);
}

export class PathAccess {
  /** Terminal folders of terminal-only workspaces of this Mac (workspace id → folder). */
  private readonly terminalFolders = new Map<string, string>();

  constructor(private readonly deps: PathAccessDeps) {}

  /**
   * The explorer folder of a terminal-only workspace of this Mac (only after `terminalFolder.ts`
   * confirmed that one of its shells is in it); null forgets it.
   */
  setTerminalFolder(workspaceId: string, folder: string | null): void {
    assertCanonical(folder ?? '/');
    const workspace = this.workspace(workspaceId);
    if (!isRootless(workspace.kind) || workspace.sshHost !== undefined)
      throw new IpcError('invalid-arguments', `workspace ${workspaceId} has a folder of its own`);
    if (folder === null) this.terminalFolders.delete(workspaceId);
    else this.terminalFolders.set(workspaceId, folder);
  }

  /** The folder the workspace's file access covers: its root, or its terminal folder. */
  private folderOf(workspace: AccessWorkspace): string | null {
    const root = fileRootOf(workspace);
    if (root !== null) return root;
    return isRootless(workspace.kind) && workspace.sshHost === undefined
      ? (this.terminalFolders.get(workspace.id) ?? null)
      : null;
  }

  /** That folder when it is on this Mac (a local root or a terminal folder). */
  private localFolderOf(workspace: AccessWorkspace): string | null {
    return workspace.kind === 'ssh' || workspace.sshHost !== undefined
      ? null
      : this.folderOf(workspace);
  }

  private workspace(workspaceId: string): AccessWorkspace {
    const workspace = this.deps.workspaces().find((w) => w.id === workspaceId);
    if (!workspace) throw new IpcError('unknown-workspace', `unknown workspace ${workspaceId}`);
    return workspace;
  }

  /** The workspace's folder; a terminal-only workspace has none (`no-folder`) — unless it has a terminal folder. */
  rootOf(workspaceId: string): string {
    const root = this.folderOf(this.workspace(workspaceId));
    if (root === null)
      throw new IpcError('no-folder', `workspace ${workspaceId} is not bound to a folder`);
    return root;
  }

  /** At or below the workspace root (lexically). Returns the root. */
  inside(workspaceId: string, path: string): string {
    assertCanonical(path);
    const root = this.rootOf(workspaceId);
    if (!isSameOrInside(path, root)) throw outside(path);
    return root;
  }

  /**
   * `directory` (which must exist) may be changed by the explorer: lexically inside the root,
   * and its real path inside the root's real path.
   */
  async writableDirectory(workspaceId: string, directory: string): Promise<void> {
    const root = this.inside(workspaceId, directory);
    const { fs } = this.deps.hostFor(workspaceId);
    const [real, realRoot] = await Promise.all([fs.realpath(directory), fs.realpath(root)]);
    if (!isSameOrInside(real, realRoot)) throw outside(directory);
  }

  /**
   * The entry `path` itself may be created, renamed, moved or removed: it is below the root
   * (never the root itself) and its real parent folder is inside the real root. A symlink entry
   * is acted on as the link, never its target.
   */
  async writableEntry(workspaceId: string, path: string): Promise<void> {
    const root = this.inside(workspaceId, path);
    if (path === root) throw new IpcError('outside-workspace', 'the workspace root itself');
    await this.writableDirectory(workspaceId, dirname(path));
  }

  /** Documents, images, `HEAD` contents: inside this workspace's root or granted. */
  readable(workspaceId: string, path: string): void {
    assertCanonical(path);
    const root = this.folderOf(this.workspace(workspaceId));
    if (root !== null && isSameOrInside(path, root)) return;
    if (this.deps.grants.has(this.deps.hostFor(workspaceId).id, path)) return;
    throw outside(path);
  }

  isReadable(workspaceId: string, path: string): boolean {
    try {
      this.readable(workspaceId, path);
      return true;
    } catch {
      return false;
    }
  }

  /** Images shown by a preview: readable, or next to (below the folder of) a granted file. */
  isImageReadable(workspaceId: string, path: string): boolean {
    if (canonicalPathProblem(path) !== null) return false;
    if (this.isReadable(workspaceId, path)) return true;
    return this.deps.grants.inGrantedDirectory(this.deps.hostFor(workspaceId).id, path);
  }

  /** A local path the explorer may import (copy or move in): granted, or inside a local root. */
  importable(path: string): void {
    assertCanonical(path);
    if (this.isLocalKnown(path)) return;
    throw outside(path);
  }

  /**
   * An import that *moves* its source changes the source's folder. A source inside a local
   * workspace must pass that workspace's tree-change check (never removed through a symlinked
   * folder that points elsewhere); a granted Finder file is the user's own drag.
   */
  async movableImportSource(path: string): Promise<void> {
    this.importable(path);
    const owner = this.deps.workspaces().find((workspace) => {
      const folder = this.localFolderOf(workspace);
      return folder !== null && isSameOrInside(path, folder);
    });
    if (owner) await this.writableEntry(owner.id, path);
  }

  /** A local path main may reveal in Finder / put on the file clipboard. */
  isLocalKnown(path: string): boolean {
    if (canonicalPathProblem(path) !== null) return false;
    if (this.deps.grants.has(this.deps.localHostId, path)) return true;
    return this.deps.workspaces().some((workspace) => {
      const folder = this.localFolderOf(workspace);
      return folder !== null && isSameOrInside(path, folder);
    });
  }

  grant(hostId: string, path: string): void {
    this.deps.grants.grant(hostId, path);
  }

  grantLocal(path: string): void {
    this.deps.grants.grant(this.deps.localHostId, path);
  }

  /**
   * A terminal path link was ⌘-clicked: grants the path when it is an existing regular file of
   * the workspace's host (directories, devices and missing paths never get a grant).
   */
  async grantLink(workspaceId: string, path: string): Promise<boolean> {
    assertCanonical(path);
    const host = this.deps.hostFor(workspaceId);
    try {
      if ((await host.fs.stat(path)).type !== 'file') return false;
    } catch (error) {
      if (error instanceof HostError) return false;
      throw error;
    }
    // Only a real root counts: files of a terminal folder open in a workspace with a folder,
    // which needs the grant (and keeps it after the terminal moves on).
    const root = fileRootOf(this.workspace(workspaceId));
    if (root === null || !isSameOrInside(path, root)) this.deps.grants.grant(host.id, path);
    return true;
  }
}
