/**
 * Every git command the app runs on its own goes through here, because opening a folder must
 * never run a program that folder chose. The commands are exactly {@link ANALYSED_COMMANDS}
 * (`rev-parse`, `status`, `cat-file blob`, `config --get-regexp`); anything else is refused, so
 * this analysis stays complete. What a repository (its `.git/config`, files it includes, a `.git`
 * file pointing at another git dir, `.gitattributes` — all of which travel in archives and copied
 * folders) or the app's own environment can make these commands run, and how each is closed:
 *
 * - `core.fsmonitor` — run by `status` on every call → `false`;
 * - hooks (`core.hooksPath`, `.git/hooks`), e.g. `post-index-change` → `/dev/null`;
 * - filter drivers `clean` / `process` — run by `status` to re-hash files whose stat data
 *   changed (every file of an extracted archive), assigned by `.gitattributes`,
 *   `.git/info/attributes` or a repository-chosen `core.attributesFile` → emptied for each driver
 *   the repository itself defines (local/worktree scope, includes counted); the user's global
 *   ones (git-lfs) stay;
 * - submodules: `status` would run git inside each with *its* config → `--ignore-submodules=all`,
 *   `status.submoduleSummary=false`, `submodule.recurse=false`;
 * - partial clones: a missing object (status needs `HEAD`'s trees, `cat-file` the blob) makes
 *   git fetch it from the promisor remote — running `core.sshCommand`, `core.gitProxy`,
 *   `remote.*.uploadpack`, a `git-remote-<helper>` from PATH, after `url.*.insteadOf` and bundle
 *   URIs → `GIT_NO_LAZY_FETCH=1` (git ≥ 2.45) and `protocol.allow=never` (older git): no
 *   transport ever starts, so `credential.helper`, `core.askPass` and `fetch.*` are moot too;
 * - the app's environment (GIT_DIR, GIT_CONFIG_PARAMETERS, GIT_SSH_COMMAND,
 *   GIT_ALTERNATE_OBJECT_DIRECTORIES, GIT_EXTERNAL_DIFF, …) → git runs with an *allowlisted*
 *   environment (`isolateEnv`: PATH, HOME, USER, LOGNAME, TMPDIR, LANG, LC_*, TZ, and XDG_CONFIG_HOME / GIT_CONFIG_GLOBAL, which only
 *   locate the user's own, trusted global config) plus ours;
 * - `core.pager` → `cat`; `GIT_TERMINAL_PROMPT=0`.
 *
 * Inert for these commands (tried by safeGitHostile.test.ts): `diff.external` and textconv (only
 * diff/show/log -p), `gpg.program` / `log.showSignature` (no signature is verified), `core.editor`,
 * aliases (a builtin cannot be aliased), alternates (`objects/info/alternates` only adds object
 * stores; reading objects runs nothing). Ownership: git's own `safe.directory` check stays as the
 * user configured it (a repository of another user makes status fail, which is shown).
 *
 * Overrides travel in `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n` (git ≥ 2.31),
 * where a key is taken verbatim — a driver named `x=y` cannot split it as it would `-c x=y…`.
 * The fixed overrides are also passed as `-c` for older git; when such a git meets a repository
 * driver whose name `-c` cannot express, status is refused rather than run.
 */
import { HostError, type ExecOptions, type ExecResult, type Host } from '@shared/host/types';

/** Applied to every git invocation. */
const FIXED: readonly (readonly [string, string])[] = [
  ['core.fsmonitor', 'false'],
  ['core.hooksPath', '/dev/null'],
  ['core.pager', 'cat'],
  ['protocol.allow', 'never'],
  ['status.submoduleSummary', 'false'],
  ['submodule.recurse', 'false'],
];

/** The git subcommands whose behaviour the header analyses; nothing else may run. */
export const ANALYSED_COMMANDS: ReadonlySet<string> = new Set([
  'rev-parse',
  'status',
  'cat-file',
  'config',
]);

/** Global options our calls use before the subcommand (`-C <dir>` takes a value). */
const GLOBAL_OPTIONS = new Set(['--no-optional-locks']);

function checkAnalysed(args: readonly string[]): void {
  let index = 0;
  for (;;) {
    const arg = args[index];
    if (arg === '-C') index += 2;
    else if (arg !== undefined && GLOBAL_OPTIONS.has(arg)) index += 1;
    else break;
  }
  const command = args[index];
  if (command === undefined || !ANALYSED_COMMANDS.has(command))
    throw new Error(`git ${String(command)}: not an analysed git command (see safeGit.ts)`);
}

/** `-c` form of the fixed overrides (older git without GIT_CONFIG_COUNT). */
export const SAFE_GIT_CONFIG: readonly string[] = FIXED.flatMap(([key, value]) => [
  '-c',
  `${key}=${value}`,
]);

/** Probe key: present in `git config` output only when GIT_CONFIG_COUNT was honoured. */
const ENV_PROBE = 'vterm.envprobe';

const decoder = new TextDecoder();

/** Environment carrying `overrides` (and the fixed ones) as command-scope config. */
export function configEnv(
  overrides: readonly (readonly [string, string])[],
): Record<string, string> {
  const all = [...FIXED, ...overrides];
  const env: Record<string, string> = {
    GIT_CONFIG_COUNT: String(all.length),
    GIT_PAGER: 'cat',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
  };
  all.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return env;
}

/** The driver (subsection) of a `filter.<driver>.<key>` name; it may contain dots and `=`. */
export function filterDriver(name: string): string | null {
  if (!name.startsWith('filter.')) return null;
  const last = name.lastIndexOf('.');
  if (last <= 'filter.'.length) return null;
  return name.slice('filter.'.length, last);
}

/** Overrides that make the given filter drivers do nothing. */
export function filterOverrides(drivers: Iterable<string>): [string, string][] {
  return [...new Set(drivers)].flatMap((driver): [string, string][] => [
    [`filter.${driver}.clean`, ''],
    [`filter.${driver}.smudge`, ''],
    [`filter.${driver}.process`, ''],
    [`filter.${driver}.required`, 'false'],
  ]);
}

/**
 * Parses `git config --show-scope --name-only -z --get-regexp` output (`scope\0name\0…`): the
 * filter drivers the repository itself defines, and whether the env probe came back.
 */
export function parseScopedConfig(output: string): { drivers: string[]; envHonoured: boolean } {
  const fields = output.split('\0');
  const drivers: string[] = [];
  let envHonoured = false;
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const scope = fields[i];
    const name = fields[i + 1] ?? '';
    if (name === ENV_PROBE && scope === 'command') envHonoured = true;
    const driver = filterDriver(name);
    if (driver !== null && (scope === 'local' || scope === 'worktree')) drivers.push(driver);
  }
  return { drivers, envHonoured };
}

/** Runs git with the fixed overrides. For commands that never read work-tree content. */
export async function safeGit(
  host: Host,
  args: readonly string[],
  options: ExecOptions,
): Promise<ExecResult> {
  checkAnalysed(args);
  return run(host, [], args, [], options);
}

/** Runs an analysed git command with the overrides, `-c` flags and an isolated environment. */
function run(
  host: Host,
  flags: readonly string[],
  args: readonly string[],
  overrides: readonly (readonly [string, string])[],
  options: ExecOptions,
): Promise<ExecResult> {
  return host.exec('git', [...SAFE_GIT_CONFIG, ...flags, ...args], {
    ...options,
    isolateEnv: true,
    env: { ...options.env, ...configEnv(overrides) },
  });
}

/**
 * The repository's own filter drivers. Without `--show-scope` (git < 2.26) every configured
 * driver is taken (status may then show filtered files as modified — harmless).
 */
async function repositoryDrivers(
  host: Host,
  cwd: string,
): Promise<{ drivers: string[]; envHonoured: boolean }> {
  const pattern = `^(filter\\..*|${ENV_PROBE.replace('.', '\\.')})$`;
  const probe: [string, string][] = [[ENV_PROBE, '1']];
  const scoped = await run(
    host,
    [],
    ['config', '--show-scope', '--name-only', '-z', '--get-regexp', pattern],
    probe,
    { cwd, timeoutMs: 5000 },
  );
  if (scoped.exitCode === 0 || scoped.exitCode === 1)
    return parseScopedConfig(decoder.decode(scoped.stdout));
  const all = await run(host, [], ['config', '--name-only', '-z', '--get-regexp', pattern], probe, {
    cwd,
    timeoutMs: 5000,
  });
  const names = all.exitCode === 0 ? decoder.decode(all.stdout).split('\0') : [];
  return {
    drivers: names.flatMap((name) => filterDriver(name) ?? []),
    envHonoured: names.includes(ENV_PROBE),
  };
}

/**
 * Runs a git command that hashes work-tree files (`status`): {@link safeGit} plus the
 * repository's filter drivers disabled. `options.cwd` must be inside the repository.
 */
export async function safeGitInWorkTree(
  host: Host,
  args: readonly string[],
  options: ExecOptions & { readonly cwd: string },
): Promise<ExecResult> {
  checkAnalysed(args);
  const { drivers, envHonoured } = await repositoryDrivers(host, options.cwd);
  const overrides = filterOverrides(drivers);
  if (!envHonoured) {
    // Old git: only `-c` works, and `-c` splits at the first "=".
    if (drivers.some((driver) => driver.includes('=')))
      throw new HostError(
        'unavailable',
        'this repository defines a git filter that this git version cannot switch off',
      );
    const flags = overrides.flatMap(([key, value]) => ['-c', `${key}=${value}`]);
    return run(host, flags, args, [], options);
  }
  return run(host, [], args, overrides, options);
}
