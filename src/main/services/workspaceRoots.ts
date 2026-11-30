/**
 * A folder about to become a local workspace root, identified by what it *is* rather than how
 * it was spelled (round 3 N13): `/USERS/me` on a case-insensitive volume, the data-volume
 * firmlink `/System/Volumes/Data/Users/me` and a symlink to `~` are all the home folder. The
 * canonical spelling is the one realpath(3) returns (on-disk case), with a firmlinked
 * `/System/Volumes/Data/…` path shortened to its usual name when both are the same directory —
 * so the same folder never becomes two workspaces. Broad roots (state/broadRoots.ts) are
 * decided by device and inode against the disk roots, the home folder and its ancestors.
 */
import { realpathSync, statSync } from 'node:fs';
import type { BroadRoot } from '@shared/state/broadRoots';

const DATA_VOLUME = '/System/Volumes/Data';

export interface FolderInspection {
  /** Canonical spelling of the folder. */
  readonly path: string;
  readonly isDirectory: boolean;
  /** Why it is an over-broad workspace root, or null. */
  readonly broad: BroadRoot | null;
}

type Identity = string;

function identityOf(path: string): Identity | null {
  try {
    const stat = statSync(path);
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return null;
  }
}

function parentOf(path: string): string {
  const index = path.lastIndexOf('/');
  return index <= 0 ? '/' : path.slice(0, index);
}

/** realpath(3) (on-disk case, links resolved), firmlinked data-volume paths shortened. */
export function canonicalFolder(path: string): string {
  const real = realpathSync.native(path);
  if (real.startsWith(`${DATA_VOLUME}/`)) {
    const short = real.slice(DATA_VOLUME.length);
    if (identityOf(short) !== null && identityOf(short) === identityOf(real)) return short;
  }
  return real;
}

/** Inspects a folder for "open as workspace"; null when it does not exist. */
export function inspectLocalFolder(path: string, home: string): FolderInspection | null {
  let canonical: string;
  try {
    canonical = canonicalFolder(path);
  } catch {
    return null;
  }
  let isDirectory: boolean;
  try {
    isDirectory = statSync(canonical).isDirectory();
  } catch {
    return null;
  }
  return { path: canonical, isDirectory, broad: isDirectory ? broadRootOf(canonical, home) : null };
}

/** Broad-root classification by identity (see the header). */
export function broadRootOf(canonical: string, home: string): BroadRoot | null {
  const own = identityOf(canonical);
  if (own === null) return null;
  const disks = new Set(
    ['/', DATA_VOLUME].map(identityOf).filter((id): id is Identity => id !== null),
  );
  if (disks.has(own)) return 'disk';
  if (home !== '') {
    let realHome: string | null = null;
    try {
      realHome = canonicalFolder(home);
    } catch {
      // No home folder: nothing is "home" or above it.
    }
    if (realHome !== null) {
      if (identityOf(realHome) === own) return 'home';
      for (let dir = parentOf(realHome); dir !== '/'; dir = parentOf(dir)) {
        if (identityOf(dir) === own) return 'aboveHome';
      }
    }
  }
  const parent = identityOf(parentOf(canonical));
  if (parent !== null && disks.has(parent)) return 'topLevel';
  return null;
}
