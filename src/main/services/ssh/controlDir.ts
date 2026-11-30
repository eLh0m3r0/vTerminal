/**
 * Private directory for ControlMaster sockets. Unix socket paths are limited to 104 bytes and
 * ssh binds `<ControlPath>.<16 random chars>` first, so the directory must be short: inside the
 * app data dir when that fits, else a per-user directory under /tmp that is verified to be ours
 * (a real directory, owned by us, mode 0700) before use.
 */
import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync } from 'node:fs';
import { MAX_SOCKET_PATH_BYTES } from '@shared/protocol/paths';

/** Socket file names are 16 hex characters. */
export const SOCKET_NAME_LENGTH = 16;
/** `.` + 16 random characters that ssh appends while creating the socket. */
const SSH_TEMP_SUFFIX = 17;

export function fitsSocketLimit(dir: string): boolean {
  const bytes = Buffer.byteLength(dir) + 1 + SOCKET_NAME_LENGTH + SSH_TEMP_SUFFIX;
  return bytes <= MAX_SOCKET_PATH_BYTES;
}

/** Ensures `dir` exists as a private directory of the current user; throws otherwise. */
export function ensurePrivateDirectory(dir: string, uid: number): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`${dir} is not a directory`);
  if (info.uid !== uid) throw new Error(`${dir} belongs to another user`);
  if ((info.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
}

/** Picks and prepares the control socket directory for an app data dir (`runDir`). */
export function prepareControlDirectory(runDir: string, uid: number): string {
  const preferred = `${runDir}/ssh`;
  if (fitsSocketLimit(preferred)) {
    ensurePrivateDirectory(runDir, uid);
    ensurePrivateDirectory(preferred, uid);
    return preferred;
  }
  const tag = createHash('sha256').update(runDir).digest('hex').slice(0, 8);
  const fallback = `/tmp/vterm-${uid}-${tag}`;
  ensurePrivateDirectory(fallback, uid);
  return fallback;
}

/** Socket path for a destination; different configs (`-F`) never share a master. */
export function controlSocketPath(dir: string, target: string, configFile: string | null): string {
  const name = createHash('sha256')
    .update(`${configFile ?? ''}\0${target}`)
    .digest('hex')
    .slice(0, SOCKET_NAME_LENGTH);
  return `${dir}/${name}`;
}
