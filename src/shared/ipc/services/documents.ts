import type { TextFormat } from '../../documents/encoding';
import * as v from '../../schema';
import { defineService, event, invoke, send } from '../define';

/**
 * Files opened as documents (editor, previews, diffs), read and written through the workspace's
 * Host so remote files work the same way. Track M2b.
 */

export interface DiskStamp {
  readonly mtimeMs: number;
  readonly size: number;
}

export type ReadResult =
  | ({
      readonly kind: 'text';
      readonly hostId: string;
      readonly text: string;
      /** Not valid in the detected encoding (shown read-only so saving cannot corrupt it). */
      readonly lossy: boolean;
    } & TextFormat &
      DiskStamp)
  | ({ readonly kind: 'binary'; readonly hostId: string } & DiskStamp)
  /** Larger than LARGE_FILE_BYTES: read again with `allowLarge` after the user confirmed. */
  | ({ readonly kind: 'large'; readonly hostId: string } & DiskStamp)
  /** Larger than MAX_FILE_BYTES: never opened. */
  | ({ readonly kind: 'too-large'; readonly hostId: string } & DiskStamp)
  | { readonly kind: 'missing'; readonly hostId: string }
  | { readonly kind: 'directory'; readonly hostId: string };

export interface HostFacts {
  readonly hostId: string;
  readonly openWithDefaultApp: boolean;
  readonly revealInFinder: boolean;
  /** Changes on disk are reported by `changed` events (else: re-checked on window focus). */
  readonly watch: boolean;
}

export type HeadResult =
  | ({ readonly kind: 'text'; readonly text: string } & TextFormat)
  | { readonly kind: 'binary' }
  /** Not part of HEAD (new / untracked file, or a repository without commits). */
  | { readonly kind: 'absent' }
  | { readonly kind: 'not-a-repo' }
  /** git is not installed on the host. */
  | { readonly kind: 'no-git' };

export interface DocumentBackup {
  /** Document key: `<hostId>:<path>`. */
  readonly key: string;
  readonly workspaceId: string;
  readonly path: string;
  readonly text: string;
  readonly format: TextFormat;
  /** Disk content the edits are based on (for the external-change logic after restore). */
  readonly base: string;
  readonly savedAt: number;
}

export type SaveChoice = 'save' | 'discard' | 'cancel';
export type OverwriteChoice = 'overwrite' | 'compare' | 'cancel';

const workspaceId = v.id();
const path = v.canonicalPath();
const MAX_TEXT = 128 * 1024 * 1024;
const textFormat = v.object({
  encoding: v.oneOf(['utf8', 'utf16le', 'utf16be']),
  bom: v.boolean(),
  eol: v.oneOf(['lf', 'crlf', 'cr']),
});

export const documentBackup = v.object({
  key: v.string({ min: 1, max: 5000 }),
  workspaceId,
  path,
  text: v.string({ max: MAX_TEXT }),
  format: textFormat,
  base: v.string({ max: MAX_TEXT }),
  savedAt: v.number({ min: 0 }),
});

export const documentsService = defineService(
  'documents',
  {
    host: invoke(workspaceId).returns<HostFacts>(),
    read: invoke(workspaceId, path, v.object({ allowLarge: v.boolean() })).returns<ReadResult>(),
    /** Encodes and writes atomically (temp + rename, mode kept, symlinks written through). */
    write: invoke(workspaceId, path, v.string({ max: MAX_TEXT }), textFormat).returns<DiskStamp>(),
    /** Raw bytes (PDF viewer); refuses files above MAX_FILE_BYTES. */
    readBytes: invoke(workspaceId, path).returns<Uint8Array>(),
    /** Which of the paths are existing regular files (terminal path links, checked lazily). */
    filesExist: invoke(workspaceId, v.array(path, { max: 64 })).returns<boolean[]>(),
    /**
     * A terminal path link was ⌘-clicked: true when it is an existing regular file, which main
     * then lets the editor open even outside the workspace root (a grant).
     */
    openLink: invoke(workspaceId, path).returns<boolean>(),
    /** The file's content in `HEAD` of its git repository. */
    head: invoke(workspaceId, path).returns<HeadResult>(),
    /**
     * Replaces the set of open documents whose changes on disk this window wants to hear about;
     * resolves once the watchers are in place (changes before that are found by a re-check).
     */
    watch: invoke(v.array(v.object({ workspaceId, path }), { max: 10_000 })).returns<null>(),
    openWithDefaultApp: invoke(workspaceId, path).returns<null>(),
    /** Native sheet for closing unsaved documents. */
    askSave: invoke(v.array(v.string({ max: 500 }), { max: 100 })).returns<SaveChoice>(),
    /** Native sheet when saving over a file that changed on disk. */
    askOverwrite: invoke(v.string({ max: 500 })).returns<OverwriteChoice>(),
    // Hot exit (SPEC §3.5): unsaved buffers survive restarts and crashes.
    listBackups: invoke().returns<DocumentBackup[]>(),
    /** Asynchronous in main, ordered per document; queued ones are flushed at quit. */
    saveBackup: send(documentBackup),
    deleteBackup: send(v.string({ min: 1, max: 5000 })),
  },
  {
    /** Something changed at a watched path (content, deletion, re-creation). */
    changed: event<[hostId: string, path: string]>(),
  },
);
