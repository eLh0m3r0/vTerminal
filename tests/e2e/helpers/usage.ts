/**
 * Synthetic Claude Code and Codex homes for the usage indicator (CLAUDE_CONFIG_DIR / CODEX_HOME).
 * Hand-made lines in the CLIs' shape — never real logs.
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudeLine, codexLine } from '../../unit/usage/fixtures';

const MINUTE = 60_000;

export interface UsageHomes {
  readonly env: Record<string, string>;
  readonly claudeFile: string;
}

export function createUsageHomes(root: string, now = Date.now()): UsageHomes {
  const at = (minutesAgo: number): string => new Date(now - minutesAgo * MINUTE).toISOString();
  const claude = join(root, 'claude-home');
  const project = join(claude, 'projects', '-Users-someone-demo');
  mkdirSync(project, { recursive: true });
  const claudeFile = join(project, 'session-1.jsonl');
  const lines = [
    // Two days ago: only in "last 7 days".
    claudeLine({
      at: at(2 * 24 * 60),
      id: 'm0',
      input: 800,
      output: 21_000,
      cacheRead: 2_400_000,
      cacheWrite: 90_000,
    }),
    // The current block (streamed copies of m1 counted once).
    claudeLine({
      at: at(40),
      id: 'm1',
      input: 400,
      output: 2_000,
      cacheRead: 180_000,
      cacheWrite: 24_000,
      model: 'claude-opus-5-5',
    }),
    claudeLine({
      at: at(40),
      id: 'm1',
      input: 400,
      output: 2_000,
      cacheRead: 180_000,
      cacheWrite: 24_000,
      model: 'claude-opus-5-5',
    }),
    claudeLine({
      at: at(25),
      id: 'm2',
      input: 300,
      output: 4_100,
      cacheRead: 260_000,
      cacheWrite: 12_000,
      model: 'claude-opus-5-5',
    }),
    claudeLine({
      at: at(10),
      id: 'm3',
      input: 120,
      output: 900,
      cacheRead: 40_000,
      cacheWrite: 3_000,
      model: 'claude-haiku-5-5',
    }),
  ];
  writeFileSync(claudeFile, lines.join('\n') + '\n');
  const codex = join(root, 'codex-home');
  const day = join(codex, 'sessions', '2026', '11', '30');
  mkdirSync(day, { recursive: true });
  writeFileSync(
    join(day, 'rollout-2026-11-30T09-00-00-synthetic.jsonl'),
    [
      codexLine({ at: at(90), input: 20_000, cached: 8_000, output: 1_500 }),
      codexLine({
        at: at(5),
        input: 64_000,
        cached: 41_000,
        output: 6_200,
        primary: { used: 42, resetsAt: (now + 2 * 60 * MINUTE) / 1000 },
        secondary: { used: 18, resetsAt: (now + 3 * 24 * 60 * MINUTE) / 1000 },
      }),
    ].join('\n') + '\n',
  );
  return { env: { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex }, claudeFile };
}

/** Claude Code writes another message (appended, as the CLI does). */
export function appendClaudeMessage(file: string, id: string, input: number): void {
  appendFileSync(
    file,
    claudeLine({
      at: new Date().toISOString(),
      id,
      input,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    }) + '\n',
  );
}
