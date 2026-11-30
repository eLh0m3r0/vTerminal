/**
 * Connects to the user's vtermd, starting it first when none is running. The daemon is spawned
 * detached (own session, no controlling terminal), reports readiness on a pipe that is closed
 * right after, and is unref'd so it outlives the app.
 */
import { spawn } from 'node:child_process';
import { isIsolatedEnvName } from '@shared/host/types';
import { homeLayout } from '@shared/protocol/paths';
import { DaemonClient, DaemonConnectionError, type ConnectOptions } from './client';

const START_TIMEOUT_MS = 10_000;

export interface EnsureDaemonOptions {
  /** Binary that runs the daemon script: the bundled Node, the Electron executable (development), or node in tests. */
  readonly execPath: string;
  /** Path of the bundled daemon entry (vtermd.js). */
  readonly script: string;
  readonly home: string;
  readonly nativePath: string;
  /** Set ELECTRON_RUN_AS_NODE=1 (required when execPath is the Electron binary). */
  readonly runAsNode: boolean;
  /** Started by the packaged app: an unusable addon is reported as a damaged installation. */
  readonly packaged?: boolean;
  /** The build id the daemon reports in its welcome (see DaemonBuild). */
  readonly build?: string;
  /** Base for the daemon environment (default process.env); only the allowlist of daemonEnv is kept. */
  readonly env?: NodeJS.ProcessEnv;
  readonly idleMs?: number;
  readonly snapshotIntervalMs?: number;
  readonly logMaxBytes?: number;
  readonly maxSessions?: number;
  readonly connect?: ConnectOptions;
}

export interface EnsureDaemonResult {
  readonly client: DaemonClient;
  /** True when this call started the daemon. */
  readonly started: boolean;
}

/**
 * The daemon reported that it could not start. `code` is set when it named the reason
 * (`error:<code> …`, e.g. an outdated native addon) so the app can explain it in its own words.
 */
export class DaemonStartError extends Error {
  override name = 'DaemonStartError';
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** Nothing listens on the socket: no daemon is running. */
function isNotRunning(error: unknown): boolean {
  return (
    error instanceof DaemonConnectionError &&
    (error.errno === 'ENOENT' || error.errno === 'ECONNREFUSED')
  );
}

/**
 * The connection was reset (or refused for a full backlog) while a daemon was shutting down or
 * starting up: a moment later the socket is either gone or served by a live daemon.
 */
function isTransient(error: unknown): boolean {
  return (
    error instanceof DaemonConnectionError &&
    (error.errno === 'ECONNRESET' || error.errno === 'EAGAIN' || error.errno === 'EPIPE')
  );
}

/** Delays between connection attempts while the daemon is in transition. */
const RETRY_DELAYS_MS = [25, 50, 100, 200, 400, 800];

/**
 * Connects to the daemon if one is running; null when none is. Retries while a daemon is in
 * transition (shutting down or just starting), so a turnover never surfaces as an error.
 */
export async function connectDaemon(
  socket: string,
  connect: ConnectOptions = {},
): Promise<DaemonClient | null> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await DaemonClient.connect(socket, connect);
    } catch (error) {
      if (isNotRunning(error)) return null;
      const delay = RETRY_DELAYS_MS[attempt];
      if (!isTransient(error) || delay === undefined) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/**
 * The daemon *process's* own environment: an allowlist (PATH, HOME, USER, LOGNAME, TMPDIR, LANG,
 * LC_*, TZ). The runtime honours far more at startup — NODE_OPTIONS / NODE_PATH /
 * NODE_EXTRA_CA_CERTS / NODE_ICU_DATA …, OPENSSL_CONF / OPENSSL_MODULES (OpenSSL then loads the
 * provider dylib it names, and `disable-library-validation` lets an unsigned one in), SSL_CERT_*,
 * UV_* — so nothing outside the list reaches it, whatever the app was started with (`open
 * --env`, `launchctl setenv`). Shells do not inherit this environment: each `create` carries
 * the user's full login environment from the app (`spec.env`).
 */
export function daemonEnv(base: NodeJS.ProcessEnv, runAsNode: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(base).filter(([name]) => isIsolatedEnvName(name)),
  );
  if (runAsNode) env.ELECTRON_RUN_AS_NODE = '1';
  return env;
}

/**
 * Runtime flags before the script. Node also reads its default OpenSSL configuration file
 * (OPENSSLDIR) on startup; `--openssl-config=/dev/null` makes it read none. Electron's node mode
 * (development) uses BoringSSL and does not take the flag.
 */
export function daemonRuntimeFlags(runAsNode: boolean): string[] {
  return runAsNode ? [] : ['--openssl-config=/dev/null'];
}

/** Spawns the daemon and resolves once it reported `ready` or `running`. */
export function startDaemon(options: EnsureDaemonOptions): Promise<void> {
  const env = daemonEnv(options.env ?? process.env, options.runAsNode);
  const args = [
    ...daemonRuntimeFlags(options.runAsNode),
    options.script,
    '--home',
    options.home,
    '--native',
    options.nativePath,
  ];
  if (options.idleMs !== undefined) args.push('--idle-ms', String(options.idleMs));
  if (options.snapshotIntervalMs !== undefined) {
    args.push('--snapshot-interval-ms', String(options.snapshotIntervalMs));
  }
  if (options.logMaxBytes !== undefined) args.push('--log-max-bytes', String(options.logMaxBytes));
  if (options.maxSessions !== undefined) args.push('--max-sessions', String(options.maxSessions));
  if (options.packaged) args.push('--packaged', '1');
  if (options.build) args.push('--build', options.build);

  return new Promise((resolve, reject) => {
    const child = spawn(options.execPath, args, {
      cwd: '/',
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let output = '';
    let settled = false;
    const settle = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.destroy();
      child.unref();
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      settle(new Error('the session service did not start within 10 s'));
    }, START_TIMEOUT_MS);
    child.once('error', (error) => {
      settle(new Error(`cannot start the session service: ${error.message}`));
    });
    child.once('close', (code, signal) => {
      settle(
        new Error(
          `the session service exited during start (code ${String(code)}, signal ${String(signal)}): ${output.trim()}`,
        ),
      );
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      output += chunk;
      const newline = output.indexOf('\n');
      if (newline < 0) return;
      const line = output.slice(0, newline);
      if (line.startsWith('ready ') || line === 'running') {
        settle(null);
        return;
      }
      const coded = /^error:([a-z][a-z-]*) (.*)$/.exec(line);
      const reason = coded ? coded[2] : line.replace(/^error /, '');
      settle(new DaemonStartError(`the session service failed to start: ${reason}`, coded?.[1]));
    });
  });
}

/** Connects to the user's daemon, starting it first when none is running. */
export async function ensureDaemon(options: EnsureDaemonOptions): Promise<EnsureDaemonResult> {
  const socket = homeLayout(options.home).socket;
  const running = await connectDaemon(socket, options.connect);
  if (running) return { client: running, started: false };
  await startDaemon(options);
  const client = await connectDaemon(socket, options.connect);
  if (!client) {
    throw new DaemonConnectionError('the session service started but is not reachable', 'ENOENT');
  }
  return { client, started: true };
}
