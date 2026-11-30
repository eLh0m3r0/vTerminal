import { describe, expect, it } from 'vitest';
import { createLayout } from '@shared/layout';
import type { Workspace } from '@shared/state/schema';
import { recoveredOrigin } from '../../../src/main/services/ssh/service';

function workspace(sessionId: string, recovered: boolean, sshTmux: boolean): Workspace {
  const item = {
    id: `i-${sessionId}`,
    type: 'terminal' as const,
    props: {
      sessionId,
      cwd: '/home/me/now-elsewhere',
      ...(recovered ? { recovered: { program: 'ssh', remote: true, host: 'app' } } : {}),
    },
  };
  return {
    id: `w-${sessionId}`,
    name: 'app',
    color: 'gray',
    kind: 'ssh',
    root: '/srv',
    sshHost: 'app',
    sshTmux,
    tabs: [
      {
        id: `t-${sessionId}`,
        layout: createLayout(`p-${sessionId}`, item),
        activePaneId: `p-${sessionId}`,
      },
    ],
    activeTabId: `t-${sessionId}`,
    collapsed: false,
  };
}

describe('a recovered SSH session restarts the way it was started', () => {
  it('uses its recorded folder and tmux, not the settings of the workspace it sits in', () => {
    const origins = new Map([
      ['rec1', { host: 'app', root: '/srv/project', tmux: true }],
      ['live1', { host: 'app', root: '/srv/other', tmux: true }],
    ]);
    // Its tab was moved into the host's SSH workspace, whose tmux setting is off.
    const workspaces = [workspace('rec1', true, false), workspace('live1', false, false)];
    expect(recoveredOrigin(workspaces, 'rec1', origins)).toEqual({
      host: 'app',
      root: '/srv/project',
      tmux: true,
    });
    // An ordinary SSH terminal follows its workspace.
    expect(recoveredOrigin(workspaces, 'live1', origins)).toBeUndefined();
    expect(recoveredOrigin(workspaces, 'unknown', origins)).toBeUndefined();
  });
});
