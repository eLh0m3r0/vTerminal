import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  watch,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Notice } from '@shared/ipc/services/app';
import { defaultAppState, STATE_VERSION, type AppState, type UiState } from '@shared/state/schema';
import { jsonErrorLocation } from '@shared/settings/jsonError';
import type { Logger } from '../../../src/main/log';
import {
  SettingsStore,
  type SettingsSnapshotInternal,
} from '../../../src/main/services/settings/settingsStore';
import { StateStore } from '../../../src/main/services/state/stateStore';

const dirs: string[] = [];
const stores: SettingsStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.dispose();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vt-unit-'));
  dirs.push(dir);
  return dir;
}

const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function settingsFixture(watchDebounceMs = 20): {
  dir: string;
  file: string;
  notices: Omit<Notice, 'id'>[];
  store: SettingsStore;
  nextNotice: () => Promise<Omit<Notice, 'id'>>;
} {
  const dir = tempDir();
  const file = join(dir, 'settings.json');
  const notices: Omit<Notice, 'id'>[] = [];
  const waiters: ((notice: Omit<Notice, 'id'>) => void)[] = [];
  const store = new SettingsStore({
    file,
    logger: silentLogger,
    watchDebounceMs,
    notify: (notice) => {
      notices.push(notice);
      waiters.shift()?.(notice);
    },
  });
  stores.push(store);
  return {
    dir,
    file,
    notices,
    store,
    nextNotice: () =>
      new Promise((resolve) => {
        waiters.push(resolve);
      }),
  };
}

/**
 * FSEvents streams start asynchronously: a change made right after `watch()` can be missed.
 * Waits until a probe watcher on the same directory sees a sentinel file being written.
 */
async function watchingStarted(store: SettingsStore, file: string): Promise<void> {
  store.watch();
  const dir = dirname(file);
  const sentinel = join(dir, '.watch-ready');
  const probe = watch(dir);
  let attempt = 0;
  await new Promise<void>((resolve) => {
    const timer = setInterval(() => {
      writeFileSync(sentinel, String((attempt += 1)));
    }, 25);
    probe.on('change', (_event, name) => {
      if (name !== '.watch-ready') return;
      clearInterval(timer);
      resolve();
    });
  });
  probe.close();
  rmSync(sentinel, { force: true });
}

function nextChange(store: SettingsStore): Promise<SettingsSnapshotInternal> {
  return new Promise((resolve) => {
    const off = store.onChange((snapshot) => {
      off();
      resolve(snapshot);
    });
  });
}

describe('SettingsStore', () => {
  it('uses defaults when settings.json is missing and does not create it', () => {
    const { store, file, notices } = settingsFixture();
    store.load();
    expect(store.values['terminal.fontSize']).toBe(13);
    expect(existsSync(file)).toBe(false);
    expect(notices).toEqual([]);
  });

  it('moves a corrupt file aside at startup and reports it', () => {
    const { store, file, dir, notices } = settingsFixture();
    writeFileSync(file, '{ "terminal.fontSize": 15, ');
    store.load();
    expect(existsSync(file)).toBe(false);
    const aside = readdirSync(dir).filter((name) => name.startsWith('settings.json.corrupt-'));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(dir, aside[0] as string), 'utf8')).toBe('{ "terminal.fontSize": 15, ');
    expect(notices).toEqual([
      { level: 'warning', key: 'notices.settingsCorrupt', params: { file: aside[0] } },
    ]);
    expect(store.values['terminal.fontSize']).toBe(13);
  });

  it('reports invalid values per key and uses defaults for them', () => {
    const { store, file, notices } = settingsFixture();
    writeFileSync(
      file,
      JSON.stringify({ 'terminal.fontSize': 'huge', 'terminal.cursorStyle': 'bar' }),
    );
    store.load();
    expect(store.values['terminal.fontSize']).toBe(13);
    expect(store.values['terminal.cursorStyle']).toBe('bar');
    expect(store.current.invalidKeys).toEqual(['terminal.fontSize']);
    expect(notices).toEqual([
      {
        level: 'warning',
        key: 'notices.settingsInvalidKeys',
        params: { keys: 'terminal.fontSize' },
      },
    ]);
  });

  it('set() writes one key and preserves unknown keys and order', async () => {
    const { store, file } = settingsFixture();
    writeFileSync(
      file,
      JSON.stringify(
        { zeta: { nested: true }, version: 1, 'terminal.fontSize': 14, alpha: [1] },
        null,
        2,
      ),
    );
    store.load();
    const changed = nextChange(store);
    await store.set('language', 'cs');
    expect((await changed).values.language).toBe('cs');
    const written = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    expect(Object.keys(written)).toEqual([
      'zeta',
      'version',
      'terminal.fontSize',
      'alpha',
      'language',
    ]);
    expect(written.zeta).toEqual({ nested: true });
    expect(written.alpha).toEqual([1]);
    await store.set('terminal.fontSize', 16);
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')) as object)).toEqual([
      'zeta',
      'version',
      'terminal.fontSize',
      'alpha',
      'language',
    ]);
  });

  it('set() creates the file when missing', async () => {
    const { store, file } = settingsFixture();
    store.load();
    await store.set('terminal.cursorBlink', true);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 1,
      'terminal.cursorBlink': true,
    });
  });

  it('reset() removes one key, keeps the others and applies the default', async () => {
    const { store, file } = settingsFixture();
    store.load();
    await store.reset('terminal.fontSize');
    expect(existsSync(file)).toBe(false);
    writeFileSync(file, JSON.stringify({ version: 1, 'terminal.fontSize': 20, custom: 'x' }));
    store.load();
    expect(store.values['terminal.fontSize']).toBe(20);
    await store.reset('terminal.fontSize');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, custom: 'x' });
    expect(store.values['terminal.fontSize']).toBe(13);
    await expect(store.reset('nope')).rejects.toThrow(/unknown setting/);
  });

  it('set() rejects unknown keys, invalid values and a broken file', async () => {
    const { store, file } = settingsFixture();
    store.load();
    await expect(store.set('nope', 1)).rejects.toThrow(/unknown setting/);
    await expect(store.set('terminal.fontSize', 'big')).rejects.toThrow(/invalid value/);
    writeFileSync(file, '{broken');
    await expect(store.set('terminal.fontSize', 12)).rejects.toThrow(/contains an error/);
    expect(readFileSync(file, 'utf8')).toBe('{broken');
  });

  it('applies external edits live', async () => {
    const { store, file } = settingsFixture();
    store.load();
    await watchingStarted(store, file);
    const changed = nextChange(store);
    writeFileSync(file, JSON.stringify({ 'appearance.colorScheme': 'dark', unknown: 1 }));
    expect((await changed).values['appearance.colorScheme']).toBe('dark');
  });

  it('keeps the last valid settings when a live edit is not valid JSON', async () => {
    const { store, file, nextNotice } = settingsFixture();
    writeFileSync(file, JSON.stringify({ 'terminal.fontSize': 18 }));
    store.load();
    await watchingStarted(store, file);
    const notice = nextNotice();
    writeFileSync(file, '{ "terminal.fontSize": ');
    // Where the error is, not the parser's raw (English) message.
    expect(await notice).toEqual({
      level: 'warning',
      key: 'notices.settingsInvalidJson',
      params: { line: 1, column: 24 },
    });
    expect(store.values['terminal.fontSize']).toBe(18);
    expect(readFileSync(file, 'utf8')).toBe('{ "terminal.fontSize": ');
  });

  it('locates JSON syntax errors by line and column', () => {
    expect(jsonErrorLocation('{\n  "a": 1,\n  "b": }\n')).toEqual({ line: 3, column: 8 });
    expect(jsonErrorLocation('{ "a": [1, 2,, 3] }')).toEqual({ line: 1, column: 14 });
    expect(jsonErrorLocation('{ "a": "x\\q" }')).toEqual({ line: 1, column: 11 });
    expect(jsonErrorLocation('{ "a": 1 } x')).toEqual({ line: 1, column: 12 });
    expect(jsonErrorLocation('{ "a": tru }')).toEqual({ line: 1, column: 8 });
    expect(jsonErrorLocation('')).toEqual({ line: 1, column: 1 });
    for (const valid of [
      '{}',
      '[1, -2.5e3, "\\u00e9", true, false, null]',
      ' { "a": { "b": [] } } ',
    ])
      expect(jsonErrorLocation(valid), valid).toBeNull();
  });

  it('falls back to defaults when the file is deleted while watched', async () => {
    const { store, file } = settingsFixture();
    writeFileSync(file, JSON.stringify({ 'terminal.fontSize': 18 }));
    store.load();
    await watchingStarted(store, file);
    const changed = nextChange(store);
    rmSync(file);
    expect((await changed).values['terminal.fontSize']).toBe(13);
  });

  it('concurrent set() calls keep every key (writes are serialised)', async () => {
    const { store, file } = settingsFixture();
    store.load();
    await Promise.all([
      store.set('language', 'cs'),
      store.set('terminal.fontSize', 16),
      store.reset('terminal.cursorBlink'),
      store.set('terminal.cursorStyle', 'bar'),
    ]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 1,
      language: 'cs',
      'terminal.fontSize': 16,
      'terminal.cursorStyle': 'bar',
    });
    expect(store.values.language).toBe('cs');
    expect(store.values['terminal.fontSize']).toBe(16);
    expect(readdirSync(dirname(file))).toEqual(['settings.json']);
  });

  it('merges an external edit made while a write is in flight instead of losing it', async () => {
    const { store, file } = settingsFixture();
    writeFileSync(file, JSON.stringify({ version: 1, 'terminal.fontSize': 14 }));
    store.load();
    const pending = store.set('language', 'cs');
    // The user's editor saves the file while our write is between read and rename.
    writeFileSync(file, JSON.stringify({ version: 1, 'terminal.fontSize': 18, custom: true }));
    await pending;
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 1,
      'terminal.fontSize': 18,
      custom: true,
      language: 'cs',
    });
  });

  it('flushSync at quit commits pending changes and wins over writes still in flight', async () => {
    const { store, file } = settingsFixture();
    store.load();
    const first = store.set('language', 'cs');
    const second = store.set('terminal.fontSize', 20);
    store.flushSync();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 1,
      language: 'cs',
      'terminal.fontSize': 20,
    });
    // An external edit after the final flush must not be overwritten by a late async rename.
    writeFileSync(file, JSON.stringify({ version: 1, language: 'en' }));
    await Promise.all([first, second]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, language: 'en' });
    expect(readdirSync(dirname(file))).toEqual(['settings.json']);
  });

  it('undoing an external edit back to what vTerminal wrote is applied too', async () => {
    const { store, file } = settingsFixture();
    store.load();
    await watchingStarted(store, file);
    await store.set('terminal.fontSize', 14);
    const ours = readFileSync(file, 'utf8');
    let changed = nextChange(store);
    writeFileSync(file, JSON.stringify({ version: 1, 'terminal.fontSize': 20 }));
    expect((await changed).values['terminal.fontSize']).toBe(20);
    changed = nextChange(store);
    writeFileSync(file, ours);
    expect((await changed).values['terminal.fontSize']).toBe(14);
  });

  it('a symlinked settings.json stays a link; edits of its target are picked up', async () => {
    const { store, file, dir } = settingsFixture();
    const real = join(dir, 'dotfiles');
    mkdirSync(real);
    writeFileSync(
      join(real, 'vterm.json'),
      JSON.stringify({ version: 1, 'terminal.fontSize': 15 }),
    );
    symlinkSync(join(real, 'vterm.json'), file);
    store.load();
    expect(store.values['terminal.fontSize']).toBe(15);
    await store.set('language', 'cs');
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(join(real, 'vterm.json'), 'utf8'))).toMatchObject({
      language: 'cs',
      'terminal.fontSize': 15,
    });
    await watchingStarted(store, join(real, 'vterm.json'));
    const changed = nextChange(store);
    writeFileSync(
      join(real, 'vterm.json'),
      JSON.stringify({ version: 1, 'terminal.fontSize': 19 }),
    );
    expect((await changed).values['terminal.fontSize']).toBe(19);
  });

  it('reports a file written by a newer version once and keeps its version', async () => {
    const { store, file, notices } = settingsFixture();
    writeFileSync(file, JSON.stringify({ version: 99, 'terminal.fontSize': 15, future: 'x' }));
    store.load();
    expect(store.values['terminal.fontSize']).toBe(15);
    expect(notices.filter((n) => n.key === 'notices.settingsNewer')).toHaveLength(1);
    await store.set('language', 'en');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 99,
      'terminal.fontSize': 15,
      future: 'x',
      language: 'en',
    });
  });
});

function stateFixture(): {
  dir: string;
  file: string;
  notices: Omit<Notice, 'id'>[];
  store: StateStore;
} {
  const dir = tempDir();
  const file = join(dir, 'state.json');
  const notices: Omit<Notice, 'id'>[] = [];
  const store = new StateStore({
    file,
    logger: silentLogger,
    debounceMs: 10,
    notify: (n) => notices.push(n),
  });
  return { dir, file, notices, store };
}

const ui = (): UiState => {
  const { version: _v, window: _w, ...rest } = defaultAppState();
  return rest;
};

describe('StateStore', () => {
  it('starts from defaults without a file', () => {
    const { store, notices } = stateFixture();
    expect(store.load()).toEqual(defaultAppState());
    expect(notices).toEqual([]);
  });

  it('loads a valid file', () => {
    const { store, file } = stateFixture();
    writeFileSync(file, JSON.stringify({ ...defaultAppState(), terminalZoom: 3 }));
    expect(store.load().terminalZoom).toBe(3);
  });

  for (const [name, content] of [
    ['not JSON', '{oops'],
    ['a document that is not an object', '[1, 2]'],
  ] as const) {
    it(`moves ${name} aside with a notice`, () => {
      const { store, file, dir, notices } = stateFixture();
      writeFileSync(file, content);
      expect(store.load()).toEqual(defaultAppState());
      const aside = readdirSync(dir).filter((f) => f.startsWith('state.json.corrupt-'));
      expect(aside).toHaveLength(1);
      expect(readFileSync(join(dir, aside[0] as string), 'utf8')).toBe(content);
      expect(notices[0]).toMatchObject({ key: 'notices.stateCorrupt', params: { file: aside[0] } });
    });
  }

  it('repairs single bad values at load, keeps the original as a copy and says so', async () => {
    const { store, file, dir, notices } = stateFixture();
    const good = {
      id: 'w1',
      name: 'n'.repeat(255),
      color: 'blue',
      kind: 'local',
      root: '/tmp',
      tabs: [],
      activeTabId: null,
      collapsed: false,
    };
    const content = JSON.stringify({
      ...defaultAppState(),
      workspaces: [good, { ...good, id: 'w2', root: 'relative' }],
      terminalZoom: 99,
    });
    writeFileSync(file, content);
    const state = store.load();
    expect(state.workspaces.map((w) => [w.id, w.name.length])).toEqual([['w1', 200]]);
    expect(state.terminalZoom).toBe(24);
    const copies = readdirSync(dir).filter((f) => f.startsWith('state.json.repaired-'));
    expect(copies).toHaveLength(1);
    expect(readFileSync(join(dir, copies[0] as string), 'utf8')).toBe(content);
    expect(notices).toEqual([
      { level: 'warning', key: 'notices.stateRepaired', params: { file: copies[0] } },
    ]);
    // The repaired state is written back (the copy keeps the original).
    await store.flush();
    expect((JSON.parse(readFileSync(file, 'utf8')) as AppState).terminalZoom).toBe(24);
  });

  it('keeps a newer-version file aside instead of overwriting it', () => {
    const { store, file, dir, notices } = stateFixture();
    writeFileSync(file, JSON.stringify({ ...defaultAppState(), version: STATE_VERSION + 1 }));
    store.load();
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(dir).some((f) => f.startsWith(`state.json.v${STATE_VERSION + 1}-`))).toBe(
      true,
    );
    expect(notices[0]?.key).toBe('notices.stateNewer');
  });

  it('rejects UI state that is not a state, visibly and only once', () => {
    const { store, file, notices } = stateFixture();
    store.load();
    expect(store.saveUi({ workspaces: 'garbage' })).toBe(false);
    expect(store.saveUi(null)).toBe(false);
    expect(store.saveUi([ui()])).toBe(false);
    store.flushSync();
    expect(existsSync(file)).toBe(false);
    expect(notices).toEqual([{ level: 'error', key: 'notices.stateRejected' }]);
  });

  it('repairs out-of-range UI state instead of rejecting every later save', () => {
    const { store, file, notices } = stateFixture();
    store.load();
    const workspace = (id: string, name: string): AppState['workspaces'][number] => ({
      id,
      name,
      color: 'blue',
      kind: 'local',
      root: '/tmp',
      tabs: [],
      activeTabId: null,
      collapsed: false,
    });
    // A folder name of 255 characters, as macOS allows.
    const long = { ...ui(), workspaces: [workspace('w1', 'x'.repeat(255))], terminalZoom: 1000 };
    expect(store.saveUi(long)).toBe(true);
    expect(store.saveUi({ ...long, activeWorkspaceId: 'w1' })).toBe(true);
    store.flushSync();
    const written = JSON.parse(readFileSync(file, 'utf8')) as AppState;
    expect(written.workspaces[0]?.name).toBe('x'.repeat(200));
    expect(written.terminalZoom).toBe(24);
    expect(written.activeWorkspaceId).toBe('w1');
    // Reported once, not on every save.
    expect(notices).toEqual([{ level: 'warning', key: 'notices.stateAdjusted' }]);
    // Later valid saves go through as before.
    expect(store.saveUi({ ...ui(), workspaces: [workspace('w2', 'ok')] })).toBe(true);
    store.flushSync();
    expect((JSON.parse(readFileSync(file, 'utf8')) as AppState).workspaces[0]?.id).toBe('w2');
  });

  it('accepts valid UI state, keeps window geometry and writes it debounced', async () => {
    const { store, file } = stateFixture();
    store.load();
    store.saveWindow({
      bounds: { x: 1, y: 2, width: 800, height: 600 },
      maximized: true,
      fullscreen: false,
    });
    expect(store.saveUi({ ...ui(), terminalZoom: 2, version: 7, window: { bogus: true } })).toBe(
      true,
    );
    await store.flush();
    const written = JSON.parse(readFileSync(file, 'utf8')) as AppState;
    expect(written.terminalZoom).toBe(2);
    expect(written.version).toBe(STATE_VERSION);
    expect(written.window).toEqual({
      bounds: { x: 1, y: 2, width: 800, height: 600 },
      maximized: true,
      fullscreen: false,
    });
  });

  it('flushSync writes pending changes immediately and leaves no temp files', () => {
    const { store, file, dir } = stateFixture();
    store.load();
    store.saveUi({ ...ui(), terminalZoom: -1 });
    store.flushSync();
    expect((JSON.parse(readFileSync(file, 'utf8')) as { terminalZoom: number }).terminalZoom).toBe(
      -1,
    );
    expect(readdirSync(dir)).toEqual(['state.json']);
  });

  it('the final flushSync at quit wins over an async write still in flight', async () => {
    const { store, file, dir } = stateFixture();
    store.load();
    store.saveUi({ ...ui(), terminalZoom: 1 });
    const inFlight = store.flush();
    store.saveUi({ ...ui(), terminalZoom: 2 });
    store.flushSync();
    await inFlight;
    expect((JSON.parse(readFileSync(file, 'utf8')) as AppState).terminalZoom).toBe(2);
    expect(readdirSync(dir)).toEqual(['state.json']);
  });

  it('interleaved async flushes leave the latest state on disk', async () => {
    const { store, file } = stateFixture();
    store.load();
    const flushes: Promise<void>[] = [];
    for (let zoom = 1; zoom <= 5; zoom += 1) {
      store.saveUi({ ...ui(), terminalZoom: zoom });
      flushes.push(store.flush());
    }
    await Promise.all(flushes);
    expect((JSON.parse(readFileSync(file, 'utf8')) as AppState).terminalZoom).toBe(5);
  });

  it('reports write failures as a notice', async () => {
    const { store, dir, notices } = stateFixture();
    store.load();
    rmSync(dir, { recursive: true });
    store.saveUi(ui());
    await store.flush();
    expect(notices[0]).toMatchObject({
      level: 'error',
      key: 'notices.saveFailed',
      params: { file: 'state.json' },
    });
  });
});
