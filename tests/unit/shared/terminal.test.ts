import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildTerminalEnv,
  isStrippedVariable,
  posixLocaleFor,
  type TerminalEnvOptions,
} from '@shared/terminal/env';
import { isLocalHostname, parseOsc133, parseOsc7 } from '@shared/terminal/osc';
import { shellKind, shellLaunch } from '@shared/terminal/shell';

const options: TerminalEnvOptions = {
  appVersion: '1.2.3',
  fallbackLocale: 'cs_CZ.UTF-8',
  defaults: { HOME: '/Users/x', USER: 'x', SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' },
};

describe('buildTerminalEnv', () => {
  it('strips Electron, Node, npm, Vite, internal and foreign-terminal variables', () => {
    const leaky = {
      ELECTRON_RUN_AS_NODE: '1',
      ELECTRON_NO_ATTACH_CONSOLE: '1',
      NODE_OPTIONS: '--inspect',
      NODE_ENV: 'production',
      npm_config_cache: '/x',
      npm_lifecycle_event: 'dev',
      NPM_TOKEN: 's',
      VITE_DEV_SERVER_URL: 'http://localhost',
      CHROME_DESKTOP: 'x',
      VTERM_HOME: '/tmp/h',
      _VTERM_USER_ZDOTDIR: '/z',
      ITERM_SESSION_ID: 'i',
      TERM_SESSION_ID: 't',
      LC_TERMINAL: 'iTerm2',
      LC_TERMINAL_VERSION: '3',
      KITTY_WINDOW_ID: '1',
      VSCODE_PID: '1',
      TMUX: '/tmp/tmux',
      PWD: '/old',
      OLDPWD: '/older',
      SHLVL: '3',
      _: '/usr/bin/env',
      __CFBundleIdentifier: 'com.github.Electron',
      INIT_CWD: '/x',
      PW_TEST: '1',
      PLAYWRIGHT_BROWSERS_PATH: '0',
      FORCE_COLOR: '1',
      TERM: 'dumb',
      TERM_PROGRAM: 'Apple_Terminal',
      COLORTERM: 'x',
    };
    const env = buildTerminalEnv(
      {
        ...leaky,
        KEEP_ME: 'yes',
        SSH_AUTH_SOCK: '/agent',
        HOME: '/h',
        USER: 'u',
        PATH: '/p',
        SHELL: '/bin/bash',
      },
      options,
    );
    for (const name of Object.keys(leaky)) {
      if (['TERM', 'TERM_PROGRAM', 'COLORTERM'].includes(name)) continue;
      expect(env, name).not.toHaveProperty(name);
    }
    expect(env.KEEP_ME).toBe('yes');
    expect(env.SSH_AUTH_SOCK).toBe('/agent');
    expect(env.HOME).toBe('/h');
    expect(env.SHELL).toBe('/bin/bash');
  });

  it('sets the terminal identity', () => {
    const env = buildTerminalEnv({ TERM: 'dumb' }, options);
    expect(env.TERM).toBe('xterm-256color');
    expect(env.COLORTERM).toBe('truecolor');
    expect(env.TERM_PROGRAM).toBe('vTerminal');
    expect(env.TERM_PROGRAM_VERSION).toBe('1.2.3');
  });

  it('fills missing or empty essentials from defaults', () => {
    const env = buildTerminalEnv({ HOME: '', PATH: undefined }, options);
    expect(env.HOME).toBe('/Users/x');
    expect(env.USER).toBe('x');
    expect(env.LOGNAME).toBe('x');
    expect(env.SHELL).toBe('/bin/zsh');
    expect(env.PATH).toBe('/usr/bin:/bin');
    expect(buildTerminalEnv({ USER: 'me' }, options).LOGNAME).toBe('me');
    expect(buildTerminalEnv({ LOGNAME: 'keep' }, options).LOGNAME).toBe('keep');
  });

  it('applies the UTF-8 locale fallback only when needed', () => {
    expect(buildTerminalEnv({}, options).LANG).toBe('cs_CZ.UTF-8');
    expect(buildTerminalEnv({ LANG: 'C' }, options).LANG).toBe('cs_CZ.UTF-8');
    expect(buildTerminalEnv({ LANG: 'en_GB.UTF-8' }, options).LANG).toBe('en_GB.UTF-8');
    expect(buildTerminalEnv({ LANG: 'en_GB.utf8' }, options).LANG).toBe('en_GB.utf8');
    expect(buildTerminalEnv({ LC_CTYPE: 'UTF-8' }, options).LANG).toBeUndefined();
    const explicit = buildTerminalEnv({ LC_ALL: 'C' }, options);
    expect(explicit.LC_ALL).toBe('C');
    expect(explicit.LANG).toBeUndefined();
  });

  it('isStrippedVariable', () => {
    expect(isStrippedVariable('ELECTRON_RUN_AS_NODE')).toBe(true);
    expect(isStrippedVariable('NODE_OPTIONS')).toBe(true);
    expect(isStrippedVariable('PATH')).toBe(false);
    expect(isStrippedVariable('NODEJS')).toBe(false);
    expect(isStrippedVariable('npm')).toBe(false);
  });
});

describe('posixLocaleFor', () => {
  const installed = new Set([
    'cs_CZ.UTF-8',
    'en_US.UTF-8',
    'de_DE.UTF-8',
    'de_AT.UTF-8',
    'fr_FR.ISO8859-1',
  ]);

  it('maps a full tag to an installed locale', () => {
    expect(posixLocaleFor(['cs-CZ'], installed)).toBe('cs_CZ.UTF-8');
    expect(posixLocaleFor(['xx-YY', 'de-AT'], installed)).toBe('de_AT.UTF-8');
  });

  it('maps a bare language to some installed region', () => {
    expect(posixLocaleFor(['cs'], installed)).toBe('cs_CZ.UTF-8');
    expect(posixLocaleFor(['fr'], installed)).toBe('en_US.UTF-8');
  });

  it('falls back to en_US.UTF-8', () => {
    expect(posixLocaleFor([], installed)).toBe('en_US.UTF-8');
    expect(posixLocaleFor(['sk-SK'], new Set())).toBe('en_US.UTF-8');
  });
});

describe('shellLaunch', () => {
  const dir = '/Apps/vTerminal.app/Contents/Resources/shell-integration';

  it('recognises shells by basename', () => {
    expect(shellKind('/bin/zsh')).toBe('zsh');
    expect(shellKind('/opt/homebrew/bin/fish')).toBe('fish');
    expect(shellKind('-bash')).toBe('bash');
    expect(shellKind('/bin/sh')).toBe('other');
    expect(shellKind('/usr/local/bin/zsh5')).toBe('other');
  });

  it('zsh uses ZDOTDIR and remembers an existing one', () => {
    expect(shellLaunch({ shell: '/bin/zsh', integrationDir: dir, env: {} })).toEqual({
      file: '/bin/zsh',
      args: ['-l'],
      env: { ZDOTDIR: `${dir}/zsh` },
    });
    expect(
      shellLaunch({ shell: '/bin/zsh', integrationDir: dir, env: { ZDOTDIR: '/u/z' } }).env,
    ).toEqual({
      ZDOTDIR: `${dir}/zsh`,
      _VTERM_USER_ZDOTDIR: '/u/z',
    });
  });

  it('bash is a real login shell started with our login file; nothing of ours stays', () => {
    expect(
      shellLaunch({ shell: '/bin/bash', integrationDir: "/a b/it's", env: { HOME: '/Users/me' } }),
    ).toEqual({
      file: '/bin/bash',
      args: ['-l'],
      // HOME is ours only while bash starts; our .bash_profile puts the user's back at once.
      env: { HOME: "/a b/it's/bash", _VTERM_USER_HOME: '/Users/me' },
    });
    const profile = readFileSync(
      join(__dirname, '../../../resources/shell-integration/bash/.bash_profile'),
      'utf8',
    );
    expect(profile).toContain('builtin unset _VTERM_USER_HOME');
  });

  it('bash without a HOME to put back starts plain, never with HOME in the integration folder', () => {
    for (const env of [{}, { HOME: '' }] as Record<string, string>[]) {
      expect(shellLaunch({ shell: '/bin/bash', integrationDir: dir, env })).toEqual({
        file: '/bin/bash',
        args: ['-l'],
        env: {},
      });
    }
  });

  it('fish sources the script with safe quoting', () => {
    const launch = shellLaunch({ shell: '/usr/bin/fish', integrationDir: "/a b/it's\\x", env: {} });
    expect(launch.args).toEqual([
      '-l',
      '--init-command',
      "source '/a b/it\\'s\\\\x/fish/vterm.fish'",
    ]);
  });

  it('a saved command runs through -c after the launch arguments, as one argument', () => {
    const command = `echo "it's" && ls | wc -l`;
    expect(shellLaunch({ shell: '/bin/zsh', integrationDir: dir, env: {}, command }).args).toEqual([
      '-l',
      '-i',
      '-c',
      command,
    ]);
    expect(
      shellLaunch({ shell: '/bin/bash', integrationDir: null, env: { HOME: '/h' }, command }).args,
    ).toEqual(['-l', '-i', '-c', command]);
    expect(
      shellLaunch({ shell: '/usr/bin/fish', integrationDir: dir, env: {}, command }).args,
    ).toEqual(['-l', '--init-command', `source '${dir}/fish/vterm.fish'`, '-c', command]);
    // Unknown shells: -c alone (`-l` next to `-c` is not universal, e.g. csh).
    expect(shellLaunch({ shell: '/bin/tcsh', integrationDir: dir, env: {}, command })).toEqual({
      file: '/bin/tcsh',
      args: ['-c', command],
      env: {},
    });
  });

  it('plain login shell when disabled or unsupported', () => {
    for (const shell of ['/bin/zsh', '/bin/bash', '/usr/bin/fish']) {
      expect(shellLaunch({ shell, integrationDir: null, env: {} })).toEqual({
        file: shell,
        args: ['-l'],
        env: {},
      });
    }
    expect(shellLaunch({ shell: '/bin/sh', integrationDir: dir, env: {} })).toEqual({
      file: '/bin/sh',
      args: ['-l'],
      env: {},
    });
  });
});

describe('OSC parsers', () => {
  it('parseOsc7 decodes file URLs and keeps the host', () => {
    expect(parseOsc7('file://host.local/Users/x/my%20dir')).toEqual({
      host: 'host.local',
      path: '/Users/x/my dir',
    });
    expect(parseOsc7('file:///tmp')).toEqual({ host: '', path: '/tmp' });
    expect(parseOsc7('file://h/%C3%A9')).toEqual({ host: 'h', path: '/é' });
    expect(parseOsc7('file://h/')).toEqual({ host: 'h', path: '/' });
  });

  it('isLocalHostname accepts this machine only', () => {
    const names = ['Example-MacBook.local'];
    for (const host of ['', 'localhost', 'Example-MacBook.local', 'example-macbook', 'LOCALHOST']) {
      expect(isLocalHostname(host, names), host).toBe(true);
    }
    for (const host of ['build-server', 'example-macbook.example.com.evil', 'other.local']) {
      expect(isLocalHostname(host, names), host).toBe(false);
    }
    // The name may have changed since the session started; both count.
    expect(isLocalHostname('new-name.local', ['old-name.local', 'new-name.local'])).toBe(true);
  });

  it('parseOsc7 rejects anything else', () => {
    for (const bad of [
      '',
      'http://h/x',
      'file://hostonly',
      '/plain/path',
      'file://h/%E0%A4%A',
      'file://h/a%00b',
    ]) {
      expect(parseOsc7(bad), bad).toBeNull();
    }
  });

  it('parseOsc133 marks', () => {
    expect(parseOsc133('A')).toEqual({ kind: 'prompt-start' });
    expect(parseOsc133('A;cl=m')).toEqual({ kind: 'prompt-start' });
    expect(parseOsc133('B')).toEqual({ kind: 'command-start' });
    expect(parseOsc133('C')).toEqual({ kind: 'command-executed' });
    // As fish 4 sends them itself.
    expect(parseOsc133('A;click_events=1')).toEqual({ kind: 'prompt-start' });
    expect(parseOsc133('C;cmdline_url=cd%20%2Fusr')).toEqual({ kind: 'command-executed' });
    expect(parseOsc133('D;0')).toEqual({ kind: 'command-finished', exitCode: 0 });
    expect(parseOsc133('D;130')).toEqual({ kind: 'command-finished', exitCode: 130 });
    expect(parseOsc133('D')).toEqual({ kind: 'command-finished', exitCode: null });
    expect(parseOsc133('D;')).toEqual({ kind: 'command-finished', exitCode: null });
    expect(parseOsc133('D;x')).toEqual({ kind: 'command-finished', exitCode: null });
    expect(parseOsc133('D;1.5')).toEqual({ kind: 'command-finished', exitCode: null });
    expect(parseOsc133('')).toBeNull();
    expect(parseOsc133('Z')).toBeNull();
  });
});
