/**
 * Shell integration scripts (resources/shell-integration) against real shells: the user's own
 * startup files are sourced, OSC 7 / OSC 133 are emitted, nothing of ours leaks into the
 * environment, and ZDOTDIR/HISTFILE end up as the user expects.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Terminal } from '@xterm/headless';
import { spawn, type IPty } from 'node-pty';
import { afterEach, describe, expect, it } from 'vitest';
import { buildTerminalEnv } from '@shared/terminal/env';
import { shellLaunch } from '@shared/terminal/shell';

const integrationDir = resolve('resources/shell-integration');
const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(`/tmp/${prefix}`));
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

interface Session {
  readonly pty: IPty;
  output: string;
  waitFor(pattern: RegExp, timeoutMs?: number): Promise<RegExpMatchArray>;
}

function start(shell: string, extraEnv: Record<string, string>, cwd: string): Session {
  const base = buildTerminalEnv(
    {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      HOME: extraEnv.HOME ?? process.env.HOME ?? '/',
      USER: process.env.USER ?? 'test',
      ELECTRON_RUN_AS_NODE: '1',
      NODE_OPTIONS: '--inspect',
      npm_config_cache: '/tmp/x',
      VITE_DEV: '1',
      ...extraEnv,
    },
    {
      appVersion: '0.0.0-test',
      fallbackLocale: 'en_US.UTF-8',
      defaults: { HOME: '/', USER: 'test', SHELL: shell, PATH: '/usr/bin:/bin' },
    },
  );
  const launch = shellLaunch({ shell, integrationDir, env: base });
  const pty = spawn(launch.file, [...launch.args], {
    cwd,
    cols: 120,
    rows: 30,
    env: { ...base, ...launch.env },
  });
  const session: Session = {
    pty,
    output: '',
    waitFor(pattern, timeoutMs = 10_000) {
      return new Promise((resolvePromise, reject) => {
        const check = (): boolean => {
          const match = session.output.match(pattern);
          if (match) {
            clearTimeout(timer);
            subscription.dispose();
            resolvePromise(match);
            return true;
          }
          return false;
        };
        const timer = setTimeout(() => {
          subscription.dispose();
          reject(
            new Error(
              `timed out waiting for ${pattern}; output so far: ${JSON.stringify(session.output.slice(-2000))}`,
            ),
          );
        }, timeoutMs);
        const subscription = pty.onData(() => {
          check();
        });
        check();
      });
    },
  };
  // A headless xterm answers terminal queries (fish 4 waits for device attributes at startup).
  const emulator = new Terminal({ allowProposedApi: true, cols: 120, rows: 30 });
  emulator.onData((reply) => {
    pty.write(reply);
  });
  pty.onData((data) => {
    session.output += data;
    emulator.write(data);
  });
  cleanups.push(() => {
    emulator.dispose();
  });
  const exited = new Promise<void>((resolve) => {
    pty.onExit(() => {
      resolve();
    });
  });
  // The shell must be gone before its folders are removed: a still running zsh may be writing
  // its history file into them (rm -rf then fails with ENOTEMPTY).
  cleanups.unshift(async () => {
    pty.kill('SIGKILL');
    await exited;
  });
  return session;
}

const OSC7 = (path: string): RegExp =>
  new RegExp(`\\x1b\\]7;file://[^/\\x07]*${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\x07`);

describe('zsh integration', () => {
  it('sources the user files, emits OSC 7/133 and restores ZDOTDIR', async () => {
    const userDir = tempDir('vtzd-');
    for (const file of ['.zshenv', '.zprofile', '.zshrc', '.zlogin']) {
      writeFileSync(join(userDir, file), `export VT_SAW_${file.slice(1).toUpperCase()}=1\n`);
    }
    writeFileSync(join(userDir, '.zshrc'), "export VT_SAW_ZSHRC=1\nPS1='%~ %# '\n");
    const cwd = tempDir('vtcwd-');
    const work = join(cwd, 'with space é');
    mkdirSync(work);
    const session = start('/bin/zsh', { ZDOTDIR: userDir }, cwd);
    await session.waitFor(/\x1b\]133;A\x07/);
    await session.waitFor(OSC7(cwd));

    session.pty.write(`cd ${JSON.stringify(work)}\r`);
    await session.waitFor(OSC7(`${cwd}/with%20space%20%C3%A9`));
    session.output = '';
    session.pty.write('false\r');
    await session.waitFor(/\x1b\]133;C\x07[\s\S]*\x1b\]133;D;1\x07/);

    session.output = '';
    session.pty.write(
      'print -r -- "ZD=[$ZDOTDIR] H=[$HISTFILE] E=$VT_SAW_ZSHENV P=$VT_SAW_ZPROFILE R=$VT_SAW_ZSHRC L=$VT_SAW_ZLOGIN"\r',
    );
    const match = await session.waitFor(/ZD=\[(.*?)\] H=\[(.*?)\] E=(\d?) P=(\d?) R=(\d?) L=(\d?)/);
    expect(match[1]).toBe(userDir);
    expect(match[2]).toBe(join(userDir, '.zsh_history'));
    expect(match.slice(3, 7)).toEqual(['1', '1', '1', '1']);

    session.output = '';
    // The marker is computed so the echoed command line itself does not match.
    session.pty.write('env | LC_ALL=C sort; echo ENV-$((40+2))-DONE\r');
    await session.waitFor(/ENV-42-DONE/);
    const names = [...session.output.matchAll(/^([A-Za-z_][A-Za-z0-9_]*)=/gm)].map((m) => m[1]);
    expect(
      names.filter((name) => /^(ELECTRON_|NODE_|npm_|VITE_|_?VTERM_)/.test(name ?? '')),
    ).toEqual([]);
    expect(session.output).toContain('TERM=xterm-256color');
    expect(session.output).toContain('TERM_PROGRAM=vTerminal');
    expect(session.output).toContain('COLORTERM=truecolor');
  });

  it('works without a user ZDOTDIR (falls back to $HOME) and then unsets ZDOTDIR', async () => {
    const home = tempDir('vthome-');
    writeFileSync(join(home, '.zshrc'), "export VT_HOME_RC=1\nPS1='> '\n");
    const session = start('/bin/zsh', { HOME: home }, home);
    await session.waitFor(/\x1b\]133;A\x07/);
    session.output = '';
    session.pty.write('print -r -- "Z=[${ZDOTDIR-unset}] R=$VT_HOME_RC H=$HISTFILE"\r');
    const match = await session.waitFor(/Z=\[(.*?)\] R=(\d?) H=(\S+)/);
    expect(match[1]).toBe('unset');
    expect(match[2]).toBe('1');
    expect(match[3]).toBe(join(home, '.zsh_history'));
  });
});

describe('bash integration', () => {
  it('emulates a login shell and emits OSC 7/133', async () => {
    const home = tempDir('vtbh-');
    writeFileSync(join(home, '.bash_profile'), "export VT_BASH_PROFILE=1\nPS1='\\w \\$ '\n");
    const session = start('/bin/bash', { HOME: home }, home);
    await session.waitFor(/\x1b\]133;A\x07/);
    await session.waitFor(OSC7(home));
    session.output = '';
    session.pty.write('false\r');
    await session.waitFor(/\x1b\]133;C\x07[\s\S]*\x1b\]133;D;1\x07/);
    session.output = '';
    session.pty.write('echo "P=$VT_BASH_PROFILE"\r');
    const match = await session.waitFor(/P=(\d)/);
    expect(match[1]).toBe('1');
  });
});

const fish = ['/opt/homebrew/bin/fish', '/usr/local/bin/fish'].find((path) => existsSync(path));

// Skipped only where fish is not installed (it is not part of macOS); on this project's build
// machine it is installed so the fish integration is verified.
describe.skipIf(fish === undefined)('fish integration', () => {
  it('runs the user config, then emits OSC 7/133', async () => {
    const home = tempDir('vtfh-');
    mkdirSync(join(home, '.config', 'fish'), { recursive: true });
    writeFileSync(
      join(home, '.config', 'fish', 'config.fish'),
      "set -gx VT_FISH_CONFIG 1\nfunction fish_prompt; echo -n '> '; end\nfunction fish_greeting; end\n",
    );
    const session = start(
      fish as string,
      { HOME: home, XDG_CONFIG_HOME: join(home, '.config') },
      home,
    );
    // The marks are fish's own from fish 4 on (with parameters, ended by ST).
    await session.waitFor(/\x1b\]133;A[\x07;\x1b]/);
    await session.waitFor(/\x1b\]7;file:\/\/[^\x07]*\x07/);
    session.output = '';
    session.pty.write('false\r');
    await session.waitFor(/\x1b\]133;C[\x07;\x1b][\s\S]*\x1b\]133;D;1[\x07\x1b]/);
    session.output = '';
    session.pty.write('cd /usr/bin; echo "C=$VT_FISH_CONFIG"\r');
    await session.waitFor(/C=1/);
    await session.waitFor(/\x1b\]7;file:\/\/[^\x07/]*(\/|%2F)usr(\/|%2F)bin\x07/);
  });
});
