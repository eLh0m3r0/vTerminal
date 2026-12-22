import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostError, type HostErrorCode } from '@shared/host/types';
import type { CreateArgs, SessionInfo } from '@shared/protocol/messages';
import {
  LocalHost,
  helperEnv,
  type LocalTerminalConfig,
} from '../../../src/main/services/hosts/localHost';

let dir: string;
const created: CreateArgs[] = [];
let config: LocalTerminalConfig = { shell: '', shellIntegration: true };

const host = new LocalHost({
  launcher: {
    create: (args) => {
      created.push(args);
      const info: SessionInfo = {
        id: args.id,
        pid: 42,
        file: args.spec.file,
        cols: args.spec.cols,
        rows: args.spec.rows,
        cwd: args.spec.cwd,
        foreground: null,
        title: '',
        status: 'running',
        exitCode: null,
        exitSignal: null,
        lastCommandExit: null,
        restored: args.restore !== undefined,
        createdAt: 0,
      };
      return Promise.resolve(info);
    },
  },
  terminalConfig: () => config,
  integrationDir: '/integration',
  loginShell: '/bin/zsh',
  baseEnv: () => ({
    HOME: '/home-from-env',
    PATH: '/usr/bin:/bin',
    ELECTRON_RUN_AS_NODE: '1',
    NODE_OPTIONS: '--inspect',
    KEEP: 'yes',
  }),
  envOptions: {
    appVersion: '9.9.9',
    fallbackLocale: 'en_US.UTF-8',
    defaults: { HOME: '/', USER: 'u', SHELL: '/bin/zsh', PATH: '/usr/bin' },
  },
});

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'vt-host-')));
  created.length = 0;
  config = { shell: '', shellIntegration: true };
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function hostError(promise: Promise<unknown>): Promise<HostErrorCode> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HostError);
    return (error as HostError).code;
  }
  throw new Error('expected a HostError');
}

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const encode = (value: string): Uint8Array => new TextEncoder().encode(value);

describe('LocalHost fs', () => {
  it('stat/lstat distinguish symlinks and report size and mode', async () => {
    writeFileSync(join(dir, 'f'), 'abc');
    chmodSync(join(dir, 'f'), 0o640);
    symlinkSync(join(dir, 'f'), join(dir, 'link'));
    expect(await host.fs.stat(join(dir, 'f'))).toMatchObject({
      type: 'file',
      size: 3,
      mode: 0o640,
    });
    expect((await host.fs.stat(join(dir, 'link'))).type).toBe('file');
    expect((await host.fs.lstat(join(dir, 'link'))).type).toBe('symlink');
    expect((await host.fs.stat(dir)).type).toBe('directory');
    expect(await hostError(host.fs.stat(join(dir, 'missing')))).toBe('not-found');
  });

  it('requires absolute paths', async () => {
    expect(await hostError(host.fs.stat('relative/path'))).toBe('invalid-argument');
    expect(await hostError(host.fs.readFile(`${dir}/a\0b`))).toBe('invalid-argument');
  });

  it('readdir reports entry types without following links', async () => {
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'file'), '');
    symlinkSync(join(dir, 'sub'), join(dir, 'dirlink'));
    symlinkSync(join(dir, 'gone'), join(dir, 'broken'));
    const entries = (await host.fs.readdir(dir)).sort((a, b) => a.name.localeCompare(b.name));
    expect(entries).toEqual([
      { name: 'broken', type: 'symlink', targetType: 'broken' },
      { name: 'dirlink', type: 'symlink', targetType: 'directory' },
      { name: 'file', type: 'file' },
      { name: 'sub', type: 'directory' },
    ]);
    expect(await hostError(host.fs.readdir(join(dir, 'file')))).toBe('not-a-directory');
  });

  it('readFile honours maxBytes and rejects directories', async () => {
    writeFileSync(join(dir, 'f'), 'hello');
    expect(text(await host.fs.readFile(join(dir, 'f')))).toBe('hello');
    expect(text(await host.fs.readFile(join(dir, 'f'), { maxBytes: 5 }))).toBe('hello');
    expect(await hostError(host.fs.readFile(join(dir, 'f'), { maxBytes: 4 }))).toBe('too-large');
    expect(await hostError(host.fs.readFile(dir))).toBe('is-a-directory');
    writeFileSync(join(dir, 'empty'), '');
    expect((await host.fs.readFile(join(dir, 'empty'))).byteLength).toBe(0);
  });

  it('atomic writeFile preserves the existing mode and leaves no temp files', async () => {
    const file = join(dir, 'script.sh');
    writeFileSync(file, 'old');
    chmodSync(file, 0o755);
    await host.fs.writeFile(file, encode('new'));
    expect(readFileSync(file, 'utf8')).toBe('new');
    expect(statSync(file).mode & 0o777).toBe(0o755);
    expect(readdirSync(dir)).toEqual(['script.sh']);
  });

  it('atomic writeFile writes through symlinks', async () => {
    const target = join(dir, 'target.txt');
    const link = join(dir, 'link.txt');
    writeFileSync(target, 'old');
    symlinkSync(target, link);
    await host.fs.writeFile(link, encode('via link'));
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('via link');
  });

  it('creates new files with the requested mode, exclusive and non-atomic variants', async () => {
    await host.fs.writeFile(join(dir, 'new'), encode('x'), { mode: 0o600 });
    expect(statSync(join(dir, 'new')).mode & 0o777).toBe(0o600);
    expect(
      await hostError(host.fs.writeFile(join(dir, 'new'), encode('y'), { exclusive: true })),
    ).toBe('exists');
    await host.fs.writeFile(join(dir, 'new'), encode('z'), { atomic: false });
    expect(readFileSync(join(dir, 'new'), 'utf8')).toBe('z');
    expect(await hostError(host.fs.writeFile(join(dir, 'no-dir', 'f'), encode('x')))).toBe(
      'not-found',
    );
  });

  it('realpath and readlink', async () => {
    mkdirSync(join(dir, 'a'));
    symlinkSync('a', join(dir, 'rel'));
    expect(await host.fs.realpath(join(dir, 'rel'))).toBe(join(dir, 'a'));
    expect(await host.fs.readlink(join(dir, 'rel'))).toBe('a');
    // Not a link (EINVAL).
    expect(await hostError(host.fs.readlink(join(dir, 'a')))).toBe('invalid-argument');
  });
});

describe('LocalHost exec', () => {
  it('captures exit code, stdout and stderr', async () => {
    const result = await host.exec('/bin/sh', ['-c', 'echo out; echo err >&2; exit 3']);
    expect(result.exitCode).toBe(3);
    expect(result.signal).toBeNull();
    expect(text(result.stdout)).toBe('out\n');
    expect(text(result.stderr)).toBe('err\n');
  });

  it('runs in the given cwd and passes stdin', async () => {
    expect(text((await host.exec('/bin/pwd', [], { cwd: dir })).stdout).trim()).toBe(dir);
    expect(text((await host.exec('/bin/cat', [], { stdin: encode('piped') })).stdout)).toBe(
      'piped',
    );
  });

  it('never goes through a shell', async () => {
    expect(text((await host.exec('/bin/echo', ['$HOME;', '`id`'])).stdout)).toBe('$HOME; `id`\n');
  });

  it('times out, caps output and aborts', async () => {
    expect(await hostError(host.exec('/bin/sleep', ['10'], { timeoutMs: 100 }))).toBe('timeout');
    expect(await hostError(host.exec('/usr/bin/yes', [], { maxOutputBytes: 4096 }))).toBe(
      'too-large',
    );
    const controller = new AbortController();
    const running = host.exec('/bin/sleep', ['10'], { signal: controller.signal });
    controller.abort();
    expect(await hostError(running)).toBe('aborted');
    const aborted = new AbortController();
    aborted.abort();
    expect(await hostError(host.exec('/bin/echo', [], { signal: aborted.signal }))).toBe('aborted');
  });

  it('streams stdout without collecting it (no output cap applies)', async () => {
    let bytes = 0;
    let chunks = 0;
    const result = await host.exec('/bin/sh', ['-c', 'head -c 40000000 /dev/zero'], {
      maxOutputBytes: 1024 * 1024,
      onStdout: (chunk) => {
        bytes += chunk.byteLength;
        chunks += 1;
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.byteLength).toBe(0);
    expect(bytes).toBe(40_000_000);
    expect(chunks).toBeGreaterThan(1);
  });

  it('reports a missing program', async () => {
    expect(await hostError(host.exec(join(dir, 'nope'), []))).toBe('not-found');
  });

  it('runs helpers with a sanitised environment', async () => {
    const env = text((await host.exec('/usr/bin/env', [])).stdout);
    expect(env).toContain('KEEP=yes');
    expect(env).not.toContain('ELECTRON_RUN_AS_NODE');
    expect(env).not.toContain('NODE_OPTIONS');
    expect(helperEnv({ A: '1', NODE_OPTIONS: 'x', B: undefined })).toEqual({ A: '1' });
  });
});

describe('LocalHost spawnTerminal', () => {
  const request = { sessionId: 's1', cols: 100, rows: 30, scrollback: 500 };

  it('starts the login shell with zsh integration and a clean environment', async () => {
    const spawned = await host.spawnTerminal({ ...request, cwd: dir });
    expect(spawned).toEqual({ sessionId: 's1', pid: 42, file: '/bin/zsh', cwd: dir });
    const [args] = created;
    expect(args?.id).toBe('s1');
    expect(args?.scrollback).toBe(500);
    expect(args?.restore).toBeUndefined();
    expect(args?.spec).toMatchObject({
      file: '/bin/zsh',
      args: ['-l'],
      cwd: dir,
      cols: 100,
      rows: 30,
    });
    expect(args?.spec.env).toMatchObject({
      ZDOTDIR: '/integration/zsh',
      TERM: 'xterm-256color',
      TERM_PROGRAM: 'vTerminal',
      TERM_PROGRAM_VERSION: '9.9.9',
      KEEP: 'yes',
      HOME: '/home-from-env',
    });
    expect(args?.spec.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE');
    expect(args?.spec.env).not.toHaveProperty('NODE_OPTIONS');
  });

  it('honours disabled integration and a configured shell', async () => {
    config = { shell: '/bin/bash', shellIntegration: false };
    await host.spawnTerminal({ ...request, cwd: dir });
    expect(created[0]?.spec.file).toBe('/bin/bash');
    expect(created[0]?.spec.args).toEqual(['-l']);
    expect(created[0]?.spec.env).not.toHaveProperty('ZDOTDIR');
    config = { shell: '/bin/bash', shellIntegration: true };
    await host.spawnTerminal({ ...request, cwd: dir });
    // A login shell started with our login file (HOME is ours while bash starts).
    expect(created[1]?.spec.args).toEqual(['-l']);
    expect(created[1]?.spec.env.HOME).toBe('/integration/bash');
    expect(created[1]?.spec.env._VTERM_USER_HOME).toBe(created[0]?.spec.env.HOME);
    expect(created[0]?.spec.env).not.toHaveProperty('_VTERM_USER_HOME');
  });

  it('falls back to HOME when the directory no longer exists', async () => {
    await host.spawnTerminal({ ...request, cwd: join(dir, 'deleted') });
    expect(created[0]?.spec.cwd).toBe('/home-from-env');
    writeFileSync(join(dir, 'file'), '');
    await host.spawnTerminal({ ...request, cwd: join(dir, 'file') });
    expect(created[1]?.spec.cwd).toBe('/home-from-env');
  });

  it('runs a saved command with the login shell, exactly as written, only in its own folder', async () => {
    const command = `ssh -t host 'tmux new -As cc "cd ~/w && claude --name x"'`;
    await host.spawnTerminal({ ...request, cwd: dir, run: { command } });
    expect(created[0]?.spec).toMatchObject({
      file: '/bin/zsh',
      args: ['-l', '-i', '-c', command],
      cwd: dir,
    });
    expect(created[0]?.spec.env).toMatchObject({ ZDOTDIR: '/integration/zsh' });
    // Never somewhere else: a missing folder fails instead of falling back to HOME.
    expect(
      await hostError(host.spawnTerminal({ ...request, cwd: join(dir, 'gone'), run: { command } })),
    ).toBe('not-found');
    writeFileSync(join(dir, 'plain'), '');
    expect(
      await hostError(
        host.spawnTerminal({ ...request, cwd: join(dir, 'plain'), run: { command } }),
      ),
    ).toBe('not-a-directory');
    expect(created).toHaveLength(1);
  });

  it('passes the restore banner', async () => {
    await host.spawnTerminal({ ...request, cwd: dir, restoreBanner: 'restored' });
    expect(created[0]?.restore).toEqual({ banner: 'restored' });
  });

  it('rejects a shell that is not executable', async () => {
    config = { shell: join(dir, 'no-shell'), shellIntegration: true };
    expect(await hostError(host.spawnTerminal({ ...request, cwd: dir }))).toBe('not-found');
    writeFileSync(join(dir, 'not-exec'), '');
    config = { shell: join(dir, 'not-exec'), shellIntegration: true };
    expect(await hostError(host.spawnTerminal({ ...request, cwd: dir }))).toBe('permission-denied');
    expect(created).toEqual([]);
  });

  it('exposes local capabilities', () => {
    expect(host.kind).toBe('local');
    expect(host.capabilities).toEqual({
      trash: true,
      revealInFinder: true,
      openWithDefaultApp: true,
      watch: true,
      localPaths: true,
      addedDates: true,
    });
  });
});
