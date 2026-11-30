/**
 * Workspace roots that cover far more than a project. Everything at or below a workspace root
 * counts as inside it for the path-access model (ARCHITECTURE.md "Path access"): its explorer,
 * search and quick open reach every file there, and the explorer may change, move or trash any
 * of them. Such a folder is still allowed — people do open `~` — but only after the user
 * confirmed it once, when the workspace is added; vTerminal never creates one by itself.
 *
 * - local: the disk (`/`, the data volume), the home folder, a folder that contains the home
 *   folder (`/Users`), and any top-level folder (`/Applications`, `/Library`, `/Volumes`, …) —
 *   decided in main by device and inode, whatever the spelling (`main/services/workspaceRoots.ts`);
 * - SSH: the remote `/`, on the host's real path (a link to `/` is `/`; `ssh.resolveFolder`). The
 *   remote home is the usual, deliberate root of an SSH workspace.
 */
export type BroadRoot = 'disk' | 'home' | 'aboveHome' | 'topLevel';

/** Why `path` (the host's real path) is an over-broad root of an SSH workspace, or null. */
export function broadRemoteRoot(path: string): BroadRoot | null {
  return path === '/' ? 'disk' : null;
}
