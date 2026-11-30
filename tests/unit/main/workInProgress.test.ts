/**
 * Temp siblings of saves and Replaces (`tempSibling(…, 'tmp')`) are never shown in the explorer,
 * and are recognised in any path (search results, quick-open lists). The backup a Replace makes
 * of the original (`'old'`) holds user data: it is recognised as such, never hidden (M8).
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  isReplaceBackupName,
  isWorkInProgressName,
  isWorkInProgressPath,
} from '@shared/explorer/paths';
import { listDirectory } from '../../../src/main/services/fs/listing';
import { tempSibling } from '../../../src/main/services/hosts/treeCopy';
import { tempDir, testHost } from './helpers/host';

const host = testHost();
let dir: string;

beforeEach(() => {
  dir = tempDir('vt-wip-');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('work-in-progress siblings', () => {
  it('every name tempSibling makes is recognised, even for very long names', () => {
    for (const name of ['a.txt', '.env', 'x'.repeat(255), 'čeština.md']) {
      const temp = tempSibling(join(dir, name));
      expect(isWorkInProgressName(basename(temp)), temp).toBe(true);
      expect(isWorkInProgressPath(temp)).toBe(true);
      const backup = tempSibling(join(dir, name), 'old');
      expect(isReplaceBackupName(basename(backup)), backup).toBe(true);
      expect(isWorkInProgressName(basename(backup)), backup).toBe(false);
      expect(isWorkInProgressPath(backup)).toBe(false);
    }
    for (const name of ['a.txt', '.vterm-tmp', 'notes.vterm-old', '.a.12345678.vterm-tmp.txt']) {
      expect(isWorkInProgressName(name), name).toBe(false);
      expect(isReplaceBackupName(name), name).toBe(false);
    }
    expect(isWorkInProgressPath('src/.lib.0a1b2c3d.vterm-tmp/x.ts')).toBe(true);
    expect(isWorkInProgressPath('src/.lib.0a1b2c3d.vterm-old/x.ts')).toBe(false);
    expect(isWorkInProgressPath('src/lib/x.ts')).toBe(false);
  });

  it('the explorer never lists temp siblings, but does list a leftover backup', async () => {
    writeFileSync(join(dir, 'a.txt'), 'A');
    writeFileSync(tempSibling(join(dir, 'a.txt')), 'half written');
    const backup = tempSibling(join(dir, 'folder'), 'old');
    mkdirSync(backup);
    const listing = await listDirectory(host.fs, dir, { logical: dir, real: dir });
    expect(listing.entries.map((entry) => entry.name).sort()).toEqual(
      [basename(backup), 'a.txt'].sort(),
    );
  });
});
