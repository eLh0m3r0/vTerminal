/**
 * Throw-away APFS disk images for file-system edge cases (case sensitivity, a full disk). The
 * temp volume decides what is "native": a test that needs the other kind of volume mounts an
 * image under its own temp dir; `detach()` unmounts it and deletes the image.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './host';

/** Creating and attaching an image takes seconds, more when several test files do it at once. */
export const VOLUME_TIMEOUT_MS = 120_000;

export interface TestVolume {
  /** Mount point (real path). */
  readonly root: string;
  detach(): void;
}

/** Whether names differing only in case are the same entry in `dir`. */
export function isCaseInsensitive(dir: string): boolean {
  const name = `.vt-case-probe-${process.pid}`;
  const probe = join(dir, name);
  writeFileSync(probe, '');
  try {
    return existsSync(join(dir, name.toUpperCase()));
  } finally {
    rmSync(probe, { force: true });
  }
}

/**
 * Detaches an image; a busy machine (Spotlight, many parallel tests) can make the first tries
 * fail with "resource busy", so it is retried for a while before giving up.
 */
export function detachImage(root: string): void {
  for (let attempt = 1; ; attempt += 1) {
    try {
      execFileSync('hdiutil', ['detach', '-quiet', '-force', root], { stdio: 'pipe' });
      return;
    } catch (error) {
      if (attempt >= 10) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500 * attempt);
    }
  }
}

/** Mounts a fresh APFS image (`sizeMb`, case-sensitive or not) below a temp dir. */
export function mountVolume(options: { caseSensitive: boolean; sizeMb?: number }): TestVolume {
  const dir = tempDir('vt-volume-');
  const image = join(dir, 'volume.dmg');
  const root = join(dir, 'mnt');
  mkdirSync(root);
  execFileSync('hdiutil', [
    'create',
    '-quiet',
    '-size',
    `${options.sizeMb ?? 32}m`,
    '-fs',
    options.caseSensitive ? 'Case-sensitive APFS' : 'APFS',
    '-volname',
    options.caseSensitive ? 'vtcs' : 'vtci',
    image,
  ]);
  execFileSync('hdiutil', [
    'attach',
    '-quiet',
    '-nobrowse',
    '-noverify',
    '-noautoopen',
    '-mountpoint',
    root,
    image,
  ]);
  return {
    root,
    detach: () => {
      detachImage(root);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A directory on a volume of the wanted case sensitivity: the temp volume or an image. */
export function volumeWith(caseInsensitive: boolean): TestVolume {
  const dir = tempDir('vt-case-');
  if (isCaseInsensitive(dir) === caseInsensitive) {
    return {
      root: dir,
      detach: () => {
        rmSync(dir, { recursive: true, force: true });
      },
    };
  }
  rmSync(dir, { recursive: true, force: true });
  return mountVolume({ caseSensitive: !caseInsensitive });
}
