/**
 * scripts/ensure-native.mjs (release item A11): `build`, `dev` and `test` rebuild vtnative when
 * its sources differ from what the binary was built from — by content, so a touch does not
 * rebuild and sources restored with old mtimes do — and the up-to-date check is cheap. The
 * builder is injected: node-gyp never runs here.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  defaultLayout,
  ensureNative,
  sourceHash,
  type NativeLayout,
} from '../../../scripts/ensure-native.mjs';

let root: string;
let layout: NativeLayout;
let builds: number;
let logged: string[];

/** Stands in for node-gyp: "builds" the binary (node-gyp rebuild also removes the old stamp). */
const build = (): boolean => {
  builds += 1;
  rmSync(join(layout.sourceDir, 'build'), { recursive: true, force: true });
  mkdirSync(join(layout.sourceDir, 'build', 'Release'), { recursive: true });
  writeFileSync(layout.binary, `binary ${String(builds)}`);
  return true;
};
const ensure = (force = false): boolean =>
  ensureNative({ layout, build, force, log: (line) => logged.push(line) });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vt-ensure-'));
  const sourceDir = join(root, 'vtnative');
  mkdirSync(sourceDir);
  // The real sources: hashing costs what it costs in the repository.
  for (const name of readdirSync(resolve('native/vtnative')))
    if (/\.(c|m|h)$|^binding\.gyp$/.test(name))
      copyFileSync(join(resolve('native/vtnative'), name), join(sourceDir, name));
  layout = {
    sourceDir,
    binary: join(sourceDir, 'build', 'Release', 'vtnative.node'),
    stamp: join(sourceDir, 'build', 'Release', 'vtnative.node.sha256'),
  };
  builds = 0;
  logged = [];
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('ensure-native', () => {
  it('builds a missing addon once; while its sources are unchanged it is not rebuilt (fast)', () => {
    expect(ensure()).toBe(true);
    expect(logged).toEqual(['native/vtnative: building (not built yet)']);
    expect(readFileSync(layout.stamp, 'utf8')).toBe(`${sourceHash(layout.sourceDir)}\n`);
    const runs = 20;
    const start = performance.now();
    for (let run = 0; run < runs; run += 1) expect(ensure()).toBe(false);
    const perCheck = (performance.now() - start) / runs;
    expect(builds).toBe(1);
    expect(perCheck).toBeLessThan(25);
  });

  it('a changed or added source or binding.gyp rebuilds; a touch alone does not', () => {
    ensure();
    const vtnative = join(layout.sourceDir, 'vtnative.c');
    const future = new Date(Date.now() + 60_000);
    utimesSync(vtnative, future, future);
    expect(ensure()).toBe(false);

    writeFileSync(vtnative, `${readFileSync(vtnative, 'utf8')}\n/* new function */\n`);
    expect(ensure()).toBe(true);
    expect(logged.at(-1)).toBe('native/vtnative: building (sources changed)');
    writeFileSync(join(layout.sourceDir, 'flags.h'), '#pragma once\n');
    expect(ensure()).toBe(true);
    const gyp = join(layout.sourceDir, 'binding.gyp');
    writeFileSync(gyp, readFileSync(gyp, 'utf8').replace('"-Wall"', '"-Wall", "-O2"'));
    expect(ensure()).toBe(true);
    writeFileSync(join(layout.sourceDir, 'README.txt'), 'not a source');
    expect(ensure()).toBe(false);
    expect(builds).toBe(4);
  });

  it('sources restored with an old mtime (a checkout of an older state) still rebuild', () => {
    const metadata = join(layout.sourceDir, 'metadata.c');
    const original = readFileSync(metadata);
    writeFileSync(metadata, `${original.toString()}\n/* newer */\n`);
    ensure();
    const past = new Date(Date.now() - 86_400_000);
    writeFileSync(metadata, original);
    utimesSync(metadata, past, past);
    expect(ensure()).toBe(true);
    expect(builds).toBe(2);
  });

  it('a binary without a stamp (built before stamps existed) rebuilds; --force always does', () => {
    build();
    expect(existsSync(layout.stamp)).toBe(false);
    expect(ensure()).toBe(true);
    expect(logged).toEqual(['native/vtnative: building (no build stamp)']);
    expect(ensure(true)).toBe(true);
    expect(logged.at(-1)).toBe('native/vtnative: building (requested)');
    expect(builds).toBe(3);
  });

  it('a failed build throws and leaves no stamp, so the next run builds again', () => {
    const failing = (): boolean => false;
    expect(() => ensureNative({ layout, build: failing, log: () => undefined })).toThrow(
      'building native/vtnative failed',
    );
    expect(existsSync(layout.stamp)).toBe(false);
    expect(ensure()).toBe(true);
  });

  it('the default layout is the checkout’s native/vtnative', () => {
    expect(defaultLayout).toEqual({
      sourceDir: resolve('native/vtnative'),
      binary: resolve('native/vtnative/build/Release/vtnative.node'),
      stamp: resolve('native/vtnative/build/Release/vtnative.node.sha256'),
    });
  });
});
