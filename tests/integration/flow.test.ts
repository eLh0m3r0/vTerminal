import { afterEach, describe, expect, it } from 'vitest';
import type { DaemonClient } from '../../src/daemon/client';
import { FLOW_HIGH_WATERMARK } from '../../src/shared/protocol/messages';
import { createArgs, startTestDaemon, waitFor, type TestDaemon } from './helpers/daemon';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function daemon(): Promise<TestDaemon> {
  const d = await startTestDaemon();
  cleanups.push(() => d.cleanup());
  return d;
}

/** Counts output bytes of one session on a client; optionally acknowledges them immediately. */
function meter(client: DaemonClient, id: string, autoAck: boolean) {
  const state = { bytes: 0, unacked: 0, tail: '' };
  client.onData((sid, data) => {
    if (sid !== id) return;
    state.bytes += data.byteLength;
    state.tail = (state.tail + Buffer.from(data).toString('latin1')).slice(-4096);
    if (autoAck) client.ack(id, data.byteLength);
    else state.unacked += data.byteLength;
  });
  return state;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const FLOOD = ['-c', 'exec yes vterminal-flood-line-0123456789'];

describe('flow control', () => {
  it('pauses for a client that does not acknowledge, bounds memory, resumes on ack', async () => {
    const d = await daemon();
    const baseline = (await d.client.request('stats', {})).rss;
    const flooder = await d.connect();
    const args = createArgs('/bin/sh', FLOOD);
    await flooder.request('create', args);
    const m = meter(flooder, args.id, false);
    await flooder.request('attach', { id: args.id });
    await waitFor(async () => (await d.client.request('stats', {})).pausedSessions === 1, {
      what: 'pause',
    });
    // What the daemon sent before it paused may still be on its way (slow under load).
    let last = -1;
    await waitFor(
      async () => {
        const settled = m.bytes === last;
        last = m.bytes;
        await sleep(200);
        return settled;
      },
      { what: 'the data sent before the pause' },
    );
    const atPause = m.bytes;
    let peakRss = 0;
    for (let i = 0; i < 10; i += 1) {
      await sleep(100);
      peakRss = Math.max(peakRss, (await d.client.request('stats', {})).rss);
    }
    // Nothing more arrives while paused, and the backlog is about one high watermark.
    expect(m.bytes).toBe(atPause);
    expect(m.bytes).toBeGreaterThan(FLOW_HIGH_WATERMARK / 2);
    expect(m.bytes).toBeLessThan(FLOW_HIGH_WATERMARK + 1024 * 1024);
    expect(peakRss - baseline).toBeLessThan(150 * 1024 * 1024);
    console.log(
      `flood: paused after ${m.bytes} bytes, daemon RSS baseline ${(baseline / 1e6).toFixed(1)} MB, peak ${(peakRss / 1e6).toFixed(1)} MB`,
    );

    flooder.ack(args.id, m.unacked);
    m.unacked = 0;
    await waitFor(() => m.bytes > atPause + 64 * 1024, { what: 'resume after ack' });
    await d.client.request('kill', { id: args.id });
  });

  it('keeps memory bounded and stays responsive with no client attached', async () => {
    const d = await daemon();
    const baseline = (await d.client.request('stats', {})).rss;
    const args = createArgs('/bin/sh', FLOOD);
    await d.client.request('create', args);
    let peakRss = 0;
    let slowest = 0;
    const until = Date.now() + 1500;
    while (Date.now() < until) {
      const t0 = performance.now();
      const stats = await d.client.request('stats', {});
      slowest = Math.max(slowest, performance.now() - t0);
      peakRss = Math.max(peakRss, stats.rss);
      await sleep(50);
    }
    expect(peakRss - baseline).toBeLessThan(150 * 1024 * 1024);
    expect(slowest).toBeLessThan(500);
    await d.client.request('kill', { id: args.id });
  });

  it('a client vanishing while paused does not leave the session stuck', async () => {
    const d = await daemon();
    const args = createArgs('/bin/sh', FLOOD);
    await d.client.request('create', args);
    const reader = await d.connect();
    const healthy = meter(reader, args.id, true);
    await reader.request('attach', { id: args.id });
    await waitFor(() => healthy.bytes > 256 * 1024, { what: 'healthy reader progress' });

    const stalled = await d.connect();
    const s = meter(stalled, args.id, false);
    await stalled.request('attach', { id: args.id });
    await waitFor(() => s.bytes > FLOW_HIGH_WATERMARK / 2, { what: 'stalled client fill' });
    // The stalled client holds the session back for everyone.
    await waitFor(async () => (await d.client.request('stats', {})).pausedSessions === 1, {
      what: 'pause',
    });
    const before = healthy.bytes;
    await sleep(200);
    expect(healthy.bytes - before).toBeLessThan(1024 * 1024);

    // Vanish abruptly without detaching.
    stalled.close();
    const resumedFrom = healthy.bytes;
    await waitFor(() => healthy.bytes > resumedFrom + 1024 * 1024, {
      what: 'progress after vanish',
    });
    const late = await d.connect();
    const lateMeter = meter(late, args.id, true);
    await late.request('attach', { id: args.id });
    await waitFor(() => lateMeter.bytes > 64 * 1024, { what: 'new client receives output' });
    await d.client.request('kill', { id: args.id });
  });

  it('Ctrl-C stops a flood and the prompt returns quickly', async () => {
    const d = await daemon();
    const client = await d.connect();
    const args = createArgs('/bin/sh', []);
    await client.request('create', args);
    const m = meter(client, args.id, true);
    // The prompt may already be on screen (snapshot) when the attach answers.
    const { snapshot } = await client.request('attach', { id: args.id });
    await waitFor(() => snapshot.includes('PROMPT> ') || m.tail.includes('PROMPT> '));
    client.write(args.id, 'yes vterminal-flood\n');
    await waitFor(() => m.bytes > 4 * 1024 * 1024, { what: 'flood output', timeoutMs: 10_000 });
    m.tail = '';
    const t0 = performance.now();
    client.write(args.id, '\x03');
    await waitFor(() => /PROMPT> $/.test(m.tail), { what: 'prompt after ^C', intervalMs: 2 });
    const latency = performance.now() - t0;
    console.log(`ctrl-c → prompt: ${latency.toFixed(0)} ms`);
    expect(latency).toBeLessThan(500);
    await client.request('kill', { id: args.id });
  });
});
