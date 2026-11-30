/**
 * Loose terminals (owner feedback 1): the built-in root-less `terminals` group, where File › New
 * Terminal starts, and how the group behaves in the workspace list.
 */
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The renderer modules read the preload bridge when they load; these tests never call it.
  Object.assign(globalThis, { window: { vterm: {}, vtermFiles: {} } });
});

import { LOCAL_CAPABILITIES, capabilitiesFor } from '@shared/host/capabilities';
import {
  defaultAppState,
  fileRootOf,
  isFileWorkspace,
  isRootless,
  repairAppState,
} from '@shared/state/schema';
import {
  addLooseTerminal,
  findTab,
  removeItemFromLayout,
  terminalItems,
  createTab,
  createWorkspace,
  tabMoveProblem,
  terminalsWorkspace,
  useWorkspaces,
} from '../../../src/renderer/store/workspace';
import { looseTerminalFolder } from '../../../src/renderer/workbench/looseFolder';

const HOME = '/Users/me';

describe('loose terminals', () => {
  it('start in home, the active workspace folder or a custom folder', () => {
    const project = { kind: 'local', root: '/work/app' } as never;
    expect(looseTerminalFolder('home', '', project, HOME)).toBe(HOME);
    expect(looseTerminalFolder('workspace', '', project, HOME)).toBe('/work/app');
    // No workspace, or one without a folder: home.
    expect(looseTerminalFolder('workspace', '', null, HOME)).toBe(HOME);
    expect(looseTerminalFolder('workspace', '', { kind: 'terminals' } as never, HOME)).toBe(HOME);
    // An SSH workspace's root is a remote path, never a local start folder.
    const remote = { kind: 'ssh', root: '/work/app' } as never;
    expect(looseTerminalFolder('workspace', '', remote, HOME)).toBe(HOME);
    expect(looseTerminalFolder('custom', '~/src', null, HOME)).toBe('/Users/me/src');
    expect(looseTerminalFolder('custom', ' /tmp ', null, HOME)).toBe('/tmp');
    // Relative or empty custom folders fall back to home.
    expect(looseTerminalFolder('custom', 'src', null, HOME)).toBe(HOME);
    expect(looseTerminalFolder('custom', '', null, HOME)).toBe(HOME);
  });

  it('live in one root-less group after the project workspaces, gone with its last tab', () => {
    useWorkspaces.setState({ workspaces: [], activeWorkspaceId: null });
    const first = addLooseTerminal(HOME, 'Terminals');
    const group = terminalsWorkspace();
    expect(group?.kind).toBe('terminals');
    expect(group && fileRootOf(group)).toBeNull();
    expect(group && isFileWorkspace(group)).toBe(false);
    expect(useWorkspaces.getState().activeWorkspaceId).toBe(group?.id);
    const second = addLooseTerminal('/tmp', 'Terminals');
    expect(terminalsWorkspace()?.tabs.map((tab) => tab.id)).toEqual([first, second]);
    // A project workspace added later still comes before the group.
    createWorkspace('/work/app', true);
    expect(useWorkspaces.getState().workspaces.map((w) => w.kind)).toEqual(['local', 'terminals']);
    for (const id of [first, second]) {
      const location = findTab(id);
      for (const item of location ? terminalItems(location.tab) : []) removeItemFromLayout(item.id);
    }
    expect(terminalsWorkspace()).toBeNull();
    expect(useWorkspaces.getState().workspaces).toHaveLength(1);
    expect(useWorkspaces.getState().activeWorkspaceId).toBe(
      useWorkspaces.getState().workspaces[0]?.id,
    );
  });

  it('take terminals only, run on this Mac and keep no folder in saved state', () => {
    expect(isRootless('terminals')).toBe(true);
    expect(capabilitiesFor('terminals')).toBe(LOCAL_CAPABILITIES);
    const loose = { id: 'l', kind: 'terminals', tabs: [] } as never;
    const project = { id: 'p', kind: 'local', root: '/work', tabs: [] } as never;
    const terminalTab = createTab('/work');
    expect(tabMoveProblem(terminalTab, project, loose)).toBeNull();
    const withFile = {
      ...terminalTab,
      layout: {
        ...terminalTab.layout,
        items: [{ id: 'e', type: 'editor', props: { path: '/work/a.ts' } }],
      },
    } as never;
    expect(tabMoveProblem(withFile, project, loose)).toBe('terminalsOnly');
    const repaired = repairAppState({
      ...defaultAppState(),
      workspaces: [
        {
          id: 'l',
          name: 'Terminals',
          color: 'gray',
          kind: 'terminals',
          root: '/etc',
          tabs: [createTab(HOME)],
          activeTabId: null,
          collapsed: false,
        },
      ],
      activeWorkspaceId: 'l',
    } as never);
    expect(repaired.workspaces[0]?.root).toBeUndefined();
  });
});
