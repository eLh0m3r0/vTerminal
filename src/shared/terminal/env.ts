/**
 * Environment for terminal sessions (SPEC §4). Starts from the app's environment, removes
 * everything that belongs to Electron / Node / npm / Vite / our own internals or to another
 * terminal emulator, then sets the terminal identity and a UTF-8 locale fallback.
 */
export type Env = Readonly<Record<string, string | undefined>>;

const STRIPPED_PREFIXES = [
  'ELECTRON_',
  'NODE_',
  'npm_',
  'NPM_',
  'VITE_',
  'CHROME_',
  'VTERM_',
  '_VTERM_',
  'ITERM_',
  'KITTY_',
  'WEZTERM_',
  'ALACRITTY_',
  'GHOSTTY_',
  'VSCODE_',
  'LC_TERMINAL',
  'PW_',
  'PLAYWRIGHT_',
];

const STRIPPED_NAMES = new Set([
  'INIT_CWD',
  'TERM',
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'TERM_SESSION_ID',
  'COLORTERM',
  'TMUX',
  'TMUX_PANE',
  'STY',
  'WINDOWID',
  'PWD',
  'OLDPWD',
  'SHLVL',
  '_',
  '__CFBundleIdentifier',
  'ORIGINAL_XDG_CURRENT_DESKTOP',
  'GOOGLE_API_KEY',
  'GOOGLE_DEFAULT_CLIENT_ID',
  'GOOGLE_DEFAULT_CLIENT_SECRET',
  'DEBUG_COLORS',
  'FORCE_COLOR',
  'NO_COLOR',
]);

export function isStrippedVariable(name: string): boolean {
  return STRIPPED_NAMES.has(name) || STRIPPED_PREFIXES.some((prefix) => name.startsWith(prefix));
}

const isUtf8 = (value: string | undefined): boolean => !!value && /utf-?8/i.test(value);

export interface TerminalEnvOptions {
  readonly appVersion: string;
  /** POSIX locale to use when the environment has no UTF-8 locale, e.g. "cs_CZ.UTF-8". */
  readonly fallbackLocale: string;
  /** Values used when the base environment lacks them (GUI apps get a minimal environment). */
  readonly defaults: Readonly<{ HOME: string; USER: string; SHELL: string; PATH: string }>;
}

export function buildTerminalEnv(base: Env, options: TerminalEnvOptions): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(base)) {
    if (value !== undefined && !isStrippedVariable(name)) env[name] = value;
  }
  const fallbacks: Record<string, string> = {
    ...options.defaults,
    LOGNAME: env.USER ?? options.defaults.USER,
  };
  for (const [name, value] of Object.entries(fallbacks)) {
    if (!Object.hasOwn(env, name) || env[name] === '') env[name] = value;
  }
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'vTerminal';
  env.TERM_PROGRAM_VERSION = options.appVersion;
  // LC_ALL set explicitly (even to a non-UTF-8 locale) is a deliberate user choice: keep it.
  if (env.LC_ALL === undefined && !isUtf8(env.LC_CTYPE) && !isUtf8(env.LANG)) {
    env.LANG = options.fallbackLocale;
  }
  return env;
}

/**
 * POSIX locale name for a BCP 47 tag ("cs-CZ" → "cs_CZ.UTF-8"), restricted to the given set of
 * installed locales; falls back to en_US.UTF-8.
 */
export function posixLocaleFor(
  languageTags: readonly string[],
  installed: ReadonlySet<string>,
): string {
  for (const tag of languageTags) {
    const [language, region] = tag.split(/[-_]/);
    if (!language) continue;
    const candidates = region
      ? [`${language.toLowerCase()}_${region.toUpperCase()}.UTF-8`]
      : [...installed].filter(
          (name) => name.startsWith(`${language.toLowerCase()}_`) && name.endsWith('.UTF-8'),
        );
    const match = candidates.find((name) => installed.has(name));
    if (match) return match;
  }
  return 'en_US.UTF-8';
}
