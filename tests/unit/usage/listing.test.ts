/** Which log files a usage refresh looks at: all of them at first, then only the reported ones. */
import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { RecentFiles } from '../../../src/main/services/usage/listing';

let root: string;
let now: number;
let recent: RecentFiles;
const file = (...parts: string[]): string => join(root, ...parts);
const names = async (since = 0): Promise<string[]> =>
  [...(await recent.list(since)).files.keys()].map((path) => path.slice(root.length + 1)).sort();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vterm-listing-'));
  now = 1_000_000;
  recent = new RecentFiles(
    root,
    (name) => name.endsWith('.jsonl'),
    () => now,
  );
  mkdirSync(file('p'));
  writeFileSync(file('p', 'a.jsonl'), 'a');
  writeFileSync(file('p', 'notes.txt'), 'n');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it('looks only at reported files between two walks', async () => {
  expect(await names()).toEqual(['p/a.jsonl']);
  writeFileSync(file('p', 'a.jsonl'), 'aaaa');
  writeFileSync(file('p', 'b.jsonl'), 'b');
  writeFileSync(file('p', 'unreported.jsonl'), 'u');
  recent.changed('p/a.jsonl');
  recent.changed('p/b.jsonl');
  recent.changed('p/notes.txt');
  expect(await names()).toEqual(['p/a.jsonl', 'p/b.jsonl']);
  expect((await recent.list(0)).files.get(file('p', 'a.jsonl'))?.size).toBe(4);
  // Dropped events: the next full walk finds what was never reported.
  now += 5 * 60 * 1000;
  expect(await names()).toEqual(['p/a.jsonl', 'p/b.jsonl', 'p/unreported.jsonl']);
});

it('forgets files that went away or grew old', async () => {
  writeFileSync(file('p', 'old.jsonl'), 'o');
  utimesSync(file('p', 'old.jsonl'), 100, 100);
  expect(await names()).toEqual(['p/a.jsonl', 'p/old.jsonl']);
  expect(await names(200_000)).toEqual(['p/a.jsonl']);
  rmSync(file('p', 'a.jsonl'));
  recent.changed('p/a.jsonl');
  expect(await names()).toEqual([]);
});

it('walks again when a folder came, moved or vanished, or the path is unknown', async () => {
  expect(await names()).toEqual(['p/a.jsonl']);
  // A folder moved in is one event; the files in it are not reported.
  mkdirSync(file('q'));
  writeFileSync(file('q', 'c.jsonl'), 'c');
  recent.changed('q');
  expect(await names()).toEqual(['p/a.jsonl', 'q/c.jsonl']);
  renameSync(file('q'), file('r'));
  recent.changed('q');
  expect(await names()).toEqual(['p/a.jsonl', 'r/c.jsonl']);
  writeFileSync(file('r', 'd.jsonl'), 'd');
  recent.changed(null);
  expect(await names()).toEqual(['p/a.jsonl', 'r/c.jsonl', 'r/d.jsonl']);
});

it('reports a missing folder and walks once it is there', async () => {
  rmSync(root, { recursive: true });
  expect((await recent.list(0)).state).toBe('missing');
  mkdirSync(file('p'), { recursive: true });
  writeFileSync(file('p', 'a.jsonl'), 'a');
  expect(await names()).toEqual(['p/a.jsonl']);
});
