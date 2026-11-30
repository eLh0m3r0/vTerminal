/**
 * The opt-in bridge to Claude Code's rate limits (Settings › Agents › Usage › "Show Claude Code
 * limits (%)"). Claude Code passes the limits only to its `statusLine` command, so enabling the
 * bridge sets that one key in `<CLAUDE_CONFIG_DIR>/settings.json` to vTerminal's hook
 * (resources/claude-status-hook.sh, copied to `<VTERM_HOME>/usage/`), which saves the limit
 * percentages and then runs the previous command unchanged. Disabling restores the previous
 * value exactly.
 *
 * The config file is written only by {@link installBridge} and {@link uninstallBridge}: parse,
 * change `statusLine` only, keep the indentation, write atomically after a timestamped backup next
 * to it. A file that is not valid JSON is never touched.
 */
import { chmod, copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { BridgeResult, BridgeState, BridgeStatus } from '@shared/usage/limits';
import { writeFileAtomic } from '../persistence/atomicFile';

export interface BridgePaths {
  /** Claude Code's settings file (`$CLAUDE_CONFIG_DIR/settings.json`). */
  readonly configFile: string;
  /** `<VTERM_HOME>/usage`. */
  readonly usageDir: string;
  /** The hook shipped in the app's resources. */
  readonly hookSource: string;
}

export const HOOK_NAME = 'claude-status-hook.sh';
const PREV_NAME = 'claude-prev-command';
const STATE_NAME = 'claude-bridge.json';

export const hookPath = (paths: BridgePaths): string => join(paths.usageDir, HOOK_NAME);

/** The command Claude Code runs: the hook, shell-quoted (paths with spaces and quotes work). */
export function hookCommand(paths: BridgePaths): string {
  return `'${hookPath(paths).replace(/'/g, `'\\''`)}'`;
}

interface BridgeStateFile {
  readonly version: 1;
  readonly configFile: string;
  readonly command: string;
  /** The `statusLine` value before the bridge; `present: false` means the key did not exist. */
  readonly previous: { readonly present: boolean; readonly value?: unknown };
}

type Loaded =
  | { readonly kind: 'ok'; readonly config: Record<string, unknown>; readonly text: string | null }
  | { readonly kind: 'unreadable' };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

async function loadConfig(file: string): Promise<Loaded> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'ok', config: {}, text: null }
      : { kind: 'unreadable' };
  }
  if (text.trim() === '') return { kind: 'ok', config: {}, text };
  try {
    const parsed: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    return isObject(parsed) ? { kind: 'ok', config: parsed, text } : { kind: 'unreadable' };
  } catch {
    return { kind: 'unreadable' };
  }
}

async function loadState(paths: BridgePaths): Promise<BridgeStateFile | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(paths.usageDir, STATE_NAME), 'utf8'));
    if (
      isObject(parsed) &&
      parsed.version === 1 &&
      typeof parsed.command === 'string' &&
      isObject(parsed.previous) &&
      typeof parsed.previous.present === 'boolean'
    )
      return parsed as unknown as BridgeStateFile;
  } catch {
    // Not installed.
  }
  return null;
}

/** The command string of a `statusLine` value (object form, or a plain string). */
export function commandOf(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() === '' ? null : value;
  if (isObject(value) && (value.type === undefined || value.type === 'command'))
    return typeof value.command === 'string' && value.command.trim() !== '' ? value.command : null;
  return null;
}

function indentOf(text: string | null): string | number {
  const match = text && /^[ \t]+(?=")/m.exec(text);
  return match ? match[0] : 2;
}

function serialize(config: Record<string, unknown>, original: string | null): string {
  const body = JSON.stringify(config, null, indentOf(original));
  return body + (original === null || original.endsWith('\n') ? '\n' : '');
}

export async function bridgeStatus(paths: BridgePaths): Promise<BridgeStatus> {
  const result = (state: BridgeState): BridgeStatus => ({ state, configFile: paths.configFile });
  const loaded = await loadConfig(paths.configFile);
  if (loaded.kind === 'unreadable') return result('unreadable');
  const saved = await loadState(paths);
  if (!saved) return result('notInstalled');
  return result(commandOf(loaded.config.statusLine) === saved.command ? 'installed' : 'replaced');
}

function stamp(now: Date): string {
  const p = (n: number, w = 2): string => String(n).padStart(w, '0');
  return `${p(now.getFullYear(), 4)}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

async function writeConfig(
  paths: BridgePaths,
  config: Record<string, unknown>,
  original: string | null,
  now: Date,
): Promise<void> {
  let mode = 0o600;
  if (original !== null) {
    mode = (await stat(paths.configFile)).mode & 0o777;
    await copyFile(paths.configFile, `${paths.configFile}.vterminal-${stamp(now)}.bak`);
  } else {
    await mkdir(dirname(paths.configFile), { recursive: true });
  }
  await writeFileAtomic(paths.configFile, serialize(config, original), mode);
}

/** Turns the bridge on. Never overwrites an unreadable config; a second call changes nothing. */
export async function installBridge(
  paths: BridgePaths,
  now: Date = new Date(),
): Promise<BridgeResult> {
  const before = await bridgeStatus(paths);
  if (before.state === 'unreadable') return { ok: false, reason: 'unreadable', status: before };
  if (before.state === 'installed') return { ok: true, status: before };
  const loaded = await loadConfig(paths.configFile);
  if (loaded.kind === 'unreadable') return { ok: false, reason: 'unreadable', status: before };
  try {
    const { config } = loaded;
    const present = Object.hasOwn(config, 'statusLine');
    const previous = config.statusLine;
    const command = hookCommand(paths);
    await mkdir(paths.usageDir, { recursive: true, mode: 0o700 });
    await copyFile(paths.hookSource, hookPath(paths));
    await chmod(hookPath(paths), 0o700);
    const prevCommand = commandOf(previous);
    if (prevCommand === null) await rm(join(paths.usageDir, PREV_NAME), { force: true });
    else await writeFile(join(paths.usageDir, PREV_NAME), prevCommand, { mode: 0o600 });
    const state: BridgeStateFile = {
      version: 1,
      configFile: paths.configFile,
      command,
      previous: present ? { present, value: previous } : { present },
    };
    await writeFileAtomic(join(paths.usageDir, STATE_NAME), JSON.stringify(state, null, 2));
    // Keep the other fields of an object form (padding, refreshInterval…); only type + command change.
    const next = { ...(isObject(previous) ? previous : {}), type: 'command', command };
    await writeConfig(paths, { ...config, statusLine: next }, loaded.text, now);
  } catch {
    return { ok: false, reason: 'failed', status: await bridgeStatus(paths) };
  }
  return { ok: true, status: await bridgeStatus(paths) };
}

/**
 * Turns the bridge off: restores the previous `statusLine` exactly (or removes the key if there
 * was none). When the user changed `statusLine` in the meantime the config is not touched.
 */
export async function uninstallBridge(
  paths: BridgePaths,
  now: Date = new Date(),
): Promise<BridgeResult> {
  const before = await bridgeStatus(paths);
  if (before.state === 'unreadable') return { ok: false, reason: 'unreadable', status: before };
  const saved = await loadState(paths);
  if (!saved) return { ok: true, status: before };
  try {
    if (before.state === 'installed') {
      const loaded = await loadConfig(paths.configFile);
      if (loaded.kind === 'unreadable') return { ok: false, reason: 'unreadable', status: before };
      const config = { ...loaded.config };
      if (saved.previous.present) config.statusLine = saved.previous.value;
      else delete config.statusLine;
      await writeConfig(paths, config, loaded.text, now);
    }
    await rm(join(paths.usageDir, STATE_NAME), { force: true });
    await rm(join(paths.usageDir, PREV_NAME), { force: true });
    await rm(hookPath(paths), { force: true });
  } catch {
    return { ok: false, reason: 'failed', status: await bridgeStatus(paths) };
  }
  return { ok: true, status: await bridgeStatus(paths) };
}

/**
 * Upgrade path: when the bridge is installed and the hook copy in the usage folder differs from
 * the one shipped with the app, replaces it (0700, atomically). The Claude config is not touched.
 * Returns whether the copy was replaced; never throws.
 */
export async function refreshInstalledHook(paths: BridgePaths): Promise<boolean> {
  try {
    if (!(await loadState(paths))) return false;
    const shipped = await readFile(paths.hookSource);
    const installed = await readFile(hookPath(paths)).catch(() => null);
    if (installed !== null && installed.equals(shipped)) return false;
    await writeFileAtomic(hookPath(paths), shipped, 0o700);
    await chmod(hookPath(paths), 0o700);
    return true;
  } catch {
    return false;
  }
}
