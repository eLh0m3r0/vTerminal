import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/** A unique temp file next to `path` (same directory, so the final rename is atomic). */
export const tempPath = (path: string): string =>
  join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);

/** Creates `temp` (must not exist), writes `data` and fsyncs it. */
export async function writeTempFile(
  temp: string,
  data: string | Uint8Array,
  mode: number,
): Promise<void> {
  const handle = await open(temp, 'wx', mode);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Writes via temp file + fsync + rename so readers never observe a partial file. */
export async function writeFileAtomic(
  path: string,
  data: string | Uint8Array,
  mode = 0o600,
): Promise<void> {
  const temp = tempPath(path);
  try {
    await writeTempFile(temp, data, mode);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** Synchronous variant for the quit path, where the event loop may not run again. */
export function writeFileAtomicSync(path: string, data: string | Uint8Array, mode = 0o600): void {
  const temp = tempPath(path);
  try {
    const fd = openSync(temp, 'wx', mode);
    try {
      // Not writeSync: a nearly full disk takes only a part of the data, which is not an error.
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // The temp file may not exist; nothing else to clean up.
    }
    throw error;
  }
}

/** `<file>.corrupt-<timestamp>`: where unreadable files are moved so nothing is lost silently. */
export function asidePath(path: string, label: string, now = new Date()): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  return `${path}.${label}-${stamp}`;
}
