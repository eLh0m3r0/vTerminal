/** Saved commands (SPEC §4.2): schema, validation, scope, command ids and the launch plan. */
import { describe, expect, it } from 'vitest';
import { effectiveKeybindings } from '@shared/commands';
import { openSessionArgs } from '@shared/ipc/services/sessions';
import {
  inScope,
  savedCommandCommandId,
  savedCommandDescriptor,
  savedCommandIdOf,
  savedCommandList,
  type SavedCommand,
} from '@shared/savedCommands/model';
import {
  launchPlan,
  normalizeSavedCommand,
  savedCommandProblems,
  typedText,
  type LaunchContext,
} from '@shared/savedCommands/plan';
import { parse } from '@shared/schema';
import { loadSettingsDocument } from '@shared/settings';
import type { Workspace } from '@shared/state/schema';

const OWNER = `ssh -t trinity 'tmux new -As cc "cd ~/work/centcom && claude remote-control --name trinity"'`;
const base: SavedCommand = { id: 'c1', name: 'trinity – Claude remote', command: OWNER };

const workspace = (extra: Partial<Workspace>): Workspace => ({
  id: 'w1',
  name: 'app',
  color: 'blue',
  kind: 'local',
  root: '/Users/me/app',
  tabs: [],
  activeTabId: null,
  collapsed: false,
  ...extra,
});
const local = workspace({});
const remote = workspace({ id: 'w2', kind: 'ssh', root: '/srv/app', sshHost: 'trinity' });
const loose = workspace({ id: 'w3', kind: 'terminals', root: undefined });

const context = (extra: Partial<LaunchContext> = {}): LaunchContext => ({
  workspace: local,
  activeTerminal: true,
  hasTab: true,
  home: '/Users/me',
  ...extra,
});

describe('saved commands in settings.json', () => {
  it('a file without the key gets an empty list; a valid list is kept as written', () => {
    const empty = loadSettingsDocument({ version: 1 });
    expect(empty.kind === 'ok' && empty.resolved.values.savedCommands).toEqual([]);
    const list = [
      base,
      {
        id: 'c2',
        name: 'logs',
        command: 'tail -f log\n| grep x',
        target: 'split',
        folder: 'path',
        path: '~/logs',
        scope: { root: '/srv/app', host: 'trinity' },
      },
    ];
    const loaded = loadSettingsDocument({ version: 1, savedCommands: list });
    expect(loaded.kind === 'ok' && loaded.resolved.values.savedCommands).toEqual(list);
    expect(loaded.kind === 'ok' && loaded.resolved.invalidKeys).toEqual([]);
  });

  it('an invalid list falls back to none and is reported (the file keeps it)', () => {
    for (const bad of [
      [{ ...base, name: '  ' }],
      [{ ...base, command: '' }],
      [{ ...base, id: 'has space' }],
      [{ ...base, target: 'window' }],
      [{ ...base, extra: 1 }],
      [base, { ...base, name: 'again' }],
      [{ ...base, command: 'a\0b' }],
      'ls',
    ]) {
      const loaded = loadSettingsDocument({ version: 1, savedCommands: bad });
      expect(loaded.kind === 'ok' && loaded.resolved.invalidKeys).toEqual(['savedCommands']);
      expect(loaded.kind === 'ok' && loaded.resolved.values.savedCommands).toEqual([]);
      expect(loaded.kind === 'ok' && loaded.doc.savedCommands).toEqual(bad);
    }
    expect(parse(savedCommandList, [base]).ok).toBe(true);
  });
});

describe('editing', () => {
  it('names what keeps a draft from being saved', () => {
    expect(savedCommandProblems(base)).toEqual({});
    expect(savedCommandProblems({ ...base, name: ' ', command: '\n' })).toEqual({
      name: 'required',
      command: 'required',
    });
    expect(savedCommandProblems({ ...base, command: 'x'.repeat(4001) })).toEqual({
      command: 'tooLong',
    });
    expect(savedCommandProblems({ ...base, folder: 'path', path: '' })).toEqual({
      path: 'required',
    });
    expect(savedCommandProblems({ ...base, folder: 'path', path: 'rel/dir' })).toEqual({
      path: 'notAbsolute',
    });
    expect(savedCommandProblems({ ...base, folder: 'path', path: '~/x' })).toEqual({});
  });

  it('stores trimmed names, the command exactly (minus a trailing line break), no defaults', () => {
    expect(
      normalizeSavedCommand({
        ...base,
        name: '  trinity  ',
        command: `  ${OWNER}  \n`,
        target: 'tab',
        folder: 'home',
        path: '/ignored',
      }),
    ).toEqual({ id: 'c1', name: 'trinity', command: `  ${OWNER}  ` });
    expect(
      normalizeSavedCommand({ ...base, target: 'active', folder: 'path', path: '/x' }),
    ).toEqual({ ...base, target: 'active' });
    expect(normalizeSavedCommand({ ...base, folder: 'path', path: ' ~/w ' })).toEqual({
      ...base,
      folder: 'path',
      path: '~/w',
    });
  });
});

describe('commands and scope', () => {
  it('each saved command is a command; its shortcut lives in keybindings', () => {
    expect(savedCommandCommandId('c1')).toBe('savedCommands.run.c1');
    expect(savedCommandIdOf('savedCommands.run.c1')).toBe('c1');
    expect(savedCommandIdOf('savedCommands.run.')).toBeNull();
    expect(savedCommandIdOf('savedCommands.save')).toBeNull();
    const descriptor = savedCommandDescriptor({ ...base, name: ' padded ' });
    expect(descriptor).toEqual({
      id: 'savedCommands.run.c1',
      titleKey: 'commands.savedCommands.run',
      titleParams: { name: 'padded' },
      keybindings: [],
    });
    const bindings = effectiveKeybindings({ 'savedCommands.run.c1': 'Alt+Cmd+T' }, [descriptor]);
    expect(bindings.get('savedCommands.run.c1')).toHaveLength(1);
  });

  it('a scoped command is offered only in its workspace (by folder and host)', () => {
    expect(inScope(base, null)).toBe(true);
    expect(inScope(base, remote)).toBe(true);
    const scoped = { ...base, scope: { root: '/srv/app', host: 'trinity' } };
    expect(inScope(scoped, remote)).toBe(true);
    expect(inScope(scoped, { ...remote, sshHost: 'other' })).toBe(false);
    expect(inScope(scoped, workspace({ root: '/srv/app' }))).toBe(false);
    expect(inScope(scoped, null)).toBe(false);
    expect(inScope(scoped, loose)).toBe(false);
    expect(inScope({ ...base, scope: { root: '/Users/me/app' } }, local)).toBe(true);
  });
});

describe('launch plan', () => {
  it('a new tab of the active workspace, in the home folder by default', () => {
    expect(launchPlan(base, context())).toEqual({
      kind: 'open',
      target: 'tab',
      workspaceId: 'w1',
      cwd: '/Users/me',
      mustExist: false,
      run: { command: OWNER },
    });
  });

  it('the workspace folder, or a fixed path (~ expanded) that must exist', () => {
    expect(launchPlan({ ...base, folder: 'workspace' }, context())).toMatchObject({
      cwd: '/Users/me/app',
      mustExist: false,
    });
    expect(launchPlan({ ...base, folder: 'path', path: '~/work' }, context())).toMatchObject({
      cwd: '/Users/me/work',
      mustExist: true,
    });
    expect(launchPlan({ ...base, folder: 'path', path: '/opt/x' }, context())).toMatchObject({
      cwd: '/opt/x',
      mustExist: true,
    });
    // A terminal-only workspace has no folder: home.
    expect(
      launchPlan({ ...base, folder: 'workspace' }, context({ workspace: loose })),
    ).toMatchObject({ workspaceId: 'w3', cwd: '/Users/me' });
  });

  it('without a workspace: a loose terminal; a split without a tab: a tab', () => {
    expect(launchPlan(base, context({ workspace: null, hasTab: false }))).toMatchObject({
      target: 'tab',
      workspaceId: null,
      cwd: '/Users/me',
    });
    expect(launchPlan({ ...base, target: 'split' }, context())).toMatchObject({ target: 'split' });
    expect(launchPlan({ ...base, target: 'split' }, context({ hasTab: false }))).toMatchObject({
      target: 'tab',
    });
  });

  it('typed into the active terminal with Return, else a new tab', () => {
    const active = { ...base, target: 'active' as const, command: 'make\ntest' };
    expect(launchPlan(active, context())).toEqual({ kind: 'type', text: 'make\rtest\r' });
    expect(launchPlan(active, context({ activeTerminal: false }))).toMatchObject({
      kind: 'open',
      target: 'tab',
      cwd: '/Users/me',
    });
    expect(typedText('a\r\nb')).toBe('a\rb\r');
  });

  it('in an SSH workspace, like ⌘T there: on its host, the remote side resolves the folder', () => {
    const ssh = context({ workspace: remote });
    expect(launchPlan(base, ssh)).toEqual({
      kind: 'open',
      target: 'tab',
      workspaceId: 'w2',
      cwd: '/srv/app',
      mustExist: false,
      run: { command: OWNER, folder: '~' },
    });
    expect(launchPlan({ ...base, folder: 'workspace' }, ssh)).toMatchObject({
      run: { folder: '/srv/app' },
    });
    expect(launchPlan({ ...base, folder: 'path', path: '~/w' }, ssh)).toMatchObject({
      run: { folder: '~/w' },
      mustExist: false,
    });
  });

  it('the plan is what the session IPC accepts', () => {
    for (const plan of [
      launchPlan(base, context()),
      launchPlan(base, context({ workspace: remote })),
    ]) {
      if (plan.kind !== 'open') throw new Error('expected a terminal');
      const args = {
        id: 's1',
        workspaceId: 'w1',
        cwd: plan.cwd,
        cols: 80,
        rows: 24,
        run: plan.run,
      };
      expect(parse(openSessionArgs, args).ok).toBe(true);
    }
    expect(
      parse(openSessionArgs, {
        id: 's1',
        workspaceId: 'w1',
        cwd: '/',
        cols: 80,
        rows: 24,
        run: { command: 'a\0b' },
      }).ok,
    ).toBe(false);
  });
});
