/**
 * Shell integration must be invisible to the user's configuration: every shell runs once as a
 * plain login shell and once with vTerminal's integration, against the same tricky dotfiles, and
 * what the dotfiles observe (startup order, $0, ZDOTDIR, exit statuses, variables declared with
 * typeset/local, traps, options, $? in prompt hooks) must be identical. The only differences
 * allowed are the integration's own hooks and names, listed per shell below.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { Terminal } from '@xterm/headless';
import { spawn } from 'node-pty';
import { afterEach, describe, expect, it } from 'vitest';
import { buildTerminalEnv } from '@shared/terminal/env';
import { shellLaunch } from '@shared/terminal/shell';
import { waitFor } from './helpers/daemon';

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

function writeFiles(files: Readonly<Record<string, string>>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content);
  }
}

interface Scenario {
  readonly shell: string;
  readonly home: string;
  readonly env?: Readonly<Record<string, string>>;
  /** Command lines typed at the prompts, one per prompt after the first. */
  readonly commands: readonly string[];
  /** Log lines that mark a prompt (one per prompt is expected). */
  readonly promptMarker: RegExp;
  /** The last command line (default `exit`). */
  readonly exit?: string;
}

/** Runs the shell, types the commands at successive prompts, exits; returns the probe log. */
interface Run {
  readonly log: string;
  /** Everything the shell wrote to the terminal. */
  readonly output: string;
}

async function run(scenario: Scenario, integrated: boolean): Promise<Run> {
  const probe = tempDir('vtpr-');
  const log = join(probe, 'log');
  writeFileSync(log, '');
  const base = buildTerminalEnv(
    {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      HOME: scenario.home,
      USER: process.env.USER ?? 'test',
      XDG_CONFIG_HOME: join(scenario.home, '.config'),
      PROBE_LOG: log,
      ...scenario.env,
    },
    {
      appVersion: '0.0.0-test',
      fallbackLocale: 'en_US.UTF-8',
      defaults: { HOME: '/', USER: 'test', SHELL: scenario.shell, PATH: '/usr/bin:/bin' },
    },
  );
  const launch = integrated
    ? shellLaunch({ shell: scenario.shell, integrationDir, env: base })
    : { file: scenario.shell, args: ['-l'], env: {} };
  const pty = spawn(launch.file, [...launch.args], {
    cwd: scenario.home,
    cols: 100,
    rows: 30,
    env: { ...base, ...launch.env },
  });
  // A headless xterm answers terminal queries (fish waits for device attributes).
  const emulator = new Terminal({ allowProposedApi: true, cols: 100, rows: 30 });
  emulator.onData((reply) => {
    pty.write(reply);
  });
  let output = '';
  pty.onData((data) => {
    output += data;
    emulator.write(data);
  });
  const exited = new Promise<void>((resolveExit) => {
    pty.onExit(() => {
      resolveExit();
    });
  });
  cleanups.unshift(async () => {
    pty.kill('SIGKILL');
    await exited;
    emulator.dispose();
  });
  const prompts = (): number =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter((line) => scenario.promptMarker.test(line)).length;
  const lines = [...scenario.commands, scenario.exit ?? 'exit'];
  for (let index = 0; index < lines.length; index += 1) {
    await waitFor(() => prompts() > index, {
      timeoutMs: 10_000,
      what: `prompt ${index + 1} (${integrated ? 'integrated' : 'plain'}); output: ${JSON.stringify(output.slice(-500))}`,
    });
    pty.write(`${lines[index]}\r`);
  }
  await exited;
  return { log: readFileSync(log, 'utf8').replaceAll(probe, '<probe>'), output };
}

/** Runs plain and integrated; the logs must match. Returns the plain log. */
async function compare(scenario: Scenario, normalize: (log: string) => string): Promise<string> {
  return (await compareRuns(scenario, normalize)).plain.log;
}

async function compareRuns(
  scenario: Scenario,
  normalize: (log: string) => string,
): Promise<{ plain: Run; integrated: Run }> {
  const plain = await run(scenario, false);
  const integrated = await run(scenario, true);
  const difference = firstLineDifference(normalize(integrated.log), normalize(plain.log));
  expect(
    difference === null
      ? null
      : `${difference}; terminal: ${JSON.stringify(integrated.output.slice(-800))}`,
  ).toBeNull();
  return { plain, integrated };
}

/** The first line where two logs differ (readable failures), or null. */
function firstLineDifference(integrated: string, plain: string): string | null {
  const a = integrated.split('\n');
  const b = plain.split('\n');
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if (a[i] !== b[i])
      return `line ${i + 1}: integrated ${JSON.stringify(a[i])} ≠ plain ${JSON.stringify(b[i])}`;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// zsh
// ---------------------------------------------------------------------------------------------

/** One log line per startup file: what zsh shows the file while it runs. */
const zshFileProbe = (name: string): string =>
  `_s=$?; print -r -- "${name}: 0=\${0} st=$_s zd=\${ZDOTDIR-<unset>} type=\${(t)ZDOTDIR} ctx=$ZSH_EVAL_CONTEXT fs=\${(j:,:)funcstack} hist=\${HISTFILE-<unset>}" >> $PROBE_LOG\n`;

/** Logged by a precmd hook of the user at every prompt. */
const ZSH_PROMPT_PROBE = `
_probe_prompt() {
  local st=$?
  {
    print -r -- "prompt: status=$st"
    print -r -- "  vars: $(typeset -p path LOCALVAR INTVAR ASSOC 2>&1 | tr '\\n' ' ')"
    print -r -- "  zdotdir: \${ZDOTDIR-<unset>} \${(t)ZDOTDIR} hist=\${HISTFILE-<unset>}"
    print -r -- "  options: $(setopt | tr '\\n' ' ')"
    print -r -- "  traps: $(trap | tr '\\n' ' ')"
    local names=(\${(ko)parameters[(I)[A-Za-z]*]}) funcs=(\${(ko)functions}) ours=(\${(ko)parameters[(I)_vterm*]})
    local mark=$'%{\\e]133;B\\a%}'
    print -r -- "  names: \${(j: :)\${(@)names:#(precmd|preexec)_functions}}"
    funcs=(\${(@)funcs:#_vterm_*})
    # The integration's line-init hook uses zsh's own cooperative add-zle-hook-widget.
    print -r -- "  functions: \${(j: :)\${(@)\${(@)funcs:#add-zle-hook-widget}:#azhw:*}}"
    print -r -- "  precmd: \${(j: :)\${(@)precmd_functions:#_vterm_*}}"
    print -r -- "  ours: \${(j: :)\${(@)\${(@)ours:#_vterm_running}:#_vterm_prompted}}"
    print -r -- "  ps1: \${PS1//$mark/}"
  } >> $PROBE_LOG
  return $st
}
autoload -Uz add-zsh-hook
add-zsh-hook precmd _probe_prompt
`;

/**
 * The one inherent difference: the user's .zshenv is sourced by ours, so while it runs it sees
 * one more "file" level in ZSH_EVAL_CONTEXT and funcstack (all other files are read by zsh).
 */
const zshNormalize = (log: string): string =>
  log.replace(
    /^(zshenv: .*) ctx=file:file fs=([^,\s]*),\S*shell-integration\/zsh\/\.zshenv /m,
    '$1 ctx=file fs=$2 ',
  );

describe('zsh: integration is invisible to the user configuration', () => {
  it('dotfiles in $HOME: typeset/local, traps, options, $0 and exit statuses as without it', async () => {
    const home = tempDir('vtzm-');
    writeFiles({
      [join(home, '.zshenv')]: `${zshFileProbe('zshenv')}typeset -U path
path=(/opt/vt-test-bin $path /opt/vt-test-bin)
local LOCALVAR=from-zshenv
typeset -i INTVAR=6*7
typeset -A ASSOC=(k v)
trap 'print -r -- "exit trap ran" >> $PROBE_LOG' EXIT
setopt EXTENDED_GLOB
false
`,
      [join(home, '.zprofile')]: `${zshFileProbe('zprofile')}(exit 3)\n`,
      [join(home, '.zshrc')]: `${zshFileProbe('zshrc')}PS1='%# '\n${ZSH_PROMPT_PROBE}(exit 4)\n`,
      [join(home, '.zlogin')]: `${zshFileProbe('zlogin')}(exit 5)\n`,
    });
    const log = await compare(
      { shell: '/bin/zsh', home, commands: ['false', '(exit 7)'], promptMarker: /^prompt:/ },
      zshNormalize,
    );
    // The scenario really exercises what it claims.
    expect(log).toMatch(/^zshenv: 0=\/bin\/zsh /m);
    expect(log).toMatch(/^zshrc: 0=\/bin\/zsh /m);
    // typeset -U held (a local-to-a-function typeset would have lost it): one entry, still unique.
    expect(log).toContain('typeset -g -aUT PATH path=(');
    expect(/^\s+vars: .*$/m.exec(log)?.[0].match(/\/opt\/vt-test-bin/g)).toHaveLength(1);
    expect(log).toContain('LOCALVAR=from-zshenv');
    expect(log).toContain('prompt: status=5');
    expect(log).toContain('prompt: status=1');
    expect(log).toContain('prompt: status=7');
    expect(log.trimEnd().endsWith('exit trap ran')).toBe(true);
    expect(log.match(/exit trap ran/g)).toHaveLength(1);
  });

  it('ZDOTDIR from the environment and ZDOTDIR changed in .zshenv are followed as without it', async () => {
    const home = tempDir('vtzm-');
    const first = join(home, 'zd');
    const second = join(home, '.config', 'zsh');
    writeFiles({
      [join(first, '.zshenv')]: `${zshFileProbe('zshenv')}ZDOTDIR=${second}\n`,
      [join(second, '.zprofile')]: zshFileProbe('zprofile'),
      [join(second, '.zshrc')]: `${zshFileProbe('zshrc')}PS1='%# '\n${ZSH_PROMPT_PROBE}`,
      [join(second, '.zlogin')]: zshFileProbe('zlogin'),
      // Must not be read: ZDOTDIR points elsewhere.
      [join(home, '.zshrc')]: 'print -r -- "WRONG FILE" >> $PROBE_LOG\n',
    });
    const log = await compare(
      { shell: '/bin/zsh', home, env: { ZDOTDIR: first }, commands: [], promptMarker: /^prompt:/ },
      zshNormalize,
    );
    expect(log).not.toContain('WRONG FILE');
    expect(log).toContain(`fs=${second}/.zlogin`);
    expect(log).toContain(`hist=${second}/.zsh_history`);
  });

  it('a user without ZDOTDIR sees it unset, so a .zshenv that sets it only when unset works', async () => {
    const home = tempDir('vtzm-');
    const config = join(home, '.config', 'zsh');
    writeFiles({
      [join(home, '.zshenv')]:
        `${zshFileProbe('zshenv')}[[ -z "\${ZDOTDIR-}" ]] && export ZDOTDIR=${config}\n`,
      [join(config, '.zshrc')]: `${zshFileProbe('zshrc')}PS1='%# '\n${ZSH_PROMPT_PROBE}`,
    });
    const log = await compare(
      { shell: '/bin/zsh', home, commands: [], promptMarker: /^prompt:/ },
      zshNormalize,
    );
    expect(log).toContain('zshenv: 0=');
    expect(log).toMatch(/zshenv: .* zd=<unset> type= /);
    expect(log).toContain(`fs=${config}/.zshrc`);
  });

  it('FUNCTION_ARGZERO and POSIX_ARGZERO as the user’s .zshenv leaves them, $0 as zsh shows it', async () => {
    for (const choice of ['unsetopt FUNCTION_ARGZERO', 'setopt FUNCTION_ARGZERO', ':']) {
      const home = tempDir('vtza-');
      writeFiles({
        [join(home, '.zshenv')]: `${zshFileProbe('zshenv')}${choice}\n`,
        [join(home, '.zshrc')]: `${zshFileProbe('zshrc')}PS1='%# '\n${ZSH_PROMPT_PROBE}`,
      });
      const log = await compare(
        { shell: '/bin/zsh', home, commands: [], promptMarker: /^prompt:/ },
        zshNormalize,
      );
      expect(log).toMatch(/^zshenv: 0=\/bin\/zsh /m);
      const options = /^\s+options: (.*)$/m.exec(log)?.[1] ?? '';
      expect(options.includes('nofunctionargzero')).toBe(choice.startsWith('unsetopt'));
      expect(options).not.toContain('posixargzero');
    }
  });

  it('hostile options and aliases in .zshenv change nothing', async () => {
    const home = tempDir('vtzm-');
    writeFiles({
      [join(home, '.zshenv')]: `${zshFileProbe('zshenv')}setopt KSH_ARRAYS SH_WORD_SPLIT
alias source='print hijacked' builtin='print hijacked' unset='print hijacked' emulate='print hijacked'
`,
      [join(home, '.zshrc')]:
        `${zshFileProbe('zshrc')}unalias -m '*'; setopt NO_KSH_ARRAYS; PS1='%# '\n${ZSH_PROMPT_PROBE}`,
    });
    const log = await compare(
      { shell: '/bin/zsh', home, commands: ['false'], promptMarker: /^prompt:/ },
      zshNormalize,
    );
    expect(log).not.toContain('hijacked');
    expect(log).toContain('prompt: status=1');
  });

  it('the integration still reports cwd and prompt marks with such a configuration', async () => {
    const home = tempDir('vtzm-');
    writeFiles({
      [join(home, '.zshenv')]: 'setopt KSH_ARRAYS NO_UNSET SH_WORD_SPLIT ERR_RETURN\n',
      [join(home, '.zshrc')]: "PS1='%# '\nprecmd() { print -n }\n",
    });
    const base = buildTerminalEnv(
      { PATH: '/usr/bin:/bin', HOME: home, USER: 'test' },
      {
        appVersion: '0',
        fallbackLocale: 'en_US.UTF-8',
        defaults: { HOME: '/', USER: 'test', SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' },
      },
    );
    const launch = shellLaunch({ shell: '/bin/zsh', integrationDir, env: base });
    const pty = spawn(launch.file, [...launch.args], {
      cwd: home,
      cols: 80,
      rows: 24,
      env: { ...base, ...launch.env },
    });
    let output = '';
    pty.onData((data) => {
      output += data;
    });
    const exited = new Promise<void>((r) => pty.onExit(() => r()));
    cleanups.unshift(async () => {
      pty.kill('SIGKILL');
      await exited;
    });
    await waitFor(() => output.includes('\x1b]133;A\x07'), { timeoutMs: 10_000 });
    expect(output).toContain(`\x1b]7;file://`);
    output = '';
    pty.write('false\r');
    await waitFor(
      () => /\x1b\]133;C\x07[\s\S]*\x1b\]133;D;1\x07[\s\S]*\x1b\]133;A\x07/.test(output),
      {
        timeoutMs: 10_000,
      },
    );
    expect(output.match(/\x1b\]133;A\x07/g)).toHaveLength(1);
  });
});

/** An integrated zsh in a pty: everything it printed so far, and a way to type. */
function integratedZsh(home: string): { output: () => string; type: (text: string) => void } {
  const base = buildTerminalEnv(
    { PATH: '/usr/bin:/bin', HOME: home, USER: 'test' },
    {
      appVersion: '0',
      fallbackLocale: 'en_US.UTF-8',
      defaults: { HOME: '/', USER: 'test', SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' },
    },
  );
  const launch = shellLaunch({ shell: '/bin/zsh', integrationDir, env: base });
  const pty = spawn(launch.file, [...launch.args], {
    cwd: home,
    cols: 80,
    rows: 24,
    env: { ...base, ...launch.env },
  });
  let output = '';
  pty.onData((data) => {
    output += data;
  });
  const exited = new Promise<void>((r) => pty.onExit(() => r()));
  cleanups.unshift(async () => {
    pty.kill('SIGKILL');
    await exited;
  });
  return {
    output: () => output,
    type: (text) => {
      pty.write(text);
    },
  };
}

const MARK = { A: '\x1b]133;A\x07', B: '\x1b]133;B\x07', C: '\x1b]133;C\x07' } as const;

describe('zsh: configurations that used to defeat the integration (review round 2)', () => {
  it('a .zshrc that assigns precmd_functions=(…) / preexec_functions=(…) keeps its hooks and ours', async () => {
    const home = tempDir('vtzr-');
    writeFiles({
      [join(home, '.zshrc')]: `PS1='%# '
mine_precmd() { print -rn -- "<user-precmd>" }
mine_preexec() { print -rn -- "<user-preexec>" }
precmd_functions=(mine_precmd)
preexec_functions=(mine_preexec)
`,
    });
    const zsh = integratedZsh(home);
    await waitFor(() => zsh.output().includes('<user-precmd>'), { timeoutMs: 10_000 });
    zsh.type('echo one\r');
    await waitFor(() => zsh.output().split('<user-precmd>').length > 2, { timeoutMs: 10_000 });
    const second = zsh.output().slice(zsh.output().indexOf('<user-preexec>'));
    // From the second prompt on every mark is there, after the user's own hooks.
    expect(second).toMatch(
      /<user-preexec>[\s\S]*\x1b\]133;C\x07[\s\S]*one[\s\S]*<user-precmd>[\s\S]*\x1b\]133;D;0\x07[\s\S]*\x1b\]133;A\x07/,
    );
    expect(second.indexOf(MARK.B)).toBeGreaterThan(second.indexOf(MARK.A));
    // The cwd was reported already at the first prompt.
    expect(zsh.output().slice(0, zsh.output().indexOf('<user-preexec>'))).toContain(
      '\x1b]7;file://',
    );
    zsh.type('print -r -- "lists:${(j:,:)precmd_functions}|${(j:,:)preexec_functions}"\r');
    await waitFor(() => /lists:mine\S+\|\S+/.test(zsh.output()), { timeoutMs: 10_000 });
    expect(/lists:(mine\S+)\|(\S+)/.exec(zsh.output())?.slice(1)).toEqual([
      'mine_precmd,_vterm_precmd',
      'mine_preexec,_vterm_preexec',
    ]);
  });

  it('the hooks are invisible to TRAPZERR, ERR_EXIT, $? and $pipestatus (review round 3)', async () => {
    const home = tempDir('vtze-');
    writeFiles({
      [join(home, '.zshrc')]: `PS1='[%?] %# '
TRAPZERR() { print -rn -- "<zerr>" }
late_precmd() { print -rn -- "<late:$?:\${(j:,:)pipestatus}>" }
setopt err_exit
`,
    });
    const zsh = integratedZsh(home);
    await waitFor(() => zsh.output().includes(MARK.B), { timeoutMs: 10_000 });
    // A hook registered after ours sees the command's status and pipe statuses.
    zsh.type('precmd_functions+=(late_precmd)\r');
    await waitFor(() => zsh.output().includes('<late:'), { timeoutMs: 10_000 });
    const before = zsh.output().length;
    // A failing pipeline exempt from errexit (!): one ZERR from the command, none from hooks,
    // and the shell lives on.
    zsh.type('! true | true\r');
    await waitFor(() => zsh.output().slice(before).includes('<late:'), { timeoutMs: 10_000 });
    const after = zsh.output().slice(before);
    expect(after).toContain('<late:1:0,0>');
    expect(after).toContain('[1] ');
    expect(after.split('<zerr>').length - 1).toBe(0);
    zsh.type('print -r -- alive-$((6*7))\r');
    await waitFor(() => zsh.output().includes('alive-42'), { timeoutMs: 10_000 });
  });

  it('the prompt hooks fork nothing: well under a millisecond in a long non-ASCII folder', () => {
    const dir = tempDir('vtzf-');
    const deep = join(
      dir,
      'příliš',
      'žluťoučký',
      'kůň',
      'úpěl',
      'ďábelské',
      'ódy',
      'a',
      'ještě',
      'víc',
    );
    mkdirSync(deep, { recursive: true });
    const script = `zmodload zsh/datetime
emulate zsh -c "source \${1:q}"
cd \${2:q}
_vterm_precmd >/dev/null
t=$EPOCHREALTIME
for i in {1..200}; do _vterm_precmd >/dev/null; done
print -r -- $(( (EPOCHREALTIME - t) * 1000 / 200 ))
_vterm_osc7`;
    const out = execFileSync(
      '/bin/zsh',
      ['-f', '-c', script, 'zsh', join(integrationDir, 'zsh', 'vterm-integration.zsh'), deep],
      { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' } },
    );
    const [ms, osc7] = out.split('\n');
    // Was ~24 ms (a command substitution per encoded byte).
    expect(Number(ms)).toBeLessThan(3);
    const path = decodeURIComponent(/file:\/\/[^/]*(\/.*)\x07/.exec(osc7 ?? '')?.[1] ?? '');
    expect(path).toBe(deep);
  });

  it('a prompt theme that rebuilds PS1 in its own precmd (powerlevel10k style) still gets 133;B on the first prompt', async () => {
    const home = tempDir('vtzp-');
    writeFiles({
      // Like powerlevel10k: registered in .zshrc (after our first-prompt hook), PS1 rebuilt whole.
      [join(home, '.zshrc')]: `autoload -Uz add-zsh-hook
_theme_precmd() { PS1="theme> " }
add-zsh-hook precmd _theme_precmd
`,
    });
    const zsh = integratedZsh(home);
    await waitFor(() => zsh.output().includes(MARK.B), { timeoutMs: 10_000 });
    const first = zsh.output();
    const a = first.indexOf(MARK.A);
    expect(a).toBeGreaterThanOrEqual(0);
    // A, the prompt as drawn, then B: the mark ends the prompt.
    expect(first.slice(a)).toMatch(/\x1b\]133;A\x07[\s\S]*theme> [\s\S]*\x1b\]133;B\x07/);
    expect(first.split(MARK.B)).toHaveLength(2);
    zsh.type('true\r');
    await waitFor(() => zsh.output().split(MARK.B).length > 2, { timeoutMs: 10_000 });
    expect(zsh.output().split(MARK.B)).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------------------------
// bash
// ---------------------------------------------------------------------------------------------

/**
 * A login profile with the usual hazards: `set -u`, an EXIT trap, a prompt command added to
 * PROMPT_COMMAND (as history and prompt tools do), $? shown in PS1. `extra` goes at the end.
 */
const BASH_PROFILE = (extra = '', separator = '\n'): string => `set -u
echo "profile: 0=$0 src=\${BASH_SOURCE[0]} login=$(shopt -q login_shell && echo yes)" >> "$PROBE_LOG"
LOCALVAR=from-profile
declare -i INTVAR=6*7
trap 'echo "exit trap ran" >> "$PROBE_LOG"' EXIT
__probe_pc() {
  local st=$? last=$_
  {
    echo "prompt: status=$st last=$last"
    echo "  vars: $(declare -p LOCALVAR INTVAR | tr '\\n' ' ')"
    echo "  options: $(set -o | tr -s ' \\t' ' ' | tr '\\n' ',')"
    echo "  shopt: $(shopt | tr -s ' \\t' ' ' | tr '\\n' ',')"
    echo "  traps: $(trap -p | grep -v -e DEBUG | tr '\\n' ' ')"
    echo "  names: $(compgen -v | grep -v -e '^__vterm_' -e '^BASH_' -e '^_$' -e '^PROMPT_COMMAND$' -e '^PS0$' -e '^COLUMNS$' -e '^LINES$' | tr '\\n' ' ')"
    echo "  functions: $(declare -F | grep -v ' __vterm_' | tr '\\n' ' ')"
    echo "  env: $(env | cut -d= -f1 | grep -i vterm | tr '\\n' ' ')"
  } >> "$PROBE_LOG"
  # (A failing prompt command would end a shell with errexit.)
  case $- in *e*) return 0 ;; esac
  return $st
}
__probe_ps1() {
  echo "ps1: status=$1" >> "$PROBE_LOG"
}
probe_nl=$'\\n'
PROMPT_COMMAND="\${PROMPT_COMMAND:+$PROMPT_COMMAND${separator === '\n' ? '$probe_nl' : '; '}}__probe_pc${separator === ';' ? ';' : ''}"
PS1='$(__probe_ps1 $?)\\$ '
false
${extra}
`;

/** macOS's bash 3.2 and a current one (Homebrew), where installed. */
const BASHES = ['/bin/bash', '/opt/homebrew/bin/bash'].filter((path) => existsSync(path));

/** bash 4.4+ (PS0 instead of the DEBUG trap). */
const hasPs0 = (bash: string): boolean => {
  const [major = 0, minor = 0] = execFileSync(
    bash,
    ['-c', 'echo "${BASH_VERSINFO[0]} ${BASH_VERSINFO[1]}"'],
    {
      encoding: 'utf8',
    },
  )
    .trim()
    .split(' ')
    .map(Number);
  return major > 4 || (major === 4 && minor >= 4);
};

/** bash 4.0+ sets READLINE_LINE while a `bind -x` widget runs (bash 3.2 does not). */
const hasReadlineLine = (bash: string): boolean =>
  execFileSync(bash, ['-c', 'echo "${BASH_VERSINFO[0]}"'], { encoding: 'utf8' }).trim() >= '4';

/** OSC 133 marks the integration wrote, in order (`A`, `C`, `D;1`, …). */
const marks = (output: string): string[] =>
  [...output.matchAll(/\x1b\]133;([ACD](?:;-?\d+)?)\x07/g)].map((match) => match[1] ?? '');

for (const bash of BASHES) {
  describe(`bash (${bash}): integration is invisible to the user configuration`, () => {
    for (const [name, separator] of [
      ['newline-separated', '\n'],
      ['ending in ";"', ';'],
    ] as const) {
      it(`a login shell; $?, $_ and PS1 for a PROMPT_COMMAND ${name}; traps, options as without it`, async () => {
        const home = tempDir('vtbm-');
        writeFiles({
          [join(home, '.bash_profile')]: BASH_PROFILE('', separator),
          [join(home, '.bash_logout')]: 'echo "bash_logout ran" >> "$PROBE_LOG"\n',
        });
        const { plain, integrated } = await compareRuns(
          {
            shell: bash,
            home,
            commands: ['false', '(exit 7)', 'mkdir -p d && cd $_ && true', 'cd ..'],
            promptMarker: /^prompt:/,
            exit: 'logout',
          },
          (text) => text,
        );
        expect(plain.log).toContain('login=yes');
        expect(plain.log.match(/^prompt: status=\d+/gm)).toEqual([
          'prompt: status=1',
          'prompt: status=1',
          'prompt: status=7',
          'prompt: status=0',
          'prompt: status=0',
        ]);
        expect(plain.log).toMatch(/bash_logout ran\nexit trap ran\n$/);
        // And the integration did its work. (bash 3.2 runs no DEBUG trap for a command line
        // that is only a subshell: no marks for it, rather than wrong ones.)
        expect(marks(integrated.output), JSON.stringify(integrated.output)).toEqual([
          'A',
          'C',
          'D;1',
          'A',
          ...(hasPs0(bash) ? ['C', 'D;7'] : []),
          'A',
          'C',
          'D;0',
          'A',
          'C',
          'D;0',
          'A',
          'C',
        ]);
      });
    }

    it('survives set -e, set -u and pipefail in the profile; a failing command keeps its status', async () => {
      const home = tempDir('vtbm-');
      writeFiles({
        [join(home, '.bash_profile')]: BASH_PROFILE('set -e -u -o pipefail'),
      });
      const { integrated } = await compareRuns(
        {
          shell: bash,
          home,
          commands: ['true | true', '! true', 'true'],
          promptMarker: /^prompt:/,
        },
        (text) => text,
      );
      expect(marks(integrated.output), JSON.stringify(integrated.output)).toContain('D;1');
    });

    it('an existing DEBUG trap keeps working, $_ and BASH_COMMAND unchanged for it', async () => {
      const home = tempDir('vtbm-');
      const trap = `trap '[[ $BASH_COMMAND == *__* ]] || echo "debug: cmd=$BASH_COMMAND last=$_" >> "$PROBE_LOG"' DEBUG`;
      writeFiles({ [join(home, '.bash_profile')]: BASH_PROFILE(trap) });
      const { integrated } = await compareRuns(
        {
          shell: bash,
          home,
          commands: ['echo one two', 'false'],
          promptMarker: /^prompt:/,
        },
        (text) => text,
      );
      expect(marks(integrated.output), JSON.stringify(integrated.output)).toEqual([
        'A',
        'C',
        'D;0',
        'A',
        'C',
        'D;1',
        'A',
        'C',
      ]);
    });

    it('joins bash-preexec (as starship and atuin use it) instead of fighting it', async () => {
      const home = tempDir('vtbm-');
      // The essentials of bash-preexec: hook arrays run from PROMPT_COMMAND and the DEBUG trap.
      const preexec = `bash_preexec_imported=defined
precmd_functions=(); preexec_functions=()
__bp_ready=
__bp_precmd_invoke_cmd() { local s=$? f; __bp_ready=; for f in \${precmd_functions[@]+"\${precmd_functions[@]}"}; do (exit $s); "$f"; done; }
__bp_interactive_mode() { __bp_ready=1; }
__bp_preexec_invoke_exec() { [[ -n $__bp_ready ]] || return 0; [[ $BASH_COMMAND == __bp_* ]] && return 0; __bp_ready=; local f; for f in \${preexec_functions[@]+"\${preexec_functions[@]}"}; do "$f" "$BASH_COMMAND"; done; }
PROMPT_COMMAND="__bp_precmd_invoke_cmd$probe_nl$PROMPT_COMMAND\${probe_nl}__bp_interactive_mode"
trap '__bp_preexec_invoke_exec "$_"' DEBUG
probe_pre() { echo "user preexec: $1" >> "$PROBE_LOG"; }
preexec_functions+=(probe_pre)`;
      writeFiles({ [join(home, '.bash_profile')]: BASH_PROFILE(preexec) });
      const { plain, integrated } = await compareRuns(
        { shell: bash, home, commands: ['echo hi', 'false'], promptMarker: /^prompt:/ },
        (text) => text,
      );
      expect(plain.log).toContain('user preexec: echo hi');
      expect(marks(integrated.output), JSON.stringify(integrated.output)).toEqual([
        'A',
        'C',
        'D;0',
        'A',
        'C',
        'D;1',
        'A',
        'C',
      ]);
    });

    it('keeps PS1 stable over 50 prompts and reports non-ASCII, space and quote cwds exactly', async () => {
      const home = tempDir('vtbm-');
      const odd = join(home, `ěš č 'q" $x`);
      mkdirSync(odd);
      writeFiles({ [join(home, '.bash_profile')]: BASH_PROFILE('PS1="\\w \\$ "') });
      // printf's last argument is the same with and without integration ($_ is compared).
      const length = `printf '%s\\n' "PS1 length \${#PS1}" x`;
      const commands = [length, ...Array.from({ length: 50 }, () => 'true'), length];
      commands.push(`cd ${JSON.stringify(odd).replace(/\$/g, '\\$')}`);
      const { integrated } = await compareRuns(
        { shell: bash, home, commands, promptMarker: /^prompt:/ },
        (text) => text,
      );
      const lengths = new Set(
        [...integrated.output.matchAll(/PS1 length (\d+)/g)].map((match) => match[1]),
      );
      expect(lengths.size).toBe(1);
      const reported = [...integrated.output.matchAll(/\x1b\]7;file:\/\/[^/]*([^\x07]*)\x07/g)].map(
        (match) => decodeURIComponent(match[1] ?? ''),
      );
      expect(reported).toContain(odd);
      // The prompt itself does not grow either.
      const prompts = [...integrated.output.matchAll(/133;B/g)];
      expect(prompts.length).toBeGreaterThan(50);
    });

    it('without a .bash_profile, .profile is read (once, at top level)', async () => {
      const home = tempDir('vtbm-');
      writeFiles({ [join(home, '.profile')]: BASH_PROFILE('for x in a b; do break; done') });
      const { plain } = await compareRuns(
        { shell: bash, home, commands: [], promptMarker: /^prompt:/ },
        (text) => text,
      );
      expect(plain.log.match(/^profile:/gm)).toHaveLength(1);
    });

    it('nothing of the integration stays in the environment of any child process', async () => {
      const home = tempDir('vtbm-');
      // Also when the login file exports a PROMPT_COMMAND of its own.
      writeFiles({
        [join(home, '.bash_profile')]: BASH_PROFILE("export PROMPT_COMMAND='__probe_pc'"),
      });
      // Names of exported variables and functions, as a child bash, sh and perl see them.
      const names = [
        `bash -c 'env | cut -d= -f1; declare -Fx'`,
        `sh -c 'env | cut -d= -f1'`,
        `perl -e 'print join("\\n", keys %ENV), "\\n"'`,
      ].join('; ');
      const { integrated } = await compareRuns(
        {
          shell: bash,
          home,
          commands: [
            `echo "child-env: $( (${names}) | grep -ci -e vterm -e __vt)" >> "$PROBE_LOG"`,
            `echo "home: $HOME histfile: $HISTFILE" >> "$PROBE_LOG"`,
          ],
          promptMarker: /^prompt:/,
        },
        (text) => text,
      );
      expect(integrated.log).toContain('child-env: 0');
      expect(integrated.log).toContain(`home: ${home} histfile: ${home}/.bash_history`);
    });

    it('a login file that assigns PROMPT_COMMAND (history -a, git-prompt) keeps the marks', async () => {
      const home = tempDir('vtbm-');
      // Replaces PROMPT_COMMAND outright, as `export PROMPT_COMMAND='history -a'` does.
      writeFiles({
        [join(home, '.bash_profile')]: BASH_PROFILE("export PROMPT_COMMAND='__probe_pc'"),
      });
      const { integrated } = await compareRuns(
        { shell: bash, home, commands: ['false', 'true'], promptMarker: /^prompt:/ },
        (text) => text,
      );
      expect(marks(integrated.output), JSON.stringify(integrated.output)).toEqual([
        'A',
        'C',
        'D;1',
        'A',
        'C',
        'D;0',
        'A',
        'C',
      ]);
    });

    it('a prompt framework that rebuilds PS1 at every prompt (starship) keeps the end-of-prompt mark', async () => {
      const home = tempDir('vtbm-');
      const framework = `__fake_ship() { PS1='$(__probe_ps1 $?)\\\\$ '; }
PROMPT_COMMAND="__fake_ship;$PROMPT_COMMAND"`;
      writeFiles({ [join(home, '.bash_profile')]: BASH_PROFILE(framework) });
      const { integrated } = await compareRuns(
        { shell: bash, home, commands: ['true', 'false'], promptMarker: /^prompt:/ },
        (text) => text,
      );
      // Every prompt, the first one included, ends with B.
      const prompts = integrated.log.match(/^prompt:/gm)?.length ?? 0;
      expect([...integrated.output.matchAll(/\x1b\]133;B\x07/g)]).toHaveLength(prompts);
    });

    it.skipIf(!hasPs0(bash) && !hasReadlineLine(bash))(
      'a bind -x widget is no command line: no C mark before the real one',
      async () => {
        const home = tempDir('vtbm-');
        const widget = `bind -x '"\\C-t": echo widget-ran >> "$PROBE_LOG"'`;
        writeFiles({ [join(home, '.bash_profile')]: BASH_PROFILE(widget) });
        const { integrated } = await compareRuns(
          { shell: bash, home, commands: ['\x14true'], promptMarker: /^prompt:/ },
          (text) => text,
        );
        expect(integrated.log).toContain('widget-ran');
        expect(marks(integrated.output)).toEqual(['A', 'C', 'D;0', 'A', 'C']);
      },
    );
  });
}

// ---------------------------------------------------------------------------------------------
// fish
// ---------------------------------------------------------------------------------------------

const fish = ['/opt/homebrew/bin/fish', '/usr/local/bin/fish'].find((path) => existsSync(path));

// Skipped only where fish is not installed (it is not part of macOS); on this project's build
// machine it is installed, so the fish integration is verified.
describe.skipIf(fish === undefined)(
  'fish: integration is invisible to the user configuration',
  () => {
    it('$status in the prompt and in postexec handlers, variables and functions as without it', async () => {
      const home = tempDir('vtfm-');
      writeFiles({
        [join(home, '.config', 'fish', 'config.fish')]: `set -g LOCALVAR from-config
function fish_greeting; end
function __probe_post --on-event fish_postexec
    echo "postexec: status=$status" >> $PROBE_LOG
end
function fish_prompt
    set -l st $status
    echo "prompt: status=$st" >> $PROBE_LOG
    echo "  names: "(set -n | string match -v -r '^(__vterm_|_$|history$|CMD_DURATION$|status$|pipestatus$|fish_pid$|COLUMNS$|LINES$|fish_kill_signal$|PWD$|SHLVL$)' | string join ' ') >> $PROBE_LOG
    echo "  functions: "(functions -n | string match -v -r '^__vterm_' | string join ' ') >> $PROBE_LOG
    echo -n '> '
end
`,
      });
      const log = await compare(
        {
          shell: fish as string,
          home,
          commands: ['false', 'true', 'cd /usr', 'false'],
          promptMarker: /^prompt:/,
        },
        (text) => text,
      );
      expect(log.match(/^prompt: status=\d+$/gm)).toEqual([
        'prompt: status=0',
        'prompt: status=1',
        'prompt: status=0',
        'prompt: status=0',
        'prompt: status=1',
      ]);
    });

    // fish 4 marks prompts and reports the directory itself; with its `mark-prompt` feature off
    // (or before fish 4) the integration does it.
    for (const features of ['', 'no-mark-prompt']) {
      it(`every mark and directory report exactly once (fish_features=${features || 'default'})`, async () => {
        const home = tempDir('vtfm-');
        writeFiles({
          [join(home, '.config', 'fish', 'config.fish')]: `function fish_greeting; end
function __probe_prompt --on-event fish_prompt
    echo "prompt:" >> $PROBE_LOG
end
`,
        });
        const { plain, integrated } = await compareRuns(
          {
            shell: fish as string,
            home,
            env: features === '' ? {} : { fish_features: features },
            commands: ['false', 'cd /usr', 'true'],
            promptMarker: /^prompt:/,
          },
          (text) => text,
        );
        const directories = (output: string): string[] =>
          [...output.matchAll(/\x1b\]7;file:\/\/[^/]*([^\x07]*)\x07/g)].map(
            (match) => match[1] ?? '',
          );
        const marks = (output: string): string[] =>
          [...output.matchAll(/\x1b\]133;([ACD])/g)].map((match) => match[1] ?? '');
        // The directory reports are fish's own (it reports at every prompt as well).
        expect(directories(integrated.output)).toEqual(directories(plain.output));
        expect(directories(integrated.output)).toContain('/usr');
        // Each mark once: three commands, the exit command started.
        const once = ['A', 'C', 'D', 'A', 'C', 'D', 'A', 'C', 'D', 'A', 'C'];
        if (features === '') {
          // fish's own marks only (it also ends the exit command with D).
          expect(marks(integrated.output)).toEqual(marks(plain.output));
          expect(marks(plain.output).slice(0, once.length)).toEqual(once);
        } else {
          expect(marks(plain.output)).toEqual([]);
          expect(marks(integrated.output)).toEqual(once);
        }
      });
    }
  },
);
