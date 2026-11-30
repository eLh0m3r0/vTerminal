/**
 * Which terminals may get a new process. A recovered SSH session (found in no layout, "Recovered
 * sessions") restarts only over ssh to its own host: when its host is unknown (started by an
 * older version), or its tab sits in a workspace of another host, it is never started — a shell
 * elsewhere would pose as it.
 */
import { allItems } from '@shared/layout';
import type { Workspace } from '@shared/state/schema';
import { IpcError } from '../../ipc/register';

export function assertStartable(workspaces: readonly Workspace[], sessionId: string): void {
  const misplaced = workspaces.some((workspace) =>
    workspace.tabs.some((tab) =>
      allItems(tab.layout).some((item) => {
        if (item.type !== 'terminal' || item.props.sessionId !== sessionId) return false;
        const { recovered } = item.props;
        if (recovered?.remote !== true) return false;
        return recovered.host === undefined || workspace.sshHost !== recovered.host;
      }),
    ),
  );
  if (misplaced)
    throw new IpcError('remote-session-ended', 'a recovered SSH session cannot be restarted');
}
