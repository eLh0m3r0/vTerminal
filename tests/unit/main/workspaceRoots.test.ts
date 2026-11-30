/**
 * Broad workspace roots by identity (round 3 N13): another spelling of the home folder, the
 * disk or a top-level folder is still that folder — it asks the broad-root question and
 * resolves to one canonical path, so it never becomes a second workspace.
 */
import { mkdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { inspectLocalFolder } from '../../../src/main/services/workspaceRoots';
import { tempDir } from './helpers/host';

const home = realpathSync.native(userInfo().homedir);
const dir = tempDir('vt-roots-');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function inspect(path: string): { path: string; broad: string | null } | null {
  const result = inspectLocalFolder(path, userInfo().homedir);
  return result && { path: result.path, broad: result.broad };
}

/** APFS volumes are case-insensitive by default; on a case-sensitive one the spelling is a different (missing) folder. */
const caseInsensitive = inspectLocalFolder(home.toUpperCase(), home) !== null;

describe('broad workspace roots by identity', () => {
  it('flags the disk, the home folder, folders above it and top-level folders; not projects', () => {
    const project = join(dir, 'project');
    mkdirSync(project);
    expect(inspect('/')).toEqual({ path: '/', broad: 'disk' });
    expect(inspect('/System/Volumes/Data')?.broad).toBe('disk');
    expect(inspect(home)).toEqual({ path: home, broad: 'home' });
    expect(inspect('/Users')).toEqual({ path: '/Users', broad: 'aboveHome' });
    expect(inspect('/Applications')).toEqual({ path: '/Applications', broad: 'topLevel' });
    expect(inspect('/Library')?.broad).toBe('topLevel');
    expect(inspect(project)).toEqual({ path: realpathSync.native(project), broad: null });
    expect(inspect('/private/tmp')?.broad).toBeNull();
    expect(inspect(join(dir, 'missing'))).toBeNull();
  });

  it.runIf(caseInsensitive)('/USERS/<me> is the home folder, under its own spelling', () => {
    // Control: Node's realpath keeps the typed case, so the old check saw a different folder.
    expect(realpathSync(home.toUpperCase())).not.toBe(home);
    expect(inspect(home.toUpperCase())).toEqual({ path: home, broad: 'home' });
    expect(inspect('/users')).toEqual({ path: '/Users', broad: 'aboveHome' });
    expect(inspect('/APPLICATIONS')).toEqual({ path: '/Applications', broad: 'topLevel' });
  });

  it('the data-volume firmlink spelling is the usual folder', () => {
    expect(inspect(`/System/Volumes/Data${home}`)).toEqual({ path: home, broad: 'home' });
    expect(inspect('/System/Volumes/Data/Users')).toEqual({ path: '/Users', broad: 'aboveHome' });
    expect(inspect('/System/Volumes/Data/Applications')).toEqual({
      path: '/Applications',
      broad: 'topLevel',
    });
  });

  it('links to the home folder or the disk are what they point to', () => {
    symlinkSync(home, join(dir, 'to-home'));
    symlinkSync('/', join(dir, 'to-disk'));
    symlinkSync(`/System/Volumes/Data${home}`, join(dir, 'to-data-home'));
    expect(inspect(join(dir, 'to-home'))).toEqual({ path: home, broad: 'home' });
    expect(inspect(join(dir, 'to-disk'))).toEqual({ path: '/', broad: 'disk' });
    expect(inspect(join(dir, 'to-data-home'))).toEqual({ path: home, broad: 'home' });
  });

  it.runIf(caseInsensitive)('a project under another spelling resolves to one path', () => {
    const project = join(dir, 'Mixed');
    mkdirSync(project);
    const canonical = realpathSync.native(project);
    expect(inspect(join(dir, 'MIXED'))?.path).toBe(canonical);
    expect(inspect(join(dir, 'mixed'))?.path).toBe(canonical);
    expect(inspect(`/System/Volumes/Data${canonical}`)?.path).toBe(canonical);
  });
});
