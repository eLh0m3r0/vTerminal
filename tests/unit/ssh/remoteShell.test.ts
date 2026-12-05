/**
 * Remote command quoting. The outer command is handed to the remote user's login shell, so it
 * is executed here through every shell family available on this machine (sh, bash, dash, ksh,
 * zsh, csh, tcsh, fish) with adversarial data, and the program must receive its arguments
 * byte-for-byte.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import {
  execScript,
  NO_DIRECTORY_MARKER,
  NOT_FOUND_MARKER,
  octalEncode,
  OUTER_COMMAND_ALPHABET,
  posixQuote,
  remoteShellCommand,
  terminalScript,
} from '../../../src/main/services/ssh/remoteShell';

const SHELLS = [
  '/bin/sh',
  '/bin/bash',
  '/bin/dash',
  '/bin/ksh',
  '/bin/zsh',
  '/bin/csh',
  '/bin/tcsh',
  '/opt/homebrew/bin/fish',
].filter((shell) => existsSync(shell));

const ADVERSARIAL = [
  "it's",
  "''",
  '"double" quotes',
  '$HOME ${HOME} $(id) `id`',
  '; rm -rf / ; echo pwned',
  '| cat /etc/passwd &',
  '-n',
  '--',
  '-e \\n',
  'line\nbreak',
  'tab\there',
  'cr\rhere',
  'back\\slash \\\\ \\\' \\"',
  '!history !! !$',
  '~ ~root',
  '*?[a-z]',
  '%s %d %b \\0101',
  'ünïcödé — 🧪 中文',
  ' leading and trailing ',
  '',
  'end with backslash\\',
  '#not a comment',
  '{a,b} $((1+1))',
];

/** Flags that keep each shell from reading the user's own startup files (never run user config). */
const NO_USER_CONFIG: Readonly<Record<string, readonly string[]>> = {
  '/bin/zsh': ['-f'],
  '/bin/csh': ['-f'],
  '/bin/tcsh': ['-f'],
  '/opt/homebrew/bin/fish': ['--no-config'],
};

/** Runs the outer command the way sshd does: `<login shell> -c <command>`. */
function runThrough(shell: string, command: string, cwd?: string): string {
  return execFileSync(shell, [...(NO_USER_CONFIG[shell] ?? []), '-c', command], {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: tmpdir(), SHELL: '/bin/sh' },
    ...(cwd ? { cwd } : {}),
  });
}

const work = realpathSync(mkdtempSync(join(tmpdir(), 'vt-quote-')));
afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe('posixQuote / octalEncode', () => {
  it('quotes single quotes the POSIX way and rejects NUL', () => {
    expect(posixQuote("a'b")).toBe(`'a'\\''b'`);
    expect(posixQuote('')).toBe("''");
    expect(() => posixQuote('a\0b')).toThrow();
  });

  it('octal-encodes UTF-8 bytes', () => {
    expect(octalEncode('A/')).toBe('\\0101\\0057');
    expect(octalEncode('é')).toBe('\\0303\\0251');
  });

  it('the outer command uses only a tiny, shell-neutral alphabet', () => {
    fc.assert(
      fc.property(
        fc.string({ unit: 'binary', maxLength: 50 }).filter((s) => !s.includes('\0')),
        (data) => {
          const command = remoteShellCommand(execScript('printf', ['%s', data]));
          expect(command).toMatch(OUTER_COMMAND_ALPHABET);
          expect(command).not.toMatch(/[!\n`;|&<>]/);
          expect(command.split("'").length).toBe(3); // exactly one quoted section
        },
      ),
    );
    expect(() => remoteShellCommand('a\0b')).toThrow();
  });
});

describe.each(SHELLS)('through %s', (shell) => {
  it('passes adversarial arguments through unchanged', () => {
    const output = runThrough(
      shell,
      remoteShellCommand(execScript('/usr/bin/printf', ['%s\\0', ...ADVERSARIAL])),
    );
    expect(output.split('\0').slice(0, -1)).toEqual(ADVERSARIAL);
  });

  it('exports environment values verbatim (git config keys with "=" travel this way)', () => {
    for (const value of ADVERSARIAL) {
      const command = remoteShellCommand(
        execScript('/usr/bin/printenv', ['GIT_CONFIG_KEY_0'], {
          env: { GIT_CONFIG_KEY_0: `filter.${value}=y.clean` },
        }),
      );
      expect(runThrough(shell, command)).toBe(`filter.${value}=y.clean\n`);
    }
    expect(() => execScript('true', [], { env: { 'A=B': 'x' } })).toThrow();
    expect(() => execScript('true', [], { env: { 'A;B': 'x' } })).toThrow();
  });

  it('runs with only the allowlisted environment when isolated (round 3 N1)', () => {
    const command = remoteShellCommand(
      execScript('/usr/bin/env', [], {
        isolateEnv: true,
        env: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: "x'y" },
      }),
    );
    const output = execFileSync(shell, ['-c', command], {
      encoding: 'utf8',
      env: {
        PATH: '/usr/bin:/bin',
        HOME: work,
        LANG: 'cs_CZ.UTF-8',
        GIT_DIR: '/elsewhere',
        GIT_SSH_COMMAND: 'evil',
        NODE_OPTIONS: '--require x',
      },
    });
    const names = output
      .trim()
      .split('\n')
      .map((line) => line.slice(0, line.indexOf('=')))
      .sort();
    // Some shells set USER/LOGNAME themselves (both allowlisted); nothing else gets through.
    expect(names.filter((name) => name !== 'USER' && name !== 'LOGNAME')).toEqual([
      'GIT_CONFIG_COUNT',
      'GIT_CONFIG_KEY_0',
      'HOME',
      'LANG',
      'PATH',
    ]);
    expect(output).toContain("GIT_CONFIG_KEY_0=x'y\n");
  });

  it('enters directories with hostile names', () => {
    const dir = join(work, `${shell.replaceAll('/', '_')} it's $(x) \`y\` "z" ; & | 🧪 -n`);
    mkdirSync(dir, { recursive: true });
    expect(runThrough(shell, remoteShellCommand(execScript('pwd', [], { cwd: dir }))).trim()).toBe(
      dir,
    );
  });

  it('random strings survive (property)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.string({ unit: 'grapheme', maxLength: 12 }).filter((s) => !s.includes('\0')),
          { maxLength: 4 },
        ),
        (args) => {
          const output = runThrough(
            shell,
            remoteShellCommand(execScript('/usr/bin/printf', ['%s\\0', 'start', ...args])),
          );
          expect(output.split('\0').slice(1, -1)).toEqual(args);
        },
      ),
      { numRuns: 15 },
    );
  });
});

describe('execScript', () => {
  it('reports missing programs and directories with markers', () => {
    let stderr = '';
    try {
      execFileSync('/bin/sh', ['-c', remoteShellCommand(execScript('no-such-program-vt', []))], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      stderr = String((error as { stderr?: string }).stderr);
      expect((error as { status?: number }).status).toBe(127);
    }
    expect(stderr).toContain(NOT_FOUND_MARKER);
    try {
      execFileSync(
        '/bin/sh',
        ['-c', remoteShellCommand(execScript('pwd', [], { cwd: '/no/such/dir' }))],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      throw new Error('expected failure');
    } catch (error) {
      expect(String((error as { stderr?: Buffer }).stderr)).toContain(NO_DIRECTORY_MARKER);
    }
    expect(() => execScript('', [])).toThrow();
  });

  it('a program name starting with a dash is not an option to command/exec', () => {
    expect(() => runThrough('/bin/sh', remoteShellCommand(execScript('-rf', [])))).toThrow();
  });
});

describe('terminalScript', () => {
  const run = (script: string, cwd = work): string =>
    execFileSync('/bin/sh', ['-c', remoteShellCommand(script)], {
      encoding: 'utf8',
      cwd,
      env: { PATH: '/usr/bin:/bin', HOME: work, SHELL: '/bin/sh' },
      input: 'pwd; echo "$COLORTERM $TERM_PROGRAM"; exit\n',
      stdio: ['pipe', 'pipe', 'pipe'],
    });

  it('starts the login shell in the requested directory', () => {
    const dir = join(work, "term it's");
    mkdirSync(dir, { recursive: true });
    const output = run(terminalScript({ cwd: dir, missingDirectoryMessage: 'gone' }));
    expect(output).toContain(`${dir}\ntruecolor vTerminal`);
  });

  it('falls back to the home folder with the (localised) message when the root is missing', () => {
    const result = execFileSync(
      '/bin/sh',
      [
        '-c',
        `${remoteShellCommand(terminalScript({ cwd: '/missing/root', missingDirectoryMessage: 'Složka „x“ chybí' }))} 2>&1`,
      ],
      {
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin', HOME: work, SHELL: '/bin/sh' },
        input: 'pwd\nexit\n',
      },
    );
    expect(result).toContain('Složka „x“ chybí');
    expect(result).toContain(work);
  });

  it('runs a saved command with the login shell in its folder (~ is the remote home)', () => {
    const dir = join(work, 'run here');
    mkdirSync(dir, { recursive: true });
    const exec = (script: string): string =>
      execFileSync('/bin/sh', ['-c', `(${remoteShellCommand(script)}) 2>&1; echo "exit=$?"`], {
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin', HOME: work, SHELL: '/bin/sh' },
        input: 'echo should-not-run\n',
      });
    const command = `echo "[$(pwd)]" 'it'"'"'s' && echo $TERM_PROGRAM`;
    const script = (folder: string): string =>
      terminalScript({
        cwd: '/workspace/root',
        missingDirectoryMessage: 'folder missing',
        tmuxSession: 'vterm-x',
        run: { command, folder },
      });
    expect(script('~')).not.toContain('tmux');
    expect(exec(script(dir))).toBe(`[${dir}] it's\nvTerminal\nexit=0\n`);
    expect(exec(script('~/run here'))).toBe(`[${dir}] it's\nvTerminal\nexit=0\n`);
    expect(exec(script('~'))).toBe(`[${work}] it's\nvTerminal\nexit=0\n`);
    // A missing folder: the message, and the command does not run anywhere else.
    expect(exec(script('/missing/folder'))).toBe('folder missing\r\nexit=1\n');
  });

  it('wraps tmux only with a safe session name and says so when tmux is missing', () => {
    expect(() =>
      terminalScript({ cwd: '/', missingDirectoryMessage: '', tmuxSession: 'a b' }),
    ).toThrow();
    const output = execFileSync(
      '/bin/sh',
      [
        '-c',
        `${remoteShellCommand(terminalScript({ cwd: work, missingDirectoryMessage: '', tmuxSession: 'vterm-x', tmuxMissingMessage: 'no tmux here' }))} 2>&1`,
      ],
      {
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin', HOME: work, SHELL: '/bin/sh' },
        input: 'exit\n',
      },
    );
    expect(output).toContain('no tmux here');
  });
});
