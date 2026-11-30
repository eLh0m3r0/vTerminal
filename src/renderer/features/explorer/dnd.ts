/**
 * Drag and drop of the explorer.
 *
 * Dragging out: every explorer drag is a native file drag started by main (`startDrag`), so the
 * same gesture works for Finder, other apps and our own drop targets; the in-memory `files`
 * payload tells our targets that the files come from this workspace's tree.
 *
 * Dropping on the tree: a folder row receives the drop, a file row hands it to its folder,
 * blank space to the root. Inside the tree the default is move on the same volume and copy
 * across volumes (⌥ copies, ⌘ moves); files from Finder are copied (⌘ moves) — Finder's own
 * semantics — except into a remote tree, where they are uploaded: always a copy, ⌘ or not
 * (`externalDropOperation`). Folders open after hovering, the list scrolls
 * near its edges, and impossible targets (a folder into itself) are shown as refused.
 */
import { basename, dirname, isSameOrInside } from '@shared/explorer/paths';
import { deviceOf, dragOperation, externalDropOperation } from '@shared/explorer/tree';
import { filesBridge, bridge } from '../../ipc';
import {
  activeDrag,
  endDrag,
  isExternalFileDrag,
  PANE_DRAG_MIME,
  setActiveDrag,
} from '../panes/dnd';
import { expand } from './model';
import { later } from './actions';
import { setDragging, setDrop, treeOf, useExplorer, type DropHint } from './store';

const transfer = later((operations) => operations.transfer);

export const AUTO_EXPAND_MS = 600;
const EDGE_SCROLL_PX = 28;
const DRAG_IDLE_MS = 400;

export function beginDrag(
  event: React.DragEvent,
  workspaceId: string,
  paths: readonly string[],
  localPaths: boolean,
): void {
  setActiveDrag({ kind: 'files', workspaceId, paths });
  setDragging(paths);
  if (!localPaths) {
    // Remote paths cannot become a native file drag (Finder would get paths that do not exist
    // here): an in-app HTML5 drag onto the tree, panes and that workspace's terminals only.
    event.dataTransfer.effectAllowed = 'copyMove';
    event.dataTransfer.setData(PANE_DRAG_MIME, 'files');
    return;
  }
  // The native drag replaces the HTML5 one (it can leave the window).
  event.preventDefault();
  bridge.explorer.startDrag(workspaceId, [...paths]);
}

/** End of an in-app (remote) drag; native drags are cleaned up by `installDragCleanup`. */
export function endTreeDrag(): void {
  if (activeDrag()?.kind === 'files') endDrag();
  setDragging([]);
  setDrop(null);
}

/** Clears drag state once a drag ended anywhere (the native session has no dragend for us). */
export function installDragCleanup(): void {
  const clear = (): void => {
    if (activeDrag()?.kind === 'files') endDrag();
    setDragging([]);
    setDrop(null);
  };
  window.addEventListener('mousemove', (event) => {
    if (event.buttons === 0 && (activeDrag()?.kind === 'files' || useExplorer.getState().drop))
      clear();
  });
  window.addEventListener('drop', () => {
    window.setTimeout(clear, 0);
  });
  window.addEventListener('blur', () => {
    setDrop(null);
  });
}

export interface DropContext {
  readonly workspaceId: string;
  /** Folder under the pointer (root for blank space), and whether it is still collapsed. */
  readonly target: string;
  readonly collapsedFolder: string | null;
}

interface Resolved {
  readonly hint: DropHint;
  readonly sources: readonly string[] | null;
}

function resolve(event: React.DragEvent, context: DropContext): Resolved | null {
  const payload = activeDrag();
  const internal = payload?.kind === 'files' && payload.workspaceId === context.workspaceId;
  const external = !internal && (isExternalFileDrag(event) || payload?.kind === 'files');
  if (!internal && !external) return null;
  const sources = payload?.kind === 'files' ? payload.paths : null;
  const tree = treeOf(context.workspaceId);
  const listings = tree?.listings;
  const upload = !internal && tree?.capabilities.localPaths === false;
  const operation: 'move' | 'copy' =
    internal && sources && listings
      ? dragOperation(
          sources.map((source) => deviceOf(listings, source, dirname(source))),
          deviceOf(listings, context.target, dirname(context.target)),
          event,
        )
      : externalDropOperation(event, !upload);
  let problem: DropHint['problem'] = null;
  if (internal && sources) {
    if (sources.some((source) => isSameOrInside(context.target, source))) problem = 'intoItself';
    else if (operation === 'move' && sources.every((source) => dirname(source) === context.target))
      problem = 'sameFolder';
  }
  return {
    hint: {
      target: context.target,
      operation,
      external: !internal,
      upload,
      problem,
      count: sources?.length ?? 0,
      firstName: sources?.[0] ? basename(sources[0]) : '',
    },
    sources,
  };
}

let hoverTimer: number | null = null;
let hoverFolder: string | null = null;
let idleTimer: number | null = null;

function cancelHover(): void {
  if (hoverTimer !== null) window.clearTimeout(hoverTimer);
  hoverTimer = null;
  hoverFolder = null;
}

export function leaveTree(): void {
  cancelHover();
  setDrop(null);
}

/** dragover on the tree: decide, give feedback, schedule auto-expand. Returns whether droppable. */
export function dragOver(event: React.DragEvent, context: DropContext): boolean {
  const resolved = resolve(event, context);
  if (!resolved) return false;
  event.preventDefault();
  event.stopPropagation();
  const { hint } = resolved;
  event.dataTransfer.dropEffect = hint.problem !== null ? 'none' : hint.operation;
  setDrop(hint);
  if (context.collapsedFolder !== hoverFolder) {
    cancelHover();
    if (context.collapsedFolder !== null && hint.problem !== 'intoItself') {
      const folder = context.collapsedFolder;
      hoverFolder = folder;
      hoverTimer = window.setTimeout(() => {
        hoverTimer = null;
        expand(context.workspaceId, folder);
      }, AUTO_EXPAND_MS);
    }
  }
  // A drag that silently ends (Esc, dropped elsewhere) must not leave the highlight behind.
  if (idleTimer !== null) window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(leaveTree, DRAG_IDLE_MS);
  return true;
}

/** Scrolls the tree while dragging near its top or bottom edge. */
export function edgeScroll(event: React.DragEvent, scroller: HTMLElement): void {
  const rect = scroller.getBoundingClientRect();
  const top = event.clientY - rect.top;
  const bottom = rect.bottom - event.clientY;
  if (top < EDGE_SCROLL_PX) scroller.scrollTop -= Math.ceil((EDGE_SCROLL_PX - top) / 2);
  else if (bottom < EDGE_SCROLL_PX) scroller.scrollTop += Math.ceil((EDGE_SCROLL_PX - bottom) / 2);
}

export function drop(event: React.DragEvent, context: DropContext): void {
  const resolved = resolve(event, context);
  leaveTree();
  setDragging([]);
  if (!resolved) return;
  event.preventDefault();
  event.stopPropagation();
  const { hint } = resolved;
  const payload = activeDrag();
  endDrag();
  if (hint.problem !== null) return;
  if (!hint.external && resolved.sources) {
    transfer(context.workspaceId, hint.operation, resolved.sources, context.target);
    return;
  }
  const paths =
    payload?.kind === 'files'
      ? [...payload.paths]
      : [...event.dataTransfer.files]
          .map((file) => filesBridge.pathForFile(file))
          .filter((path) => path !== '');
  if (paths.length === 0 || !treeOf(context.workspaceId)) return;
  transfer(context.workspaceId, 'import', paths, context.target, {
    move: hint.operation === 'move',
  });
}
