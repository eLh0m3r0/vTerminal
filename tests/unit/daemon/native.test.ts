/**
 * The vtnative loader (release item A11): a binary older than its sources fails with an error
 * that names the missing functions and says what to do — rebuild in a checkout, reinstall in the
 * packaged app — and the new file-flag functions work against real files.
 */
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadNative, nativeApi, NativeAddonError } from '../../../src/daemon/native';

const NATIVE_PATH = resolve('native/vtnative/build/Release/vtnative.node');
// A real Node-API addon that exports other functions: what an outdated binary looks like.
const FOREIGN_ADDON = resolve('node_modules/node-pty/prebuilds/darwin-arm64/pty.node');

const thrown = (action: () => unknown): NativeAddonError => {
  try {
    action();
  } catch (error) {
    if (error instanceof NativeAddonError) return error;
    throw error;
  }
  throw new Error('expected a NativeAddonError');
};

describe('loading vtnative', () => {
  it('an addon without the newest functions names them and says how to rebuild it', () => {
    const fn = (): void => undefined;
    const old = { peerUid: fn, processCwd: fn, foregroundPgid: fn, trashItem: fn, copyXattrs: fn };
    const error = thrown(() => nativeApi(old, '/repo/vtnative.node'));
    expect(error.code).toBe('native-addon-outdated');
    expect(error.missing).toEqual([
      'fileFlags',
      'setFileFlags',
      'copyMetadata',
      'setXattr',
      'physFootprint',
      'renameExclusive',
      'addedTimes',
    ]);
    expect(error.message).toBe(
      'native addon /repo/vtnative.node does not export fileFlags, setFileFlags, copyMetadata, ' +
        'setXattr, physFootprint, renameExclusive, addedTimes: it is missing or older than its sources; rebuild it with ' +
        '`npm run build` (or `npm ci`)',
    );
  });

  it('in the packaged app the same problem is a damaged installation: reinstall', () => {
    const error = thrown(() =>
      nativeApi({ peerUid: () => 0 }, '/Applications/vTerminal.app/x.node', { packaged: true }),
    );
    expect(error.code).toBe('native-addon-damaged');
    expect(error.message).toContain('does not export processCwd, foregroundPgid, trashItem');
    expect(error.message).toMatch(/the installation is damaged; reinstall vTerminal$/);
    expect(error.message).not.toContain('npm');
  });

  it('a foreign or missing binary fails the same way', () => {
    const foreign = thrown(() => loadNative(FOREIGN_ADDON));
    expect(foreign.missing).toEqual([
      'peerUid',
      'processCwd',
      'foregroundPgid',
      'trashItem',
      'copyXattrs',
      'fileFlags',
      'setFileFlags',
      'copyMetadata',
      'setXattr',
      'physFootprint',
      'renameExclusive',
      'addedTimes',
    ]);
    const missing = thrown(() => loadNative('/nonexistent/vtnative.node'));
    expect(missing.code).toBe('native-addon-outdated');
    expect(missing.missing).toEqual([]);
    expect(missing.message).toMatch(/^native addon \/nonexistent\/vtnative\.node cannot be loaded/);
    expect(missing.message).toContain('rebuild it with `npm run build`');
    expect(missing.cause).toBeInstanceOf(Error);
  });

  it('the built addon exports every function', () => {
    const native = loadNative(NATIVE_PATH);
    expect(typeof native.fileFlags).toBe('function');
    // This process's footprint: a plausible, non-zero size; a non-existent pid has none.
    const own = native.physFootprint(process.pid);
    expect(own).toBeGreaterThan(1024 * 1024);
    expect(own).toBeLessThan(16 * 1024 ** 3);
    expect(native.physFootprint(99_999_999)).toBeNull();
    expect(typeof native.setFileFlags).toBe('function');
  });
});

describe('vtnative addedTimes', () => {
  const native = loadNative(NATIVE_PATH);

  it('reads every entry of a folder over several buffers, any file name', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vt-added-'));
    try {
      const odd = ['__proto__', 'Žluťoučký kůň 🐎', '.hidden', 'new\nline'];
      const many = Array.from({ length: 6000 }, (_, i) => `${'long-name-'.repeat(8)}${i}`);
      for (const name of [...odd, ...many]) writeFileSync(join(dir, name), '');
      const [names, times] = await native.addedTimes(dir);
      expect(new Set(names)).toEqual(new Set(readdirSync(dir)));
      expect(names).toHaveLength(odd.length + many.length);
      expect(times).toHaveLength(names.length);
      for (const time of times) expect(Math.abs(time - Date.now())).toBeLessThan(60_000);
      mkdirSync(join(dir, 'empty'));
      expect(await native.addedTimes(join(dir, 'empty'))).toEqual([[], []]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects with an errno code and refuses bad arguments', async () => {
    await expect(native.addedTimes('/nonexistent')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(native.addedTimes(NATIVE_PATH)).rejects.toMatchObject({ code: 'ENOTDIR' });
    expect(() => native.addedTimes('relative')).toThrow(TypeError);
  });
});

describe('vtnative file flags', () => {
  const native = loadNative(NATIVE_PATH);
  let dir: string;
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads st_flags (links followed) and sets them through a file descriptor', () => {
    dir = mkdtempSync(join(tmpdir(), 'vt-flags-'));
    const file = join(dir, 'f.txt');
    writeFileSync(file, 'x');
    expect(native.fileFlags(file)).toBe(0);
    execFileSync('chflags', ['hidden', file]);
    expect(native.fileFlags(file)).toBe(0x8000);
    const fd = openSync(file, 'r');
    try {
      native.setFileFlags(fd, 0x8000 | 0x1);
    } finally {
      closeSync(fd);
    }
    expect(execFileSync('ls', ['-lO', file], { encoding: 'utf8' })).toMatch(/ nodump,hidden /);
    expect(() => native.fileFlags(join(dir, 'missing'))).toThrow(
      expect.objectContaining({ code: 'ENOENT' }),
    );
    expect(() => native.fileFlags('relative')).toThrow(TypeError);
    expect(() => native.setFileFlags(-1, 0)).toThrow(TypeError);
    // renameExclusive never replaces: not even an empty folder.
    expect(typeof native.renameExclusive).toBe('function');
    mkdirSync(join(dir, 'src-dir'));
    mkdirSync(join(dir, 'empty-dir'));
    expect(() => native.renameExclusive(join(dir, 'src-dir'), join(dir, 'empty-dir'))).toThrow(
      expect.objectContaining({ code: 'EEXIST' }),
    );
    native.renameExclusive(join(dir, 'src-dir'), join(dir, 'free'));
    expect(existsSync(join(dir, 'free'))).toBe(true);
    expect(() => native.renameExclusive('relative', join(dir, 'x'))).toThrow(TypeError);
  });
});
