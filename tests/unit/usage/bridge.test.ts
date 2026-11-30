/** Installing / removing the status line bridge in fixture Claude config folders only. */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bridgeStatus,
  commandOf,
  hookCommand,
  installBridge,
  refreshInstalledHook,
  uninstallBridge,
  type BridgePaths,
} from '../../../src/main/services/usage/bridge';

let root: string;
let paths: BridgePaths;
const config = (): string => readFileSync(paths.configFile, 'utf8');
const json = (): Record<string, unknown> => JSON.parse(config()) as Record<string, unknown>;
const backups = (): string[] =>
  readdirSync(join(paths.configFile, '..')).filter((name) => name.includes('.vterminal-'));
const write = (text: string): void => {
  writeFileSync(paths.configFile, text);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vt-bridge-'));
  mkdirSync(join(root, 'claude cfg'), { recursive: true });
  paths = {
    configFile: join(root, 'claude cfg', 'settings.json'),
    usageDir: join(root, "Application Support's", 'usage'),
    hookSource: resolve('resources/claude-status-hook.sh'),
  };
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const previous = {
  type: 'command',
  command: "'/Users/x/.local/bin/other-service' usage-hook claude",
};

describe('status line bridge', () => {
  it('replaces an existing statusLine, keeps unknown keys, formatting and extra fields; restores it exactly', async () => {
    const original = `{\n    "theme": "dark",\n    "statusLine": ${JSON.stringify({ ...previous, padding: 2 })},\n    "unknown": {"a": [1, 2]}\n}\n`;
    write(original);
    expect((await bridgeStatus(paths)).state).toBe('notInstalled');
    const result = await installBridge(paths, new Date(2026, 10, 30, 12, 0, 5));
    expect(result).toMatchObject({ ok: true, status: { state: 'installed' } });
    const installed = json();
    expect(installed.theme).toBe('dark');
    expect(installed.unknown).toEqual({ a: [1, 2] });
    expect(installed.statusLine).toEqual({
      type: 'command',
      command: hookCommand(paths),
      padding: 2,
    });
    expect(Object.keys(installed)).toEqual(['theme', 'statusLine', 'unknown']);
    expect(config()).toMatch(/^\{\n {4}"theme"/);
    expect(backups()).toEqual(['settings.json.vterminal-20261130-120005.bak']);
    expect(readFileSync(join(paths.configFile, '..', backups()[0] ?? ''), 'utf8')).toBe(original);
    // The hook and the previous command are in place; the hook is private.
    expect(statSync(join(paths.usageDir, 'claude-status-hook.sh')).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(paths.usageDir, 'claude-prev-command'), 'utf8')).toBe(
      previous.command,
    );

    const removed = await uninstallBridge(paths, new Date(2026, 10, 30, 12, 1, 0));
    expect(removed).toMatchObject({ ok: true, status: { state: 'notInstalled' } });
    expect(json().statusLine).toEqual({ ...previous, padding: 2 });
    expect(json().unknown).toEqual({ a: [1, 2] });
    expect((await bridgeStatus(paths)).state).toBe('notInstalled');
  });

  it('works with a string-form statusLine and restores the string', async () => {
    write('{"statusLine": "echo hi"}');
    await installBridge(paths);
    expect(readFileSync(join(paths.usageDir, 'claude-prev-command'), 'utf8')).toBe('echo hi');
    expect((json().statusLine as { type: string }).type).toBe('command');
    await uninstallBridge(paths);
    expect(json().statusLine).toBe('echo hi');
  });

  it('without a statusLine: installs, then removes the key again', async () => {
    write('{"model": "x"}\n');
    await installBridge(paths);
    expect(json().statusLine).toBeDefined();
    await uninstallBridge(paths);
    expect(json()).toEqual({ model: 'x' });
    expect(config().endsWith('\n')).toBe(true);
  });

  it('a missing config file is created, and removed content is gone again', async () => {
    expect((await bridgeStatus(paths)).state).toBe('notInstalled');
    expect(await installBridge(paths)).toMatchObject({ ok: true });
    expect(backups()).toEqual([]);
    await uninstallBridge(paths);
    expect(json()).toEqual({});
  });

  it('refuses a config that is not valid JSON and never writes it', async () => {
    write('{ "statusLine": ');
    expect((await bridgeStatus(paths)).state).toBe('unreadable');
    expect(await installBridge(paths)).toMatchObject({ ok: false, reason: 'unreadable' });
    expect(await uninstallBridge(paths)).toMatchObject({ ok: false, reason: 'unreadable' });
    expect(config()).toBe('{ "statusLine": ');
    write('[1,2]');
    expect((await bridgeStatus(paths)).state).toBe('unreadable');
    expect(backups()).toEqual([]);
  });

  it('reading the status never writes anything', async () => {
    write('{"statusLine": {"type":"command","command":"x"}}');
    await bridgeStatus(paths);
    expect(backups()).toEqual([]);
    expect(config()).toBe('{"statusLine": {"type":"command","command":"x"}}');
  });

  it('installing twice changes nothing the second time', async () => {
    write(JSON.stringify({ statusLine: previous }));
    await installBridge(paths);
    const after = config();
    const count = backups().length;
    await installBridge(paths);
    expect(config()).toBe(after);
    expect(backups()).toHaveLength(count);
    await uninstallBridge(paths);
    expect(json().statusLine).toEqual(previous);
  });

  it('a statusLine changed meanwhile is reported as replaced and never clobbered', async () => {
    write(JSON.stringify({ statusLine: previous }));
    await installBridge(paths);
    const mine = { type: 'command', command: 'my-own-line' };
    write(JSON.stringify({ statusLine: mine }));
    expect((await bridgeStatus(paths)).state).toBe('replaced');
    const result = await uninstallBridge(paths);
    expect(result).toMatchObject({ ok: true, status: { state: 'notInstalled' } });
    expect(json().statusLine).toEqual(mine);
  });

  it('state survives a "restart" (a new call with the same paths) and the command is quoted', async () => {
    write(JSON.stringify({ statusLine: previous }));
    await installBridge(paths);
    expect(hookCommand(paths)).toContain(`Application Support'\\''s`);
    expect(commandOf(json().statusLine)).toBe(hookCommand(paths));
    expect((await bridgeStatus({ ...paths })).state).toBe('installed');
  });

  it('commandOf understands both forms and nothing else', () => {
    expect(commandOf('x')).toBe('x');
    expect(commandOf({ type: 'command', command: 'y' })).toBe('y');
    expect(commandOf({ type: 'other', command: 'y' })).toBeNull();
    expect(commandOf({})).toBeNull();
    expect(commandOf(null)).toBeNull();
    expect(commandOf('  ')).toBeNull();
  });
});

describe('refreshInstalledHook', () => {
  const hook = (): string => join(paths.usageDir, 'claude-status-hook.sh');

  it('replaces a different installed hook (0700) and leaves an identical one alone', async () => {
    write('{}');
    await installBridge(paths);
    writeFileSync(hook(), '#!/bin/sh\n# old\n', { mode: 0o755 });
    const configBefore = config();
    expect(await refreshInstalledHook(paths)).toBe(true);
    expect(readFileSync(hook())).toEqual(readFileSync(paths.hookSource));
    expect(statSync(hook()).mode & 0o777).toBe(0o700);
    expect(readdirSync(paths.usageDir).filter((n) => n.includes('.tmp'))).toEqual([]);
    expect(config()).toBe(configBefore);
    const mtime = statSync(hook()).mtimeMs;
    expect(await refreshInstalledHook(paths)).toBe(false);
    expect(statSync(hook()).mtimeMs).toBe(mtime);
  });

  it('does nothing when the bridge is not installed', async () => {
    mkdirSync(paths.usageDir, { recursive: true });
    writeFileSync(hook(), 'stale');
    expect(await refreshInstalledHook(paths)).toBe(false);
    expect(readFileSync(hook(), 'utf8')).toBe('stale');
  });
});
