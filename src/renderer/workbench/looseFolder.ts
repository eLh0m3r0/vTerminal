/** Where File › New Terminal starts (pure; see ./looseTerminals). */
import { fileRootOf, type Workspace } from '@shared/state/schema';

function expandHome(path: string, home: string): string {
  if (path === '~') return home;
  return path.startsWith('~/') ? `${home}/${path.slice(2)}` : path;
}

/** Where a new loose terminal starts, by the setting (home is the fallback for everything). */
export function looseTerminalFolder(
  setting: 'home' | 'workspace' | 'custom',
  custom: string,
  workspace: Workspace | null,
  home: string,
): string {
  if (setting === 'workspace') {
    // Only a local folder is a folder of this machine: an SSH workspace's root is a remote path.
    const root = workspace?.kind === 'local' ? fileRootOf(workspace) : null;
    return root ?? home;
  }
  if (setting === 'custom') {
    const path = expandHome(custom.trim(), home);
    return path.startsWith('/') ? path : home;
  }
  return home;
}
