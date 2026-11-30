/**
 * Sessions the daemon runs but no layout shows — the app crashed before the layout was saved,
 * or the layout could not be loaded — are never ended behind the user's back. They get a tab
 * each in the "Recovered sessions" workspace, where the user can look at them, keep them or
 * close them (closing ends the session, as everywhere). That workspace is terminals only: it
 * has no folder, so it grants no file access, and it disappears with its last tab.
 */
import type { OrphanSession as OrphanInfo } from '@shared/ipc/services/sessions';
import { userHome } from '../app/appInfo';
import { bridge, call } from '../ipc';
import { t } from '../i18n';
import { pushToast } from '../store/ui';
import { runsForegroundProgram } from '../store/sessions';
import {
  allSessionIds,
  flushState,
  recoverSessions,
  selectWorkspace,
  type OrphanSession,
} from '../store/workspace';
import { basename } from './paths';

/** How a recovered terminal names its program, and where it restarts. */
export function orphanOf(info: OrphanInfo, home: string): OrphanSession {
  const program = runsForegroundProgram(info) ? (info.foreground ?? '') : basename(info.file);
  return {
    sessionId: info.id,
    // Where it restarts (and is restored after a reboot): an SSH session in its remote folder;
    // the home folder stands in for an unknown one (such a session never restarts).
    cwd: info.ssh?.root ?? info.cwd ?? home,
    program: info.remote ? 'ssh' : program.replace(/^-/, '') || 'shell',
    remote: info.remote,
    host: info.ssh?.host,
  };
}

/** Orphans grouped by the host their recovered workspace belongs to (undefined: this Mac). */
export function byHost(
  orphans: readonly OrphanSession[],
): Map<string | undefined, OrphanSession[]> {
  const groups = new Map<string | undefined, OrphanSession[]>();
  for (const orphan of orphans) {
    const group = groups.get(orphan.host) ?? [];
    group.push(orphan);
    groups.set(orphan.host, group);
  }
  return groups;
}

export async function recoverOrphanedSessions(): Promise<void> {
  const orphans = await call(bridge.sessions.orphans(allSessionIds()));
  // A terminal opened meanwhile already shows its session.
  const shown = new Set(allSessionIds());
  const home = userHome();
  const recovered = orphans
    .filter((info) => !shown.has(info.id))
    .map((info) => orphanOf(info, home));
  for (const [host, group] of byHost(recovered)) {
    const name =
      host === undefined
        ? t('sessions.recovered.workspace')
        : t('sessions.recovered.workspaceRemote', { host });
    const workspaceId = recoverSessions(name, group, host);
    if (workspaceId === null) continue;
    // Main resolves a session's host through state.json.
    flushState();
    pushToast({
      level: 'warning',
      key: 'sessions.recovered.message',
      params: { count: group.length, name },
      action: {
        key: 'sessions.recovered.show',
        run: () => {
          selectWorkspace(workspaceId);
        },
      },
    });
  }
}
