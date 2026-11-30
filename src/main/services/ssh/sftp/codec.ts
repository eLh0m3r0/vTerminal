/**
 * SFTP protocol version 3 (draft-ietf-secsh-filexfer-02, as implemented by OpenSSH), pure
 * encoding/decoding without I/O. Packets on the wire: `uint32 length | byte type | payload`;
 * every request after INIT carries a `uint32 request-id` first.
 */

export const SFTP_VERSION = 3;

export const FXP = {
  INIT: 1,
  VERSION: 2,
  OPEN: 3,
  CLOSE: 4,
  READ: 5,
  WRITE: 6,
  LSTAT: 7,
  FSTAT: 8,
  SETSTAT: 9,
  FSETSTAT: 10,
  OPENDIR: 11,
  READDIR: 12,
  REMOVE: 13,
  MKDIR: 14,
  RMDIR: 15,
  REALPATH: 16,
  STAT: 17,
  RENAME: 18,
  READLINK: 19,
  SYMLINK: 20,
  STATUS: 101,
  HANDLE: 102,
  DATA: 103,
  NAME: 104,
  ATTRS: 105,
  EXTENDED: 200,
  EXTENDED_REPLY: 201,
} as const;

export const STATUS = {
  OK: 0,
  EOF: 1,
  NO_SUCH_FILE: 2,
  PERMISSION_DENIED: 3,
  FAILURE: 4,
  BAD_MESSAGE: 5,
  NO_CONNECTION: 6,
  CONNECTION_LOST: 7,
  OP_UNSUPPORTED: 8,
} as const;

export const ATTR = {
  SIZE: 0x1,
  UIDGID: 0x2,
  PERMISSIONS: 0x4,
  ACMODTIME: 0x8,
  EXTENDED: 0x80000000,
} as const;

export const OPEN_FLAGS = {
  READ: 0x1,
  WRITE: 0x2,
  APPEND: 0x4,
  CREAT: 0x8,
  TRUNC: 0x10,
  EXCL: 0x20,
} as const;

/** POSIX file type bits inside `permissions`. */
export const S_IFMT = 0o170000;
export const S_IFDIR = 0o040000;
export const S_IFREG = 0o100000;
export const S_IFLNK = 0o120000;

/** Largest packet we accept (OpenSSH's sftp-server limit is 256 KiB + header). */
export const MAX_PACKET_BYTES = 1024 * 1024;

export interface SftpAttrs {
  readonly size?: number;
  readonly uid?: number;
  readonly gid?: number;
  readonly permissions?: number;
  readonly atime?: number;
  readonly mtime?: number;
}

export class SftpProtocolError extends Error {
  override name = 'SftpProtocolError';
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// ---------------------------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------------------------

/** Growable big-endian buffer. */
export class PacketWriter {
  private buffer = new Uint8Array(256);
  private view = new DataView(this.buffer.buffer);
  private length = 4; // room for the length prefix

  private ensure(extra: number): void {
    if (this.length + extra <= this.buffer.length) return;
    let size = this.buffer.length * 2;
    while (size < this.length + extra) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buffer.subarray(0, this.length));
    this.buffer = next;
    this.view = new DataView(next.buffer);
  }

  u8(value: number): this {
    this.ensure(1);
    this.view.setUint8(this.length, value);
    this.length += 1;
    return this;
  }

  u32(value: number): this {
    this.ensure(4);
    this.view.setUint32(this.length, value >>> 0);
    this.length += 4;
    return this;
  }

  u64(value: number): this {
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`invalid u64 ${value}`);
    this.ensure(8);
    this.view.setBigUint64(this.length, BigInt(value));
    this.length += 8;
    return this;
  }

  bytes(value: Uint8Array): this {
    this.u32(value.byteLength);
    this.ensure(value.byteLength);
    this.buffer.set(value, this.length);
    this.length += value.byteLength;
    return this;
  }

  string(value: string): this {
    return this.bytes(encoder.encode(value));
  }

  attrs(attrs: SftpAttrs): this {
    let flags = 0;
    if (attrs.size !== undefined) flags |= ATTR.SIZE;
    if (attrs.uid !== undefined && attrs.gid !== undefined) flags |= ATTR.UIDGID;
    if (attrs.permissions !== undefined) flags |= ATTR.PERMISSIONS;
    if (attrs.atime !== undefined && attrs.mtime !== undefined) flags |= ATTR.ACMODTIME;
    this.u32(flags);
    if (attrs.size !== undefined) this.u64(attrs.size);
    if (flags & ATTR.UIDGID) this.u32(attrs.uid ?? 0).u32(attrs.gid ?? 0);
    if (attrs.permissions !== undefined) this.u32(attrs.permissions);
    if (flags & ATTR.ACMODTIME) this.u32(attrs.atime ?? 0).u32(attrs.mtime ?? 0);
    return this;
  }

  /** The finished packet including its length prefix. */
  finish(): Uint8Array {
    this.view.setUint32(0, this.length - 4);
    return this.buffer.slice(0, this.length);
  }
}

export function encodeInit(version = SFTP_VERSION): Uint8Array {
  return new PacketWriter().u8(FXP.INIT).u32(version).finish();
}

/** Starts a request packet: type + request id. */
export function request(type: number, id: number): PacketWriter {
  return new PacketWriter().u8(type).u32(id);
}

// ---------------------------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------------------------

export class PacketReader {
  private offset = 0;
  private readonly view: DataView;

  constructor(private readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  private need(bytes: number): void {
    if (this.offset + bytes > this.data.byteLength)
      throw new SftpProtocolError('truncated SFTP packet');
  }

  get remaining(): number {
    return this.data.byteLength - this.offset;
  }

  u8(): number {
    this.need(1);
    const value = this.view.getUint8(this.offset);
    this.offset += 1;
    return value;
  }

  u32(): number {
    this.need(4);
    const value = this.view.getUint32(this.offset);
    this.offset += 4;
    return value;
  }

  u64(): number {
    this.need(8);
    const value = this.view.getBigUint64(this.offset);
    this.offset += 8;
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new SftpProtocolError('u64 out of range');
    return Number(value);
  }

  bytes(): Uint8Array {
    const length = this.u32();
    this.need(length);
    const value = this.data.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }

  string(): string {
    return decoder.decode(this.bytes());
  }

  attrs(): SftpAttrs {
    const flags = this.u32();
    const out: { -readonly [K in keyof SftpAttrs]: SftpAttrs[K] } = {};
    if (flags & ATTR.SIZE) out.size = this.u64();
    if (flags & ATTR.UIDGID) {
      out.uid = this.u32();
      out.gid = this.u32();
    }
    if (flags & ATTR.PERMISSIONS) out.permissions = this.u32();
    if (flags & ATTR.ACMODTIME) {
      out.atime = this.u32();
      out.mtime = this.u32();
    }
    if (flags & ATTR.EXTENDED) {
      const count = this.u32();
      for (let i = 0; i < count; i++) {
        this.bytes();
        this.bytes();
      }
    }
    return out;
  }
}

/** Splits a byte stream into packets (type + payload, without the length prefix). */
export class PacketFramer {
  private chunks: Uint8Array[] = [];
  private buffered = 0;

  push(chunk: Uint8Array): Uint8Array[] {
    this.chunks.push(chunk);
    this.buffered += chunk.byteLength;
    const packets: Uint8Array[] = [];
    for (;;) {
      if (this.buffered < 4) break;
      const head = this.peek(4);
      const length = new DataView(head.buffer, head.byteOffset, 4).getUint32(0);
      if (length < 1 || length > MAX_PACKET_BYTES)
        throw new SftpProtocolError(`invalid SFTP packet length ${length}`);
      if (this.buffered < 4 + length) break;
      const all = this.take(4 + length);
      packets.push(all.subarray(4));
    }
    return packets;
  }

  private flatten(): Uint8Array {
    if (this.chunks.length === 1) return this.chunks[0] as Uint8Array;
    const out = new Uint8Array(this.buffered);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    this.chunks = [out];
    return out;
  }

  private peek(bytes: number): Uint8Array {
    const first = this.chunks[0] as Uint8Array;
    return first.byteLength >= bytes ? first : this.flatten();
  }

  private take(bytes: number): Uint8Array {
    const all = this.flatten();
    const taken = all.subarray(0, bytes);
    const rest = all.subarray(bytes);
    this.chunks = rest.byteLength > 0 ? [rest] : [];
    this.buffered = rest.byteLength;
    return taken;
  }
}

export interface VersionInfo {
  readonly version: number;
  readonly extensions: ReadonlyMap<string, string>;
}

export function decodeVersion(packet: Uint8Array): VersionInfo {
  const reader = new PacketReader(packet);
  if (reader.u8() !== FXP.VERSION) throw new SftpProtocolError('expected SSH_FXP_VERSION');
  const version = reader.u32();
  const extensions = new Map<string, string>();
  while (reader.remaining > 0) extensions.set(reader.string(), reader.string());
  return { version, extensions };
}

export interface NameEntry {
  readonly filename: string;
  readonly longname: string;
  readonly attrs: SftpAttrs;
}

export type Response =
  | {
      readonly type: 'status';
      readonly id: number;
      readonly code: number;
      readonly message: string;
    }
  | { readonly type: 'handle'; readonly id: number; readonly handle: Uint8Array }
  | { readonly type: 'data'; readonly id: number; readonly data: Uint8Array }
  | { readonly type: 'name'; readonly id: number; readonly entries: readonly NameEntry[] }
  | { readonly type: 'attrs'; readonly id: number; readonly attrs: SftpAttrs }
  | { readonly type: 'extended'; readonly id: number; readonly payload: PacketReader };

export function decodeResponse(packet: Uint8Array): Response {
  const reader = new PacketReader(packet);
  const type = reader.u8();
  const id = reader.u32();
  switch (type) {
    case FXP.STATUS: {
      const code = reader.u32();
      // Error message and language tag are optional in some old servers.
      const message = reader.remaining >= 4 ? reader.string() : '';
      return { type: 'status', id, code, message };
    }
    case FXP.HANDLE:
      return { type: 'handle', id, handle: reader.bytes().slice() };
    case FXP.DATA:
      return { type: 'data', id, data: reader.bytes() };
    case FXP.NAME: {
      const count = reader.u32();
      const entries: NameEntry[] = [];
      for (let i = 0; i < count; i++) {
        entries.push({
          filename: reader.string(),
          longname: reader.string(),
          attrs: reader.attrs(),
        });
      }
      return { type: 'name', id, entries };
    }
    case FXP.ATTRS:
      return { type: 'attrs', id, attrs: reader.attrs() };
    case FXP.EXTENDED_REPLY:
      return { type: 'extended', id, payload: reader };
    default:
      throw new SftpProtocolError(`unexpected SFTP packet type ${type}`);
  }
}
