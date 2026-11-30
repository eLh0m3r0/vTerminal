/**
 * SPEC §4: full-screen programs render and exit cleanly. Each one runs from the system (never the
 * user's configuration: temp HOME, no rc files, no history files), must enter the alternate
 * screen, and after it quits the screen must be exactly what it was before plus the command line
 * and a fresh prompt — so leftover TUI rows, stray escape text or late terminal replies typed
 * into the shell all fail the test. The daemon's screen (what a reattaching window gets) must be
 * the same.
 *
 * On macOS `/usr/bin/nano` is a link to UW PICO 5.09, which is what the nano case runs (it reads
 * no rc file, so there is nothing to ignore).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { launchWithWorkspace, runInTerminal } from './helpers/app';
import { daemonScreen, sessionIdOf, terminalRows, terminalSize } from './helpers/terminal';

interface Tui {
  readonly name: string;
  /** Prepares files in the working directory. */
  readonly setup?: (dir: string, env: Record<string, string>) => void;
  readonly command: string;
  /** Text the running program shows. */
  readonly shows: RegExp;
  readonly quit: (page: Page) => Promise<void>;
}

const press =
  (...keys: string[]) =>
  async (page: Page) => {
    for (const key of keys) await page.keyboard.press(key);
  };

const TUIS: readonly Tui[] = [
  {
    name: 'vim',
    setup: (dir) => {
      writeFileSync(join(dir, 'notes.txt'), 'vim-buffer-line\nsecond line\n');
    },
    command: '/usr/bin/vim -u NONE -N -i NONE notes.txt',
    shows: /^vim-buffer-line\nsecond line\n~\n/m,
    quit: async (page) => {
      await page.keyboard.type(':q!');
      await page.keyboard.press('Enter');
    },
  },
  {
    name: 'less',
    setup: (dir) => {
      writeFileSync(
        join(dir, 'pager.txt'),
        Array.from({ length: 300 }, (_, i) => `less-line-${i + 1}`).join('\n'),
      );
    },
    command: '/usr/bin/less pager.txt',
    shows: /^less-line-1\nless-line-2\n/m,
    quit: press('q'),
  },
  {
    name: 'nano (UW PICO)',
    setup: (dir) => {
      writeFileSync(join(dir, 'pico.txt'), 'pico-buffer-line\n');
    },
    command: '/usr/bin/nano pico.txt',
    shows: /UW PICO[^\n]*pico\.txt[\s\S]*pico-buffer-line[\s\S]*\^X Exit/,
    quit: press('Control+X'),
  },
  {
    name: 'top',
    command: '/usr/bin/top -s 1 -o pid',
    shows: /^Processes: [\s\S]*PID +COMMAND/m,
    quit: press('q'),
  },
  {
    name: 'man',
    setup: (dir) => {
      writeFileSync(
        join(dir, 'vtpage.1'),
        '.TH VTPAGE 1\n.SH NAME\nvtpage \\- a test page\n.SH DESCRIPTION\nManual page body for the vTerminal test.\n',
      );
    },
    command: '/usr/bin/man ./vtpage.1',
    shows: /VTPAGE\(1\)[\s\S]*NAME\n +vtpage - a test page[\s\S]*Manual page body/,
    quit: press('q'),
  },
  {
    name: 'git log',
    setup: (dir, env) => {
      const repo = join(dir, 'repo');
      mkdirSync(repo);
      const git = (...args: string[]) =>
        execFileSync('/usr/bin/git', args, { cwd: repo, env: { ...env, PATH: '/usr/bin:/bin' } });
      git('init', '-q');
      for (let i = 1; i <= 3; i += 1) {
        writeFileSync(join(repo, 'file.txt'), `${i}\n`);
        git('add', 'file.txt');
        git('commit', '-q', '-m', `commit-subject-${i}`);
      }
    },
    command: 'cd repo && /usr/bin/git log; cd ..',
    shows: /^commit [0-9a-f]{40}[\s\S]*commit-subject-3[\s\S]*commit-subject-1/m,
    quit: press('q'),
  },
];

/** Environment of the programs: nothing of the user's configuration, pagers explicit. */
function isolatedEnv(home: string): Record<string, string> {
  return {
    HOME: home,
    LESSHISTFILE: '-',
    // Without F/X (git's default LESS=FRX), less uses the alternate screen even for short text.
    LESS: 'R',
    LESSKEY: '/dev/null',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_PAGER: '/usr/bin/less',
    GIT_AUTHOR_NAME: 'vTerminal Test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'vTerminal Test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
    MANPAGER: '/usr/bin/less',
    PAGER: '/usr/bin/less',
  };
}

const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

for (const tui of TUIS) {
  test(`${tui.name} uses the alternate screen and leaves the screen clean`, async () => {
    const vt = await launchWithWorkspace();
    try {
      const { page, home, project } = vt;
      const programHome = join(home, 'program-home');
      mkdirSync(programHome);
      const env = isolatedEnv(programHome);
      tui.setup?.(project, env);
      const id = await sessionIdOf(page);
      const exports = Object.entries(env)
        .map(([key, value]) => `${key}=${shellQuote(value)}`)
        .join(' ');
      // A short prompt keeps every command line on one row. `clear` also drops the scrollback:
      // the whole history is on screen from here on.
      await runInTerminal(page, `export ${exports}; PS1='tui %# '; clear`);
      await expect.poll(async () => (await terminalRows(page))[0]).toBe('tui %');
      await runInTerminal(page, 'echo prior-content-$((6*7))');
      await expect
        .poll(async () => (await terminalRows(page)).slice(1, 3))
        .toEqual(['prior-content-42', 'tui %']);
      const before = await terminalRows(page);
      const prompt = 'tui %';
      // The command line must fit on one row for the exact comparison below.
      expect(`${prompt} ${tui.command}`.length).toBeLessThan((await terminalSize(page)).cols);

      await runInTerminal(page, tui.command);
      await expect.poll(async () => (await terminalRows(page)).join('\n')).toMatch(tui.shows);
      const running = await daemonScreen(home, id);
      expect(running.buffer).toBe('alternate');
      expect((await terminalRows(page)).join('\n')).not.toContain('prior-content-42');

      await tui.quit(page);
      const expected = [...before];
      expected[2] = `${prompt} ${tui.command}`;
      expected[3] = prompt;
      await expect.poll(() => terminalRows(page)).toEqual(expected);

      // A late reply to a terminal query would now be typed at the prompt: run a command after
      // it and compare the whole screen again.
      await runInTerminal(page, 'echo after-$((6*7))');
      expected[3] = `${prompt} echo after-$((6*7))`;
      expected[4] = 'after-42';
      expected[5] = prompt;
      await expect.poll(() => terminalRows(page)).toEqual(expected);
      const after = await daemonScreen(home, id);
      expect(after.buffer).toBe('normal');
      expect(after.rows).toEqual(expected);
      expect(after.mouseTracking).toBe('none');
    } finally {
      await vt.dispose();
    }
  });
}
