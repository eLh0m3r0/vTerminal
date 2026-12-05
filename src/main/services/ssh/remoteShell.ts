/**
 * Remote command construction. `ssh host <command>` hands <command> to the remote user's login
 * shell (`$SHELL -c`), which may be sh, bash, zsh, fish, csh or tcsh — each with different
 * quoting rules. So user-controlled data (paths, arguments, messages) is never placed in that
 * outer string directly:
 *
 *   1. A POSIX sh script is built with strict single-quote quoting (`posixQuote`).
 *   2. The script is octal-encoded (`\0ooo` per byte) and decoded on the remote by
 *      `/bin/sh` with `printf %b`. The outer command therefore contains only a fixed ASCII
 *      template plus `\` and digits, which every one of those shells passes through unchanged
 *      inside single quotes (no `'`, no `!` for csh history, no newline, and no `\\`/`\'` pair
 *      that fish would interpret).
 */
import { ISOLATED_ENV_NAMES } from '@shared/host/types';

/** Quotes one word for a POSIX shell: `'…'` with embedded quotes as `'\''`. */
export function posixQuote(word: string): string {
  if (word.includes('\0')) throw new Error('NUL bytes cannot be passed to a remote command');
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/** Octal escapes understood by POSIX `printf %b` (`\0ooo`), one per UTF-8 byte. */
export function octalEncode(text: string): string {
  let out = '';
  for (const byte of new TextEncoder().encode(text))
    out += `\\0${byte.toString(8).padStart(3, '0')}`;
  return out;
}

/**
 * The string passed to `ssh host -- <string>`: runs `script` with /bin/sh on the remote,
 * whatever the user's login shell is.
 */
export function remoteShellCommand(script: string): string {
  if (script.includes('\0')) throw new Error('NUL bytes cannot be passed to a remote command');
  return `exec /bin/sh -c 'eval "$(printf %b "${octalEncode(script)}")"'`;
}

/** Characters allowed in the outer command produced by {@link remoteShellCommand}. */
export const OUTER_COMMAND_ALPHABET = /^[A-Za-z0-9 /'"$()%\\-]*$/;

export interface ExecScriptOptions {
  readonly cwd?: string;
  /** Exported before the program runs (values are single-quoted, never interpreted). */
  readonly env?: Readonly<Record<string, string>>;
  /** Run with only the allowlisted part of the login environment (`env -i`), plus `env`. */
  readonly isolateEnv?: boolean;
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Additional directories searched for programs on the remote: non-interactive ssh sessions get a
 * minimal PATH, while tools like git and rg often live in these.
 */
const EXTRA_PATH =
  '/usr/local/bin:/opt/homebrew/bin:/opt/local/bin:/snap/bin:$HOME/.local/bin:$HOME/bin:$HOME/.cargo/bin';

/** Markers printed when the program / working directory does not exist (→ `not-found`). */
export const NOT_FOUND_MARKER = 'vterminal: command not found';
export const NO_DIRECTORY_MARKER = 'vterminal: directory not found';

/** Script that runs `file args…` directly (no shell interpretation of the arguments). */
export function execScript(
  file: string,
  args: readonly string[],
  options: ExecScriptOptions = {},
): string {
  if (file === '') throw new Error('empty program name');
  const lines = [`PATH="$PATH:${EXTRA_PATH}"; export PATH`];
  const assignments: string[] = [];
  for (const [name, value] of Object.entries(options.env ?? {})) {
    if (!ENV_NAME.test(name)) throw new Error(`invalid environment variable name ${name}`);
    if (options.isolateEnv) assignments.push(`${name}=${posixQuote(value)}`);
    else lines.push(`${name}=${posixQuote(value)}; export ${name}`);
  }
  if (options.cwd !== undefined)
    lines.push(
      `cd -- ${posixQuote(options.cwd)} 2>/dev/null || { printf '%s\\n' ${posixQuote(NO_DIRECTORY_MARKER)} >&2; exit 127; }`,
    );
  // `env -i`: only the allowlisted variables that are set (`${V+"V=$V"}`), then ours.
  const isolated = options.isolateEnv
    ? [
        'env',
        '-i',
        ...[...ISOLATED_ENV_NAMES, 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES'].map(
          (name) => `\${${name}+"${name}=$${name}"}`,
        ),
        ...assignments,
      ].join(' ') + ' '
    : '';
  lines.push(
    `if ! command -v -- ${posixQuote(file)} >/dev/null 2>&1; then printf '%s\\n' ${posixQuote(NOT_FOUND_MARKER)} >&2; exit 127; fi`,
    `exec ${isolated}${[file, ...args].map(posixQuote).join(' ')}`,
  );
  return lines.join('\n');
}

export interface TerminalScriptOptions {
  /** Remote directory to start in. */
  readonly cwd: string;
  /** Printed (localised) when `cwd` does not exist; the shell then starts in the home folder. */
  readonly missingDirectoryMessage: string;
  /** Wrap the shell in `tmux new-session -A` so it survives disconnects. */
  readonly tmuxSession?: string;
  /** Printed when tmux was requested but is not installed. */
  readonly tmuxMissingMessage?: string;
  /**
   * A saved command (SPEC §4.2): the login shell runs it instead of an interactive session, in
   * `run.folder` (`~`, `~/…` or absolute; default `cwd`). A missing folder ends the run with
   * `missingDirectoryMessage` — the command never runs elsewhere. No tmux for a run.
   */
  readonly run?: { readonly command: string; readonly folder?: string };
}

/** `cd` into a folder as the user wrote it: `~` and `~/…` are the remote home. */
function cdTo(folder: string): string {
  if (folder === '~') return 'cd';
  if (folder.startsWith('~/')) return `cd -- "$HOME"/${posixQuote(folder.slice(2))}`;
  return `cd -- ${posixQuote(folder)}`;
}

/**
 * Runs the saved command with the remote login shell, as a terminal there would: `-l -i -c` for
 * zsh, bash and ksh (login and rc files, aliases), `-l -c` for fish, `-c` for anything else.
 */
function runLines(
  options: TerminalScriptOptions,
  run: NonNullable<TerminalScriptOptions['run']>,
): string[] {
  return [
    `${cdTo(run.folder ?? options.cwd)} 2>/dev/null || { printf '%s\\r\\n' ${posixQuote(options.missingDirectoryMessage)} >&2; exit 1; }`,
    'COLORTERM=truecolor; export COLORTERM',
    'TERM_PROGRAM=vTerminal; export TERM_PROGRAM',
    `VTERM_RUN=${posixQuote(run.command)}`,
    'VTERM_SH="${SHELL:-/bin/sh}"',
    'case "${VTERM_SH##*/}" in',
    '  zsh|bash|ksh|mksh) exec "$VTERM_SH" -l -i -c "$VTERM_RUN" ;;',
    '  fish) exec "$VTERM_SH" -l -c "$VTERM_RUN" ;;',
    '  *) exec "$VTERM_SH" -c "$VTERM_RUN" ;;',
    'esac',
  ];
}

/** Script for an interactive remote terminal: cd into the root, then the user's login shell. */
export function terminalScript(options: TerminalScriptOptions): string {
  if (options.run !== undefined) return runLines(options, options.run).join('\n');
  const lines = [
    `cd -- ${posixQuote(options.cwd)} 2>/dev/null || { printf '%s\\r\\n' ${posixQuote(options.missingDirectoryMessage)} >&2; cd; }`,
    'COLORTERM=truecolor; export COLORTERM',
    'TERM_PROGRAM=vTerminal; export TERM_PROGRAM',
  ];
  if (options.tmuxSession !== undefined) {
    if (!/^[A-Za-z0-9_-]+$/.test(options.tmuxSession)) throw new Error('invalid tmux session name');
    lines.push(
      `PATH="$PATH:${EXTRA_PATH}"`,
      `if command -v tmux >/dev/null 2>&1; then exec tmux new-session -A -s ${options.tmuxSession}; fi`,
      `printf '%s\\r\\n' ${posixQuote(options.tmuxMissingMessage ?? '')} >&2`,
    );
  }
  lines.push('exec "${SHELL:-/bin/sh}" -l');
  return lines.join('\n');
}
