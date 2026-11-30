/**
 * How an open document reacts to what is on disk (SPEC §3.5 "External change"). Pure: the
 * renderer feeds observations (after a watcher event, on focus, after its own save) and applies
 * the returned reaction.
 *
 * `base` is the disk content the buffer was last in sync with; the buffer is dirty when it
 * differs from `base`.
 */
export type DiskState =
  /** Disk equals `base` (or was accepted as the new base). */
  | 'in-sync'
  /** Disk changed while the buffer had unsaved edits: banner Reload / Keep mine / Compare. */
  | 'conflict'
  /** The file is gone: banner; saving recreates it. */
  | 'deleted';

export type DiskObservation =
  | { readonly kind: 'deleted' }
  | { readonly kind: 'text'; readonly text: string }
  /** Exists but is no longer readable as text (became binary, too large, unreadable). */
  | { readonly kind: 'unreadable' };

export type Reaction =
  | { readonly kind: 'none' }
  /** Replace the (clean) buffer with the disk text, keeping selection and scroll. */
  | { readonly kind: 'reload'; readonly text: string }
  /** Disk now equals the buffer (own save, identical external write): adopt it as base. */
  | { readonly kind: 'adopt'; readonly text: string };

export interface SyncState {
  readonly base: string;
  readonly buffer: string;
  readonly disk: DiskState;
}

export interface SyncResult {
  readonly disk: DiskState;
  readonly reaction: Reaction;
}

const NONE: Reaction = { kind: 'none' };

export function isDirty(state: Pick<SyncState, 'base' | 'buffer'>): boolean {
  return state.base !== state.buffer;
}

export function observeDisk(state: SyncState, observation: DiskObservation): SyncResult {
  switch (observation.kind) {
    case 'deleted':
      return { disk: 'deleted', reaction: NONE };
    case 'unreadable':
      // Never overwrite a clean buffer with nothing; let the user decide.
      return { disk: 'conflict', reaction: NONE };
    case 'text': {
      const { text } = observation;
      if (text === state.base) {
        // Unchanged relative to what the buffer is based on (touch, the echo of an own save,
        // a conflicting write that was reverted).
        return { disk: 'in-sync', reaction: NONE };
      }
      if (text === state.buffer) return { disk: 'in-sync', reaction: { kind: 'adopt', text } };
      if (!isDirty(state)) return { disk: 'in-sync', reaction: { kind: 'reload', text } };
      return { disk: 'conflict', reaction: NONE };
    }
  }
}

/** Banner action "Keep mine": the disk version becomes the new base, the buffer stays dirty. */
export function keepMine(diskText: string): Pick<SyncState, 'base' | 'disk'> {
  return { base: diskText, disk: 'in-sync' };
}

/**
 * The smallest single replacement turning `from` into `to` (common prefix and suffix kept), so a
 * reload moves cursors only where the text really changed. Null when the texts are equal.
 */
export function minimalChange(
  from: string,
  to: string,
): { from: number; to: number; insert: string } | null {
  if (from === to) return null;
  let start = 0;
  const max = Math.min(from.length, to.length);
  while (start < max && from.charCodeAt(start) === to.charCodeAt(start)) start++;
  let endFrom = from.length;
  let endTo = to.length;
  while (
    endFrom > start &&
    endTo > start &&
    from.charCodeAt(endFrom - 1) === to.charCodeAt(endTo - 1)
  ) {
    endFrom--;
    endTo--;
  }
  return { from: start, to: endFrom, insert: to.slice(start, endTo) };
}
