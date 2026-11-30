/**
 * Placing a finished copy under its final name never replaces what appeared there in the gap
 * since the last check: a file, an empty folder or a non-empty folder fail the copy cleanly
 * (atomic renamex_np RENAME_EXCL through vtnative), nothing is overwritten, no temp is left.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { localEndpoint } from '../../../src/main/services/hosts/localHost';
import { copyTree, type TreeEndpoint } from '../../../src/main/services/hosts/treeCopy';
import { tempDir } from './helpers/host';

const dirs: string[] = [];
const track = (): string => {
  const dir = tempDir('vte-place-');
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const racers: Record<string, (to: string) => void> = {
  file: (to) => writeFileSync(to, 'theirs'),
  'an empty folder': (to) => mkdirSync(to),
  'a non-empty folder': (to) => {
    mkdirSync(to);
    writeFileSync(join(to, 'theirs.txt'), 'theirs');
  },
};

describe('placing a finished copy', () => {
  for (const [name, appear] of Object.entries(racers)) {
    for (const kind of ['file', 'folder'] as const) {
      it(`a ${name} appearing meanwhile fails the copy of a ${kind} and is left alone`, async () => {
        const dir = track();
        const source = join(dir, 'source');
        if (kind === 'file') writeFileSync(source, 'mine');
        else {
          mkdirSync(source);
          writeFileSync(join(source, 'mine.txt'), 'mine');
        }
        const to = join(dir, 'dest');
        const racing: TreeEndpoint = {
          ...localEndpoint,
          rename: async (from, target) => {
            appear(target); // after copyTree's last check, before the rename
            await localEndpoint.rename(from, target);
          },
        };
        await expect(copyTree(localEndpoint, source, racing, to)).rejects.toMatchObject({
          code: 'exists',
        });
        expect(readdirSync(dir).sort()).toEqual(['dest', 'source']);
        if (name === 'file') expect(readFileSync(to, 'utf8')).toBe('theirs');
        else if (name === 'an empty folder') expect(readdirSync(to)).toEqual([]);
        else expect(readdirSync(to)).toEqual(['theirs.txt']);
      });
    }
  }

  it('without a free destination it still places the copy', async () => {
    const dir = track();
    writeFileSync(join(dir, 'a'), 'x');
    await copyTree(localEndpoint, join(dir, 'a'), localEndpoint, join(dir, 'b'));
    expect(readFileSync(join(dir, 'b'), 'utf8')).toBe('x');
    expect(readdirSync(dir).sort()).toEqual(['a', 'b']);
  });
});
