/**
 * vtermd process entry. Started detached by the app (packaged: the bundled Node.js in
 * Resources/runtime; development: the Electron binary in ELECTRON_RUN_AS_NODE mode) or by tests
 * (plain node):
 *
 *   vtermd --home <dir> --native <vtnative.node> [--idle-ms N] [--snapshot-interval-ms N]
 *          [--log-max-bytes N] [--max-sessions N] [--packaged 1] [--build <id>]
 *
 * Reports exactly one stdout line — `ready <pid>`, `running`, `error <message>` or, for a
 * failure the app explains in its own words, `error:<code> <message>` — and never writes to
 * stdout again (the launcher closes the pipe).
 */
import { resolve } from 'node:path';
import { homeLayout } from '@shared/protocol/paths';
import { createFileLogger, describeError } from './log';
import { loadNative, NativeAddonError } from './native';
import { createDaemon, MAX_SESSIONS } from './server';

const DAEMON_VERSION = '1.0.0';
const SHUTDOWN_GRACE_MS = 500;

interface Cli {
  home: string;
  native: string;
  idleMs: number;
  snapshotIntervalMs: number;
  logMaxBytes: number;
  maxSessions: number;
  /** Started by the packaged app (an unusable addon means a damaged installation). */
  packaged: boolean;
  /** The build id the app computed for this daemon (see DaemonBuild), '' when not given. */
  build: string;
}

function parseCli(argv: readonly string[]): Cli {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key?.startsWith('--') || value === undefined)
      throw new Error(`bad argument ${String(key)}`);
    values.set(key.slice(2), value);
  }
  const int = (name: string, fallback: number): number => {
    const raw = values.get(name);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) throw new Error(`--${name} must be a non-negative integer`);
    return n;
  };
  const home = values.get('home');
  const native = values.get('native');
  if (!home?.startsWith('/')) throw new Error('--home <absolute dir> is required');
  if (!native?.startsWith('/')) throw new Error('--native <absolute path> is required');
  return {
    home,
    native,
    idleMs: int('idle-ms', 30_000),
    snapshotIntervalMs: int('snapshot-interval-ms', 60_000),
    logMaxBytes: int('log-max-bytes', 1024 * 1024),
    maxSessions: int('max-sessions', MAX_SESSIONS),
    packaged: values.get('packaged') === '1',
    build: values.get('build') ?? '',
  };
}

let reported = false;
function report(line: string): void {
  if (reported) return;
  reported = true;
  try {
    process.stdout.write(`${line}\n`);
  } catch {
    // The launcher may already be gone; the line is informational only.
  }
}
// After the launcher closes the pipe any stdout write would raise EPIPE; never let that escape.
process.stdout.on('error', () => undefined);

async function run(): Promise<void> {
  const cli = parseCli(process.argv.slice(2));
  process.title = 'vtermd';
  const logger = createFileLogger({
    file: homeLayout(cli.home).daemonLog,
    maxBytes: cli.logMaxBytes,
  });

  // A daemon must outlive bugs in any single code path: log unexpected errors and keep serving
  // the other sessions instead of taking every terminal of the user down with it.
  process.on('uncaughtException', (error) => {
    logger.error(`uncaught exception: ${describeError(error)}`);
  });
  process.on('unhandledRejection', (reason) => {
    logger.error(`unhandled rejection: ${describeError(reason)}`);
  });

  let exiting = false;
  const daemon = createDaemon({
    home: cli.home,
    native: loadNative(cli.native, { packaged: cli.packaged }),
    logger,
    version: DAEMON_VERSION,
    build: {
      id: cli.build,
      script: resolve(process.argv[1] ?? ''),
      execPath: process.execPath,
    },
    idleMs: cli.idleMs,
    snapshotIntervalMs: cli.snapshotIntervalMs,
    maxSessions: cli.maxSessions,
    onExit: (reason) => {
      void finish(reason, false);
    },
  });

  async function finish(reason: string, snapshot: boolean): Promise<void> {
    if (exiting) return;
    exiting = true;
    logger.info(`exiting (${reason})`);
    try {
      // A client arriving while we shut down must start a fresh daemon, not join this one.
      daemon.stopAccepting();
      if (snapshot) await daemon.snapshotAll();
      await daemon.terminateAll(SHUTDOWN_GRACE_MS);
      daemon.close();
    } catch (error) {
      logger.error(`shutdown failed: ${describeError(error)}`);
    }
    process.exit(0);
  }

  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(signal, () => {
      void finish(signal, true);
    });
  }

  const outcome = await daemon.start();
  if (outcome === 'running') {
    report('running');
    process.exit(0);
  }
  report(`ready ${process.pid}`);
}

run().catch((error: unknown) => {
  if (error instanceof NativeAddonError) report(`error:${error.code} ${error.message}`);
  else report(`error ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
