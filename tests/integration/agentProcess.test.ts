/**
 * Round 3 N9: "done" comes from the agent's process. A real process named like an agent (argv[0],
 * which is what ps reports), below a real shell: running, stopped (as ^Z leaves it), gone.
 */
import { execFileSync, spawn } from 'node:child_process';
import { afterEach, expect, it } from 'vitest';
import { agentProcessState } from '../../src/main/services/agents/processes';
import { waitFor, waitForExit } from './helpers/daemon';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

it('tells a running, a stopped and an ended agent apart', async () => {
  const name = 'vtfakeagent';
  const shell = spawn('/bin/sh', ['-c', `/bin/bash -c 'exec -a ${name} /bin/sleep 60' & wait`], {
    stdio: 'ignore',
  });
  const shellPid = shell.pid as number;
  cleanups.push(() => {
    shell.kill('SIGKILL');
  });
  let agentPid = 0;
  await waitFor(() => {
    try {
      const out = execFileSync('/usr/bin/pgrep', ['-P', String(shellPid)], { encoding: 'utf8' });
      agentPid = Number(out.trim().split('\n')[0]);
    } catch {
      return false;
    }
    return agentPid > 0;
  });
  cleanups.push(() => {
    try {
      process.kill(agentPid, 'SIGKILL');
    } catch {
      // already gone
    }
  });
  await waitFor(async () => (await agentProcessState(shellPid, [name])) === 'running');
  process.kill(agentPid, 'SIGSTOP');
  await waitFor(async () => (await agentProcessState(shellPid, [name])) === 'stopped');
  process.kill(agentPid, 'SIGKILL');
  await waitForExit(agentPid);
  await waitFor(async () => (await agentProcessState(shellPid, [name])) === 'gone');
  expect(await agentProcessState(shellPid, ['codex'])).toBe('gone');
});
