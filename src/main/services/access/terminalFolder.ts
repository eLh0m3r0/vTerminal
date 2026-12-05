/**
 * The explorer of a terminal-only workspace (loose terminals, recovered sessions of this Mac)
 * shows the folder its active terminal is in (SPEC §3.4). That folder becomes the workspace's
 * file-access folder (`PathAccess.setTerminalFolder`) only when main confirms it itself:
 *
 * - the cwd the renderer names comes from the session's info, and an OSC 7 report in it may be
 *   terminal *content* (a background job, a file being shown, a remote host printing a local
 *   host name), which must never steer file access (ARCHITECTURE.md "Path-access model"). So the
 *   folder must be, by identity (realpath), the working directory the kernel reports for the
 *   session's running process — where the user's shell actually is;
 * - an over-broad folder (the disk, the home folder, folders above it, top-level folders) is
 *   used only when the request says the user chose it (the explorer's "Show Its Files" button),
 *   as a workspace root needs a confirmation;
 * - SSH sessions report no folder (no shell integration remotely): never.
 */
import type { BroadRoot } from '@shared/state/broadRoots';
import { isRootless } from '@shared/state/schema';
import type { TerminalFolderResult } from '@shared/ipc/services/workspaces';
import { IpcError } from '../../ipc/register';
import { assertCanonical, type AccessWorkspace } from './pathAccess';

export interface TerminalFolderDeps {
  readonly workspaces: () => readonly AccessWorkspace[];
  /** The pid of the session's process while it runs; null when it ended or is unknown. */
  readonly runningPid: (sessionId: string) => Promise<number | null>;
  /** The kernel's working directory of a process; null when unavailable. */
  readonly processCwd: (pid: number) => string | null;
  /** Canonical spelling (realpath) of an existing folder and whether it is over-broad. */
  readonly inspect: (path: string) => {
    readonly path: string;
    readonly isDirectory: boolean;
    readonly broad: BroadRoot | null;
  } | null;
  readonly setTerminalFolder: (workspaceId: string, folder: string | null) => void;
}

/** Why `path` may not become the folder (null: it may). */
async function check(
  deps: TerminalFolderDeps,
  sessionId: string,
  path: string,
  allowBroad: boolean,
): Promise<Exclude<TerminalFolderResult, { kind: 'ok' }> | null> {
  const folder = deps.inspect(path);
  if (!folder?.isDirectory) return { kind: 'unavailable', reason: 'missing' };
  const pid = await deps.runningPid(sessionId);
  if (pid === null) return { kind: 'unavailable', reason: 'ended' };
  const cwd = deps.processCwd(pid);
  const actual = cwd === null ? null : deps.inspect(cwd);
  if (actual?.path !== folder.path) return { kind: 'unavailable', reason: 'unconfirmed' };
  if (folder.broad !== null && !allowBroad) return { kind: 'broad', reason: folder.broad };
  return null;
}

export async function browseTerminalFolder(
  deps: TerminalFolderDeps,
  workspaceId: string,
  sessionId: string,
  path: string,
  allowBroad: boolean,
): Promise<TerminalFolderResult> {
  assertCanonical(path);
  const workspace = deps.workspaces().find((candidate) => candidate.id === workspaceId);
  if (!workspace) throw new IpcError('unknown-workspace', `unknown workspace ${workspaceId}`);
  if (!isRootless(workspace.kind))
    throw new IpcError('invalid-arguments', `workspace ${workspaceId} has a folder of its own`);
  if (workspace.sshHost !== undefined) return { kind: 'unavailable', reason: 'remote' };
  const result = await check(deps, sessionId, path, allowBroad);
  // A folder is kept only while it is what the explorer shows.
  if (result !== null) {
    deps.setTerminalFolder(workspaceId, null);
    return result;
  }
  // The shell's own spelling stays the root: the terminal reports its cwd that way, and every
  // tree-changing check compares real paths anyway.
  deps.setTerminalFolder(workspaceId, path);
  return { kind: 'ok', root: path };
}
