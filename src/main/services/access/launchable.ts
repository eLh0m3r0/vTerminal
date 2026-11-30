/**
 * Whether "Open with Default App" on a path may run code rather than show a document: app
 * bundles and other loadable bundles, scripts Terminal runs on open, launchers that point at
 * other programs, installers, and every file with an executable bit (Finder opens those in
 * Terminal). Main asks for a native confirmation before opening such a path, so neither a bug
 * nor content-steered input in the renderer can turn "open" into "run" silently — whatever wrote
 * or renamed the file.
 */
import { open } from 'node:fs/promises';
import type { FileStat, HostFs } from '@shared/host/types';

/** Extensions LaunchServices hands to something that executes, installs or launches. */
const LAUNCHING_EXTENSIONS = new Set([
  // Bundles.
  'app',
  'appex',
  'bundle',
  'framework',
  'kext',
  'plugin',
  'prefpane',
  'qlgenerator',
  'saver',
  'osax',
  'xpc',
  // Terminal / shell launchers.
  'command',
  'tool',
  'terminal',
  'sh',
  'bash',
  'zsh',
  'csh',
  'ksh',
  'tcsh',
  'fish',
  // Automation and other runtimes.
  'workflow',
  'action',
  'scpt',
  'scptd',
  'applescript',
  'jar',
  'py',
  'pyw',
  'rb',
  'pl',
  'php',
  'js',
  'mjs',
  'shortcut',
  // Launchers that open another file or program.
  'fileloc',
  'webloc',
  'inetloc',
  'url',
  'desktop',
  // Installers, profiles and images that mount/run things.
  'pkg',
  'mpkg',
  'mobileconfig',
  'dmg',
  'iso',
]);

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** By the name and type of an entry (no links followed; {@link mayLaunch} resolves first). */
export function mayRunCode(path: string, stat: FileStat): boolean {
  if (LAUNCHING_EXTENSIONS.has(extensionOf(path))) return true;
  return stat.type === 'file' && (stat.mode & 0o111) !== 0;
}

/** How a candidate is inspected. */
export interface LaunchProbe {
  /** All links resolved. */
  realpath(path: string): Promise<string>;
  /** Of the resolved entry. */
  stat(path: string): Promise<FileStat>;
  exists(path: string): Promise<boolean>;
  /** The first bytes of a regular file (empty when unreadable). */
  head(path: string, bytes: number): Promise<Uint8Array>;
}

/** Finder aliases are bookmark data ("book"); older ones carry "alis" data. */
function isAliasData(head: Uint8Array): boolean {
  const magic = String.fromCharCode(...head.subarray(0, 4));
  return magic === 'book' || magic === 'alis';
}

/**
 * Whether opening `path` with its default app may run code. LaunchServices opens what a symlink
 * resolves to, so the *resolved* entry is classified (the name as given counts too): launcher
 * extensions, executables, Finder aliases (they open their target, whatever it is), anything that
 * is not a regular file or folder, and folders that are or may be bundles — any folder with an
 * extension, or one with `Contents/Info.plist` or `Contents/MacOS`. In doubt (it cannot be
 * inspected), it counts as a launcher: a confirmation costs one click.
 */
export async function mayLaunch(path: string, probe: LaunchProbe): Promise<boolean> {
  let real: string;
  let stat: FileStat;
  try {
    real = await probe.realpath(path);
    stat = await probe.stat(real);
  } catch {
    return true;
  }
  if (LAUNCHING_EXTENSIONS.has(extensionOf(path)) || LAUNCHING_EXTENSIONS.has(extensionOf(real)))
    return true;
  if (stat.type === 'directory') {
    if (extensionOf(real) !== '') return true;
    return (
      (await probe.exists(`${real}/Contents/Info.plist`)) ||
      (await probe.exists(`${real}/Contents/MacOS`))
    );
  }
  if (stat.type !== 'file') return true;
  if ((stat.mode & 0o111) !== 0) return true;
  return isAliasData(await probe.head(real, 4));
}

/** A probe for local paths ("Open with Default App" only exists for local workspaces). */
export function localProbe(fs: HostFs): LaunchProbe {
  return {
    realpath: (path) => fs.realpath(path),
    stat: (path) => fs.stat(path),
    exists: async (path) => {
      try {
        await fs.lstat(path);
        return true;
      } catch {
        return false;
      }
    },
    head: async (path, bytes) => {
      try {
        const handle = await open(path, 'r');
        try {
          const buffer = new Uint8Array(bytes);
          const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
          return buffer.subarray(0, bytesRead);
        } finally {
          await handle.close();
        }
      } catch {
        return new Uint8Array();
      }
    },
  };
}

export interface OpenDeps {
  /** Native "this may run a program — open anyway?" sheet; true = open. */
  readonly confirmLaunch: (name: string) => Promise<boolean>;
  readonly openPath: (path: string) => Promise<void>;
}

/**
 * Opens a local path with its default app; asks first when that may run code. Resolves false
 * when the user declined.
 */
export async function openWithDefaultApp(
  fs: HostFs,
  path: string,
  deps: OpenDeps,
): Promise<boolean> {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if ((await mayLaunch(path, localProbe(fs))) && !(await deps.confirmLaunch(name))) return false;
  await deps.openPath(path);
  return true;
}
