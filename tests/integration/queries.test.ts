/**
 * Terminal queries (here: device attributes, ESC [ c) must be answered even when no client is
 * attached, otherwise programs that wait for the reply stall in background sessions. With a
 * client attached the client answers, so the daemon must stay silent (no duplicate replies).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createArgs, startTestDaemon, waitFor, type TestDaemon } from './helpers/daemon';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

// Sends ESC [ c with the tty in raw mode and reports what came back within one second.
const PROBE = [
  'import os, sys, termios, tty, select',
  'fd = sys.stdin.fileno()',
  'old = termios.tcgetattr(fd)',
  'tty.setraw(fd)',
  "os.write(1, b'\\x1b[c')",
  "reply = b''",
  'while select.select([fd], [], [], 1.0)[0]:',
  '    reply += os.read(fd, 64)',
  '    if reply.endswith(b"c"): break',
  'termios.tcsetattr(fd, termios.TCSADRAIN, old)',
  "print('REPLY=' + reply.hex() + ' COUNT=' + str(reply.count(b'\\x1b[')))",
].join('\n');

async function daemon(): Promise<TestDaemon> {
  const d = await startTestDaemon();
  cleanups.push(() => d.cleanup());
  return d;
}

describe('terminal queries', () => {
  it('are answered by the daemon while no client is attached', async () => {
    const d = await daemon();
    const args = createArgs('/usr/bin/python3', ['-c', PROBE]);
    await d.client.request('create', args);
    await waitFor(
      async () => (await d.client.request('info', { id: args.id })).status === 'exited',
      {
        timeoutMs: 10_000,
        what: 'probe exit',
      },
    );
    const { snapshot } = await d.client.request('attach', { id: args.id });
    expect(snapshot).toMatch(/REPLY=1b5b3f[0-9a-f]+63 COUNT=1/);
  });

  it('are left to the attached client (the daemon does not answer twice)', async () => {
    const d = await daemon();
    const args = createArgs('/usr/bin/python3', ['-c', `import time; time.sleep(0.5)\n${PROBE}`]);
    await d.client.request('create', args);
    await d.client.request('attach', { id: args.id });
    await waitFor(
      async () => (await d.client.request('info', { id: args.id })).status === 'exited',
      {
        timeoutMs: 10_000,
        what: 'probe exit',
      },
    );
    // The test client is not a terminal and does not answer: nobody replied.
    await d.recorder.waitForText(args.id, 'REPLY= COUNT=0');
  });
});
