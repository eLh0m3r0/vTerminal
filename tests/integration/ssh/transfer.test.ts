/**
 * SFTP transfers: against /usr/libexec/sftp-server over stdio (fast, no network) and through the
 * temp sshd's master. Large-file integrity and throughput, cancellation, and the server dying in
 * the middle of a transfer.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HostError, type TransferProgress } from '@shared/host/types';
import {
  processTransport,
  SftpClient,
  type SftpTransport,
} from '../../../src/main/services/ssh/sftp/client';
import { SftpFs } from '../../../src/main/services/ssh/sftp/fs';
import { startSshd, type TestSshd } from '../../e2e/helpers/sshd';
import { sshStack, type SshStack } from './helpers';

const SFTP_SERVER = '/usr/libexec/sftp-server';
const BIG = 64 * 1024 * 1024;

let dir: string;
let bigFile: string;
let bigHash: string;

const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

beforeAll(() => {
  dir = realpathSync(mkdtempSync('/tmp/vtx-'));
  bigFile = join(dir, 'big.bin');
  // Incompressible content so nothing can shortcut the transfer.
  writeFileSync(bigFile, randomBytes(BIG));
  bigHash = sha(bigFile);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Delivers the server's output one chunk per timer tick, so transfers take long enough to interrupt. */
function slowed(transport: SftpTransport): SftpTransport {
  return {
    ...transport,
    onData: (listener) => {
      const queue: Uint8Array[] = [];
      let busy = false;
      const pump = (): void => {
        const next = queue.shift();
        if (!next) {
          busy = false;
          return;
        }
        listener(next);
        setTimeout(pump, 1);
      };
      transport.onData((chunk) => {
        queue.push(chunk.slice());
        if (!busy) {
          busy = true;
          setTimeout(pump, 1);
        }
      });
    },
  };
}

/** SftpFs over a local sftp-server process; `server()` exposes the process to kill it. */
function localSftp(slow = false): {
  fs: SftpFs;
  server: () => ChildProcess | null;
  close: () => void;
} {
  let current: SftpClient | null = null;
  let child: ChildProcess | null = null;
  const fs = new SftpFs({
    client: async () => {
      if (current && !current.closed) return current;
      child = spawn(SFTP_SERVER, [], { stdio: ['pipe', 'pipe', 'pipe'] });
      const transport = processTransport(child);
      current = await SftpClient.connect(slow ? slowed(transport) : transport);
      return current;
    },
  });
  return { fs, server: () => child, close: () => current?.close() };
}

function mbps(bytes: number, ms: number): string {
  return `${((bytes / 1024 / 1024) * (1000 / ms)).toFixed(0)} MiB/s`;
}

describe('against sftp-server over stdio', () => {
  it(`uploads and downloads ${BIG / 1024 / 1024} MiB intact (pipelined)`, async () => {
    const sftp = localSftp();
    try {
      let started = performance.now();
      const progress: TransferProgress[] = [];
      await sftp.fs.importLocal(bigFile, join(dir, 'up.bin'), {
        onProgress: (p) => progress.push(p),
      });
      const up = performance.now() - started;
      expect(sha(join(dir, 'up.bin'))).toBe(bigHash);
      expect(progress[progress.length - 1]).toMatchObject({
        bytes: BIG,
        totalBytes: BIG,
        files: 1,
      });
      started = performance.now();
      await sftp.fs.exportLocal(join(dir, 'up.bin'), join(dir, 'down.bin'));
      const down = performance.now() - started;
      expect(sha(join(dir, 'down.bin'))).toBe(bigHash);
      started = performance.now();
      const read = await sftp.fs.readFile(bigFile);
      const readMs = performance.now() - started;
      expect(createHash('sha256').update(read).digest('hex')).toBe(bigHash);
      console.log(
        `sftp-server stdio: upload ${mbps(BIG, up)}, download ${mbps(BIG, down)}, readFile ${mbps(BIG, readMs)}`,
      );
    } finally {
      sftp.close();
      rmSync(join(dir, 'up.bin'), { force: true });
      rmSync(join(dir, 'down.bin'), { force: true });
    }
  });

  it('reports progress while transferring', async () => {
    const sftp = localSftp(true);
    try {
      const progress: TransferProgress[] = [];
      await sftp.fs.exportLocal(bigFile, join(dir, 'progress.bin'), {
        onProgress: (p) => progress.push(p),
      });
      expect(progress.length).toBeGreaterThan(2);
      const bytes = progress.map((p) => p.bytes);
      expect([...bytes].sort((a, b) => a - b)).toEqual(bytes);
      expect(progress[0]?.totalBytes).toBe(BIG);
    } finally {
      sftp.close();
      rmSync(join(dir, 'progress.bin'), { force: true });
    }
  });

  it('cancelling an upload or download stops it and removes the partial file', async () => {
    const sftp = localSftp(true);
    try {
      for (const direction of ['up', 'down'] as const) {
        const controller = new AbortController();
        const target = join(dir, `partial-${direction}.bin`);
        const options = {
          signal: controller.signal,
          onProgress: (p: TransferProgress) => {
            if (p.bytes > 4 * 1024 * 1024) controller.abort();
          },
        };
        const transfer =
          direction === 'up'
            ? sftp.fs.importLocal(bigFile, target, options)
            : sftp.fs.exportLocal(bigFile, target, options);
        await expect(transfer).rejects.toMatchObject({ code: 'aborted' });
        expect(existsSync(target)).toBe(false);
      }
      // The session is still usable afterwards.
      expect((await sftp.fs.stat(bigFile)).size).toBe(BIG);
    } finally {
      sftp.close();
    }
  });

  it('the server dying mid-transfer fails cleanly; the next call reconnects', async () => {
    const sftp = localSftp(true);
    try {
      const target = join(dir, 'killed.bin');
      let killed = false;
      const transfer = sftp.fs.exportLocal(bigFile, target, {
        onProgress: (p) => {
          if (!killed && p.bytes > 2 * 1024 * 1024) {
            killed = true;
            sftp.server()?.kill('SIGKILL');
          }
        },
      });
      const error = await transfer.then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(HostError);
      expect((error as HostError).code).toBe('unavailable');
      expect(existsSync(target)).toBe(false);
      expect((await sftp.fs.stat(bigFile)).size).toBe(BIG);
    } finally {
      sftp.close();
    }
  });

  it('many concurrent operations on one session', async () => {
    const sftp = localSftp();
    try {
      await sftp.fs.mkdir(join(dir, 'many'));
      await Promise.all(
        Array.from({ length: 200 }, (_, i) =>
          sftp.fs.writeFile(join(dir, 'many', `f${i}`), new TextEncoder().encode(String(i))),
        ),
      );
      const contents = await Promise.all(
        Array.from({ length: 200 }, async (_, i) =>
          new TextDecoder().decode(await sftp.fs.readFile(join(dir, 'many', `f${i}`))),
        ),
      );
      expect(contents).toEqual(Array.from({ length: 200 }, (_, i) => String(i)));
      expect(readdirSync(join(dir, 'many')).length).toBe(200);
      await sftp.fs.remove(join(dir, 'many'), { recursive: true });
    } finally {
      sftp.close();
    }
  });
});

describe('through the ssh master', () => {
  let sshd: TestSshd;
  let stack: SshStack;

  beforeAll(async () => {
    sshd = await startSshd();
    stack = sshStack(sshd, 'cpx');
    expect((await stack.connections.connect('vt-test')).state).toBe('connected');
  });

  afterAll(async () => {
    await stack.dispose();
    await sshd.stop();
  });

  it(`${BIG / 1024 / 1024} MiB upload/download integrity and throughput`, async () => {
    const { fs } = stack.host('vt-test');
    const remote = join(sshd.remoteRoot, 'big.bin');
    let started = performance.now();
    await fs.importLocal(bigFile, remote);
    const up = performance.now() - started;
    expect(sha(remote)).toBe(bigHash);
    started = performance.now();
    await fs.exportLocal(remote, join(dir, 'via-ssh.bin'));
    const down = performance.now() - started;
    expect(sha(join(dir, 'via-ssh.bin'))).toBe(bigHash);
    console.log(`ssh master (localhost): upload ${mbps(BIG, up)}, download ${mbps(BIG, down)}`);
  });

  it('a dropped connection mid-download fails with unavailable and leaves no partial file', async () => {
    const { fs } = stack.host('vt-test');
    const target = join(dir, 'dropped.bin');
    let dropped = false;
    const error = await fs
      .exportLocal(join(sshd.remoteRoot, 'big.bin'), target, {
        onProgress: (p) => {
          if (!dropped && p.bytes > 2 * 1024 * 1024) {
            dropped = true;
            sshd.dropConnections();
          }
        },
      })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect((error as HostError | null)?.code).toBe('unavailable');
    expect(existsSync(target)).toBe(false);
    await expect
      .poll(async () => (await stack.connections.connect('vt-test')).state, { timeout: 15_000 })
      .toBe('connected');
    expect((await fs.stat(join(sshd.remoteRoot, 'big.bin'))).size).toBe(BIG);
  });
});
