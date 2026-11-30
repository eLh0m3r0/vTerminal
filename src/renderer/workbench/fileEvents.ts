/**
 * Workbench-level file events: what the app itself did to files (explorer rename/move/delete),
 * so open editors, previews and diffs can follow without guessing from watcher noise. The
 * explorer (or anything else that moves files) calls the `notify*` functions after a successful
 * operation; features subscribe with `onFileEvent`. Paths are absolute on the workspace's host.
 */
export type FileEvent =
  | {
      readonly kind: 'moved';
      readonly workspaceId: string;
      /** Old and new path of a file or directory (a directory move covers everything inside). */
      readonly from: string;
      readonly to: string;
    }
  | { readonly kind: 'deleted'; readonly workspaceId: string; readonly path: string }
  | { readonly kind: 'created'; readonly workspaceId: string; readonly path: string };

/** Request to show a path in the file explorer (explorer subscribes; others emit). */
export interface RevealRequest {
  readonly workspaceId: string;
  readonly path: string;
}

type Listener<T> = (event: T) => void;

const fileListeners = new Set<Listener<FileEvent>>();
const revealListeners = new Set<Listener<RevealRequest>>();

export function onFileEvent(listener: Listener<FileEvent>): () => void {
  fileListeners.add(listener);
  return () => fileListeners.delete(listener);
}

export function notifyFileEvent(event: FileEvent): void {
  for (const listener of [...fileListeners]) listener(event);
}

export function onRevealInExplorer(listener: Listener<RevealRequest>): () => void {
  revealListeners.add(listener);
  return () => revealListeners.delete(listener);
}

export function revealInExplorer(request: RevealRequest): void {
  for (const listener of [...revealListeners]) listener(request);
}

/** `path` itself or something inside it, rewritten from `from` to `to`; null when unrelated. */
export function movedPath(path: string, from: string, to: string): string | null {
  if (path === from) return to;
  const prefix = from.endsWith('/') ? from : `${from}/`;
  return path.startsWith(prefix)
    ? `${to.endsWith('/') ? to.slice(0, -1) : to}/${path.slice(prefix.length)}`
    : null;
}

/** Whether `path` is `root` or lies inside it. */
export function isInside(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith('/') ? root : `${root}/`);
}
