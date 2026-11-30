/**
 * Which session service build an app expects. The app stamps the daemon it starts with an id
 * made of its version, a hash of the daemon bundle and the runtime's path; the daemon reports it
 * (and the files it runs from) in its welcome. A daemon of another id — started by an older or
 * newer app, or by a development build — or one whose files are gone (the app was updated or
 * moved: node-pty's spawn helper is then missing and every new terminal would fail) is offered
 * for a restart, never adopted silently and never killed silently.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { DaemonBuild } from '@shared/protocol/messages';

export type StaleReason = 'build' | 'moved';

export function daemonBuildId(appVersion: string, script: string, execPath: string): string {
  let bundle: string;
  try {
    bundle = createHash('sha256').update(readFileSync(script)).digest('hex');
  } catch {
    bundle = 'unreadable';
  }
  return createHash('sha256')
    .update(`${appVersion}\0${bundle}\0${execPath}`)
    .digest('hex')
    .slice(0, 32);
}

/** Why a running daemon should be restarted for this app, or null when it is this build. */
export function staleDaemon(build: DaemonBuild | null, expected: string): StaleReason | null {
  if (build && (!existsSync(build.script) || !existsSync(build.execPath))) return 'moved';
  if (!build || build.id !== expected) return 'build';
  return null;
}
