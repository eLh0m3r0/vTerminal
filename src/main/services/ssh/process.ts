/**
 * Runs the system ssh client with an argv array (never a shell) and collects its output, with a
 * timeout, an output cap and cancellation.
 */
import { spawn } from 'node:child_process';
import { HostError } from '@shared/host/types';
import { SSH_BINARY } from './argv';

export interface SshRunOptions {
  readonly env: Readonly<Record<string, string>>;
  /** Local working directory of the ssh process. */
  readonly cwd: string;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly stdin?: Uint8Array;
  readonly signal?: AbortSignal;
  readonly binary?: string;
  /** Streams stdout instead of collecting it (see `ExecOptions.onStdout`). */
  readonly onStdout?: (chunk: Uint8Array) => void;
}

export interface SshRunResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
}

export type SshRunner = (argv: readonly string[], options: SshRunOptions) => Promise<SshRunResult>;

export const runSsh: SshRunner = (argv, options) => {
  const {
    timeoutMs = 30_000,
    maxOutputBytes = 16 * 1024 * 1024,
    stdin,
    signal,
    onStdout,
  } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new HostError('aborted', 'aborted'));
      return;
    }
    const child = spawn(options.binary ?? SSH_BINARY, [...argv], {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let failure: HostError | null = null;
    const fail = (error: HostError): void => {
      failure ??= error;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => {
      fail(new HostError('timeout', `ssh timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    const onAbort = (): void => {
      fail(new HostError('aborted', 'aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => {
      if (onStdout) {
        if (failure === null)
          onStdout(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length));
        return;
      }
      outBytes += chunk.length;
      if (outBytes > maxOutputBytes)
        fail(new HostError('too-large', `output exceeds ${maxOutputBytes} bytes`));
      else stdout.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      errBytes += chunk.length;
      if (errBytes > maxOutputBytes)
        fail(new HostError('too-large', `output exceeds ${maxOutputBytes} bytes`));
      else stderr.push(chunk);
    });
    child.stdin.on('error', () => {
      // The remote program may exit without reading stdin; its exit status tells the story.
    });
    child.stdin.end(stdin ? Buffer.from(stdin) : undefined);
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    child.on('error', (error) => {
      done();
      reject(new HostError('unavailable', `ssh could not be started: ${error.message}`));
    });
    child.on('close', (exitCode, exitSignal) => {
      done();
      if (failure) {
        reject(failure);
        return;
      }
      resolve({
        exitCode,
        signal: exitSignal,
        stdout: new Uint8Array(Buffer.concat(stdout)),
        stderr: new Uint8Array(Buffer.concat(stderr)),
      });
    });
  });
};

export const decodeText = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
