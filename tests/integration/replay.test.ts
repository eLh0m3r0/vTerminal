import { afterEach, describe, expect, it } from 'vitest';
import type { DaemonClient } from '../../src/daemon/client';
import { createArgs, Screen, startTestDaemon, waitFor, type TestDaemon } from './helpers/daemon';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function daemon(): Promise<TestDaemon> {
  const d = await startTestDaemon();
  cleanups.push(() => d.cleanup());
  return d;
}

interface Attached {
  readonly screen: Screen;
  /** All live bytes received after the snapshot, as text. */
  live(): string;
  stop(): void;
}

/**
 * Attaches like the app does: apply the snapshot, then every live byte, acknowledging it. Relies
 * on the client's guarantee that live data is delivered after the attach continuation ran.
 */
async function attach(client: DaemonClient, id: string): Promise<Attached> {
  const result = await client.request('attach', { id });
  const screen = new Screen(result);
  cleanups.push(() => screen.dispose());
  let text = '';
  const off = client.onData((sid, data) => {
    if (sid !== id) return;
    text += Buffer.from(data).toString('utf8');
    void screen.write(data).then(() => client.ack(id, data.byteLength));
  });
  return { screen, live: () => text, stop: off };
}

function cursor(screen: Screen): [number, number] {
  const b = screen.term.buffer.active;
  return [b.cursorX, b.cursorY];
}

const TUI_SCRIPT = [
  "printf 'line1 \\033[1;31mred\\033[0m \\033[38;2;10;20;30mtrue\\033[0m \\033[4munder\\033[0m\\n'",
  "i=0; while [ $i -lt 50 ]; do printf 'scroll %d\\n' $i; i=$((i+1)); done",
  "printf '\\033[?2004h\\033[?1h\\033[?1049h\\033[2J\\033[H\\033[7mTUI\\033[0m wide:漢字 emoji:🙂\\033[5;10Hcursor-here'",
  'read x',
  "printf '\\033[3;3Hafter-input'",
  'exec sleep 60',
].join('; ');

describe('attach snapshot', () => {
  it('reproduces screen, scrollback, colours, alt screen, modes and cursor exactly', async () => {
    const d = await daemon();
    const args = createArgs('/bin/sh', ['-c', TUI_SCRIPT]);
    await d.client.request('create', args);
    const a = await attach(d.client, args.id);
    await waitFor(
      () => a.live().includes('cursor-here') || a.screen.serialize().includes('cursor-here'),
    );
    d.client.write(args.id, 'x\n');
    await waitFor(() => a.live().includes('after-input'));
    await a.screen.flush();

    const other = await d.connect();
    const b = await attach(other, args.id);
    await b.screen.flush();

    expect(b.screen.lines()).toEqual(a.screen.lines());
    expect(b.screen.serialize()).toEqual(a.screen.serialize());
    expect(cursor(b.screen)).toEqual(cursor(a.screen));
    expect(cursor(b.screen)).toEqual([2 + 'after-input'.length, 2]);
    const { term } = b.screen;
    expect(term.buffer.active.type).toBe('alternate');
    expect(term.modes.bracketedPasteMode).toBe(true);
    expect(term.modes.applicationCursorKeysMode).toBe(true);
    const altLine = term.buffer.active.getLine(0)?.translateToString(true) ?? '';
    expect(altLine).toContain('TUI wide:漢字 emoji:🙂');
    expect(term.buffer.active.getLine(0)?.getCell(0)?.isInverse()).toBeTruthy();
    const normal = term.buffer.normal;
    const normalText = Array.from({ length: normal.length }, (_, i) =>
      normal.getLine(i)?.translateToString(true),
    );
    expect(normalText).toContain('line1 red true under');
    expect(normalText).toContain('scroll 49');
    const redRow = normalText.indexOf('line1 red true under');
    const red = normal.getLine(redRow)?.getCell(6);
    expect(red?.isBold()).toBeTruthy();
    expect(red?.getFgColor()).toBe(1);
    const truecolor = normal.getLine(redRow)?.getCell(10);
    expect(truecolor?.isFgRGB()).toBe(true);
    expect(truecolor?.getFgColor()).toBe((10 << 16) | (20 << 8) | 30);
  });

  it('stays consistent when attaching in the middle of a stream', async () => {
    const d = await daemon();
    const args = createArgs('/bin/sh', ['-c', "seq 1 100000; printf 'END\\n'; exec sleep 60"]);
    await d.client.request('create', args);
    const early = await attach(d.client, args.id);
    const midClient = await d.connect();
    await waitFor(() => early.live().includes('\n5000'));
    const mid = await attach(midClient, args.id);
    // The mid client must have joined while output was still streaming.
    await waitFor(() => early.live().includes('END') && mid.live().includes('END'), {
      timeoutMs: 15_000,
    });
    expect(mid.live().length).toBeGreaterThan(0);
    await early.screen.flush();
    await mid.screen.flush();

    const lateClient = await d.connect();
    const late = await attach(lateClient, args.id);
    await late.screen.flush();
    expect(late.screen.lines().at(-1)).toBe('END');
    expect(mid.screen.lines()).toEqual(late.screen.lines());
    expect(early.screen.lines()).toEqual(late.screen.lines());
    expect(cursor(early.screen)).toEqual(cursor(late.screen));
  });

  it('detach stops output and re-attach from the same client does not duplicate it', async () => {
    const d = await daemon();
    const args = createArgs('/bin/sh', []);
    await d.client.request('create', args);
    const first = await attach(d.client, args.id);
    await waitFor(() => first.screen.lines().some((l) => l.includes('PROMPT>')));
    await d.client.request('detach', { id: args.id });
    first.stop();
    const before = d.recorder.bytes(args.id);
    d.client.write(args.id, 'echo while-detached\n');
    const probe = await d.connect();
    const watcher = await attach(probe, args.id);
    await waitFor(
      () =>
        watcher.screen.lines().some((l) => l === 'while-detached') ||
        watcher.live().includes('while-detached\r\n'),
    );
    expect(d.recorder.bytes(args.id)).toBe(before);

    await d.client.request('attach', { id: args.id });
    const again = await attach(d.client, args.id);
    d.recorder.reset(args.id);
    d.client.write(args.id, 'echo dup-check\n');
    await waitFor(() => again.live().includes('dup-check\r\n'));
    await waitFor(() => watcher.live().includes('dup-check\r\nPROMPT> '));
    await waitFor(() => d.recorder.text(args.id).endsWith('PROMPT> '));
    expect(d.recorder.text(args.id).split('dup-check').length - 1).toBe(2);
  });
});
