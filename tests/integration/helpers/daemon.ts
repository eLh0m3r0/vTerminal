/**
 * Test harness for vtermd: every test gets its own short temp home under /tmp (unix socket paths
 * are limited to 104 bytes) and its own daemon process; cleanup ends all sessions, verifies that
 * the daemon and every session process are gone, and removes the home.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { Terminal } from '@xterm/headless';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { SerializeAddon } from '@xterm/addon-serialize';
import { DaemonClient } from '../../../src/daemon/client';
import { ensureDaemon, type EnsureDaemonOptions } from '../../../src/daemon/launch';
import { homeLayout } from '../../../src/shared/protocol/paths';
import type {
  AttachResult,
  CreateArgs,
  DaemonEvent,
  SpawnSpec,
} from '../../../src/shared/protocol/messages';

export const DAEMON_SCRIPT = resolve('out/test-daemon/vtermd.cjs');
export const NATIVE_PATH = resolve('native/vtnative/build/Release/vtnative.node');
export const ELECTRON_PATH = resolve(
  'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron',
);

export function tempHome(): string {
  return mkdtempSync('/tmp/vtd-');
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export async function waitFor<T>(
  probe: () => T | Promise<T>,
  { timeoutMs = 5000, intervalMs = 10, what = 'condition' } = {},
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const value = await probe();
      if (value !== false && value !== null && value !== undefined) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`,
      );
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

export async function waitForExit(pid: number, timeoutMs = 5000): Promise<void> {
  await waitFor(() => !isAlive(pid), { timeoutMs, what: `pid ${pid} to exit` });
}

let counter = 0;
export function sessionId(): string {
  counter += 1;
  return `s${process.pid}-${counter}`;
}

export function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: process.env.HOME ?? '/',
    TERM: 'xterm-256color',
    LANG: 'en_US.UTF-8',
    PS1: 'PROMPT> ',
    ...extra,
  };
}

export function spec(file: string, args: string[], overrides: Partial<SpawnSpec> = {}): SpawnSpec {
  return { file, args, cwd: '/tmp', env: baseEnv(), cols: 80, rows: 24, ...overrides };
}

export function createArgs(
  file: string,
  args: string[],
  overrides: Partial<SpawnSpec> = {},
): CreateArgs {
  return { id: sessionId(), spec: spec(file, args, overrides), scrollback: 1000 };
}

/** Collects output per session and events from a client. */
export class Recorder {
  private readonly chunks = new Map<string, Buffer[]>();
  readonly events: DaemonEvent[] = [];

  constructor(readonly client: DaemonClient) {
    client.onData((id, data) => {
      const list = this.chunks.get(id) ?? [];
      list.push(Buffer.from(data));
      this.chunks.set(id, list);
    });
    client.onEvent((event) => this.events.push(event));
  }

  text(id: string): string {
    return Buffer.concat(this.chunks.get(id) ?? []).toString('utf8');
  }

  bytes(id: string): number {
    return (this.chunks.get(id) ?? []).reduce((n, c) => n + c.byteLength, 0);
  }

  reset(id: string): void {
    this.chunks.delete(id);
  }

  /**
   * Attaches and records the snapshot as the session's first output. Output produced between
   * `create` and `attach` exists only in that snapshot (live data starts after it), so waiting
   * for e.g. the first prompt without it races with the shell — under load the prompt is often
   * printed before the attach.
   */
  async attach(id: string): Promise<AttachResult> {
    const result = await this.client.request('attach', { id });
    this.chunks.set(id, [Buffer.from(result.snapshot), ...(this.chunks.get(id) ?? [])]);
    return result;
  }

  async waitForText(id: string, needle: string | RegExp, timeoutMs = 5000): Promise<void> {
    await waitFor(
      () =>
        typeof needle === 'string' ? this.text(id).includes(needle) : needle.test(this.text(id)),
      { timeoutMs, what: `output ${String(needle)} in ${id}` },
    );
  }

  waitForEvent<T extends DaemonEvent['type']>(
    type: T,
    match: (event: Extract<DaemonEvent, { type: T }>) => boolean = () => true,
    timeoutMs = 5000,
  ): Promise<Extract<DaemonEvent, { type: T }>> {
    return waitFor(
      () =>
        this.events.find(
          (e): e is Extract<DaemonEvent, { type: T }> =>
            e.type === type && match(e as Extract<DaemonEvent, { type: T }>),
        ),
      { timeoutMs, what: `event ${type}` },
    );
  }
}

/** A local headless terminal fed like the renderer would be: snapshot first, then live data. */
export class Screen {
  readonly term: Terminal;
  private readonly serializer = new SerializeAddon();

  constructor(attach: AttachResult, scrollback = 1000) {
    this.term = new Terminal({
      cols: attach.cols,
      rows: attach.rows,
      scrollback,
      allowProposedApi: true,
    });
    this.term.loadAddon(this.serializer);
    this.term.loadAddon(new Unicode11Addon());
    this.term.unicode.activeVersion = '11';
    this.term.write(attach.snapshot);
  }

  write(data: Uint8Array | string): Promise<void> {
    return new Promise((r) => this.term.write(data, r));
  }

  flush(): Promise<void> {
    return this.write('');
  }

  /** Every line of the active buffer including scrollback, trailing whitespace trimmed. */
  lines(): string[] {
    const buffer = this.term.buffer.active;
    const out: string[] = [];
    for (let i = 0; i < buffer.length; i += 1)
      out.push(buffer.getLine(i)?.translateToString(true) ?? '');
    while (out.length > 0 && out[out.length - 1] === '') out.pop();
    return out;
  }

  serialize(): string {
    return this.serializer.serialize();
  }

  dispose(): void {
    this.term.dispose();
  }
}

export interface TestDaemon {
  readonly home: string;
  readonly client: DaemonClient;
  readonly recorder: Recorder;
  readonly pid: number;
  connect(): Promise<DaemonClient>;
  cleanup(): Promise<void>;
}

export type StartOptions = Partial<
  Pick<
    EnsureDaemonOptions,
    'idleMs' | 'snapshotIntervalMs' | 'logMaxBytes' | 'execPath' | 'runAsNode' | 'maxSessions'
  >
> & { readonly home?: string };

export async function startTestDaemon(options: StartOptions = {}): Promise<TestDaemon> {
  const home = options.home ?? tempHome();
  const { client } = await ensureDaemon({
    execPath: options.execPath ?? process.execPath,
    runAsNode: options.runAsNode ?? false,
    script: DAEMON_SCRIPT,
    home,
    nativePath: NATIVE_PATH,
    idleMs: options.idleMs ?? 60_000,
    snapshotIntervalMs: options.snapshotIntervalMs ?? 60_000,
    ...(options.logMaxBytes === undefined ? {} : { logMaxBytes: options.logMaxBytes }),
    ...(options.maxSessions === undefined ? {} : { maxSessions: options.maxSessions }),
    connect: { clientName: 'integration-test' },
  });
  await client.request('subscribe', {});
  const recorder = new Recorder(client);
  const extra: DaemonClient[] = [];
  const pid = client.daemonPid;
  return {
    home,
    client,
    recorder,
    pid,
    async connect() {
      const c = await DaemonClient.connect(homeLayout(home).socket, {
        clientName: 'integration-test',
      });
      extra.push(c);
      return c;
    },
    async cleanup() {
      let sessionPids: number[] = [];
      if (isAlive(pid)) {
        const control = client.closed
          ? await DaemonClient.connect(homeLayout(home).socket)
          : client;
        sessionPids = (await control.request('list', {})).flatMap((s) =>
          s.pid === null ? [] : [s.pid],
        );
        await control.request('shutdown', { endSessions: true });
        control.close();
      }
      for (const c of [client, ...extra]) c.close();
      await waitForExit(pid);
      for (const p of sessionPids) await waitForExit(p);
      rmSync(home, { recursive: true, force: true });
    },
  };
}
