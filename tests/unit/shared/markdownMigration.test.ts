/** Saved layouts with a separate Markdown preview item get the file's editor item in its view. */
import { describe, expect, it } from 'vitest';
import { defaultAppState, repairAppState, type AppState } from '@shared/state/schema';

function stateWith(items: unknown[]): AppState {
  return {
    ...defaultAppState(),
    workspaces: [
      {
        id: 'w',
        name: 'w',
        color: 'blue',
        kind: 'local',
        root: '/work',
        tabs: [
          {
            id: 't',
            layout: { type: 'pane', id: 'p', items, activeItemId: 'a' },
            activePaneId: 'p',
          },
        ],
        activeTabId: 't',
        collapsed: false,
      },
    ],
    activeWorkspaceId: 'w',
  } as never;
}

describe('Markdown preview items', () => {
  it('become editor items in their view; image previews stay', () => {
    const repaired = repairAppState(
      stateWith([
        { id: 'a', type: 'preview', props: { path: '/work/README.md', mode: 'split' } },
        { id: 'b', type: 'preview', props: { path: '/work/guide.markdown' } },
        { id: 'c', type: 'preview', props: { path: '/work/logo.png' } },
      ]),
    );
    const layout = repaired.workspaces[0]?.tabs[0]?.layout;
    expect(layout?.type === 'pane' ? layout.items : []).toEqual([
      {
        id: 'a',
        type: 'editor',
        props: { path: '/work/README.md', preview: false, view: 'split' },
      },
      {
        id: 'b',
        type: 'editor',
        props: { path: '/work/guide.markdown', preview: false, view: 'preview' },
      },
      { id: 'c', type: 'preview', props: { path: '/work/logo.png' } },
    ]);
  });
});
