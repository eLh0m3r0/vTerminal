/**
 * Names of the processes in a terminal's foreground process group, for foreground programs that
 * are interpreters (codex runs as `node …/bin/codex` with the native `codex` binary as a child).
 * One `ps` call per foreground change to an interpreter — never periodically.
 */
import { execFile } from 'node:child_process';
import type { AgentProcessState } from '@shared/agents/machine';
import { isInterpreter } from '@shared/agents/names';

interface PsRow {
  readonly pid: number;
  readonly pgid: number;
  readonly tpgid: number;
  readonly command: string;
}

function parsePs(output: string): PsRow[] {
  const rows: PsRow[] = [];
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    rows.push({
      pid: Number(match[1]),
      pgid: Number(match[2]),
      tpgid: Number(match[3]),
      command: (match[4] ?? '').trim(),
    });
  }
  return rows;
}

/**
 * From `ps -A -o pid=,pgid=,tpgid=,args=` output: the commands in the foreground group of the
 * terminal that `shellPid` runs on (the shell's `tpgid`), group leader first.
 */
export function foregroundGroupFromPs(output: string, shellPid: number): string[] {
  const rows = parsePs(output);
  const shell = rows.find((row) => row.pid === shellPid);
  if (!shell || shell.tpgid <= 0) return [];
  return rows
    .filter((row) => row.pgid === shell.tpgid)
    .sort((a, b) => (a.pid === a.pgid ? -1 : b.pid === b.pgid ? 1 : a.pid - b.pid))
    .flatMap((row) => {
      // `ps -o args`: an interpreter's script is the first non-option argument — the only trace
      // of `node …/bin/codex` before the native binary child exists (e.g. at its update prompt).
      const [program = '', ...rest] = row.command.split(/\s+/);
      if (!isInterpreter(program)) return [program];
      const script = rest.find((argument) => !argument.startsWith('-'));
      return script ? [program, script] : [program];
    });
}

export function foregroundGroupNames(shellPid: number | null): Promise<string[]> {
  if (shellPid === null) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    execFile(
      '/bin/ps',
      ['-A', '-o', 'pid=,pgid=,tpgid=,args='],
      { timeout: 3000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout) => {
        if (error) reject(new Error(error.message));
        else resolve(foregroundGroupFromPs(stdout, shellPid));
      },
    );
  });
}

/**
 * From `ps -A -o pid=,ppid=,stat=,comm=` output: whether a process named like the agent (base
 * name, case-insensitive) still exists below the shell `shellPid` — stopped (^Z, state T),
 * running (backgrounded, or still in front) — or is gone.
 */
export function agentProcessStateFromPs(
  output: string,
  shellPid: number,
  agentNames: readonly string[],
): AgentProcessState {
  const rows: { pid: number; ppid: number; stat: string; name: string }[] = [];
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const command = (match[4] ?? '').trim();
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      stat: match[3] ?? '',
      name: command.slice(command.lastIndexOf('/') + 1).toLowerCase(),
    });
  }
  const wanted = new Set(agentNames.map((name) => name.toLowerCase()));
  // Descendants of the shell (repeated until nothing is added: ps need not list parents first).
  const below = new Set([shellPid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const row of rows) {
      if (!below.has(row.pid) && below.has(row.ppid)) {
        below.add(row.pid);
        grew = true;
      }
    }
  }
  let state: AgentProcessState = 'gone';
  for (const row of rows) {
    if (row.pid === shellPid || !below.has(row.pid) || !wanted.has(row.name)) continue;
    if (row.stat.startsWith('T')) return 'stopped';
    if (!row.stat.startsWith('Z')) state = 'running';
  }
  return state;
}

/** The agent's process state below the shell; null when it cannot be told. */
export function agentProcessState(
  shellPid: number | null,
  agentNames: readonly string[],
): Promise<AgentProcessState | null> {
  if (shellPid === null) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      '/bin/ps',
      ['-A', '-o', 'pid=,ppid=,stat=,comm='],
      { timeout: 3000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout) => {
        resolve(error ? null : agentProcessStateFromPs(stdout, shellPid, agentNames));
      },
    );
  });
}
