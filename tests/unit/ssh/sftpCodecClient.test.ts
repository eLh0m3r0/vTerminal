import { describe, expect, it } from 'vitest';
import type { HostError } from '@shared/host/types';
import {
  ATTR,
  decodeResponse,
  decodeVersion,
  encodeInit,
  FXP,
  PacketFramer,
  PacketReader,
  PacketWriter,
  SftpProtocolError,
  STATUS,
} from '../../../src/main/services/ssh/sftp/codec';
import {
  SftpClient,
  statusError,
  type SftpTransport,
} from '../../../src/main/services/ssh/sftp/client';
import { attrsType, toFileStat } from '../../../src/main/services/ssh/sftp/fs';

/** A scriptable in-memory server: `respond` decides the answer to each request packet. */
class FakeTransport implements SftpTransport {
  private dataListener: ((chunk: Uint8Array) => void) | null = null;
  private closeListener: ((reason: string) => void) | null = null;
  readonly sent: { type: number; id: number; reader: PacketReader }[] = [];
  closed = false;
  constructor(
    private readonly respond: (
      type: number,
      id: number,
      reader: PacketReader,
    ) => Uint8Array[] | null,
    private readonly extensions: Record<string, string> = {},
  ) {}

  send(data: Uint8Array): void {
    const reader = new PacketReader(data.subarray(4));
    const type = reader.u8();
    if (type === FXP.INIT) {
      const w = new PacketWriter().u8(FXP.VERSION).u32(3);
      for (const [name, value] of Object.entries(this.extensions)) w.string(name).string(value);
      queueMicrotask(() => this.dataListener?.(w.finish()));
      return;
    }
    const id = reader.u32();
    this.sent.push({ type, id, reader });
    const answers = this.respond(type, id, reader);
    if (answers) for (const answer of answers) queueMicrotask(() => this.dataListener?.(answer));
  }
  onData(listener: (chunk: Uint8Array) => void): void {
    this.dataListener = listener;
  }
  onClose(listener: (reason: string) => void): void {
    this.closeListener = listener;
  }
  close(): void {
    this.closed = true;
  }
  /** Delivers raw bytes from the "server". */
  push(bytes: Uint8Array): void {
    this.dataListener?.(bytes);
  }
  die(reason: string): void {
    this.closeListener?.(reason);
  }
}

const status = (id: number, code: number, message = ''): Uint8Array =>
  new PacketWriter().u8(FXP.STATUS).u32(id).u32(code).string(message).string('').finish();

describe('codec', () => {
  it('encodes INIT and decodes VERSION with extensions', () => {
    expect([...encodeInit()]).toEqual([0, 0, 0, 5, 1, 0, 0, 0, 3]);
    const version = new PacketWriter()
      .u8(FXP.VERSION)
      .u32(3)
      .string('posix-rename@openssh.com')
      .string('1')
      .finish();
    const info = decodeVersion(version.subarray(4));
    expect(info.version).toBe(3);
    expect(info.extensions.get('posix-rename@openssh.com')).toBe('1');
    expect(() => decodeVersion(status(1, 0).subarray(4))).toThrow(SftpProtocolError);
  });

  it('round-trips attributes for every flag combination', () => {
    const attrs = {
      size: 2 ** 40 + 5,
      uid: 501,
      gid: 20,
      permissions: 0o100644,
      atime: 1,
      mtime: 1_700_000_000,
    };
    const packet = new PacketWriter().u8(FXP.ATTRS).u32(7).attrs(attrs).finish();
    expect(decodeResponse(packet.subarray(4))).toEqual({ type: 'attrs', id: 7, attrs });
    const empty = new PacketWriter().u8(FXP.ATTRS).u32(8).attrs({}).finish();
    expect(decodeResponse(empty.subarray(4))).toEqual({ type: 'attrs', id: 8, attrs: {} });
    // Extended attributes are skipped.
    const extended = new PacketWriter()
      .u8(FXP.ATTRS)
      .u32(9)
      .u32(ATTR.EXTENDED | ATTR.SIZE)
      .u64(3)
      .u32(1)
      .string('k')
      .string('v')
      .finish();
    expect(decodeResponse(extended.subarray(4))).toEqual({
      type: 'attrs',
      id: 9,
      attrs: { size: 3 },
    });
  });

  it('decodes NAME, HANDLE, DATA and STATUS (with and without message)', () => {
    const name = new PacketWriter()
      .u8(FXP.NAME)
      .u32(1)
      .u32(2)
      .string('a 🧪')
      .string('-rw-r--r-- a')
      .attrs({ size: 1 })
      .string('b')
      .string('drwx b')
      .attrs({})
      .finish();
    const decoded = decodeResponse(name.subarray(4));
    expect(decoded.type === 'name' && decoded.entries.map((e) => e.filename)).toEqual([
      'a 🧪',
      'b',
    ]);
    const bare = new PacketWriter().u8(FXP.STATUS).u32(2).u32(STATUS.EOF).finish();
    expect(decodeResponse(bare.subarray(4))).toEqual({
      type: 'status',
      id: 2,
      code: 1,
      message: '',
    });
    expect(() => decodeResponse(new PacketWriter().u8(99).u32(1).finish().subarray(4))).toThrow(
      SftpProtocolError,
    );
    expect(() => decodeResponse(new Uint8Array([FXP.HANDLE, 0, 0, 0, 1, 0, 0, 0, 9]))).toThrow(
      /truncated/,
    );
  });

  it('frames packets split and merged arbitrarily', () => {
    const packets = [status(1, 0), status(2, 1, 'eof'), status(3, 2, 'x'.repeat(5000))];
    const stream = new Uint8Array(packets.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const p of packets) {
      stream.set(p, offset);
      offset += p.length;
    }
    for (const step of [1, 3, 7, 4096, stream.length]) {
      const framer = new PacketFramer();
      const out: Uint8Array[] = [];
      for (let i = 0; i < stream.length; i += step)
        out.push(...framer.push(stream.subarray(i, i + step)));
      expect(out.map((p) => decodeResponse(p).id)).toEqual([1, 2, 3]);
    }
    expect(() => new PacketFramer().push(new Uint8Array([0x7f, 0, 0, 0]))).toThrow(/length/);
    expect(() => new PacketFramer().push(new Uint8Array([0, 0, 0, 0]))).toThrow(/length/);
  });

  it('rejects unsafe u64 values', () => {
    expect(() => new PacketWriter().u64(-1)).toThrow(RangeError);
    const big = new PacketWriter()
      .u8(FXP.ATTRS)
      .u32(1)
      .u32(ATTR.SIZE)
      .u32(0xffffffff)
      .u32(0xffffffff)
      .finish();
    expect(() => decodeResponse(big.subarray(4))).toThrow(/range/);
  });

  it('maps file types and modes', () => {
    expect(attrsType({ permissions: 0o040755 })).toBe('directory');
    expect(attrsType({ permissions: 0o120777 })).toBe('symlink');
    expect(attrsType({ permissions: 0o010644 })).toBe('other');
    expect(attrsType({}, 'drwxr-xr-x 1 a')).toBe('directory');
    expect(attrsType({}, 'lrwx')).toBe('symlink');
    expect(attrsType({}, '-rw')).toBe('file');
    expect(toFileStat({ size: 4, mtime: 2, permissions: 0o104755 })).toEqual({
      type: 'file',
      size: 4,
      mtimeMs: 2000,
      mode: 0o4755,
    });
  });
});

describe('SftpClient', () => {
  it('pipelines requests and matches out-of-order responses by id', async () => {
    const held: [number, number][] = [];
    const transport = new FakeTransport((type, id) => {
      held.push([type, id]);
      return null;
    });
    const client = await SftpClient.connect(transport);
    const results = [client.remove('/a'), client.remove('/b'), client.remove('/c')];
    expect(client.outstanding).toBe(3);
    const ids = held.map(([, id]) => id);
    transport.push(status(ids[2] as number, STATUS.OK));
    transport.push(status(ids[0] as number, STATUS.NO_SUCH_FILE, 'No such file'));
    transport.push(status(ids[1] as number, STATUS.PERMISSION_DENIED, 'Permission denied'));
    const settled = await Promise.allSettled(results);
    expect(settled[2]?.status).toBe('fulfilled');
    expect(
      settled.map((r) => (r.status === 'rejected' ? (r.reason as HostError).code : 'ok')),
    ).toEqual(['not-found', 'permission-denied', 'ok']);
    // Responses for unknown ids are ignored.
    transport.push(status(999, STATUS.OK));
    expect(client.outstanding).toBe(0);
  });

  it('times out, cancels and ignores late responses', async () => {
    const transport = new FakeTransport(() => null);
    const client = await SftpClient.connect(transport, { timeoutMs: 50 });
    const timedOut = client.stat('/slow');
    await expect(timedOut).rejects.toMatchObject({ code: 'timeout', path: '/slow' });
    const controller = new AbortController();
    const cancelled = client.stat('/x', { signal: controller.signal });
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ code: 'aborted' });
    transport.push(status(transport.sent[0]?.id as number, STATUS.OK));
    expect(client.outstanding).toBe(0);
    await expect(client.stat('/y', { signal: AbortSignal.abort() })).rejects.toMatchObject({
      code: 'aborted',
    });
  });

  it('a request waiting behind others does not time out while the server keeps answering', async () => {
    // A slow link: the server works through a deep pipeline one answer at a time. Only a
    // connection that goes silent may time requests out — not the time spent queued.
    const queue: number[] = [];
    const transport = new FakeTransport((_type, id) => {
      queue.push(id);
      return null;
    });
    const client = await SftpClient.connect(transport, { timeoutMs: 120 });
    const timer = setInterval(() => {
      const id = queue.shift();
      if (id !== undefined) transport.push(status(id, STATUS.OK));
    }, 25);
    try {
      const started = Date.now();
      // 20 answers × 25 ms = 0.5 s in total, four times the timeout.
      await Promise.all(Array.from({ length: 20 }, (_, i) => client.remove(`/f${i}`)));
      expect(Date.now() - started).toBeGreaterThan(400);
    } finally {
      clearInterval(timer);
    }
    // A server that stops answering still times every pending request out.
    const stalled = Array.from({ length: 3 }, (_, i) => client.remove(`/g${i}`));
    for (const request of stalled) await expect(request).rejects.toMatchObject({ code: 'timeout' });
  });

  it('closes a handle whose OPEN answer arrives after the request timed out or was cancelled', async () => {
    const transport = new FakeTransport(() => null);
    const client = await SftpClient.connect(transport, { timeoutMs: 40 });
    const handleReply = (id: number, handle: number[]): Uint8Array =>
      new PacketWriter().u8(FXP.HANDLE).u32(id).bytes(new Uint8Array(handle)).finish();
    await expect(client.open('/slow', 1)).rejects.toMatchObject({ code: 'timeout' });
    const controller = new AbortController();
    const cancelled = client.opendir('/dir', { signal: controller.signal });
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ code: 'aborted' });
    const [open, opendir] = transport.sent.map((packet) => packet.id);
    transport.push(handleReply(open as number, [7, 7]));
    transport.push(handleReply(opendir as number, [8]));
    const closes = transport.sent.filter((packet) => packet.type === FXP.CLOSE);
    expect(closes.map((packet) => [...packet.reader.bytes()])).toEqual([[7, 7], [8]]);
    // Late answers that are not handles need nothing; nothing else is sent.
    const late = client.stat('/late');
    await expect(late).rejects.toMatchObject({ code: 'timeout' });
    transport.push(status(transport.sent.at(-1)?.id as number, STATUS.OK));
    expect(transport.sent.filter((packet) => packet.type === FXP.CLOSE)).toHaveLength(2);
  });

  it('fails every pending request when the transport dies, and stays closed', async () => {
    const transport = new FakeTransport(() => null);
    const client = await SftpClient.connect(transport);
    const reasons: string[] = [];
    client.onClose((reason) => reasons.push(reason));
    const pending = [client.stat('/a'), client.readlink('/b')];
    transport.die('connection reset');
    for (const p of pending) await expect(p).rejects.toMatchObject({ code: 'unavailable' });
    expect(client.closed).toBe(true);
    expect(reasons).toEqual(['connection reset']);
    await expect(client.stat('/c')).rejects.toMatchObject({ code: 'unavailable' });
    client.onClose((reason) => reasons.push(`late ${reason}`));
    expect(reasons).toEqual(['connection reset', 'late connection reset']);
  });

  it('closes on malformed packets', async () => {
    const transport = new FakeTransport(() => null);
    const client = await SftpClient.connect(transport);
    const pending = client.stat('/a');
    transport.push(new Uint8Array([0, 0, 0, 5, 42, 0, 0, 0, 1]));
    await expect(pending).rejects.toMatchObject({ code: 'unavailable' });
    expect(transport.closed).toBe(true);
  });

  it('handshake failures: wrong version, no answer, dead process', async () => {
    const wrong: SftpTransport = {
      send: () => undefined,
      onData: (listener) => {
        queueMicrotask(() => listener(new PacketWriter().u8(FXP.VERSION).u32(6).finish()));
      },
      onClose: () => undefined,
      close: () => undefined,
    };
    await expect(SftpClient.connect(wrong)).rejects.toThrow(/version 6/);
    const silent: SftpTransport = {
      send: () => undefined,
      onData: () => undefined,
      onClose: () => undefined,
      close: () => undefined,
    };
    await expect(SftpClient.connect(silent, { timeoutMs: 30 })).rejects.toMatchObject({
      code: 'timeout',
    });
    const dead: SftpTransport = {
      send: () => undefined,
      onData: () => undefined,
      onClose: (listener) => {
        queueMicrotask(() => listener('ssh: Could not resolve hostname'));
      },
      close: () => undefined,
    };
    const failure = SftpClient.connect(dead);
    await expect(failure).rejects.toMatchObject({ code: 'unavailable' });
    await expect(failure).rejects.toThrow(/resolve/);
  });

  it('extensions are used only when offered', async () => {
    const plain = await SftpClient.connect(new FakeTransport(() => null));
    await expect(plain.posixRename('/a', '/b')).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(plain.fsync(new Uint8Array([1]))).resolves.toBeUndefined();
    expect(await plain.limits()).toBeNull();
    const limits = new FakeTransport(
      (_type, id) => [
        new PacketWriter()
          .u8(FXP.EXTENDED_REPLY)
          .u32(id)
          .u64(262_144)
          .u64(261_120)
          .u64(261_120)
          .u64(1024)
          .finish(),
      ],
      { 'limits@openssh.com': '1' },
    );
    const client = await SftpClient.connect(limits);
    expect(await client.limits()).toEqual({ maxRead: 261_120, maxWrite: 261_120 });
  });

  it('maps statuses to host errors', () => {
    expect(statusError(STATUS.NO_SUCH_FILE, 'No such file', '/p')).toMatchObject({
      code: 'not-found',
      path: '/p',
      message: 'No such file: /p',
    });
    expect(statusError(STATUS.PERMISSION_DENIED, '').code).toBe('permission-denied');
    expect(statusError(STATUS.FAILURE, 'Failure').code).toBe('io');
    expect(statusError(STATUS.CONNECTION_LOST, '').code).toBe('unavailable');
    expect(statusError(STATUS.OP_UNSUPPORTED, '').code).toBe('invalid-argument');
    expect(statusError(STATUS.BAD_MESSAGE, '').message).toBe('SFTP status 5');
  });
});
