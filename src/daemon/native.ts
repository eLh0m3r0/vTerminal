/**
 * Loader for the vtnative Node-API addon (native/vtnative). Loaded through `process.dlopen` from
 * an explicit path so it works identically in plain Node, in Electron's node mode and from any
 * bundler output (no `require` resolution involved). Every process that loads it (the daemon,
 * main, tests) goes through `loadNative`, so a missing or outdated binary fails the same way: a
 * `NativeAddonError` that names the missing functions and says how to fix it.
 */
export interface NativeApi {
  /** Effective uid of the peer of a connected unix socket. Throws when fd is not a socket. */
  peerUid(fd: number): number;
  /** Current working directory of a process, or null when unavailable. */
  processCwd(pid: number): string | null;
  /** Foreground process group of the terminal behind fd, or null. */
  foregroundPgid(fd: number): number | null;
  /** Moves a path to the Trash (NSFileManager) and returns where it went (null if unknown). */
  trashItem(path: string): Promise<string | null>;
  /**
   * Copies the extended attributes of `from` onto `to` (copyfile); resolves false, copying
   * nothing, when `from` has an access control list.
   */
  copyXattrs(from: string, to: string): Promise<boolean>;
  /** BSD file flags (st_flags) of an absolute path, links followed. Throws with an errno code. */
  fileFlags(path: string): number;
  /** Sets the BSD file flags of an open file (fchflags). Throws with an errno code. */
  setFileFlags(fd: number, flags: number): void;
  /** Extended attributes and ACL of `from` onto `to`, not through a symlink (copyfile). */
  copyMetadata(from: string, to: string): Promise<void>;
  /** Sets one extended attribute of `path` (not through a symlink). */
  setXattr(path: string, name: string, value: string): Promise<void>;
  /**
   * Physical footprint of a process in bytes (Activity Monitor's Memory column), or null when it
   * is gone or belongs to another user.
   */
  physFootprint(pid: number): number | null;
  /**
   * rename(2) that never replaces anything at `to` (renamex_np, RENAME_EXCL). Throws with an
   * errno code: EEXIST when `to` exists, ENOTSUP where the volume cannot do it.
   */
  renameExclusive(from: string, to: string): void;
  /**
   * When each entry of a folder was added to it (Finder's Date Added, ms), as matching arrays of
   * names and times; entries whose volume keeps no such date are left out. A symlink has its own
   * date. Rejects with an errno code when the folder cannot be read.
   */
  addedTimes(path: string): Promise<[names: string[], times: number[]]>;
}

const FUNCTIONS = [
  'peerUid',
  'processCwd',
  'foregroundPgid',
  'trashItem',
  'copyXattrs',
  'fileFlags',
  'setFileFlags',
  'copyMetadata',
  'setXattr',
  'physFootprint',
  'renameExclusive',
  'addedTimes',
] as const satisfies readonly (keyof NativeApi)[];

/**
 * Error codes of an unusable addon (localised in `errors.codes`): in a checkout the binary is
 * out of date and can be rebuilt; in the packaged app it is part of a damaged installation.
 */
export const NATIVE_ADDON_ERROR_CODES = ['native-addon-outdated', 'native-addon-damaged'] as const;
export type NativeAddonErrorCode = (typeof NATIVE_ADDON_ERROR_CODES)[number];

export interface LoadNativeOptions {
  /** Running from the packaged app (the fix is reinstalling, not rebuilding). */
  readonly packaged?: boolean;
}

export class NativeAddonError extends Error {
  override name = 'NativeAddonError';
  readonly code: NativeAddonErrorCode;
  constructor(
    path: string,
    /** Functions the binary lacks; empty when it could not be loaded at all (see `cause`). */
    readonly missing: readonly string[],
    packaged: boolean,
    cause?: unknown,
  ) {
    const problem =
      missing.length > 0
        ? `native addon ${path} does not export ${missing.join(', ')}`
        : `native addon ${path} cannot be loaded (${cause instanceof Error ? cause.message : String(cause)})`;
    const remedy = packaged
      ? 'the installation is damaged; reinstall vTerminal'
      : 'it is missing or older than its sources; rebuild it with `npm run build` (or `npm ci`)';
    super(`${problem}: ${remedy}`, cause === undefined ? undefined : { cause });
    this.code = packaged ? 'native-addon-damaged' : 'native-addon-outdated';
  }
}

/** The addon's API from its exports; throws a `NativeAddonError` naming what is missing. */
export function nativeApi(
  exports: Partial<Record<string, unknown>>,
  path: string,
  options: LoadNativeOptions = {},
): NativeApi {
  const missing = FUNCTIONS.filter((name) => typeof exports[name] !== 'function');
  if (missing.length > 0) throw new NativeAddonError(path, missing, options.packaged ?? false);
  // Every name of FUNCTIONS was just checked to be a function.
  return Object.fromEntries(FUNCTIONS.map((name) => [name, exports[name]])) as unknown as NativeApi;
}

export function loadNative(path: string, options: LoadNativeOptions = {}): NativeApi {
  const mod: { exports: Partial<Record<string, unknown>> } = { exports: {} };
  try {
    process.dlopen(mod, path);
  } catch (error) {
    throw new NativeAddonError(path, [], options.packaged ?? false, error);
  }
  return nativeApi(mod.exports, path, options);
}
