/**
 * File metadata Node.js cannot see, through vtnative (installed once at startup; tests install
 * the real addon too). Copies keep what Finder keeps — extended attributes (quarantine, Finder
 * tags, comments, resource forks) and ACL here, mode and dates in the copy engine — and the
 * owner-settable BSD flags a save carries over too (`CARRIED_FLAGS`: hidden, nodump, opaque; a
 * copied "locked" file could not even be swapped into place). Files that arrive from a remote
 * host are quarantined like browser downloads, so Gatekeeper checks a downloaded app or script
 * before it first runs. Without the addon both are no-ops (logged by the installer). Finder's Date
 * Added of a folder's entries comes from here too.
 */
import { open } from 'node:fs/promises';
import { HostError } from '@shared/host/types';
import { CARRIED_FLAGS } from './localSave';

export interface NativeFileMetadata {
  copyMetadata(from: string, to: string): Promise<void>;
  setXattr(path: string, name: string, value: string): Promise<void>;
  fileFlags(path: string): number;
  setFileFlags(fd: number, flags: number): void;
  /** rename(2) that never replaces `to` (EEXIST), ENOTSUP where unsupported. */
  renameExclusive?(from: string, to: string): void;
  /** Date Added of a folder's entries, as matching arrays of names and times (ms). */
  addedTimes?(path: string): Promise<[names: string[], times: number[]]>;
}

let native: NativeFileMetadata | null = null;

export function installFileMetadata(api: NativeFileMetadata | null): void {
  native = api;
}

/** The addon's atomic no-replace rename, or null without the addon (or an older one). */
export function exclusiveRename(): ((from: string, to: string) => void) | null {
  const addon = native;
  return addon?.renameExclusive ? (from, to) => addon.renameExclusive?.(from, to) : null;
}

/**
 * When the entries of a folder were added to it, by name. Entries (or, without the addon or on a
 * volume that cannot be asked, all of them) may be missing: the caller falls back.
 */
export async function addedTimes(path: string): Promise<ReadonlyMap<string, number>> {
  if (!native?.addedTimes) return new Map();
  try {
    const [names, times] = await native.addedTimes(path);
    return new Map(names.map((name, index) => [name, times[index] ?? 0]));
  } catch (error) {
    if (unsupported(error) || errno(error) === 'EINVAL') return new Map();
    throw error;
  }
}

const QUARANTINE = 'com.apple.quarantine';
/** kLSQuarantineTypeWebDownload-style flags, as browsers write them. */
const QUARANTINE_FLAGS = '0081';

function errno(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
}

/** Volumes without extended attributes / ACLs (some SMB, exFAT, FAT): keep the copy anyway. */
const unsupported = (error: unknown): boolean => ['ENOTSUP', 'EOPNOTSUPP'].includes(errno(error));

/** Gives `to` the metadata of `from` (a finished copy of it, file or folder; links not followed). */
export async function copyMetadata(from: string, to: string): Promise<void> {
  if (!native) return;
  try {
    await native.copyMetadata(from, to);
    const carried = native.fileFlags(from) & CARRIED_FLAGS;
    if (carried !== 0) {
      const handle = await open(to, 'r');
      try {
        native.setFileFlags(handle.fd, (native.fileFlags(to) & ~CARRIED_FLAGS) | carried);
      } finally {
        await handle.close();
      }
    }
  } catch (error) {
    if (unsupported(error)) return;
    throw new HostError(
      'io',
      `cannot copy the attributes of ${from}: ${error instanceof Error ? error.message : String(error)}`,
      to,
    );
  }
}

/** The quarantine attribute value of a download made now. */
export function quarantineValue(now = Date.now()): string {
  return `${QUARANTINE_FLAGS};${Math.floor(now / 1000).toString(16)};vTerminal;`;
}

/** Marks a downloaded file or folder (never through a symlink). */
export async function quarantine(path: string): Promise<void> {
  if (!native) return;
  try {
    await native.setXattr(path, QUARANTINE, quarantineValue());
  } catch (error) {
    if (unsupported(error)) return;
    throw new HostError(
      'io',
      `cannot mark ${path} as downloaded: ${error instanceof Error ? error.message : String(error)}`,
      path,
    );
  }
}
