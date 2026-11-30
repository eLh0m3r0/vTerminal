import { createConnection, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeJsonFrame, FrameDecoder, KIND_DATA } from '../../src/shared/protocol/frames';
import { PROTOCOL_VERSION } from '../../src/shared/protocol/messages';
import { homeLayout } from '../../src/shared/protocol/paths';
import { createArgs, isAlive, startTestDaemon, waitFor, type TestDaemon } from './helpers/daemon';

let d: TestDaemon;
let sessionId: string;
beforeAll(async () => {
  d = await startTestDaemon();
  const info = await d.client.request('create', createArgs('/bin/sh', []));
  sessionId = info.id;
  await d.recorder.attach(sessionId);
  await d.recorder.waitForText(sessionId, 'PROMPT> ');
});
afterAll(async () => {
  await d.cleanup();
});

interface Raw {
  readonly socket: Socket;
  readonly messages: unknown[];
  readonly closed: Promise<void>;
}

function connect(): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(homeLayout(d.home).socket);
    const decoder = new FrameDecoder();
    const messages: unknown[] = [];
    const closed = new Promise<void>((r) => socket.once('close', () => r()));
    socket.on('data', (chunk: Buffer) => {
      for (const frame of decoder.push(chunk)) if (frame.kind === 1) messages.push(frame.message);
    });
    socket.on('error', () => undefined);
    socket.once('connect', () => resolve({ socket, messages, closed }));
    socket.once('error', reject);
  });
}

async function helloed(): Promise<Raw> {
  const raw = await connect();
  raw.socket.write(encodeJsonFrame({ t: 'hello', protocol: PROTOCOL_VERSION, client: 'fuzz' }));
  await waitFor(() => raw.messages.length > 0, { what: 'welcome' });
  return raw;
}

function frame(body: Uint8Array): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.byteLength);
  return Buffer.concat([head, body]);
}

/** The daemon is alive and the long-lived session still echoes. */
async function healthy(marker: string): Promise<void> {
  expect(isAlive(d.pid)).toBe(true);
  d.client.write(sessionId, `echo ${marker}\n`);
  await d.recorder.waitForText(sessionId, `${marker}\r\nPROMPT> `);
}

describe('malformed input never crashes the daemon', () => {
  const cases: [string, Buffer][] = [
    ['oversized length', Buffer.from([0xff, 0xff, 0xff, 0xff, 1, 2, 3])],
    ['empty body', frame(new Uint8Array(0))],
    ['unknown frame kind', frame(Uint8Array.from([9, 1, 2]))],
    ['invalid JSON', frame(Buffer.concat([Buffer.from([1]), Buffer.from('{"t":')]))],
    ['invalid UTF-8 JSON', frame(Uint8Array.from([1, 0xff, 0xfe, 0x7b]))],
    [
      'data frame with bad id',
      frame(Buffer.concat([Buffer.from([KIND_DATA, 3]), Buffer.from('a/b'), Buffer.from('x')])),
    ],
    ['data frame with overlong id length', frame(Uint8Array.from([KIND_DATA, 200, 65]))],
    [
      'unknown control message',
      frame(Buffer.concat([Buffer.from([1]), Buffer.from('{"t":"bogus"}')])),
    ],
    [
      'request without rid',
      frame(Buffer.concat([Buffer.from([1]), Buffer.from('{"t":"req","op":"list"}')])),
    ],
    [
      'malformed ack',
      frame(Buffer.concat([Buffer.from([1]), Buffer.from('{"t":"ack","id":"x","bytes":-1}')])),
    ],
  ];

  it.each(cases)('drops the connection on %s', async (name, payload) => {
    const raw = await helloed();
    raw.socket.write(payload);
    await raw.closed;
    expect(raw.messages[0]).toMatchObject({ t: 'welcome' });
    await healthy(`ok-${name.replace(/\W/g, '')}`);
  });

  it('answers invalid requests with bad-request and keeps the connection', async () => {
    const raw = await helloed();
    raw.socket.write(encodeJsonFrame({ t: 'req', rid: 7, op: 'nope', args: {} }));
    raw.socket.write(encodeJsonFrame({ t: 'req', rid: 8, op: 'kill', args: { id: 42 } }));
    raw.socket.write(encodeJsonFrame({ t: 'req', rid: 9, op: 'list', args: { extra: true } }));
    raw.socket.write(encodeJsonFrame({ t: 'req', rid: 10, op: 'list', args: {} }));
    const deadline = Date.now() + 5000;
    while (raw.messages.length < 5 && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 10));
    const summary = (
      raw.messages.slice(1, 4) as { rid: number; ok: boolean; error?: { code: string } }[]
    ).map((m) => [m.rid, m.ok, m.error?.code]);
    expect(summary).toEqual([
      [7, false, 'bad-request'],
      [8, false, 'bad-request'],
      [9, false, 'bad-request'],
    ]);
    expect(raw.messages[4]).toMatchObject({ rid: 10, ok: true });
    raw.socket.destroy();
  });

  it('handles frames split across arbitrary chunk boundaries', async () => {
    const raw = await connect();
    const bytes = Buffer.concat([
      encodeJsonFrame({ t: 'hello', protocol: PROTOCOL_VERSION, client: 'split' }),
      encodeJsonFrame({ t: 'req', rid: 1, op: 'list', args: {} }),
    ]);
    for (const byte of bytes) raw.socket.write(Buffer.from([byte]));
    const deadline = Date.now() + 5000;
    while (raw.messages.length < 2 && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 10));
    expect(raw.messages[1]).toMatchObject({ t: 'res', rid: 1, ok: true });
    raw.socket.destroy();
  });

  it('survives seeded random garbage before and after the handshake', async () => {
    let seed = 0x5eed1234;
    const random = (): number => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / 0x100000000;
    };
    for (let round = 0; round < 120; round += 1) {
      const raw = round % 2 === 0 ? await connect() : await helloed();
      const length = 1 + Math.floor(random() * 300);
      const garbage = Buffer.alloc(length);
      for (let i = 0; i < length; i += 1) garbage[i] = Math.floor(random() * 256);
      // Every third round use a plausible small length prefix so the body parser is exercised.
      if (round % 3 === 0 && length > 5) garbage.writeUInt32BE(length - 4, 0);
      raw.socket.write(garbage);
      raw.socket.end();
      await raw.closed;
    }
    await healthy('after-fuzz');
    expect((await d.client.request('stats', {})).clients).toBe(1);
  });
});
