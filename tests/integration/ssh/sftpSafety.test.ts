/**
 * Data safety over SFTP (review 1, #2 #3 #4 #16 #17), against /usr/libexec/sftp-server over
 * stdio: Replace keeps the remote original until the upload is complete (cancel, a killed
 * server, a server without `posix-rename`), leaves no temp files behind, saves follow the
 * careful-editor rules, timeouts measure silence of the connection (a slow link succeeds, a
 * stalled server still times out), and identities on hosts without inodes are settled by
 * canonical paths and folder listings.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { REMOTE_CAPABILITIES } from '@shared/host/capabilities';
import type { Host } from '@shared/host/types';
import type { TransferRequest } from '@shared/explorer/types';
import { runTransfer, type ConflictQuestion } from '../../../src/main/services/fs/transfer';
import {
  processTransport,
  SftpClient,
  type SftpTransport,
} from '../../../src/main/services/ssh/sftp/client';
import { SftpFs } from '../../../src/main/services/ssh/sftp/fs';
import { testHost } from '../../unit/main/helpers/host';

const SFTP_SERVER = '/usr/libexec/sftp-server';
const BIG = 32 * 1024 * 1024;

/** Delays each direction to `bytesPerSec` (a slow link); 0 = unlimited. */
function throttled(transport: SftpTransport, up: number, down: number): SftpTransport {
  const tick = 10;
  const pump = (queue: Uint8Array[], rate: number, deliver: (chunk: Uint8Array) => void) => {
    let budget = Math.floor((rate * tick) / 1000);
    while (budget > 0 && queue.length > 0) {
      const head = queue[0] as Uint8Array;
      if (head.byteLength <= budget) {
        deliver(head);
        budget -= head.byteLength;
        queue.shift();
      } else {
        deliver(head.subarray(0, budget));
        queue[0] = head.subarray(budget);
        budget = 0;
      }
    }
  };
  const outgoing: Uint8Array[] = [];
  const incoming: Uint8Array[] = [];
  let listener: ((chunk: Uint8Array) => void) | null = null;
  const timer = setInterval(() => {
    if (up > 0) pump(outgoing, up, (chunk) => transport.send(chunk));
    if (down > 0 && listener) pump(incoming, down, listener);
  }, tick);
  return {
    send: (data) => {
      if (up > 0) outgoing.push(data);
      else transport.send(data);
    },
    onData: (next) => {
      listener = next;
      transport.onData((chunk) => {
        if (down > 0) incoming.push(chunk.slice());
        else next(chunk);
      });
    },
    onClose: (next) => {
      transport.onClose(next);
    },
    close: () => {
      clearInterval(timer);
      transport.close();
    },
  };
}

interface LocalSftp {
  readonly fs: SftpFs;
  readonly host: Host;
  server(): ChildProcess | null;
  client(): SftpClient | null;
  close(): void;
}

function localSftp(
  options: {
    wrap?: (transport: SftpTransport) => SftpTransport;
    timeoutMs?: number;
    posixRename?: boolean;
  } = {},
): LocalSftp {
  let current: SftpClient | null = null;
  let child: ChildProcess | null = null;
  const fs = new SftpFs({
    client: async () => {
      if (current && !current.closed) return current;
      child = spawn(SFTP_SERVER, [], { stdio: ['pipe', 'pipe', 'pipe'] });
      const transport = processTransport(child);
      current = await SftpClient.connect(
        options.wrap ? options.wrap(transport) : transport,
        options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {},
      );
      // A server without the extension (e.g. not OpenSSH): the fallback paths are used.
      if (options.posixRename === false)
        (current.extensions as Map<string, string>).delete('posix-rename@openssh.com');
      return current;
    },
  });
  const host = {
    id: 'ssh:test',
    kind: 'ssh',
    capabilities: REMOTE_CAPABILITIES,
    fs,
  } as unknown as Host;
  return {
    fs,
    host,
    server: () => child,
    client: () => current,
    close: () => {
      current?.close();
      if (child?.signalCode === 'SIGSTOP') child.kill('SIGCONT');
    },
  };
}

async function upload(
  sftp: LocalSftp,
  request: Omit<TransferRequest, 'jobId' | 'workspaceId' | 'kind'> & {
    kind?: TransferRequest['kind'];
  },
  onBytes?: (bytes: number, controller: AbortController) => void,
): Promise<Awaited<ReturnType<typeof runTransfer>> & { questions: ConflictQuestion[] }> {
  const controller = new AbortController();
  const questions: ConflictQuestion[] = [];
  const result = await runTransfer(
    { jobId: 'job', workspaceId: 'ws', kind: 'import', ...request },
    {
      host: sftp.host,
      localFs: testHost().fs,
      localTrash: true,
      signal: controller.signal,
      ask: (question) => {
        questions.push(question);
        return Promise.resolve({ choice: 'replace', all: false });
      },
      onProgress: (progress) => {
        onBytes?.(progress.doneBytes, controller);
      },
    },
  );
  return { ...result, questions };
}

const litter = (dir: string): string[] => readdirSync(dir).filter((name) => name.includes('vterm'));

let dir: string;
let bigFile: string;
beforeAll(() => {
  dir = realpathSync(mkdtempSync('/tmp/vtsafe-'));
  bigFile = join(dir, 'big.bin');
  writeFileSync(bigFile, randomBytes(BIG));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

let remote: string;
beforeEach(() => {
  remote = join(dir, `remote-${Date.now()}`);
  mkdirSync(remote);
});
afterEach(() => {
  rmSync(remote, { recursive: true, force: true });
});

describe('Replace over SFTP', () => {
  it('a cancelled upload keeps the remote original and leaves no temp file', async () => {
    writeFileSync(join(remote, 'big.bin'), 'ORIGINAL REMOTE CONTENT');
    const sftp = localSftp({ wrap: (t) => throttled(t, 16 * 1024 * 1024, 0) });
    try {
      const result = await upload(sftp, { sources: [bigFile], targetDir: remote }, (bytes, c) => {
        if (bytes > 2 * 1024 * 1024) c.abort();
      });
      expect(result.questions).toHaveLength(1);
      expect(result.questions[0]?.permanent).toBe(true);
      expect(result.items[0]?.status).toBe('cancelled');
      expect(readFileSync(join(remote, 'big.bin'), 'utf8')).toBe('ORIGINAL REMOTE CONTENT');
      expect(litter(remote)).toEqual([]);
    } finally {
      sftp.close();
    }
  });

  it('a killed sftp-server mid-upload keeps the original; the temp file goes on reconnect', async () => {
    writeFileSync(join(remote, 'big.bin'), 'ORIGINAL REMOTE CONTENT');
    const sftp = localSftp({ wrap: (t) => throttled(t, 16 * 1024 * 1024, 0) });
    try {
      let killed = false;
      const result = await upload(sftp, { sources: [bigFile], targetDir: remote }, (bytes) => {
        if (!killed && bytes > 2 * 1024 * 1024) {
          killed = true;
          sftp.server()?.kill('SIGKILL');
        }
      });
      expect(result.items[0]).toMatchObject({ status: 'failed', error: { code: 'unavailable' } });
      expect(readFileSync(join(remote, 'big.bin'), 'utf8')).toBe('ORIGINAL REMOTE CONTENT');
      // The next operation reconnects and removes the partial temp file first.
      expect((await sftp.fs.stat(join(remote, 'big.bin'))).size).toBe(23);
      expect(litter(remote)).toEqual([]);
    } finally {
      sftp.close();
    }
  });

  it('a completed upload replaces the file and the folder (also without posix-rename)', async () => {
    for (const posixRename of [true, false]) {
      writeFileSync(join(remote, 'big.bin'), 'OLD');
      mkdirSync(join(remote, 'tree', 'deep'), { recursive: true });
      writeFileSync(join(remote, 'tree', 'deep', 'old.txt'), 'OLD');
      const local = join(dir, 'tree');
      mkdirSync(local, { recursive: true });
      writeFileSync(join(local, 'new.txt'), 'NEW');
      const sftp = localSftp({ posixRename });
      try {
        const result = await upload(sftp, { sources: [bigFile, local], targetDir: remote });
        expect(result.items.map((item) => [item.status, item.replaced])).toEqual([
          ['done', true],
          ['done', true],
        ]);
        expect(result.items[0]?.restorable).toBeUndefined();
        expect(readFileSync(join(remote, 'big.bin')).byteLength).toBe(BIG);
        expect(readdirSync(join(remote, 'tree'))).toEqual(['new.txt']);
        expect(litter(remote)).toEqual([]);
      } finally {
        sftp.close();
        rmSync(local, { recursive: true, force: true });
      }
    }
  });

  it('a remote move onto an existing folder replaces it (and only then removes the old one)', async () => {
    for (const posixRename of [true, false]) {
      mkdirSync(join(remote, 'src', 'tree'), { recursive: true });
      writeFileSync(join(remote, 'src', 'tree', 'new.txt'), 'NEW');
      mkdirSync(join(remote, 'tree'), { recursive: true });
      writeFileSync(join(remote, 'tree', 'old.txt'), 'OLD');
      const sftp = localSftp({ posixRename });
      try {
        const result = await upload(sftp, {
          kind: 'move',
          sources: [join(remote, 'src', 'tree')],
          targetDir: remote,
        });
        expect(result.items[0]).toMatchObject({ status: 'done', replaced: true });
        expect(readdirSync(join(remote, 'tree'))).toEqual(['new.txt']);
        expect(readdirSync(join(remote, 'src'))).toEqual([]);
        expect(litter(remote)).toEqual([]);
      } finally {
        sftp.close();
        rmSync(join(remote, 'src'), { recursive: true, force: true });
      }
    }
  });
});

describe('uploads never move (A4)', () => {
  it('an import asked to move onto the remote host copies: the local source stays', async () => {
    const local = join(dir, 'dropped');
    mkdirSync(local, { recursive: true });
    writeFileSync(join(local, 'a.txt'), 'AAAA');
    const sftp = localSftp();
    const totals: number[] = [];
    try {
      const result = await runTransfer(
        {
          jobId: 'job',
          workspaceId: 'ws',
          kind: 'import',
          move: true,
          sources: [local],
          targetDir: remote,
        },
        {
          host: sftp.host,
          localFs: testHost().fs,
          localTrash: true,
          signal: new AbortController().signal,
          ask: () => Promise.resolve({ choice: 'stop', all: false }),
          onProgress: (progress) => totals.push(progress.totalBytes),
        },
      );
      expect(result.items).toEqual([
        { source: local, target: join(remote, 'dropped'), status: 'done' },
      ]);
      expect(readFileSync(join(remote, 'dropped', 'a.txt'), 'utf8')).toBe('AAAA');
      expect(readFileSync(join(local, 'a.txt'), 'utf8')).toBe('AAAA');
      // Measured like any copy (byte progress), not like a rename.
      expect(totals.at(-1)).toBe(4);
    } finally {
      sftp.close();
      rmSync(local, { recursive: true, force: true });
    }
  });
});

describe('saving over SFTP (#16)', () => {
  const save = (sftp: LocalSftp, path: string, text: string): Promise<void> =>
    sftp.fs.writeFile(path, new TextEncoder().encode(text), { atomic: true });

  it('refuses read-only files, keeps hard links, writes dangling links through', async () => {
    for (const posixRename of [true, false]) {
      const sftp = localSftp({ posixRename });
      const here = join(remote, `p${String(posixRename)}`);
      mkdirSync(join(here, 'sub'), { recursive: true });
      try {
        writeFileSync(join(here, 'ro.txt'), 'original');
        chmodSync(join(here, 'ro.txt'), 0o444);
        await expect(save(sftp, join(here, 'ro.txt'), 'changed')).rejects.toMatchObject({
          code: 'read-only',
        });
        expect(readFileSync(join(here, 'ro.txt'), 'utf8')).toBe('original');

        writeFileSync(join(here, 'a.txt'), 'old');
        linkSync(join(here, 'a.txt'), join(here, 'b.txt'));
        await save(sftp, join(here, 'a.txt'), 'new');
        expect(readFileSync(join(here, 'b.txt'), 'utf8')).toBe('new');
        expect(statSync(join(here, 'a.txt')).nlink).toBe(2);

        symlinkSync('second', join(here, 'first'));
        symlinkSync('sub/missing.txt', join(here, 'second'));
        await save(sftp, join(here, 'first'), 'created');
        expect(lstatSync(join(here, 'first')).isSymbolicLink()).toBe(true);
        expect(readFileSync(join(here, 'sub', 'missing.txt'), 'utf8')).toBe('created');

        writeFileSync(join(here, 'mode.sh'), 'old');
        chmodSync(join(here, 'mode.sh'), 0o750);
        const inode = statSync(join(here, 'mode.sh')).ino;
        await save(sftp, join(here, 'mode.sh'), 'new');
        expect(readFileSync(join(here, 'mode.sh'), 'utf8')).toBe('new');
        expect(statSync(join(here, 'mode.sh')).mode & 0o7777).toBe(0o750);
        expect(statSync(join(here, 'mode.sh')).ino).not.toBe(inode); // replaced atomically
        expect(litter(here)).toEqual([]);
      } finally {
        sftp.close();
      }
    }
  });

  it('saves a writable file in a folder without room for a temp file (in place)', async () => {
    const sftp = localSftp();
    const folder = join(remote, 'locked');
    mkdirSync(folder);
    writeFileSync(join(folder, 'f.txt'), 'a much longer old content');
    chmodSync(folder, 0o555);
    try {
      await save(sftp, join(folder, 'f.txt'), 'short');
      expect(readFileSync(join(folder, 'f.txt'), 'utf8')).toBe('short');
      expect(litter(folder)).toEqual([]);
    } finally {
      chmodSync(folder, 0o755);
      sftp.close();
    }
  });

  it('immutable and append-only files are read-only; an append-only folder saves in place', async () => {
    try {
      for (const posixRename of [true, false]) {
        const sftp = localSftp({ posixRename });
        const here = join(remote, `p${String(posixRename)}`);
        mkdirSync(here);
        try {
          // SFTP v3 has no file flags; the server's EPERM on opening for writing tells.
          for (const flag of ['uchg', 'uappnd']) {
            const file = join(here, `${flag}.txt`);
            writeFileSync(file, 'original');
            execFileSync('chflags', [flag, file]);
            await expect(save(sftp, file, 'changed')).rejects.toMatchObject({ code: 'read-only' });
            expect(readFileSync(file, 'utf8')).toBe('original');
            execFileSync('chflags', [`no${flag}`, file]);
          }
          // The folder refuses the swap and removing the temp file: the save still succeeds.
          const folder = join(here, 'log');
          mkdirSync(folder);
          writeFileSync(join(folder, 'f.txt'), 'a much longer old content');
          execFileSync('chflags', ['uappnd', folder]);
          await save(sftp, join(folder, 'f.txt'), 'short');
          expect(readFileSync(join(folder, 'f.txt'), 'utf8')).toBe('short');
        } finally {
          sftp.close();
        }
      }
    } finally {
      execFileSync('chflags', ['-R', 'nouchg,nouappnd', remote]);
    }
  });
});

describe('identity on a host without inodes', () => {
  it('moving Docs/docs up next to Docs (case-insensitive server) never offers Replace', async () => {
    mkdirSync(join(remote, 'Docs', 'docs'), { recursive: true });
    writeFileSync(join(remote, 'Docs', 'other.md'), 'O');
    const sftp = localSftp();
    try {
      const result = await upload(sftp, {
        kind: 'move',
        sources: [join(remote, 'Docs', 'docs')],
        targetDir: remote,
      });
      expect(result.questions).toEqual([]);
      expect(result.items[0]).toMatchObject({
        status: 'failed',
        error: { code: 'containsSource' },
      });
      expect(readFileSync(join(remote, 'Docs', 'other.md'), 'utf8')).toBe('O');
    } finally {
      sftp.close();
    }
  });
});

describe('timeouts measure silence, not queueing', () => {
  it('a 1 MB/s link saves and reads 12 MiB with a 3 s timeout', async () => {
    const sftp = localSftp({
      wrap: (t) => throttled(t, 1024 * 1024, 1024 * 1024),
      timeoutMs: 3000,
    });
    try {
      const data = randomBytes(12 * 1024 * 1024);
      await sftp.fs.writeFile(join(remote, 'slow.bin'), data);
      expect(readFileSync(join(remote, 'slow.bin')).equals(data)).toBe(true);
      const read = await sftp.fs.readFile(join(remote, 'slow.bin'));
      expect(Buffer.from(read).equals(data)).toBe(true);
    } finally {
      sftp.close();
    }
  }, 60_000);

  it('a stalled server still times out', async () => {
    const sftp = localSftp({ timeoutMs: 500 });
    try {
      await sftp.fs.stat(remote);
      sftp.server()?.kill('SIGSTOP');
      const started = Date.now();
      const results = await Promise.allSettled([
        sftp.fs.stat(remote),
        sftp.fs.writeFile(join(remote, 'never.bin'), randomBytes(4 * 1024 * 1024)),
      ]);
      expect(
        results.map((r) => (r.status === 'rejected' ? (r.reason as { code: string }).code : 'ok')),
      ).toEqual(['timeout', 'timeout']);
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      sftp.server()?.kill('SIGCONT');
      sftp.close();
    }
  });
});
