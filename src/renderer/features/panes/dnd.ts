/**
 * In-app drag payloads. The payload is kept in memory while a drag is active because
 * DataTransfer contents are only readable on drop; the MIME type marks our drags.
 */
import type { DropZone } from '@shared/layout';

export const PANE_DRAG_MIME = 'application/x-vterm-pane';

export type DragPayload =
  | {
      readonly kind: 'item';
      readonly tabId: string;
      readonly itemId: string;
      readonly single: boolean;
    }
  | { readonly kind: 'pane'; readonly tabId: string; readonly paneId: string }
  | { readonly kind: 'tab'; readonly tabId: string }
  | { readonly kind: 'workspace'; readonly workspaceId: string }
  /**
   * Files dragged from the explorer. They travel as a native file drag (so they can also be
   * dropped on Finder and other apps); this payload tells in-app targets where they came from.
   */
  | { readonly kind: 'files'; readonly workspaceId: string; readonly paths: readonly string[] };

let current: DragPayload | null = null;

export function startDrag(event: React.DragEvent, payload: DragPayload): void {
  current = payload;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData(PANE_DRAG_MIME, payload.kind);
}

/** Marks a drag that was started natively (without an HTML5 dataTransfer of ours). */
export function setActiveDrag(payload: DragPayload): void {
  current = payload;
}

export function endDrag(): void {
  current = null;
}

export function activeDrag(): DragPayload | null {
  return current;
}

/** Files dragged in from Finder or another app (not one of our own drags). */
export function isExternalFileDrag(event: React.DragEvent | DragEvent): boolean {
  return current === null && (event.dataTransfer?.types.includes('Files') ?? false);
}

/** Files dropped on a pane: from the explorer (`source` set) or from outside the app. */
export interface FileDrop {
  readonly tabId: string;
  readonly paneId: string;
  readonly zone: DropZone;
  readonly paths: readonly string[];
  readonly source: { readonly workspaceId: string } | null;
}

let fileDropHandler: ((drop: FileDrop) => void) | null = null;

/** The explorer decides what dropping files on a pane means (insert paths, open, …). */
export function setFileDropHandler(handler: (drop: FileDrop) => void): void {
  fileDropHandler = handler;
}

export function dropFiles(drop: FileDrop): void {
  fileDropHandler?.(drop);
}
