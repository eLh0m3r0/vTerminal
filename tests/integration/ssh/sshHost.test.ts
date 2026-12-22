/**
 * SshHost through the Host contract against a real (user-level, temporary) sshd: connection
 * management, every fs method over SFTP, exec through the master, terminal spawn arguments.
 */
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HostError, type HostErrorCode, type TransferProgress } from '@shared/host/types';
import { startSshd, type TestSshd } from '../../e2e/helpers/sshd';
import { sshStack, type SshStack } from './helpers';

let sshd: TestSshd;
let stack: SshStack;
let root: string;
let local: string;

beforeAll(async () => {
  sshd = await startSshd();
  stack = sshStack(sshd);
  expect((await stack.connections.connect('vt-test')).state).toBe('connected');
});

afterAll(async () => {
  await stack.dispose();
  await sshd.stop();
});

let counter = 0;
beforeEach(() => {
  counter += 1;
  root = join(sshd.remoteRoot, `t${counter}`);
  mkdirSync(root);
  local = realpathSync(mkdtempSync('/tmp/vtl-'));
  return () => {
    rmSync(local, { recursive: true, force: true });
  };
});

async function code(promise: Promise<unknown>): Promise<HostErrorCode> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HostError);
    return (error as HostError).code;
  }
  throw new Error('expected a HostError');
}

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);

describe('SshHost', () => {
  it('reports remote capabilities', () => {
    const host = stack.host('vt-test');
    expect(host.kind).toBe('ssh');
    expect(host.id).toBe('ssh:vt-test');
    expect(host.capabilities).toEqual({
      trash: false,
      revealInFinder: false,
      openWithDefaultApp: false,
      watch: false,
      localPaths: false,
      addedDates: false,
    });
  });

  it('stat / lstat / realpath / readlink', async () => {
    const { fs } = stack.host('vt-test');
    writeFileSync(join(root, 'f.txt'), 'hello');
    chmodSync(join(root, 'f.txt'), 0o640);
    symlinkSync('f.txt', join(root, 'link'));
    expect(await fs.stat(join(root, 'f.txt'))).toMatchObject({
      type: 'file',
      size: 5,
      mode: 0o640,
    });
    expect((await fs.stat(join(root, 'f.txt'))).mtimeMs).toBe(
      Math.floor(statSync(join(root, 'f.txt')).mtimeMs / 1000) * 1000,
    );
    expect((await fs.stat(join(root, 'link'))).type).toBe('file');
    expect((await fs.lstat(join(root, 'link'))).type).toBe('symlink');
    expect((await fs.stat(root)).type).toBe('directory');
    expect(await fs.readlink(join(root, 'link'))).toBe('f.txt');
    expect(await fs.realpath(join(root, 'link'))).toBe(join(root, 'f.txt'));
    expect(await fs.realpath(`${root}/./x/../f.txt`.replace('/x/..', ''))).toBe(
      join(root, 'f.txt'),
    );
    expect(await code(fs.stat(join(root, 'missing')))).toBe('not-found');
    expect(await code(fs.realpath(join(root, 'missing')))).toBe('not-found');
    expect(await code(fs.stat('relative'))).toBe('invalid-argument');
  });

  it('readdir resolves symlinks (dir, file, broken, self-loop) and carries attributes', async () => {
    const { fs } = stack.host('vt-test');
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'file'), 'abc');
    symlinkSync(join(root, 'sub'), join(root, 'dirlink'));
    symlinkSync('file', join(root, 'filelink'));
    symlinkSync(join(root, 'gone'), join(root, 'broken'));
    symlinkSync('loop', join(root, 'loop'));
    symlinkSync('..', join(root, 'sub', 'up')); // a cycle for tree walkers, a directory to stat
    const entries = (await fs.readdir(root))
      .map(({ name, type, targetType }) => ({ name, type, ...(targetType ? { targetType } : {}) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    expect(entries).toEqual([
      { name: 'broken', type: 'symlink', targetType: 'broken' },
      { name: 'dirlink', type: 'symlink', targetType: 'directory' },
      { name: 'file', type: 'file' },
      { name: 'filelink', type: 'symlink', targetType: 'file' },
      { name: 'loop', type: 'symlink', targetType: 'broken' },
      { name: 'sub', type: 'directory' },
    ]);
    const file = (await fs.readdir(root)).find((entry) => entry.name === 'file');
    expect(file?.stat).toMatchObject({ type: 'file', size: 3 });
    expect((await fs.readdir(join(root, 'sub')))[0]).toMatchObject({
      name: 'up',
      targetType: 'directory',
    });
    expect(await code(fs.readdir(join(root, 'file')))).toBe('not-a-directory');
    expect(await code(fs.readdir(join(root, 'nope')))).toBe('not-found');
  });

  it('readFile: content, maxBytes, directories, empty files, names with odd characters', async () => {
    const { fs } = stack.host('vt-test');
    const odd = join(root, "we'ird $name; `x` \n ünï 🧪.txt");
    writeFileSync(odd, 'odd');
    writeFileSync(join(root, 'empty'), '');
    expect(text(await fs.readFile(odd))).toBe('odd');
    expect(text(await fs.readFile(odd, { maxBytes: 3 }))).toBe('odd');
    expect(await code(fs.readFile(odd, { maxBytes: 2 }))).toBe('too-large');
    expect((await fs.readFile(join(root, 'empty'))).byteLength).toBe(0);
    expect(await code(fs.readFile(root))).toBe('is-a-directory');
    expect(await code(fs.readFile(join(root, 'none')))).toBe('not-found');
  });

  it('writeFile: atomic save keeps the mode, writes through symlinks, leaves no temp file', async () => {
    const { fs } = stack.host('vt-test');
    const file = join(root, 'script.sh');
    writeFileSync(file, 'old');
    chmodSync(file, 0o751);
    await fs.writeFile(file, bytes('new content'));
    expect(readFileSync(file, 'utf8')).toBe('new content');
    expect(statSync(file).mode & 0o777).toBe(0o751);
    symlinkSync('script.sh', join(root, 'via-link'));
    await fs.writeFile(join(root, 'via-link'), bytes('through link'));
    expect(lstatSync(join(root, 'via-link')).isSymbolicLink()).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('through link');
    await fs.writeFile(join(root, 'fresh.txt'), bytes('x'), { mode: 0o600 });
    expect(statSync(join(root, 'fresh.txt')).mode & 0o777).toBe(0o600);
    expect((await fs.readdir(root)).filter((entry) => entry.name.includes('vterm-tmp'))).toEqual(
      [],
    );
    expect(await code(fs.writeFile(join(root, 'no/dir/f'), bytes('x')))).toBe('not-found');
  });

  it('writeFile: exclusive and non-atomic variants', async () => {
    const { fs } = stack.host('vt-test');
    await fs.writeFile(join(root, 'once'), bytes('1'), { exclusive: true });
    expect(await code(fs.writeFile(join(root, 'once'), bytes('2'), { exclusive: true }))).toBe(
      'exists',
    );
    await fs.writeFile(join(root, 'once'), bytes('longer content'), { atomic: false });
    await fs.writeFile(join(root, 'once'), bytes('short'), { atomic: false });
    expect(readFileSync(join(root, 'once'), 'utf8')).toBe('short');
  });

  it('mkdir, rename, remove, symlink', async () => {
    const { fs } = stack.host('vt-test');
    await fs.mkdir(join(root, 'a'));
    expect(await code(fs.mkdir(join(root, 'a')))).toBe('exists');
    expect(await code(fs.mkdir(join(root, 'x/y')))).toBe('not-found');
    await fs.mkdir(join(root, 'x/y/z'), { recursive: true });
    await fs.mkdir(join(root, 'x/y/z'), { recursive: true });
    expect(statSync(join(root, 'x/y/z')).isDirectory()).toBe(true);
    await fs.mkdir(join(root, 'private'), { mode: 0o700 });
    expect(statSync(join(root, 'private')).mode & 0o777).toBe(0o700);

    writeFileSync(join(root, 'one'), '1');
    writeFileSync(join(root, 'two'), '2');
    expect(await code(fs.rename(join(root, 'one'), join(root, 'two')))).toBe('exists');
    await fs.rename(join(root, 'one'), join(root, 'two'), { overwrite: true });
    expect(readFileSync(join(root, 'two'), 'utf8')).toBe('1');
    await fs.rename(join(root, 'two'), join(root, 'a/moved'));
    expect(existsSync(join(root, 'a/moved'))).toBe(true);
    expect(await code(fs.rename(join(root, 'ghost'), join(root, 'g2')))).toBe('not-found');

    await fs.symlink('../x', join(root, 'a/link'));
    expect(readlinkSync(join(root, 'a/link'))).toBe('../x');
    expect(await code(fs.symlink('y', join(root, 'a/link')))).toBe('exists');

    expect(await code(fs.remove(join(root, 'a')))).toBe('not-empty');
    await fs.remove(join(root, 'a/link'));
    expect(existsSync(join(root, 'x'))).toBe(true); // the link's target survived
    await fs.remove(join(root, 'a'), { recursive: true });
    await fs.remove(join(root, 'x'), { recursive: true });
    await fs.remove(join(root, 'private'));
    expect(await code(fs.remove(join(root, 'a')))).toBe('not-found');
    expect(await code(fs.trash(root))).toBe('unavailable');
  });

  it('copy within the remote, upload (importLocal) and download (exportLocal) trees', async () => {
    const { fs } = stack.host('vt-test');
    mkdirSync(join(local, 'tree/sub'), { recursive: true });
    writeFileSync(join(local, 'tree/a.txt'), 'A');
    writeFileSync(join(local, 'tree/sub/b.bin'), Buffer.alloc(300_000, 3));
    chmodSync(join(local, 'tree/sub/b.bin'), 0o700);
    symlinkSync('sub/b.bin', join(local, 'tree/link'));
    const progress: TransferProgress[] = [];
    await fs.importLocal(join(local, 'tree'), join(root, 'up'), {
      onProgress: (p) => progress.push(p),
    });
    expect(readFileSync(join(root, 'up/a.txt'), 'utf8')).toBe('A');
    expect(readFileSync(join(root, 'up/sub/b.bin')).equals(Buffer.alloc(300_000, 3))).toBe(true);
    expect(statSync(join(root, 'up/sub/b.bin')).mode & 0o777).toBe(0o700);
    expect(readlinkSync(join(root, 'up/link'))).toBe('sub/b.bin');
    expect(progress[progress.length - 1]).toMatchObject({
      files: 2,
      bytes: 300_001,
      totalBytes: 300_001,
    });
    expect(await code(fs.importLocal(join(local, 'tree'), join(root, 'up')))).toBe('exists');

    await fs.copy(join(root, 'up'), join(root, 'copied'));
    expect(readFileSync(join(root, 'copied/sub/b.bin')).length).toBe(300_000);
    expect(await code(fs.copy(join(root, 'up'), join(root, 'up/inside')))).toBe('invalid-argument');

    await fs.exportLocal(join(root, 'copied'), join(local, 'down'));
    expect(readFileSync(join(local, 'down/a.txt'), 'utf8')).toBe('A');
    expect(readlinkSync(join(local, 'down/link'))).toBe('sub/b.bin');
    await fs.exportLocal(join(root, 'copied/a.txt'), join(local, 'down'), { overwrite: true });
    expect(readFileSync(join(local, 'down'), 'utf8')).toBe('A');
  });

  it('exec runs programs directly with arguments, cwd and stdin intact', async () => {
    const host = stack.host('vt-test');
    const tricky = [
      "it's",
      'a "quoted" $HOME',
      '; rm -rf /',
      '`id`',
      '-n',
      'line\nbreak',
      'ünïcödé 🧪',
      '',
      '\\',
      '!x',
    ];
    const result = await host.exec('/usr/bin/printf', ['%s\\0', ...tricky]);
    expect(result.exitCode).toBe(0);
    expect(text(result.stdout).split('\0').slice(0, -1)).toEqual(tricky);
    const weird = join(root, "dir with 'quote' & $x");
    mkdirSync(weird);
    expect(text((await host.exec('pwd', [], { cwd: weird })).stdout).trim()).toBe(weird);
    expect(text((await host.exec('cat', [], { stdin: bytes('from stdin') })).stdout)).toBe(
      'from stdin',
    );
    const failing = await host.exec('/bin/sh', ['-c', 'echo out; echo err >&2; exit 3']);
    expect([failing.exitCode, text(failing.stdout), text(failing.stderr)]).toEqual([
      3,
      'out\n',
      'err\n',
    ]);
    expect(await code(host.exec('definitely-not-installed-vt', []))).toBe('not-found');
    expect(await code(host.exec('pwd', [], { cwd: join(root, 'missing dir') }))).toBe('not-found');
    expect(await code(host.exec('sleep', ['5'], { timeoutMs: 300 }))).toBe('timeout');
    const controller = new AbortController();
    const aborted = host.exec('sleep', ['5'], { signal: controller.signal });
    setTimeout(() => {
      controller.abort();
    }, 100);
    expect(await code(aborted)).toBe('aborted');
    expect(await code(host.exec('yes', [], { maxOutputBytes: 10_000 }))).toBe('too-large');
  });

  it('spawnTerminal builds an ssh -tt command that starts in the remote root', async () => {
    const host = stack.host('vt-test', { tmux: true });
    const spawned = await host.spawnTerminal({
      sessionId: 'sess1',
      cwd: "/srv/it's here",
      cols: 80,
      rows: 24,
      scrollback: 1000,
      restoreBanner: 'restored',
    });
    expect(spawned).toMatchObject({ sessionId: 'sess1', cwd: "/srv/it's here" });
    const args = stack.created[stack.created.length - 1];
    expect(args?.spec.file).toBe('/usr/bin/ssh');
    expect(args?.spec.cwd).toBe(stack.controlDir);
    expect(args?.restore).toEqual({ banner: 'restored' });
    expect(args?.spec.args.slice(0, 1)).toEqual(['-tt']);
    expect(args?.spec.args).toContain('ControlMaster=auto');
    expect(args?.spec.args.at(-2)).toBe('vt-test');
    expect(args?.spec.args.at(-1)).toMatch(
      /^exec \/bin\/sh -c 'eval "\$\(printf %b "[\\0-7]+"\)"'$/,
    );
  });
});

describe('connection management', () => {
  it('reports needs-auth / host key problems with ssh’s own message, never accepting keys', async () => {
    const pass = await stack.connections.connect('vt-pass');
    expect(pass).toMatchObject({ state: 'needs-auth', problem: 'auth' });
    expect(pass.message).toMatch(/Permission denied/);
    const unknown = await stack.connections.connect('vt-unknown');
    expect(unknown).toMatchObject({ state: 'needs-auth', problem: 'host-key-unknown' });
    expect(readFileSync(join(sshd.dir, 'known_hosts_empty'), 'utf8')).toBe('');
    const changed = await stack.connections.connect('vt-changed');
    expect(changed).toMatchObject({ state: 'disconnected', problem: 'host-key-changed' });
    expect(changed.message).toMatch(
      /REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/,
    );
    const down = await stack.connections.connect('vt-down');
    expect(down).toMatchObject({ state: 'disconnected', problem: 'unreachable' });
    expect(down.message).toMatch(/Connection refused/);
  });

  it('helpers refuse to run without a master (no implicit second connection)', async () => {
    const host = stack.host('vt-inc');
    expect(await code(host.exec('true', []))).toBe('unavailable');
    expect(await code(host.fs.stat('/'))).toBe('unavailable');
    expect((await stack.connections.connect('vt-inc')).state).toBe('connected');
    expect((await host.exec('true', [])).exitCode).toBe(0);
  });

  it('disconnect ends the master; SFTP reconnects once a master is back; lost is detected', async () => {
    const host = stack.host('vt-inc');
    expect((await host.fs.stat('/')).type).toBe('directory');
    await stack.connections.disconnect('vt-inc');
    expect(stack.connections.status('vt-inc').state).toBe('disconnected');
    expect(await code(host.fs.stat('/'))).toBe('unavailable');
    await stack.connections.connect('vt-inc');
    expect((await host.fs.stat('/')).type).toBe('directory');
    // The server side of the connection dies (network drop): the state becomes "lost".
    stack.connections.startWatching();
    sshd.dropConnections();
    await expect
      .poll(() => stack.connections.status('vt-inc').state, { timeout: 15_000 })
      .toBe('lost');
    expect(await code(host.fs.stat('/'))).toBe('unavailable');
    expect((await stack.connections.connect('vt-test')).state).toBe('connected');
    expect((await stack.connections.connect('vt-inc')).state).toBe('connected');
  });
});
