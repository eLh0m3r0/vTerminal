import { afterEach, describe, expect, it } from 'vitest';
import { createArgs, startTestDaemon, type TestDaemon } from './helpers/daemon';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function daemon(): Promise<TestDaemon> {
  const d = await startTestDaemon();
  cleanups.push(() => d.cleanup());
  return d;
}

/** A shell script printing escape sequences, then waiting so the session stays alive. */
async function run(d: TestDaemon, script: string, attach: boolean): Promise<string> {
  const info = await d.client.request('create', createArgs('/bin/sh', ['-c', script]));
  if (attach) await d.client.request('attach', { id: info.id });
  return info.id;
}

describe('program status and notification signals', () => {
  it('answers the status-protocol probe itself and forwards status reports', async () => {
    const d = await daemon();
    // Reads the probe reply from its stdin and echoes it back visibly (hex), then reports.
    const id = await run(
      d,
      String.raw`stty raw -echo; printf '\033]7501;?\007'; reply=$(dd bs=1 count=10 2>/dev/null | od -An -tx1 | tr -d ' \n'); printf '\033]7501;state=working:app=claude-code\007'; printf '\033]7501;state=blocked:app=claude-code:kind=permission:msg=QWxsb3c/\007'; echo "reply=$reply"; sleep 5`,
      true,
    );
    await d.recorder.waitForText(id, 'reply=');
    // ESC ] 7 5 0 1 ; ? ESC \
    expect(d.recorder.text(id)).toContain('reply=1b5d373530313b3f1b5c');
    const blocked = await d.recorder.waitForEvent(
      'signal',
      (e) => e.id === id && e.signal.kind === 'status' && e.signal.state === 'blocked',
    );
    expect(blocked.signal).toEqual({
      kind: 'status',
      state: 'blocked',
      app: 'claude-code',
      reason: 'permission',
      message: 'Allow?',
    });
    expect(
      d.recorder.events.some(
        (e) =>
          e.type === 'signal' &&
          e.id === id &&
          e.signal.kind === 'status' &&
          e.signal.state === 'working',
      ),
    ).toBe(true);
  });

  it('forwards OSC 9 / 777 / 99 notifications (throttled) and ConEmu progress', async () => {
    const d = await daemon();
    const id = await run(
      d,
      String.raw`printf '\033]9;4;3;\007'; printf '\033]9;Build done\007'; printf '\033]9;flood\007'; sleep 0.4; printf '\033]777;notify;Codex;Approve?\007'; sleep 0.4; printf '\033]99;i=1;Kitty says hi\033\\'; sleep 5`,
      false,
    );
    await d.recorder.waitForEvent(
      'signal',
      (e) => e.id === id && e.signal.kind === 'notify' && e.signal.title === 'Kitty says hi',
    );
    const signals = d.recorder.events.flatMap((e) =>
      e.type === 'signal' && e.id === id ? [e.signal] : [],
    );
    expect(signals).toEqual([
      { kind: 'progress', state: 'busy' },
      { kind: 'notify', body: 'Build done' },
      { kind: 'notify', title: 'Codex', body: 'Approve?' },
      { kind: 'notify', title: 'Kitty says hi' },
    ]);
  });
});
