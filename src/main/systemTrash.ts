/**
 * File operations backed by vtnative, each with a fallback when the addon cannot be loaded.
 * Moving to the macOS Trash: vtnative's `trashItem` (NSFileManager) reports where the item went,
 * which makes Move to Trash undoable; Electron's `shell.trashItem` is the fallback (the item
 * still goes to the Trash, only Undo is unavailable). Saving: see `nativeFileMetadata`.
 */
import type { Logger } from './log';
import type { FileMetadata } from './services/hosts/localSave';

export type TrashItem = (path: string) => Promise<string | null>;

export function systemTrash(
  loadNativeTrash: () => TrashItem,
  fallback: (path: string) => Promise<void>,
  logger: Logger,
): TrashItem {
  let native: TrashItem | null | undefined;
  return (path) => {
    if (native === undefined) {
      try {
        native = loadNativeTrash();
      } catch (error) {
        logger.warn('vtnative trashItem unavailable, using shell.trashItem (no Undo)', error);
        native = null;
      }
    }
    return native ? native(path) : fallback(path).then(() => null);
  };
}

/**
 * vtnative's file metadata functions for saving (a replacement keeps extended attributes and
 * BSD file flags), loaded on first use. Without the addon it answers null: files are then saved
 * in place and keep them.
 */
export function nativeFileMetadata(
  load: () => FileMetadata,
  logger: Logger,
): () => FileMetadata | null {
  let native: FileMetadata | null | undefined;
  return () => {
    if (native === undefined) {
      try {
        native = load();
      } catch (error) {
        logger.warn('vtnative file metadata unavailable, saving files in place', error);
        native = null;
      }
    }
    return native;
  };
}
