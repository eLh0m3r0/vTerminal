/**
 * A malicious SFTP v3 server in memory, as an `SftpTransport`: it serves a tree whose names,
 * types, modes and link targets the test chooses freely — names with "/", "..", NUL, empty or
 * absurdly long names, duplicates, folders without end — exactly what a compromised host could
 * send. Paths are looked up verbatim (`<folder>/<name>`), like a server that does not care.
 */
import {
  FXP,
  PacketReader,
  PacketWriter,
  S_IFDIR,
  S_IFLNK,
  S_IFREG,
  STATUS,
  type SftpAttrs,
} from '../../../../src/main/services/ssh/sftp/codec';
import { SftpClient, type SftpTransport } from '../../../../src/main/services/ssh/sftp/client';
import { SftpFs } from '../../../../src/main/services/ssh/sftp/fs';

export type EvilNode =
  | {
      readonly type: 'dir';
      readonly names: readonly string[];
      readonly mode?: number;
      /** READDIR never says EOF: 'repeat' sends the same batch, 'new' ever new names, 'empty' empty batches. */
      readonly listing?: 'repeat' | 'new' | 'empty';
    }
  | {
      readonly type: 'file';
      readonly data: string;
      readonly mode?: number;
      /** READ: 'empty' answers DATA of 0 bytes, 'endless' never reaches the end, 'fail' a FAILURE, 'oversize' more than asked. */
      readonly reads?: 'empty' | 'endless' | 'fail' | 'oversize' | 'trickle' | 'lying';
    }
  | { readonly type: 'link'; readonly target: string };

export interface EvilOptions {
  /** What the server's error statuses say. */
  readonly statusMessage?: string;
  /** Every OPEN/OPENDIR answers the same handle, even while it is still open. */
  readonly reuseHandles?: boolean;
}

/** Looks a path up; `generate` may answer for paths that are not in the map (endless trees). */
export type EvilTree = (path: string) => EvilNode | undefined;

export function treeOf(nodes: Readonly<Record<string, EvilNode>>): EvilTree {
  return (path) => nodes[path];
}

function attrsOf(node: EvilNode): SftpAttrs {
  const kind = node.type === 'dir' ? S_IFDIR : node.type === 'file' ? S_IFREG : S_IFLNK;
  const mode = node.type === 'link' ? 0o777 : (node.mode ?? (node.type === 'dir' ? 0o755 : 0o644));
  return {
    size: node.type === 'file' ? new TextEncoder().encode(node.data).byteLength : 0,
    permissions: kind | mode,
    atime: 1_700_000_000,
    mtime: 1_700_000_000,
  };
}

const status = (id: number, code: number, message = ''): Uint8Array =>
  new PacketWriter().u8(FXP.STATUS).u32(id).u32(code).string(message).string('').finish();

class EvilTransport implements SftpTransport {
  private dataListener: ((chunk: Uint8Array) => void) | null = null;
  private readonly handles = new Map<string, { path: string; listed: boolean }>();
  private nextHandle = 1;

  private batches = 0;

  constructor(
    private readonly tree: EvilTree,
    private readonly options: EvilOptions,
  ) {}

  private get statusMessage(): string {
    return this.options.statusMessage ?? '';
  }

  private reply(packet: Uint8Array): void {
    queueMicrotask(() => this.dataListener?.(packet));
  }

  private handle(path: string): string {
    const handle = this.options.reuseHandles === true ? 'h' : `h${this.nextHandle++}`;
    // A reused handle keeps answering for the file it was first opened for.
    if (!this.handles.has(handle)) this.handles.set(handle, { path, listed: false });
    return handle;
  }

  send(data: Uint8Array): void {
    const reader = new PacketReader(data.subarray(4));
    const type = reader.u8();
    if (type === FXP.INIT) {
      this.reply(new PacketWriter().u8(FXP.VERSION).u32(3).finish());
      return;
    }
    const id = reader.u32();
    const missing = (): void => {
      this.reply(status(id, STATUS.NO_SUCH_FILE, this.statusMessage));
    };
    switch (type) {
      case FXP.LSTAT:
      case FXP.STAT: {
        const path = reader.string();
        let node = this.tree(path);
        if (type === FXP.STAT && node?.type === 'link') node = this.tree(node.target);
        if (!node) return missing();
        this.reply(new PacketWriter().u8(FXP.ATTRS).u32(id).attrs(attrsOf(node)).finish());
        return;
      }
      case FXP.OPENDIR:
      case FXP.OPEN: {
        const path = reader.string();
        const node = this.tree(path);
        if (!node || (type === FXP.OPENDIR) !== (node.type === 'dir')) return missing();
        const handle = new TextEncoder().encode(this.handle(path));
        this.reply(new PacketWriter().u8(FXP.HANDLE).u32(id).bytes(handle).finish());
        return;
      }
      case FXP.READDIR: {
        const open = this.handles.get(new TextDecoder().decode(reader.bytes()));
        const node = open ? this.tree(open.path) : undefined;
        if (!open || node?.type !== 'dir' || (open.listed && node.listing === undefined)) {
          this.reply(status(id, STATUS.EOF));
          return;
        }
        open.listed = true;
        this.batches += 1;
        const names =
          node.listing === 'empty'
            ? []
            : node.listing === 'new'
              ? Array.from({ length: 100 }, (_, i) => `n${this.batches}-${i}`)
              : node.names;
        const writer = new PacketWriter().u8(FXP.NAME).u32(id).u32(names.length);
        for (const name of names) {
          const child = this.tree(`${open.path}/${name}`) ?? { type: 'file', data: '' };
          writer.string(name).string(`-rw-r--r-- 1 evil evil 0 Jan 1 00:00 ${name}`);
          writer.attrs(attrsOf(child));
        }
        this.reply(writer.finish());
        return;
      }
      case FXP.FSTAT: {
        const open = this.handles.get(new TextDecoder().decode(reader.bytes()));
        const node = open ? this.tree(open.path) : undefined;
        if (!node) return missing();
        this.reply(new PacketWriter().u8(FXP.ATTRS).u32(id).attrs(attrsOf(node)).finish());
        return;
      }
      case FXP.READ: {
        const open = this.handles.get(new TextDecoder().decode(reader.bytes()));
        const offset = reader.u64();
        const length = reader.u32();
        const node = open ? this.tree(open.path) : undefined;
        if (node?.type !== 'file') return missing();
        if (node.reads === 'lying') {
          // A DATA reply whose length field claims far more than the packet holds.
          this.reply(new PacketWriter().u8(FXP.DATA).u32(id).u32(0xfffffff0).u8(1).finish());
          return;
        }
        if (node.reads === 'fail') {
          this.reply(status(id, STATUS.FAILURE, this.statusMessage));
          return;
        }
        const bytes =
          node.reads === 'empty'
            ? new Uint8Array()
            : node.reads === 'endless'
              ? new Uint8Array(length).fill(0x41)
              : node.reads === 'trickle'
                ? new Uint8Array(1).fill(0x43)
                : node.reads === 'oversize'
                  ? new Uint8Array(length + 16).fill(0x42)
                  : new TextEncoder().encode(node.data).subarray(offset, offset + length);
        if (bytes.byteLength === 0 && node.reads !== 'empty') this.reply(status(id, STATUS.EOF));
        else this.reply(new PacketWriter().u8(FXP.DATA).u32(id).bytes(bytes).finish());
        return;
      }
      case FXP.READLINK:
      case FXP.REALPATH: {
        const path = reader.string();
        const node = this.tree(path);
        const answer = type === FXP.READLINK ? (node?.type === 'link' ? node.target : null) : path;
        if (answer === null) return missing();
        this.reply(
          new PacketWriter()
            .u8(FXP.NAME)
            .u32(id)
            .u32(1)
            .string(answer)
            .string(answer)
            .attrs({})
            .finish(),
        );
        return;
      }
      case FXP.CLOSE:
        this.handles.delete(new TextDecoder().decode(reader.bytes()));
        this.reply(status(id, STATUS.OK));
        return;
      default:
        this.reply(status(id, STATUS.OP_UNSUPPORTED, this.statusMessage));
    }
  }
  onData(listener: (chunk: Uint8Array) => void): void {
    this.dataListener = listener;
  }
  onClose(): void {
    // The server never goes away by itself.
  }
  close(): void {
    this.dataListener = null;
  }
}

/** An SftpFs talking to the malicious server (`statusMessage`: what its errors say). */
export async function evilSftp(
  tree: EvilTree,
  options: EvilOptions | string = {},
): Promise<SftpFs> {
  const settings = typeof options === 'string' ? { statusMessage: options } : options;
  const client = await SftpClient.connect(new EvilTransport(tree, settings));
  return new SftpFs({ client: () => Promise.resolve(client) });
}
