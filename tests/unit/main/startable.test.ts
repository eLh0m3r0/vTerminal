import { describe, expect, it } from 'vitest';
import { createLayout } from '@shared/layout';
import type { Workspace } from '@shared/state/schema';
import { assertStartable } from '../../../src/main/services/sessions/startable';

function workspace(id: string, sessionId: string, remote: boolean | null): Workspace {
  const item = {
    id: `i-${sessionId}`,
    type: 'terminal' as const,
    props: {
      sessionId,
      cwd: '/',
      ...(remote !== null ? { recovered: { program: remote ? 'ssh' : 'zsh', remote } } : {}),
    },
  };
  return {
    id,
    name: id,
    color: 'gray',
    kind: id === 'local' ? 'local' : 'sessions',
    ...(id === 'local' ? { root: '/tmp' } : {}),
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

describe('assertStartable', () => {
  it('refuses recovered SSH sessions wherever their tab is, and only those', () => {
    const workspaces = [
      workspace('recovered', 'ssh1', true),
      workspace('recovered2', 'zsh1', false),
      // A recovered SSH tab moved into a local workspace is still that SSH session.
      workspace('local', 'ssh2', true),
    ];
    expect(() => assertStartable(workspaces, 'ssh1')).toThrow(
      expect.objectContaining({ code: 'remote-session-ended' }),
    );
    expect(() => assertStartable(workspaces, 'ssh2')).toThrow(
      expect.objectContaining({ code: 'remote-session-ended' }),
    );
    expect(() => assertStartable(workspaces, 'zsh1')).not.toThrow();
    expect(() => assertStartable(workspaces, 'unknown')).not.toThrow();
    expect(() => assertStartable([workspace('local', 'plain', null)], 'plain')).not.toThrow();
  });

  it("starts a recovered SSH session of a known host in that host's workspace, nowhere else", () => {
    const onHost = (id: string, sshHost: string | undefined): Workspace => {
      const base = workspace(id, 'ssh9', true);
      const tab = base.tabs[0];
      if (!tab) throw new Error('no tab');
      const layout = JSON.parse(
        JSON.stringify(tab.layout).replace('"remote":true', '"remote":true,"host":"app"'),
      ) as typeof tab.layout;
      return { ...base, tabs: [{ ...tab, layout }], ...(sshHost ? { sshHost } : {}) };
    };
    expect(() => assertStartable([onHost('recovered', 'app')], 'ssh9')).not.toThrow();
    expect(() => assertStartable([onHost('recovered', 'other')], 'ssh9')).toThrow(
      expect.objectContaining({ code: 'remote-session-ended' }),
    );
    expect(() => assertStartable([onHost('recovered', undefined)], 'ssh9')).toThrow(
      expect.objectContaining({ code: 'remote-session-ended' }),
    );
  });
});
