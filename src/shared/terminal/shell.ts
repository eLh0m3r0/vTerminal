/**
 * How to launch the user's login shell, optionally with vTerminal's shell integration
 * (OSC 7 cwd + OSC 133 prompt marks). Integration is injected without touching dotfiles:
 *
 * - zsh:  ZDOTDIR points at our directory; its .zshenv restores the user's ZDOTDIR (or unsets
 *         it), sources the user's .zshenv at top level and loads hooks that register at the first
 *         prompt. zsh then reads every other startup file itself, as without integration.
 * - bash: a real login shell (`-l`) started with HOME at our directory: bash reads /etc/profile
 *         and our .bash_profile, which restores HOME (and HISTFILE), reads the user's own login
 *         file as bash would and installs the hooks after it. Nothing of ours stays exported.
 * - fish: `-l --init-command 'source …'`, which runs after the user's config.
 * - anything else: plain `-l`, no integration (cwd falls back to a process lookup).
 *
 * With `command` (a saved command, SPEC §4.2) the same shell runs that text instead of an
 * interactive session — `-l -i -c <command>` for zsh and bash, so the login files and the rc
 * file are read as in a terminal (aliases, functions, PATH), `-l -c` for fish (it reads its
 * config either way), `-c` for any other shell (`-l` is not universal next to `-c`). The text
 * is one argument: it reaches the shell exactly as written. The shell, and the session, end
 * with the command.
 */
export type ShellKind = 'zsh' | 'bash' | 'fish' | 'other';

export function shellKind(shellPath: string): ShellKind {
  const name = shellPath.slice(shellPath.lastIndexOf('/') + 1).replace(/^-/, '');
  if (name === 'zsh' || name === 'bash' || name === 'fish') return name;
  return 'other';
}

export interface ShellLaunch {
  readonly file: string;
  readonly args: readonly string[];
  /** Variables to add to the terminal environment. */
  readonly env: Readonly<Record<string, string>>;
}

function fishQuote(text: string): string {
  return `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

export interface ShellLaunchOptions {
  readonly shell: string;
  /** Directory containing zsh/, bash/ and fish/ integration scripts; null disables integration. */
  readonly integrationDir: string | null;
  /** The environment the shell will start from (to pick up an existing ZDOTDIR). */
  readonly env: Readonly<Record<string, string>>;
  /** Shell text to run instead of an interactive session. */
  readonly command?: string;
}

/** The arguments that run `command` in a shell of `kind`, after its launch arguments. */
function withCommand(
  launch: ShellLaunch,
  kind: ShellKind,
  command: string | undefined,
): ShellLaunch {
  if (command === undefined) return launch;
  switch (kind) {
    case 'zsh':
    case 'bash':
      return { ...launch, args: [...launch.args, '-i', '-c', command] };
    case 'fish':
      return { ...launch, args: [...launch.args, '-c', command] };
    case 'other':
      return { ...launch, args: ['-c', command] };
  }
}

export function shellLaunch(options: ShellLaunchOptions): ShellLaunch {
  return withCommand(interactiveLaunch(options), shellKind(options.shell), options.command);
}

function interactiveLaunch({ shell, integrationDir, env }: ShellLaunchOptions): ShellLaunch {
  const kind = shellKind(shell);
  if (integrationDir === null || kind === 'other') return { file: shell, args: ['-l'], env: {} };
  switch (kind) {
    case 'zsh': {
      const extra: Record<string, string> = { ZDOTDIR: `${integrationDir}/zsh` };
      if (env.ZDOTDIR !== undefined) extra._VTERM_USER_ZDOTDIR = env.ZDOTDIR;
      return { file: shell, args: ['-l'], env: extra };
    }
    case 'bash':
      // Without a HOME to put back there is nothing to return to: plain bash, no integration.
      if (!env.HOME) return { file: shell, args: ['-l'], env: {} };
      // A real login shell whose HOME is the integration folder for its start only: bash reads
      // our .bash_profile there, which puts HOME back, reads the user's own login file and
      // installs the integration after it (resources/shell-integration/bash/.bash_profile).
      return {
        file: shell,
        args: ['-l'],
        env: {
          HOME: `${integrationDir}/bash`,
          _VTERM_USER_HOME: env.HOME,
        },
      };
    case 'fish':
      return {
        file: shell,
        args: ['-l', '--init-command', `source ${fishQuote(`${integrationDir}/fish/vterm.fish`)}`],
        env: {},
      };
  }
}
