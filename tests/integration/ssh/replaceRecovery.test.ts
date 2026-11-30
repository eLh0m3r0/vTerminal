/**
 * A6 / M8: a Replace over SFTP whose connection dies in the middle of the swap, against the real
 * /usr/libexec/sftp-server over stdio. The fault is injected test-side only: the test's client
 * factory wraps `rename` of its SftpClient and kills the server right after a chosen rename
 * (between the two renames of the swap, or after the second), then refuses to reconnect until
 * the test says the host is back — like a master that went away. The next connection repairs
 * from the journal (also after an app restart), removes nothing it cannot verify, and tells the
 * user what it did.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostError } from '@shared/host/types';
import { SwapJournal, type SwapOutcome } from '../../../src/main/services/hosts/swapJournal';
import { processTransport, SftpClient } from '../../../src/main/services/ssh/sftp/client';
import { SftpFs } from '../../../src/main/services/ssh/sftp/fs';
import { silentLogger } from './helpers';

const SFTP_SERVER = '/usr/libexec/sftp-server';

/** When to cut the connection: right after the rename for which this answers true. */
type CutAfter = (from: string, to: string) => boolean;
const betweenTheRenames: CutAfter = (_from, to) => to.endsWith('.vterm-old');
const afterTheSecondRename: CutAfter = (from) => from.endsWith('.vterm-tmp');

interface Remote {
  readonly fs: SftpFs;
  readonly outcomes: SwapOutcome[];
  /** The connection dies now and the host stays unreachable. */
  drop(): void;
  /** The host is reachable again (the next operation reconnects and repairs). */
  back(): void;
  close(): void;
}

let dir: string;
let remote: string;
let journalFile: string;
const servers: ChildProcess[] = [];

beforeEach(() => {
  dir = realpathSync(mkdtempSync('/tmp/vtrepair-'));
  remote = join(dir, 'remote');
  mkdirSync(remote);
  journalFile = join(dir, 'replace-journal.json');
});
afterEach(() => {
  for (const server of servers.splice(0)) server.kill('SIGKILL');
  rmSync(dir, { recursive: true, force: true });
});

function connect(options: { cutAfter?: CutAfter; posixRename?: boolean } = {}): Remote {
  let online = true;
  let cut = options.cutAfter ?? null;
  let current: SftpClient | null = null;
  let server: ChildProcess | null = null;
  const outcomes: SwapOutcome[] = [];
  const journal = new SwapJournal(journalFile, silentLogger, (_host, outcome) => {
    outcomes.push(outcome);
  });
  journal.load();
  const fs = new SftpFs({
    swaps: journal.forHost('ssh:test'),
    client: async () => {
      if (!online) throw new HostError('unavailable', 'the host is not reachable');
      if (current && !current.closed) return current;
      const child = spawn(SFTP_SERVER, [], { stdio: ['pipe', 'pipe', 'pipe'] });
      servers.push(child);
      server = child;
      const client = await SftpClient.connect(processTransport(child));
      if (options.posixRename === false)
        (client.extensions as Map<string, string>).delete('posix-rename@openssh.com');
      const closed = new Promise<void>((resolve) => client.onClose(() => resolve()));
      const rename = client.rename.bind(client);
      client.rename = async (from, to, ...rest) => {
        await rename(from, to, ...rest);
        if (cut?.(from, to)) {
          cut = null;
          online = false;
          child.kill('SIGKILL');
          await closed;
        }
      };
      current = client;
      return client;
    },
  });
  return {
    fs,
    outcomes,
    drop: () => {
      online = false;
      server?.kill('SIGKILL');
    },
    back: () => {
      online = true;
    },
    close: () => {
      current?.close();
    },
  };
}

function writeTree(root: string, files: Record<string, string>): void {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
}

const journalEntries = (): unknown[] =>
  (JSON.parse(readFileSync(journalFile, 'utf8')) as { entries: unknown[] }).entries;

/** Uploads `local` over the existing `remote/name` and expects the connection to drop. */
async function interruptedUpload(sftp: Remote, local: string, name: string): Promise<void> {
  const error = await sftp.fs.importLocal(local, join(remote, name), { overwrite: true }).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toMatchObject({ code: 'unavailable' });
}

describe('a folder Replace interrupted between the two renames', () => {
  it('leaves the backup visible; the next connection restores the original and says so', async () => {
    writeTree(join(remote, 'tree'), { 'old.txt': 'OLD' });
    writeTree(join(dir, 'tree'), { 'new.txt': 'NEW' });
    const sftp = connect({ cutAfter: betweenTheRenames });
    try {
      await interruptedUpload(sftp, join(dir, 'tree'), 'tree');
      // The state the brief describes: target missing, original in the backup, new copy waiting.
      const left = readdirSync(remote);
      expect(left).not.toContain('tree');
      expect(left.filter((name) => name.endsWith('.vterm-old'))).toHaveLength(1);
      expect(left.filter((name) => name.endsWith('.vterm-tmp'))).toHaveLength(1);
      expect(journalEntries()).toHaveLength(1);

      sftp.back();
      await sftp.fs.stat(remote); // the next operation reconnects (and repairs first)
      expect(readdirSync(remote)).toEqual(['tree']);
      expect(readFileSync(join(remote, 'tree', 'old.txt'), 'utf8')).toBe('OLD');
      expect(sftp.outcomes).toEqual([{ result: 'restored', target: join(remote, 'tree') }]);
      expect(journalEntries()).toEqual([]);
    } finally {
      sftp.close();
    }
  });

  it('is repaired after an app restart too (journal on disk)', async () => {
    writeTree(join(remote, 'tree'), { 'old.txt': 'OLD' });
    writeTree(join(dir, 'tree'), { 'new.txt': 'NEW' });
    const before = connect({ cutAfter: betweenTheRenames });
    await interruptedUpload(before, join(dir, 'tree'), 'tree');
    before.close();
    // A new process: nothing in memory, only the journal file.
    const after = connect();
    try {
      await after.fs.stat(remote);
      expect(readdirSync(remote)).toEqual(['tree']);
      expect(readFileSync(join(remote, 'tree', 'old.txt'), 'utf8')).toBe('OLD');
      expect(after.outcomes).toEqual([{ result: 'restored', target: join(remote, 'tree') }]);
    } finally {
      after.close();
    }
  });

  it('keeps both, visibly, when something else took the name meanwhile', async () => {
    writeTree(join(remote, 'tree'), { 'old.txt': 'OLD' });
    writeTree(join(dir, 'tree'), { 'new.txt': 'NEW' });
    const sftp = connect({ cutAfter: betweenTheRenames });
    try {
      await interruptedUpload(sftp, join(dir, 'tree'), 'tree');
      writeTree(join(remote, 'tree'), { 'theirs.txt': 'THEIRS' }); // another program
      sftp.back();
      await sftp.fs.stat(remote);
      expect(readdirSync(remote).sort()).toEqual([
        'tree',
        'tree (vTerminal backup)',
        'tree (vTerminal new version)',
      ]);
      expect(readFileSync(join(remote, 'tree', 'theirs.txt'), 'utf8')).toBe('THEIRS');
      expect(readFileSync(join(remote, 'tree (vTerminal backup)', 'old.txt'), 'utf8')).toBe('OLD');
      expect(readFileSync(join(remote, 'tree (vTerminal new version)', 'new.txt'), 'utf8')).toBe(
        'NEW',
      );
      expect(sftp.outcomes).toEqual([
        {
          result: 'keptBackup',
          target: join(remote, 'tree'),
          backup: join(remote, 'tree (vTerminal backup)'),
          kept: join(remote, 'tree (vTerminal new version)'),
        },
      ]);
    } finally {
      sftp.close();
    }
  });
});

describe('a folder Replace interrupted after the second rename', () => {
  it('the swap had finished: the next connection removes the verified backup', async () => {
    writeTree(join(remote, 'tree'), { 'old.txt': 'OLD' });
    writeTree(join(dir, 'tree'), { 'new.txt': 'NEW' });
    const sftp = connect({ cutAfter: afterTheSecondRename });
    try {
      // The new item is in place; only removing the backup failed (silently, as before).
      await sftp.fs.importLocal(join(dir, 'tree'), join(remote, 'tree'), { overwrite: true });
      expect(readdirSync(remote).filter((name) => name.endsWith('.vterm-old'))).toHaveLength(1);
      sftp.back();
      await sftp.fs.stat(remote);
      expect(readdirSync(remote)).toEqual(['tree']);
      expect(readdirSync(join(remote, 'tree'))).toEqual(['new.txt']);
      expect(sftp.outcomes).toEqual([{ result: 'removedBackup', target: join(remote, 'tree') }]);
      expect(journalEntries()).toEqual([]);
    } finally {
      sftp.close();
    }
  });
});

describe('a file Replace without posix-rename interrupted between the two renames', () => {
  it('restores the original file on the next connection', async () => {
    writeFileSync(join(remote, 'notes.txt'), 'ORIGINAL');
    writeFileSync(join(dir, 'notes.txt'), 'REPLACEMENT');
    const sftp = connect({ cutAfter: betweenTheRenames, posixRename: false });
    try {
      await interruptedUpload(sftp, join(dir, 'notes.txt'), 'notes.txt');
      expect(existsSync(join(remote, 'notes.txt'))).toBe(false);
      sftp.back();
      await sftp.fs.stat(remote);
      expect(readdirSync(remote)).toEqual(['notes.txt']);
      expect(readFileSync(join(remote, 'notes.txt'), 'utf8')).toBe('ORIGINAL');
      expect(sftp.outcomes).toEqual([{ result: 'restored', target: join(remote, 'notes.txt') }]);
    } finally {
      sftp.close();
    }
  });

  it('a save interrupted the same way keeps the original too', async () => {
    writeFileSync(join(remote, 'doc.md'), 'saved before');
    const sftp = connect({ cutAfter: betweenTheRenames, posixRename: false });
    try {
      const error = await sftp.fs
        .writeFile(join(remote, 'doc.md'), new TextEncoder().encode('edited'), { atomic: true })
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect(error).toMatchObject({ code: 'unavailable' });
      sftp.back();
      await sftp.fs.stat(remote);
      expect(readdirSync(remote)).toEqual(['doc.md']);
      expect(readFileSync(join(remote, 'doc.md'), 'utf8')).toBe('saved before');
    } finally {
      sftp.close();
    }
  });
});

describe('leftover temp entries are removed only when they are what the app made', () => {
  it('a temp entry that changed kind meanwhile is kept and reported', async () => {
    const local = join(dir, 'big.bin');
    writeFileSync(local, Buffer.alloc(8 * 1024 * 1024, 7));
    let killed = false;
    const sftp = connect();
    try {
      const error = await sftp.fs
        .importLocal(local, join(remote, 'big.bin'), {
          onProgress: () => {
            if (killed) return;
            killed = true;
            sftp.drop();
          },
        })
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect(error).toMatchObject({ code: 'unavailable' });
      // Never a partial file under the real name: only the app's temp entry is left.
      const left = readdirSync(remote);
      expect(left).toHaveLength(1);
      const temp = join(remote, left[0] ?? '');
      expect(temp.endsWith('.vterm-tmp')).toBe(true);
      // Something else is at that name now (here: a folder instead of the app's file).
      rmSync(temp);
      mkdirSync(temp);
      sftp.back();
      await sftp.fs.stat(remote);
      expect(existsSync(temp)).toBe(true);
      expect(sftp.outcomes).toEqual([{ result: 'keptLeftover', target: temp }]);
    } finally {
      sftp.close();
    }
  });
});
