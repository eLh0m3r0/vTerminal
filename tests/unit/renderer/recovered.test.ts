/**
 * Recovered sessions (release items A1–A3, review round 2 M13): how orphans are grouped per host,
 * titled, and kept on their host when tabs move.
 */
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The renderer modules read the preload bridge when they load; these tests never call it.
  Object.assign(globalThis, { window: { vterm: {}, vtermFiles: {} } });
});

import type { PaneItemOf } from '@shared/items';
import type { OrphanSession as OrphanInfo } from '@shared/ipc/services/sessions';
import type { SessionInfo } from '@shared/protocol/messages';
import { terminalTitle } from '../../../src/renderer/features/tabs/tabTitles';
import {
  acceptsTab,
  createTab,
  recoverSessions,
  useWorkspaces,
  type Workspace,
} from '../../../src/renderer/store/workspace';
import { byHost, orphanOf } from '../../../src/renderer/workbench/recovery';

const t = ((key: string) =>
  key === 'sessions.recovered.remoteFolder' ? 'remote session' : key) as never;

function info(extra: Partial<OrphanInfo>): OrphanInfo {
  return {
    id: 's1',
    pid: 10,
    file: '/bin/zsh',
    cols: 80,
    rows: 24,
    cwd: '/',
    foreground: 'zsh',
    title: '',
    status: 'running',
    exitCode: null,
    exitSignal: null,
    lastCommandExit: null,
    restored: false,
    createdAt: 0,
    remote: false,
    ...extra,
  };
}

function terminal(props: PaneItemOf<'terminal'>['props']): PaneItemOf<'terminal'> {
  return { id: 'i1', type: 'terminal', props };
}

describe('orphans', () => {
  it('name their program and keep SSH sessions on their host, in their remote folder', () => {
    expect(orphanOf(info({ foreground: 'vim' }), '/Users/me')).toEqual({
      sessionId: 's1',
      cwd: '/',
      program: 'vim',
      remote: false,
      host: undefined,
    });
    expect(orphanOf(info({ foreground: '-zsh', cwd: null }), '/Users/me')).toMatchObject({
      cwd: '/Users/me',
      program: 'zsh',
    });
    const ssh = orphanOf(
      info({
        file: '/usr/bin/ssh',
        cwd: null,
        remote: true,
        ssh: { host: 'box', root: '/srv/app' },
      }),
      '/Users/me',
    );
    expect(ssh).toEqual({
      sessionId: 's1',
      cwd: '/srv/app',
      program: 'ssh',
      remote: true,
      host: 'box',
    });
    const unknown = orphanOf(info({ file: '/usr/bin/ssh', cwd: null, remote: true }), '/Users/me');
    expect([unknown.host, unknown.program]).toEqual([undefined, 'ssh']);
    expect(
      [...byHost([ssh, unknown, { ...ssh, sessionId: 's2' }]).entries()].map(([h, g]) => [
        h,
        g.length,
      ]),
    ).toEqual([
      ['box', 2],
      [undefined, 1],
    ]);
  });

  it('go into one terminal-only workspace per host, without any folder', () => {
    useWorkspaces.setState({ workspaces: [], activeWorkspaceId: null });
    const local = recoverSessions('Recovered sessions', [
      { sessionId: 'a', cwd: '/', program: 'zsh', remote: false },
    ]);
    const box = recoverSessions(
      'Recovered sessions on box',
      [{ sessionId: 'b', cwd: '/srv', program: 'ssh', remote: true, host: 'box' }],
      'box',
    );
    const again = recoverSessions('Recovered sessions', [
      { sessionId: 'c', cwd: '/', program: 'zsh', remote: false },
    ]);
    expect(again).toBe(local);
    const { workspaces, activeWorkspaceId } = useWorkspaces.getState();
    // Something listed is always selected (QA Q5): the first recovered workspace.
    expect(activeWorkspaceId).toBe(local);
    expect(
      workspaces.map((w) => [
        w.id === local,
        w.id === box,
        w.kind,
        w.sshHost,
        w.root,
        w.tabs.length,
      ]),
    ).toEqual([
      [true, false, 'sessions', undefined, undefined, 2],
      [false, true, 'sessions', 'box', undefined, 1],
    ]);
  });
});

describe('recovered terminal titles', () => {
  const running = (extra: Partial<SessionInfo>): SessionInfo => info(extra);

  it('always name the program and say where, also before the terminal was ever shown', () => {
    const shell = terminal({
      sessionId: 's1',
      cwd: '/',
      recovered: { program: 'zsh', remote: false },
    });
    expect(terminalTitle(t, shell, undefined, undefined, '/Users/me')).toBe('zsh — /');
    const home = terminal({
      sessionId: 's1',
      cwd: '/Users/me',
      recovered: { program: 'zsh', remote: false },
    });
    expect(terminalTitle(t, home, running({ cwd: '/Users/me' }), undefined, '/Users/me')).toBe(
      'zsh — ~',
    );
    expect(
      terminalTitle(
        t,
        home,
        running({ cwd: '/Users/me/p', foreground: 'vim' }),
        undefined,
        '/Users/me',
      ),
    ).toBe('vim — p');
    const ssh = terminal({
      sessionId: 's1',
      cwd: '/srv/app',
      recovered: { program: 'ssh', remote: true, host: 'box' },
    });
    expect(terminalTitle(t, ssh, undefined, undefined, '/Users/me')).toBe('ssh — app');
    const lost = terminal({
      sessionId: 's1',
      cwd: '/Users/me',
      recovered: { program: 'ssh', remote: true },
    });
    expect(terminalTitle(t, lost, undefined, undefined, '/Users/me')).toBe('ssh — remote session');
    // Ordinary terminals keep their folder-only title.
    expect(
      terminalTitle(
        t,
        terminal({ sessionId: 's1', cwd: '/x/proj' }),
        undefined,
        undefined,
        '/Users/me',
      ),
    ).toBe('proj');
  });
});

describe('moving tabs', () => {
  const ws = (id: string, kind: Workspace['kind'], sshHost?: string): Workspace => ({
    id,
    name: id,
    color: 'gray',
    kind,
    ...(kind !== 'sessions' ? { root: '/r' } : {}),
    ...(sshHost !== undefined ? { sshHost } : {}),
    tabs: [],
    activeTabId: null,
    collapsed: false,
  });

  it('a terminal-only workspace takes terminals of its host only; recovered ones stay on their host', () => {
    const plain = createTab('/r');
    const editor = {
      ...plain,
      layout: {
        ...plain.layout,
        items: [{ id: 'e', type: 'editor', props: { path: '/r/a', preview: false } }],
      },
    } as never;
    const recovered = {
      ...plain,
      layout: {
        type: 'pane',
        id: 'p',
        activeItemId: 'i1',
        items: [
          terminal({
            sessionId: 's',
            cwd: '/srv',
            recovered: { program: 'ssh', remote: true, host: 'box' },
          }),
        ],
      },
    } as never;
    const local = ws('l', 'local');
    const sessions = ws('s', 'sessions');
    const boxSessions = ws('b', 'sessions', 'box');
    const box = ws('x', 'ssh', 'box');
    expect(acceptsTab(plain, local, sessions)).toBe(true);
    expect(acceptsTab(editor, local, sessions)).toBe(false);
    expect(acceptsTab(plain, local, boxSessions)).toBe(false);
    expect(acceptsTab(recovered, boxSessions, box)).toBe(true);
    expect(acceptsTab(recovered, boxSessions, local)).toBe(false);
    expect(acceptsTab(recovered, boxSessions, sessions)).toBe(false);
  });
});
