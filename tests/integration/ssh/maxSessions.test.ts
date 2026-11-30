/**
 * sshd limits the sessions multiplexed over one connection (MaxSessions, 10 by default). Many
 * terminals + the SFTP channel + remote commands can exceed it; OpenSSH's client then falls back
 * to a direct connection ("disabling multiplexing"), so nothing breaks as long as sign-in needs
 * no interaction (BatchMode helpers would fail otherwise; terminals would prompt in the pane).
 */
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startSshd, type TestSshd } from '../../e2e/helpers/sshd';
import { sshStack, type SshStack } from './helpers';

let sshd: TestSshd;
let stack: SshStack;

beforeAll(async () => {
  sshd = await startSshd({ maxSessions: 2 });
  stack = sshStack(sshd, 'cpm');
  await stack.connections.connect('vt-test');
});

afterAll(async () => {
  await stack.dispose();
  await sshd.stop();
});

it('commands and terminals still work when the master has no session left', async () => {
  const host = stack.host('vt-test');
  expect((await host.fs.stat('/')).type).toBe('directory'); // SFTP: session 1
  const busy = host.exec('/bin/sleep', ['3']); // session 2
  await new Promise((resolve) => setTimeout(resolve, 500));
  const third = await host.exec('/bin/echo', ['third']);
  expect(third.exitCode).toBe(0);
  expect(new TextDecoder().decode(third.stdout)).toBe('third\n');
  expect(new TextDecoder().decode(third.stderr)).toContain('Session open refused by peer');

  await host.spawnTerminal({
    sessionId: 'max1',
    cwd: sshd.remoteRoot,
    cols: 80,
    rows: 24,
    scrollback: 100,
  });
  const terminal = stack.created.at(-1);
  if (!terminal) throw new Error('no terminal');
  // The same ssh command line the daemon would run, with a command instead of the login shell.
  const run = spawnSync(
    terminal.spec.file,
    [...terminal.spec.args.slice(0, -1), 'echo TERMINAL-OK'],
    { cwd: terminal.spec.cwd, env: terminal.spec.env, encoding: 'utf8', timeout: 20_000 },
  );
  expect(run.status).toBe(0);
  expect(run.stdout).toContain('TERMINAL-OK');
  expect((await busy).exitCode).toBe(0);
});
