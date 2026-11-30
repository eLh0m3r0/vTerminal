/**
 * Review round 2, M7, merged with the release work on recovered sessions: a tab moves only
 * between workspaces of the same machine — local, SSH and "Recovered sessions" workspaces alike —
 * and a terminal-only "Recovered sessions" workspace takes terminals only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The renderer modules read the preload bridge when they load; these tests never call it.
  Object.assign(globalThis, { window: { vterm: {}, vtermFiles: {} } });
});

import {
  createTab,
  moveTab,
  tabMoveProblem,
  useWorkspaces,
  type Workspace,
} from '../../../src/renderer/store/workspace';
import { useUi } from '../../../src/renderer/store/ui';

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

const terminalTab = createTab('/r');
const editorTab = {
  ...terminalTab,
  layout: {
    ...terminalTab.layout,
    items: [{ id: 'e', type: 'editor', props: { path: '/r/a', preview: false } }],
  },
} as never;

describe('which tabs may move where', () => {
  it('machines must match, for every kind of workspace', () => {
    const local = ws('local', 'local');
    const localSessions = ws('ls', 'sessions');
    const box = ws('box', 'ssh', 'box');
    const boxSessions = ws('bs', 'sessions', 'box');
    const other = ws('other', 'ssh', 'other');
    expect(tabMoveProblem(editorTab, local, box)).toBe('otherMachine');
    expect(tabMoveProblem(terminalTab, box, local)).toBe('otherMachine');
    expect(tabMoveProblem(terminalTab, box, other)).toBe('otherMachine');
    expect(tabMoveProblem(terminalTab, local, boxSessions)).toBe('otherMachine');
    expect(tabMoveProblem(terminalTab, boxSessions, local)).toBe('otherMachine');
    expect(tabMoveProblem(terminalTab, box, boxSessions)).toBeNull();
    expect(tabMoveProblem(terminalTab, boxSessions, box)).toBeNull();
    expect(tabMoveProblem(terminalTab, local, localSessions)).toBeNull();
    expect(tabMoveProblem(editorTab, local, localSessions)).toBe('terminalsOnly');
    expect(tabMoveProblem(editorTab, local, ws('local2', 'local'))).toBeNull();
  });

  describe('moveTab', () => {
    beforeEach(() => {
      useUi.setState({ toasts: [] });
    });

    it('refuses another machine with a notice and leaves both workspaces as they were', () => {
      const tab = createTab('/r');
      useWorkspaces.setState({
        workspaces: [
          { ...ws('local', 'local'), tabs: [tab], activeTabId: tab.id },
          ws('box', 'ssh', 'box'),
        ],
        activeWorkspaceId: 'local',
      });
      moveTab(tab.id, 'box', 0);
      const [local, box] = useWorkspaces.getState().workspaces;
      expect(local?.tabs.map((t) => t.id)).toEqual([tab.id]);
      expect(box?.tabs).toEqual([]);
      expect(useUi.getState().toasts.map((toast) => [toast.key, toast.params?.name])).toEqual([
        ['tabs.otherMachine', 'box'],
      ]);
    });
  });
});
