/**
 * Entry point of the lazily loaded document model (CodeMirror state, sessions). Everything that
 * is always loaded (titles, close confirmations, commands) reaches it through `loadModel()` in
 * ../runtime.ts, so CodeMirror never lands in the initial chunk.
 */
import type { PaneItemOf } from '@shared/items';
import { bridge, call } from '../../../ipc';
import { openItem } from '../../../workbench/open';
import { reportError } from '../../../workbench/report';
import { locateItem, newId } from '../../../store/workspace';
import { metaFor, removeMeta, takeBackup, useDocuments } from '../store';
import {
  getDocument,
  loadedDocuments,
  openDocument,
  releaseUnreferenced,
  type TextDocument,
} from './documents';
import { noteModelLoaded } from '../runtime';
import { disposeSession, disposeSessionsOf } from './sessions';
import { userMessage } from '../../../workbench/errors';

noteModelLoaded();

export {
  getDocument,
  loadedDocuments,
  openDocument,
  reopenDocument,
  watchFile,
  type TextDocument,
} from './documents';
export { disposeSession, findSession, sessionFor, type EditorSession } from './sessions';
export { highlightStyle, languageFor } from './setup';

/** Opens the "your unsaved version vs. disk" diff for a document. */
export function openCompare(document: TextDocument): void {
  const item: PaneItemOf<'diff'> = {
    id: newId(),
    type: 'diff',
    props: { path: document.path, against: 'disk' },
  };
  openItem(item, { toSide: true });
}

/** Saves a document (loading it first when only its hot-exit backup is known). */
export async function saveDocument(workspaceId: string, path: string): Promise<boolean> {
  const document = await openDocument(workspaceId, path);
  if (!document) return false;
  return document.save(() => {
    openCompare(document);
  });
}

export async function saveAll(): Promise<void> {
  for (const document of loadedDocuments()) {
    if (document.dirty && !document.readOnly) await document.save(() => openCompare(document));
  }
  // Restored buffers that were never shown are saved too.
  const { backups, docs } = useDocuments.getState();
  for (const backup of Object.values(backups)) {
    if (docs[backup.key]?.dirty) await saveDocument(backup.workspaceId, backup.path);
  }
}

/**
 * After items were closed: drops documents nothing shows any more. A dirty document is only
 * dropped when the user chose "Don't Save" for it (`discarded`); one that lost its last item
 * without being asked (two items of it closed at once) is asked about now.
 */
export async function releaseClosed(
  closedItemIds: readonly string[],
  referenced: ReadonlySet<string>,
  discarded: ReadonlySet<string>,
): Promise<void> {
  // A replaced preview keeps its id (and maybe already a session for its new file).
  for (const id of closedItemIds) if (!locateItem(id)) disposeSession(id);
  const keep = new Set(referenced);
  for (const document of loadedDocuments()) {
    if (referenced.has(document.key) || !document.dirty || discarded.has(document.key)) continue;
    keep.add(document.key);
    try {
      const choice = await call(bridge.documents.askSave([document.name]));
      if (choice === 'save' && (await document.save(() => openCompare(document)))) {
        keep.delete(document.key);
      } else if (choice === 'discard') {
        keep.delete(document.key);
      } else {
        // Keep the unsaved text on screen rather than lose it.
        openItem({ id: newId(), type: 'editor', props: { path: document.path, preview: false } });
      }
    } catch (error) {
      reportError('editor.saveFailed', { name: document.name, message: userMessage(error) }, error);
    }
  }
  // Backups of documents that were never loaded and are closed with "Don't Save".
  for (const key of discarded) {
    if (referenced.has(key) || getDocument(key)) continue;
    if (takeBackup(key)) bridge.documents.deleteBackup(key);
    if (useDocuments.getState().docs[key]) removeMeta(key);
  }
  // Sessions still bound to a document that goes (an item that now shows something else).
  for (const document of loadedDocuments())
    if (!keep.has(document.key)) disposeSessionsOf(document);
  releaseUnreferenced(keep);
}

/** The document an item shows, if loaded. */
export function documentOf(workspaceId: string, path: string): TextDocument | undefined {
  const meta = metaFor(workspaceId, path);
  return meta ? getDocument(meta.key) : undefined;
}
