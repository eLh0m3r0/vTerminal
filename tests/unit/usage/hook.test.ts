/** The Claude Code status line hook (resources/claude-status-hook.sh), run with fixtures via sh. */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SOURCE = resolve('resources/claude-status-hook.sh');
const RATE = {
  five_hour: { used_percentage: 23.5, resets_at: 1795680000 },
  seven_day: { used_percentage: 41, resets_at: 1796000000 },
};

let root: string;
let dir: string;
let hook: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vt-hook-'));
  // A folder with a space and a quote, as a real app data folder may have.
  dir = join(root, "App Support's", 'usage');
  mkdirSync(dir, { recursive: true });
  hook = join(dir, 'claude-status-hook.sh');
  copyFileSync(SOURCE, hook);
  chmodSync(hook, 0o700);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const run = (input: string | Buffer) =>
  spawnSync(hook, [], { input, encoding: 'utf8', maxBuffer: 64 << 20 });
const sessionFile = (id: string): string => join(dir, 'claude-limits', `${id}.json`);
const limits = (id = 'unknown'): unknown => JSON.parse(readFileSync(sessionFile(id), 'utf8'));
const sessionFiles = (): string[] =>
  existsSync(join(dir, 'claude-limits')) ? readdirSync(join(dir, 'claude-limits')).sort() : [];
const prev = (command: string): void => {
  writeFileSync(join(dir, 'claude-prev-command'), command);
};
const leftovers = (): string[] => readdirSync(dir).filter((name) => name.startsWith('.'));

describe('claude-status-hook.sh', () => {
  it('saves only rate_limits and a capture time (0600), prints nothing without a previous command', () => {
    const before = Math.floor(Date.now() / 1000);
    const result = run(
      JSON.stringify({
        session_id: 'secret-session',
        cwd: '/Users/someone/private',
        cost: { total_cost_usd: 12.3 },
        transcript_path: '/Users/someone/.claude/x.jsonl',
        rate_limits: RATE,
      }),
    );
    expect(result).toMatchObject({ status: 0, stdout: '', stderr: '' });
    const saved = limits('secret-session') as { captured_at: number; rate_limits: unknown };
    expect(saved.rate_limits).toEqual(RATE);
    expect(saved.captured_at).toBeGreaterThanOrEqual(before);
    const text = readFileSync(sessionFile('secret-session'), 'utf8');
    expect(text).not.toMatch(/private|cost|transcript/);
    expect(statSync(sessionFile('secret-session')).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, 'claude-limits')).mode & 0o777).toBe(0o700);
    expect(existsSync(join(dir, 'claude-limits.json'))).toBe(false);
    expect(leftovers()).toEqual([]);
  });

  it('missing rate_limits: nothing written, status line still fine', () => {
    const result = run('{"model":{"id":"x"}}');
    expect(result).toMatchObject({ status: 0, stdout: '', stderr: '' });
    expect(sessionFiles()).toEqual([]);
  });

  it('keeps the previous file when a later input has no rate_limits', () => {
    run(JSON.stringify({ rate_limits: RATE }));
    run('{"x":1}');
    expect((limits() as { rate_limits: unknown }).rate_limits).toEqual(RATE);
  });

  it('malformed and empty input never fail or print', () => {
    for (const input of ['not json {{{', '', '\u0000\u0001', '{"rate_limits":']) {
      expect(run(input)).toMatchObject({ status: 0, stdout: '', stderr: '' });
    }
    expect(sessionFiles()).toEqual([]);
    expect(leftovers()).toEqual([]);
  });

  it('huge input is not extracted and still passes through', () => {
    prev('wc -c | tr -d " "');
    const big = Buffer.from(JSON.stringify({ pad: 'x'.repeat(3 << 20), rate_limits: RATE }));
    const result = run(big);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(String(big.length));
    expect(sessionFiles()).toEqual([]);
  });

  it('runs the previous command with the same stdin and passes stdout and status through', () => {
    prev('cat');
    const input = JSON.stringify({ rate_limits: RATE, note: 'hello' });
    const result = run(input);
    expect(result).toMatchObject({ status: 0, stdout: input });
    expect(limits()).toBeTruthy();
    prev('echo "status: $(cat | wc -c | tr -d " ")"; exit 3');
    const failing = run(input);
    expect(failing.status).toBe(3);
    expect(failing.stdout).toBe(`status: ${input.length}\n`);
    expect(leftovers()).toEqual([]);
  });

  it('a previous command with spaces and quotes in its path works as stored', () => {
    const script = join(root, 'my dir', "it's a line.sh");
    mkdirSync(join(root, 'my dir'), { recursive: true });
    writeFileSync(script, '#!/bin/sh\necho "custom line"\n', { mode: 0o700 });
    prev(`'${script.replace(/'/g, `'\\''`)}'`);
    const result = run(JSON.stringify({ rate_limits: RATE }));
    expect(result).toMatchObject({ status: 0, stdout: 'custom line\n' });
  });

  it('a missing previous command is not an error of the hook itself beyond its own status', () => {
    prev('/nonexistent/command-xyz');
    const result = run(JSON.stringify({ rate_limits: RATE }));
    expect(result.status).toBe(127);
    expect(limits()).toBeTruthy();
  });

  it('works when the usage folder is not writable (no output, status 0)', () => {
    chmodSync(dir, 0o500);
    try {
      expect(run(JSON.stringify({ rate_limits: RATE }))).toMatchObject({
        status: 0,
        stdout: '',
        stderr: '',
      });
    } finally {
      chmodSync(dir, 0o700);
    }
  });

  it('two sessions write two files; a session only overwrites its own', () => {
    const other = { five_hour: { used_percentage: 99, resets_at: 1795680000 } };
    run(JSON.stringify({ session_id: 'busy', rate_limits: RATE }));
    run(JSON.stringify({ session_id: 'idle', rate_limits: other }));
    expect(sessionFiles()).toEqual(['busy.json', 'idle.json']);
    expect((limits('busy') as { rate_limits: unknown }).rate_limits).toEqual(RATE);
    expect((limits('idle') as { rate_limits: unknown }).rate_limits).toEqual(other);
    run(JSON.stringify({ session_id: 'idle', rate_limits: RATE }));
    expect((limits('idle') as { rate_limits: unknown }).rate_limits).toEqual(RATE);
    expect(leftovers()).toEqual([]);
  });

  it('hostile or absent session ids are sanitised', () => {
    const cases: [unknown, string][] = [
      ['../../etc/passwd', '_._.._etc_passwd'],
      ['.hidden', '_hidden'],
      ['..', '_.'],
      ['a b;rm -rf', 'a_b_rm_-rf'],
      ['x'.repeat(200), 'x'.repeat(80)],
      ['', 'unknown'],
      [undefined, 'unknown'],
      [{ nested: 1 }, 'unknown'],
    ];
    for (const [id, expected] of cases) {
      run(JSON.stringify({ session_id: id, rate_limits: RATE }));
      expect(sessionFiles()).toContain(`${expected}.json`);
    }
    for (const name of sessionFiles()) {
      expect(name).toMatch(/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,79}\.json$/);
    }
    // An absent or non-string id never names a file after an error message.
    expect(sessionFiles().filter((name) => name.length > 30 && !name.startsWith('xxx'))).toEqual(
      [],
    );
    // Nothing escaped the session folder.
    expect(readdirSync(dir).sort()).toEqual(['claude-limits', 'claude-status-hook.sh']);
  });

  it('leaves the legacy single file untouched', () => {
    writeFileSync(join(dir, 'claude-limits.json'), 'legacy');
    run(JSON.stringify({ session_id: 's1', rate_limits: RATE }));
    expect(readFileSync(join(dir, 'claude-limits.json'), 'utf8')).toBe('legacy');
  });

  it('removes only its own temp files older than a day', () => {
    const old = new Date(Date.now() - 3 * 86_400_000);
    const names = [
      '.in.AbCdEf',
      '.limits.123',
      '.limits.123.rl',
      'other.txt',
      '.in-not',
      'claude-prev-command',
    ];
    for (const name of names) {
      writeFileSync(join(dir, name), 'x');
      utimesSync(join(dir, name), old, old);
    }
    writeFileSync(join(dir, '.in.Fresh1'), 'x');
    run(JSON.stringify({ session_id: 's1', rate_limits: RATE }));
    const left = readdirSync(dir).sort();
    expect(left).toEqual(
      [
        '.in-not',
        '.in.Fresh1',
        'claude-limits',
        'claude-prev-command',
        'claude-status-hook.sh',
        'other.txt',
      ].sort(),
    );
  });
});
