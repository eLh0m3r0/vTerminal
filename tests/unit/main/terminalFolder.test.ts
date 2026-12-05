/**
 * The explorer folder of a terminal-only workspace (SPEC §3.4 "Terminal-only workspaces"): main
 * makes a folder the workspace's file-access folder only when the session's process really is
 * there (by identity, never by what the terminal printed), an over-broad one only on the user's
 * choice, never for SSH sessions — and PathAccess then treats it like a workspace root.
 */
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GrantStore } from '../../../src/main/services/access/grants';
import { PathAccess, type AccessWorkspace } from '../../../src/main/services/access/pathAccess';
import {
  browseTerminalFolder,
  type TerminalFolderDeps,
} from '../../../src/main/services/access/terminalFolder';
import { inspectLocalFolder } from '../../../src/main/services/workspaceRoots';
import { tempDir, testHost } from './helpers/host';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const host = testHost();

let dir: string;
let home: string;
let project: string;
let elsewhere: string;
let workspaces: AccessWorkspace[];
let grants: GrantStore;
let access: PathAccess;
/** The kernel's cwd of the session's process (null: the session ended). */
let shellCwd: string | null;

function deps(): TerminalFolderDeps {
  return {
    workspaces: () => workspaces,
    runningPid: (sessionId) => Promise.resolve(sessionId === 's1' && shellCwd !== null ? 42 : null),
    processCwd: (pid) => (pid === 42 ? shellCwd : null),
    inspect: (path) => inspectLocalFolder(path, home),
    setTerminalFolder: (id, folder) => {
      access.setTerminalFolder(id, folder);
    },
  };
}

const browse = (path: string, allowBroad = false, workspaceId = 'loose') =>
  browseTerminalFolder(deps(), workspaceId, 's1', path, allowBroad);

beforeEach(() => {
  dir = tempDir('vt-terminal-folder-');
  home = join(dir, 'home');
  project = join(home, 'project');
  elsewhere = join(home, '.ssh');
  for (const folder of [home, project, join(project, 'src'), elsewhere])
    mkdirSync(folder, { recursive: true });
  writeFileSync(join(project, 'a.txt'), 'A');
  writeFileSync(join(elsewhere, 'id_rsa'), 'secret');
  workspaces = [
    { id: 'loose', kind: 'terminals' },
    { id: 'recovered', kind: 'sessions' },
    { id: 'remote', kind: 'sessions', sshHost: 'box' },
    { id: 'ws', kind: 'local', root: join(dir, 'ws') },
  ];
  grants = new GrantStore(null, logger);
  access = new PathAccess({
    workspaces: () => workspaces,
    hostFor: () => host,
    localHostId: host.id,
    grants,
  });
  shellCwd = project;
});

describe('browseTerminalFolder', () => {
  it('roots a terminal-only workspace at the folder its shell is in', async () => {
    await expect(browse(project)).resolves.toEqual({ kind: 'ok', root: project });
    expect(access.rootOf('loose')).toBe(project);
    expect(access.inside('loose', join(project, 'a.txt'))).toBe(project);
    await expect(browseTerminalFolder(deps(), 'recovered', 's1', project, false)).resolves.toEqual({
      kind: 'ok',
      root: project,
    });
  });

  it('never follows a folder only the terminal output names (OSC 7 from a program)', async () => {
    // The shell is in the project; a printed report claims ~/.ssh.
    await expect(browse(project)).resolves.toMatchObject({ kind: 'ok' });
    await expect(browse(elsewhere)).resolves.toEqual({
      kind: 'unavailable',
      reason: 'unconfirmed',
    });
    // The refused request also drops the folder shown before: nothing stays reachable.
    expect(() => access.rootOf('loose')).toThrow(/not bound to a folder/);
    expect(() => {
      access.readable('loose', join(elsewhere, 'id_rsa'));
    }).toThrow(/not inside the workspace/);
  });

  it('keeps the shell’s spelling of a symlinked folder (same folder by identity)', async () => {
    const link = join(dir, 'link-to-project');
    symlinkSync(project, link);
    await expect(browse(link)).resolves.toEqual({ kind: 'ok', root: link });
    expect(access.rootOf('loose')).toBe(link);
  });

  it('refuses ended sessions and missing folders', async () => {
    shellCwd = null;
    await expect(browse(project)).resolves.toEqual({ kind: 'unavailable', reason: 'ended' });
    shellCwd = project;
    await expect(browse(join(home, 'gone'))).resolves.toEqual({
      kind: 'unavailable',
      reason: 'missing',
    });
  });

  it('shows an over-broad folder (the home folder) only when the user chose to', async () => {
    shellCwd = home;
    await expect(browse(home)).resolves.toEqual({ kind: 'broad', reason: 'home' });
    expect(() => access.rootOf('loose')).toThrow(/not bound to a folder/);
    await expect(browse(home, true)).resolves.toEqual({ kind: 'ok', root: home });
    expect(access.rootOf('loose')).toBe(home);
  });

  it('never gives SSH sessions or folder workspaces a terminal folder', async () => {
    await expect(browseTerminalFolder(deps(), 'remote', 's1', project, true)).resolves.toEqual({
      kind: 'unavailable',
      reason: 'remote',
    });
    await expect(browseTerminalFolder(deps(), 'ws', 's1', project, true)).rejects.toThrow(
      /folder of its own/,
    );
    await expect(browseTerminalFolder(deps(), 'nope', 's1', project, true)).rejects.toThrow(
      /unknown workspace/,
    );
    await expect(browse('relative/path')).rejects.toThrow();
  });
});

describe('PathAccess with a terminal folder', () => {
  it('works like a workspace root: reading, changing, imports, Finder', async () => {
    access.setTerminalFolder('loose', project);
    expect(access.isReadable('loose', join(project, 'a.txt'))).toBe(true);
    expect(access.isReadable('loose', join(elsewhere, 'id_rsa'))).toBe(false);
    await expect(access.writableEntry('loose', join(project, 'new.txt'))).resolves.toBeUndefined();
    await expect(access.writableEntry('loose', project)).rejects.toThrow(/root itself/);
    expect(access.isLocalKnown(join(project, 'a.txt'))).toBe(true);
    expect(access.isLocalKnown(join(elsewhere, 'id_rsa'))).toBe(false);
    await expect(access.movableImportSource(join(project, 'a.txt'))).resolves.toBeUndefined();
    access.setTerminalFolder('loose', null);
    expect(access.isLocalKnown(join(project, 'a.txt'))).toBe(false);
  });

  it('grants a file opened from it (it opens in a workspace with a folder)', async () => {
    access.setTerminalFolder('loose', project);
    await expect(access.grantLink('loose', join(project, 'a.txt'))).resolves.toBe(true);
    expect(access.isReadable('ws', join(project, 'a.txt'))).toBe(true);
    // Folders never get a grant.
    await expect(access.grantLink('loose', join(project, 'src'))).resolves.toBe(false);
  });

  it('only terminal-only workspaces of this Mac may have one', () => {
    expect(() => {
      access.setTerminalFolder('ws', project);
    }).toThrow(/folder of its own/);
    expect(() => {
      access.setTerminalFolder('remote', project);
    }).toThrow(/folder of its own/);
    expect(() => {
      access.setTerminalFolder('loose', 'not/canonical');
    }).toThrow();
  });
});
