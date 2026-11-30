/**
 * Review round 3, N20 (third point): editors and Settings never open inside a terminal-only
 * "Recovered sessions" workspace. Files go to the workspace with a folder used last on the same
 * machine (which becomes active); without one they are refused with a toast. Settings go to the
 * workspace with a folder used last, or fill the pane area when there is none.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The renderer modules read the preload bridge when they load; these tests never call it.
  Object.assign(globalThis, {
    window: { vterm: {}, vtermFiles: {} },
    // No pane is on screen: there is always room to split.
    document: { querySelector: () => null },
  });
});

import { allItems } from '@shared/layout';
import { openFile, openSettings } from '../../../src/renderer/workbench/open';
import { useUi } from '../../../src/renderer/store/ui';
import {
  createTab,
  selectWorkspace,
  useWorkspaces,
  type Workspace,
} from '../../../src/renderer/store/workspace';

const ws = (id: string, kind: Workspace['kind'], sshHost?: string): Workspace => {
  const tab = createTab('/r');
  return {
    id,
    name: id,
    color: 'gray',
    kind,
    ...(kind !== 'sessions' ? { root: '/r' } : {}),
    ...(sshHost !== undefined ? { sshHost } : {}),
    tabs: [tab],
    activeTabId: tab.id,
    collapsed: false,
  };
};

const types = (id: string): string[] =>
  (useWorkspaces.getState().workspaces.find((w) => w.id === id)?.tabs ?? []).flatMap((tab) =>
    allItems(tab.layout).map((item) => item.type),
  );

beforeEach(() => {
  useUi.setState({ toasts: [], settings: false });
});

function setup(workspaces: Workspace[], active: string): void {
  useWorkspaces.setState({ workspaces, activeWorkspaceId: workspaces[0]?.id ?? null });
  for (const workspace of workspaces) selectWorkspace(workspace.id);
  selectWorkspace(active);
}

describe('a "Recovered sessions" workspace takes no editors', () => {
  it('a file opens in the local workspace used last, which becomes active', () => {
    setup([ws('a', 'local'), ws('b', 'local'), ws('remote', 'ssh', 'h'), ws('s', 'sessions')], 'b');
    selectWorkspace('remote');
    selectWorkspace('s');
    openFile({ path: '/r/file.txt' });
    expect(types('s')).toEqual(['terminal']);
    expect(types('b')).toContain('editor');
    expect(useWorkspaces.getState().activeWorkspaceId).toBe('b');
  });

  it("a file from an SSH host's recovered sessions opens in a workspace of that host", () => {
    setup([ws('a', 'local'), ws('remote', 'ssh', 'h'), ws('s', 'sessions', 'h')], 'a');
    selectWorkspace('s');
    openFile({ path: '/home/me/x' });
    expect(types('a')).toEqual(['terminal']);
    expect(types('remote')).toContain('editor');
    expect(useWorkspaces.getState().activeWorkspaceId).toBe('remote');
  });

  it('without a workspace on that machine the file is refused with a toast', () => {
    setup([ws('a', 'local'), ws('s', 'sessions', 'h')], 'a');
    selectWorkspace('s');
    expect(openFile({ path: '/home/me/x' })).toBeNull();
    expect(types('s')).toEqual(['terminal']);
    expect(types('a')).toEqual(['terminal']);
    expect(useUi.getState().toasts.map((toast) => toast.key)).toContain('panes.noFileWorkspace');
    expect(useWorkspaces.getState().activeWorkspaceId).toBe('s');
  });

  it('Settings open as an app-level sheet: no workspace, tab or item changes', () => {
    setup([ws('a', 'ssh', 'h'), ws('s', 'sessions')], 's');
    openSettings('appearance', 'appearance.density');
    expect(types('s')).toEqual(['terminal']);
    expect(types('a')).toEqual(['terminal']);
    expect(useWorkspaces.getState().activeWorkspaceId).toBe('s');
    expect(useUi.getState().settings).toMatchObject({
      section: 'appearance',
      key: 'appearance.density',
    });
    setup([], '');
    openSettings();
    expect(useUi.getState().settings).toMatchObject({ request: expect.any(Number) as number });
  });
});
