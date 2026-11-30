import { describe, expect, it } from 'vitest';
import { isJsonObject, migrateDocument, type Migration } from '@shared/persistence/migrate';
import { canonicalPathProblem, parse } from '@shared/schema';
import {
  SETTING_KEYS,
  SETTINGS_VERSION,
  defaultSettings,
  isSettingKey,
  loadSettingsDocument,
  resolveSettings,
  settingDefinitions,
} from '@shared/settings';
import type { SettingDefinition } from '@shared/settings/define';
import {
  STATE_VERSION,
  appStateSchema,
  defaultAppState,
  loadStateDocument,
  repairAppState,
  sanitizeAppState,
  type AppState,
  type Tab,
  type Workspace,
} from '@shared/state/schema';
import { pane, row } from '../layout/helpers';

describe('migrateDocument', () => {
  const migrations: Record<number, Migration> = {
    0: (doc) => ({ ...doc, a: 'from0' }),
    1: (doc) => ({ ...doc, b: `${String(doc.a)}+1` }),
  };
  const options = { currentVersion: 2, migrations, versionWhenMissing: null };

  it('runs the chain from the stored version', () => {
    expect(migrateDocument({ version: 0 }, options)).toEqual({
      kind: 'ok',
      doc: { version: 2, a: 'from0', b: 'from0+1' },
      fromVersion: 0,
    });
    expect(migrateDocument({ version: 1, a: 'x' }, options)).toEqual({
      kind: 'ok',
      doc: { version: 2, a: 'x', b: 'x+1' },
      fromVersion: 1,
    });
    expect(migrateDocument({ version: 2, c: 1 }, options)).toEqual({
      kind: 'ok',
      doc: { version: 2, c: 1 },
      fromVersion: 2,
    });
  });

  it('does not mutate the input', () => {
    const input = { version: 0 };
    migrateDocument(input, options);
    expect(input).toEqual({ version: 0 });
  });

  it('reports newer versions', () => {
    expect(migrateDocument({ version: 3 }, options)).toEqual({ kind: 'newer', version: 3 });
  });

  it('handles a missing version per the option', () => {
    expect(migrateDocument({}, options)).toEqual({ kind: 'invalid', reason: 'missing version' });
    expect(migrateDocument({}, { ...options, versionWhenMissing: 1 })).toMatchObject({
      kind: 'ok',
      fromVersion: 1,
    });
  });

  it('rejects malformed documents and versions', () => {
    for (const bad of [null, [], 'x', 3])
      expect(migrateDocument(bad, options).kind).toBe('invalid');
    for (const version of [-1, 1.5, '1', null])
      expect(migrateDocument({ version }, options).kind, String(version)).toBe('invalid');
  });

  it('reports a missing migration step', () => {
    expect(
      migrateDocument(
        { version: 0 },
        { ...options, migrations: { 1: migrations[1] as Migration } },
      ),
    ).toEqual({
      kind: 'invalid',
      reason: 'no migration from version 0',
    });
  });

  it('isJsonObject', () => {
    expect(isJsonObject({})).toBe(true);
    expect(isJsonObject([])).toBe(false);
    expect(isJsonObject(null)).toBe(false);
  });
});

describe('settings', () => {
  it('defaults satisfy their own schemas', () => {
    for (const key of SETTING_KEYS) {
      const definition: SettingDefinition<unknown> = settingDefinitions[key];
      expect(parse(definition.schema, definition.default).ok, key).toBe(true);
    }
    expect(defaultSettings()['terminal.scrollback']).toBe(10_000);
    expect(defaultSettings()['sessions.onQuit']).toBe('keep');
  });

  it('isSettingKey only accepts own keys', () => {
    expect(isSettingKey('terminal.fontSize')).toBe(true);
    expect(isSettingKey('toString')).toBe(false);
    expect(isSettingKey('nope')).toBe(false);
  });

  it('resolveSettings falls back per key and lists invalid/unknown keys', () => {
    const resolved = resolveSettings({
      version: 1,
      'terminal.fontSize': 15,
      'terminal.cursorStyle': 'triangle',
      'terminal.scrollback': -1,
      'future.option': true,
      language: 'cs',
    });
    expect(resolved.values['terminal.fontSize']).toBe(15);
    expect(resolved.values.language).toBe('cs');
    expect(resolved.values['terminal.cursorStyle']).toBe('block');
    expect(resolved.values['terminal.scrollback']).toBe(10_000);
    expect([...resolved.invalidKeys].sort()).toEqual([
      'terminal.cursorStyle',
      'terminal.scrollback',
    ]);
    expect(resolved.unknownKeys).toEqual(['future.option']);
  });

  it('validates keybinding overrides', () => {
    const good = resolveSettings({
      keybindings: { 'pane.splitRight': 'Cmd+E', 'terminal.clear': null, x: ['Cmd+1', 'Alt+F2'] },
    });
    expect(good.invalidKeys).toEqual([]);
    expect(good.values.keybindings['pane.splitRight']).toBe('Cmd+E');
    for (const bad of [{ a: 'Cmd+Cmd+E' }, { a: 3 }, { a: ['Cmd+E', 'nope+'] }, 'Cmd+E']) {
      expect(resolveSettings({ keybindings: bad }).invalidKeys, JSON.stringify(bad)).toEqual([
        'keybindings',
      ]);
    }
  });

  it('loadSettingsDocument treats a missing version as current', () => {
    const result = loadSettingsDocument({ 'terminal.fontSize': 14 });
    expect(result.kind).toBe('ok');
    if (result.kind === 'ok') {
      expect(result.migrated).toBe(false);
      expect(result.doc.version).toBe(SETTINGS_VERSION);
      expect(result.resolved.values['terminal.fontSize']).toBe(14);
    }
  });

  it('loadSettingsDocument uses newer documents best-effort', () => {
    const result = loadSettingsDocument({
      version: SETTINGS_VERSION + 1,
      'terminal.fontSize': 16,
      other: 1,
    });
    expect(result.kind).toBe('newer');
    if (result.kind === 'newer') {
      expect(result.resolved.values['terminal.fontSize']).toBe(16);
      expect(result.doc.version).toBe(SETTINGS_VERSION + 1);
    }
  });

  it('loadSettingsDocument rejects non-objects', () => {
    expect(loadSettingsDocument([]).kind).toBe('invalid');
    expect(loadSettingsDocument({ version: 'x' }).kind).toBe('invalid');
  });
});

function tab(
  id: string,
  layout: Tab['layout'] = pane(`${id}p`, [`${id}i`]),
  extra: Partial<Tab> = {},
): Tab {
  return { id, layout, activePaneId: layout.type === 'pane' ? layout.id : 'none', ...extra };
}

function workspace(id: string, tabs: Tab[], extra: Partial<Workspace> = {}): Workspace {
  return {
    id,
    name: id,
    color: 'blue',
    kind: 'local',
    root: `/tmp/${id}`,
    tabs,
    activeTabId: tabs[0]?.id ?? null,
    collapsed: false,
    ...extra,
  };
}

describe('state schema', () => {
  it('the default state is valid and current', () => {
    const state = defaultAppState();
    expect(state.version).toBe(STATE_VERSION);
    expect(parse(appStateSchema, state).ok).toBe(true);
    expect(loadStateDocument(JSON.parse(JSON.stringify(state)))).toEqual({
      kind: 'ok',
      state,
      migrated: false,
      repairs: [],
    });
  });

  it('round-trips a real state through JSON', () => {
    const state: AppState = {
      ...defaultAppState(),
      workspaces: [
        workspace('w1', [
          tab('t1', row('s1', [pane('p1', ['i1']), pane('p2', ['i2', 'i3'], 'i3')]), {
            activePaneId: 'p2',
            zoomedPaneId: 'p2',
            title: 'Mine',
          }),
        ]),
      ],
      activeWorkspaceId: 'w1',
      window: {
        bounds: { x: 10, y: 20, width: 800, height: 600 },
        maximized: false,
        fullscreen: true,
      },
      terminalZoom: 2,
    };
    expect(loadStateDocument(JSON.parse(JSON.stringify(state)))).toEqual({
      kind: 'ok',
      state,
      migrated: false,
      repairs: [],
    });
  });

  it('drops Settings items (now an app-level sheet) by the normal close rules, without repairs', () => {
    const settingsItem = { id: 'set', type: 'settings', props: { section: 'appearance' } };
    const withSettings = (node: Tab['layout']): unknown => ({
      ...node,
      items: [...(node.type === 'pane' ? node.items : []), settingsItem],
      activeItemId: 'set',
    });
    const stored = JSON.parse(
      JSON.stringify({
        ...defaultAppState(),
        workspaces: [
          workspace('w1', [
            tab('t1'),
            // Settings alone in a tab: the tab closes, the next one becomes active.
            tab('t2', pane('p2', [])),
            // Settings beside a terminal in a split: that pane closes, the split collapses.
            tab('t3', row('s3', [pane('p3a', ['i3a']), pane('p3b', [])]), { activePaneId: 'p3b' }),
            // Settings stacked with a terminal: the terminal stays, active again.
            tab('t4', pane('p4', ['i4'])),
          ]),
        ],
        activeWorkspaceId: 'w1',
      }),
    ) as { workspaces: { tabs: { layout: Record<string, unknown> }[]; activeTabId: string }[] };
    const tabs = stored.workspaces[0]?.tabs ?? [];
    const t2 = tabs[1];
    const t3 = tabs[2];
    const t4 = tabs[3];
    if (!t2 || !t3 || !t4) throw new Error('fixture');
    t2.layout = { type: 'pane', id: 'p2', items: [settingsItem], activeItemId: 'set' };
    const children = t3.layout.children as Tab['layout'][];
    t3.layout.children = [children[0], withSettings(pane('p3b', []))];
    t4.layout = withSettings(pane('p4', ['i4'])) as Record<string, unknown>;
    if (stored.workspaces[0]) stored.workspaces[0].activeTabId = 't2';

    const result = loadStateDocument(stored);
    if (result.kind !== 'ok') throw new Error(result.kind);
    expect(result.repairs).toEqual([]);
    const [only] = result.state.workspaces;
    expect(only?.tabs.map((t) => t.id)).toEqual(['t1', 't3', 't4']);
    expect(only?.activeTabId).toBe('t1');
    expect(only?.tabs[1]?.layout).toEqual(pane('p3a', ['i3a']));
    expect(only?.tabs[1]?.activePaneId).toBe('p3a');
    expect(only?.tabs[2]?.layout).toEqual(pane('p4', ['i4']));
  });

  it('rejects documents without version or that are not objects; keeps newer ones aside', () => {
    expect(loadStateDocument({ ...defaultAppState(), version: undefined }).kind).toBe('invalid');
    expect(loadStateDocument([]).kind).toBe('invalid');
    expect(loadStateDocument({ ...defaultAppState(), version: STATE_VERSION + 1 })).toEqual({
      kind: 'newer',
      version: STATE_VERSION + 1,
    });
  });

  it('repairs single out-of-range values instead of rejecting the whole document', () => {
    const longName = 'n'.repeat(255);
    const doc = {
      ...defaultAppState(),
      terminalZoom: 'big',
      leftSidebar: { width: 5000, collapsed: false },
      rightSidebar: { width: 250.5, visible: 'yes' },
      paletteRecent: ['a', '', 'b'],
      workspaces: [
        workspace('w1', [tab('t1', pane('p1', ['i1'])), tab('t2')], {
          name: longName,
          icon: 7 as unknown as string,
          recentFiles: ['/ok', 'relative', '/fine'],
        }),
        workspace('w2', [], { root: 'not-absolute' }),
        workspace('w3', [], { name: '' }),
      ],
      activeWorkspaceId: 'w1',
    };
    const result = loadStateDocument(JSON.parse(JSON.stringify(doc)));
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    const { state, repairs } = result;
    expect(state.terminalZoom).toBe(0);
    expect(state.leftSidebar).toEqual({ width: 480, collapsed: false });
    expect(state.rightSidebar).toEqual(defaultAppState().rightSidebar);
    expect(state.paletteRecent).toEqual(['a', 'b']);
    expect(state.workspaces.map((w) => w.id)).toEqual(['w1', 'w3']);
    const [w1, w3] = state.workspaces as [Workspace, Workspace];
    expect(w1.name).toBe('n'.repeat(200));
    expect(w1).not.toHaveProperty('icon');
    expect(w1.recentFiles).toEqual(['/ok', '/fine']);
    expect(w1.tabs.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(w3.name).toBe('w3');
    expect(state.activeWorkspaceId).toBe('w1');
    expect(repairs.map((r) => `${r.fix} ${r.path}`).sort()).toEqual(
      [
        'clamped leftSidebar.width',
        'removed paletteRecent[1]',
        'removed workspaces[0].icon',
        'removed workspaces[0].recentFiles[1]',
        'removed workspaces[1]',
        'reset rightSidebar',
        'reset terminalZoom',
        'reset workspaces[2].name',
        'truncated workspaces[0].name',
      ].sort(),
    );
  });

  it('repairs inside layouts: truncates, drops bad items and nodes, keeps the rest', () => {
    const query = 'q'.repeat(20_000);
    const layout = {
      type: 'split',
      id: 's1',
      direction: 'row',
      sizes: [0.5, 'x'],
      children: [
        {
          type: 'pane',
          id: 'p1',
          activeItemId: 'gone',
          items: [
            { id: 'i1', type: 'search', props: { query } },
            { id: 'i2', type: 'editor', props: { path: 'relative.txt', preview: false } },
            { id: 'i3', type: 'terminal', props: { sessionId: 's-i3', cwd: '/tmp' }, extra: 1 },
          ],
        },
        { type: 'mystery', id: 'p2' },
        pane('p3', ['i4']),
      ],
    };
    const doc = {
      ...defaultAppState(),
      workspaces: [
        workspace('w1', [
          { id: 't1', layout, activePaneId: 'p1' } as unknown as Tab,
          { id: 't2', layout: { type: 'pane' }, activePaneId: 'x' } as unknown as Tab,
          tab('t3'),
        ]),
      ],
    };
    const result = loadStateDocument(JSON.parse(JSON.stringify(doc)));
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    const tabs = result.state.workspaces[0]?.tabs ?? [];
    expect(tabs.map((t) => t.id)).toEqual(['t1', 't3']);
    const repaired = tabs[0]?.layout;
    expect(repaired?.type).toBe('split');
    if (repaired?.type !== 'split') return;
    expect(repaired.children.map((c) => c.id)).toEqual(['p1', 'p3']);
    expect(repaired.sizes).toEqual([0.5, 0.5]);
    const p1 = repaired.children[0];
    expect(p1?.type === 'pane' && p1.items.map((i) => i.id)).toEqual(['i1', 'i3']);
    expect(p1?.type === 'pane' && p1.activeItemId).toBe('i1');
    const search = p1?.type === 'pane' ? p1.items[0] : undefined;
    expect(search?.type === 'search' && search.props.query.length).toBe(10_000);
    expect(p1?.type === 'pane' ? p1.items[1] : undefined).not.toHaveProperty('extra');
    // Every session that is still referenced keeps its place: i3 and i4 survive.
    expect(JSON.stringify(result.state)).toContain('s-i3');
    expect(JSON.stringify(result.state)).toContain('s-i4');
  });

  it('shortens lists that are over their limits', () => {
    const many = Array.from({ length: 205 }, (_, i) => workspace(`w${i}`, []));
    const tabs = Array.from({ length: 510 }, (_, i) => tab(`t${i}`));
    many[0] = workspace('w0', tabs);
    const result = loadStateDocument(
      JSON.parse(JSON.stringify({ ...defaultAppState(), workspaces: many })),
    );
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    expect(result.state.workspaces).toHaveLength(200);
    expect(result.state.workspaces[0]?.tabs).toHaveLength(500);
  });

  it('gives up on documents it cannot make sense of', () => {
    expect(sanitizeAppState('x')).toBeNull();
    expect(sanitizeAppState(null)).toBeNull();
    expect(sanitizeAppState({ ...defaultAppState() })?.repairs).toEqual([]);
  });

  it('strips unknown keys from tabs, workspaces and the root', () => {
    const doc = {
      ...defaultAppState(),
      future: 1,
      workspaces: [{ ...workspace('w1', [{ ...tab('t1'), extra: true } as Tab]), more: 2 }],
    };
    const result = loadStateDocument(doc);
    expect(result.kind).toBe('ok');
    if (result.kind === 'ok') {
      expect(result.state).not.toHaveProperty('future');
      expect(result.state.workspaces[0]).not.toHaveProperty('more');
      expect(result.state.workspaces[0]?.tabs[0]).not.toHaveProperty('extra');
    }
  });

  it('repairs dangling active ids and zoom', () => {
    const state: AppState = {
      ...defaultAppState(),
      workspaces: [
        workspace(
          'w1',
          [tab('t1', pane('p1', ['i1']), { activePaneId: 'gone', zoomedPaneId: 'gone' })],
          { activeTabId: 'missing' },
        ),
      ],
      activeWorkspaceId: 'nope',
    };
    const repaired = repairAppState(state);
    expect(repaired.activeWorkspaceId).toBe('w1');
    const w = repaired.workspaces[0] as Workspace;
    expect(w.activeTabId).toBe('t1');
    expect(w.tabs[0]?.activePaneId).toBe('p1');
    expect(w.tabs[0]).not.toHaveProperty('zoomedPaneId');
  });

  it('drops duplicate ids and invalid layouts', () => {
    const invalidLayout = {
      type: 'pane',
      id: 'px',
      items: [],
      activeItemId: 'x',
    } as unknown as Tab['layout'];
    const state: AppState = {
      ...defaultAppState(),
      workspaces: [
        workspace('w1', [tab('t1'), tab('t1'), tab('t2', invalidLayout), tab('t3')]),
        workspace('w1', []),
        workspace('w2', [], { activeTabId: 't9' }),
      ],
      activeWorkspaceId: 'w2',
    };
    const repaired = repairAppState(state);
    expect(repaired.workspaces.map((w) => w.id)).toEqual(['w1', 'w2']);
    expect(repaired.workspaces[0]?.tabs.map((t) => t.id)).toEqual(['t1', 't3']);
    expect(repaired.workspaces[1]?.activeTabId).toBeNull();
    expect(repaired.activeWorkspaceId).toBe('w2');
  });

  it('version 1: the home-rooted "Recovered sessions" workspace becomes terminal-only', () => {
    const v1 = {
      ...defaultAppState(),
      version: 1,
      workspaces: [
        workspace('w1', [tab('t1')]),
        { ...workspace('rec', [tab('t2')], { root: '/Users/me', color: 'gray' }), recovered: true },
      ],
    };
    const result = loadStateDocument(JSON.parse(JSON.stringify(v1)));
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    expect(result.migrated).toBe(true);
    expect(result.repairs).toEqual([]);
    const [w1, rec] = result.state.workspaces as [Workspace, Workspace];
    expect([w1.kind, w1.root]).toEqual(['local', '/tmp/w1']);
    expect(rec.kind).toBe('sessions');
    expect(rec).not.toHaveProperty('root');
    expect(rec).not.toHaveProperty('recovered');
    expect(rec.tabs.map((t) => t.id)).toEqual(['t2']);
  });

  it('version 1: its terminals say what they were, an unknown or SSH one is never restarted locally', () => {
    const terminal = (id: string, sessionId: string) => ({
      id,
      type: 'terminal',
      props: { sessionId, cwd: '/Users/me' },
    });
    const layout = {
      type: 'split',
      id: 'sp',
      direction: 'row',
      sizes: [0.5, 0.5],
      children: [
        {
          type: 'pane',
          id: 'p1',
          items: [terminal('i1', 'ssh1'), terminal('i2', 'zsh1')],
          activeItemId: 'i1',
        },
        { type: 'pane', id: 'p2', items: [terminal('i3', 'gone1')], activeItemId: 'i3' },
      ],
    };
    const v1 = {
      ...defaultAppState(),
      version: 1,
      workspaces: [
        { ...workspace('w1', [tab('t1', pane('p9', ['i9']))]) },
        {
          ...workspace('rec', [{ id: 't2', layout, activePaneId: 'p1' } as unknown as Tab], {
            root: '/Users/me',
          }),
          recovered: true,
        },
      ],
    };
    const known: Record<string, { program: string; remote: boolean; host?: string }> = {
      ssh1: { program: 'ssh', remote: true, host: 'app' },
      zsh1: { program: 'zsh', remote: false },
    };
    const result = loadStateDocument(JSON.parse(JSON.stringify(v1)), (id) => known[id] ?? null);
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    const rec = result.state.workspaces[1] as Workspace;
    const props = JSON.stringify(rec.tabs[0]?.layout);
    expect(props).toContain(
      '"sessionId":"ssh1","cwd":"/Users/me","recovered":{"program":"ssh","remote":true,"host":"app"}',
    );
    expect(props).toContain(
      '"sessionId":"zsh1","cwd":"/Users/me","recovered":{"program":"zsh","remote":false}',
    );
    // Nothing known about it: kept and shown, never started again in place of what it was.
    expect(props).toContain(
      '"sessionId":"gone1","cwd":"/Users/me","recovered":{"program":"terminal","remote":true}',
    );
    // Terminals of other workspaces are left as they are.
    expect(JSON.stringify(result.state.workspaces[0])).not.toContain('recovered');
  });

  it('kind and root agree: a terminal-only workspace keeps no root, a folder one needs one', () => {
    const doc = {
      ...defaultAppState(),
      workspaces: [
        workspace('s1', [tab('t1')], { kind: 'sessions', root: '/', recentFiles: ['/etc/hosts'] }),
        workspace('l1', [tab('t2')], { root: undefined }),
        workspace('s2', [tab('t3')], { kind: 'sessions', root: undefined }),
      ],
    };
    const result = loadStateDocument(JSON.parse(JSON.stringify(doc)));
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    expect(result.state.workspaces.map((w) => [w.id, w.kind, w.root ?? null])).toEqual([
      ['s1', 'sessions', null],
      ['s2', 'sessions', null],
    ]);
    expect(result.state.workspaces[0]).not.toHaveProperty('recentFiles');
    expect(result.repairs.map((r) => `${r.fix} ${r.path}`)).toEqual([
      'removed workspaces[0].root',
      'removed workspaces[1]',
    ]);
  });

  it('normalises legacy non-canonical paths (typed with "..", trailing slashes) on load', () => {
    const layout: Tab['layout'] = {
      type: 'pane',
      id: 'p1',
      activeItemId: 'i1',
      items: [
        { id: 'i1', type: 'terminal', props: { sessionId: 's1', cwd: '/srv/app/../app/' } },
        { id: 'i2', type: 'editor', props: { path: '/srv//app/./a.ts', preview: false } },
        { id: 'i3', type: 'preview', props: { path: '/srv/app/README.md' } },
        { id: 'i4', type: 'diff', props: { path: '/srv/app/x/../b.ts' } },
      ],
    };
    const doc = {
      ...defaultAppState(),
      workspaces: [
        workspace('w1', [tab('t1', layout)], {
          kind: 'ssh',
          sshHost: 'box',
          root: '/srv/app/../app/',
          recentFiles: ['/srv/app/a.ts', '/srv/app/./a.ts', '/srv/app/b.ts/'],
        }),
      ],
    };
    const result = loadStateDocument(JSON.parse(JSON.stringify(doc)));
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    const [w1] = result.state.workspaces as [Workspace];
    expect(w1.root).toBe('/srv/app');
    expect(w1.recentFiles).toEqual(['/srv/app/a.ts', '/srv/app/b.ts']);
    const items = (w1.tabs[0]?.layout as unknown as { items: { props: Record<string, unknown> }[] })
      .items;
    expect(items.map((item) => item.props.cwd ?? item.props.path)).toEqual([
      '/srv/app',
      '/srv/app/a.ts',
      '/srv/app/README.md',
      '/srv/app/b.ts',
    ]);
    expect(result.repairs.map((r) => `${r.fix} ${r.path}`)).toEqual([
      'normalised workspaces[0].root',
      'normalised workspaces[0].recentFiles[1]',
      'normalised workspaces[0].recentFiles[2]',
      'normalised workspaces[0].tabs[0].layout.items[0].props.cwd',
      'normalised workspaces[0].tabs[0].layout.items[1].props.path',
      'normalised workspaces[0].tabs[0].layout.items[3].props.path',
    ]);
    // Every path is canonical now, so the strict IPC validation accepts all of them.
    for (const path of [w1.root, ...(w1.recentFiles ?? [])])
      expect(canonicalPathProblem(path ?? '')).toBeNull();
  });

  it('an empty state keeps a null active workspace', () => {
    expect(
      repairAppState({ ...defaultAppState(), activeWorkspaceId: 'x' }).activeWorkspaceId,
    ).toBeNull();
  });
});
