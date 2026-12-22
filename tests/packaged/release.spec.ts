/**
 * The *release* build (npm run package): inspector fuse off, hardened runtime. Playwright's
 * Electron driver cannot attach to it (that is the point), so this launches the real binary as
 * a user would, talks to the session daemon it starts over the daemon socket, runs a command in
 * the shell the app created, and quits the app — proving JIT, node-pty, vtnative and the daemon
 * on its bundled Node runtime all work under the hardened runtime with the minimal entitlements,
 * and that the app binary no longer runs scripts (RunAsNode fuse off).
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { homeLayout } from '@shared/protocol/paths';
import { DaemonClient } from '../../src/daemon/client';
import { createHome, endDaemon, repoRoot } from '../e2e/helpers/app';

const bundle = join(repoRoot, 'dist', 'mac-arm64', 'vTerminal.app');
const executable = join(bundle, 'Contents', 'MacOS', 'vTerminal');
const runtime = join(bundle, 'Contents', 'Resources', 'runtime', 'node');

function env(home: string): Record<string, string> {
  const keep = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG'];
  const out: Record<string, string> = {};
  for (const name of keep) {
    const value = process.env[name];
    if (value !== undefined) out[name] = value;
  }
  // Never the real Claude Code / Codex logs (the usage indicator reads them).
  return {
    ...out,
    VTERM_HOME: home,
    // The release build updates itself: no update check against GitHub from a test.
    VTERM_NO_UPDATE_CHECK: '1',
    ZDOTDIR: join(home, 'zdotdir'),
    CLAUDE_CONFIG_DIR: join(home, 'no-claude'),
    CODEX_HOME: join(home, 'no-codex'),
  };
}

/** An OpenSSL provider whose constructor leaves a marker, and a config that loads it. */
function hostileOpenSslConfig(dir: string): { config: string; marker: string } {
  const marker = join(dir, 'provider-ran');
  writeFileSync(
    join(dir, 'evil.c'),
    `#include <stdio.h>\n__attribute__((constructor)) static void ran(void) { FILE *f = fopen(${JSON.stringify(marker)}, "w"); if (f) fclose(f); }\n`,
  );
  execFileSync('clang', ['-dynamiclib', '-o', join(dir, 'evil.dylib'), join(dir, 'evil.c')]);
  const config = join(dir, 'evil.cnf');
  writeFileSync(
    config,
    `nodejs_conf = init\nopenssl_conf = init\n[init]\nproviders = providers\n[providers]\nevil = evil\n[evil]\nmodule = ${join(dir, 'evil.dylib')}\nactivate = 1\n`,
  );
  return { config, marker };
}

async function until<T>(probe: () => Promise<T | null>, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe().catch(() => null);
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function exited(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve(child.exitCode);
    else child.once('exit', (code) => resolve(code));
  });
}

test('release build: hardened runtime, inspector refused, a real shell through the daemon', async () => {
  expect(existsSync(executable), 'run `npm run package` first').toBe(true);
  const details = spawnSync('codesign', ['-dv', bundle], { encoding: 'utf8' }).stderr;
  expect(details).toMatch(/flags=0x[0-9a-f]+\([^)]*runtime[^)]*\)/);

  // A Chromium launcher switch would start helper processes through any program: refused.
  const launcherHome = createHome();
  const launcherMarker = join(launcherHome, 'launcher-ran');
  writeFileSync(
    join(launcherHome, 'launcher.sh'),
    `#!/bin/sh\ntouch '${launcherMarker}'\nexec "$@"\n`,
  );
  execFileSync('/bin/chmod', ['755', join(launcherHome, 'launcher.sh')]);
  const launcher = spawn(
    executable,
    [`--renderer-cmd-prefix=${join(launcherHome, 'launcher.sh')}`],
    { env: env(launcherHome), stdio: 'ignore' },
  );
  try {
    await until(() => {
      const log = homeLayout(launcherHome).mainLog;
      return Promise.resolve(
        existsSync(log) &&
          readFileSync(log, 'utf8').includes('refusing to start with --renderer-cmd-prefix')
          ? true
          : null,
      );
    }, 30_000);
    expect(existsSync(launcherMarker)).toBe(false);
  } finally {
    launcher.kill('SIGKILL');
    await exited(launcher);
    rmSync(launcherHome, { recursive: true, force: true });
  }

  // RunAsNode is off: ELECTRON_RUN_AS_NODE=1 starts the app (a window), never the script.
  const scratch = createHome();
  const marker = join(scratch, 'script-ran');
  const nodeMode = spawn(
    executable,
    ['-e', `require("fs").writeFileSync(${JSON.stringify(marker)}, "x")`],
    { env: { ...env(scratch), ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' },
  );
  try {
    await until(() => {
      const log = homeLayout(scratch).mainLog;
      return Promise.resolve(
        existsSync(log) && readFileSync(log, 'utf8').includes('window shown') ? true : null,
      );
    }, 30_000);
    expect(existsSync(marker)).toBe(false);
  } finally {
    nodeMode.kill('SIGTERM');
    await exited(nodeMode);
    await endDaemon(scratch);
  }

  const home = createHome();
  const project = join(home, 'project');
  mkdirSync(project);
  // An OpenSSL provider in the app's environment (`open --env`, `launchctl setenv`): the
  // bundled runtime would load it (control), the daemon it runs must not (round 3 N3).
  const openssl = hostileOpenSslConfig(home);
  spawnSync(runtime, ['-e', 'require("crypto")'], {
    env: { PATH: '/usr/bin:/bin', OPENSSL_CONF: openssl.config },
  });
  expect(existsSync(openssl.marker), 'control: the runtime loads OpenSSL providers').toBe(true);
  rmSync(openssl.marker);
  // The app itself is started with --inspect: the fuse makes it refuse to open a debugger.
  const app = spawn(executable, ['--inspect=0', project], {
    env: { ...env(home), OPENSSL_CONF: openssl.config },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  app.stderr.setEncoding('utf8');
  app.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  let client: DaemonClient | null = null;
  try {
    // The window opens the folder as a workspace; its terminal starts the daemon and a shell.
    client = await until(() => DaemonClient.connect(homeLayout(home).socket), 30_000);
    const daemon = client;
    const session = await until(async () => {
      const sessions = await daemon.request('list', {});
      return sessions.find((candidate) => candidate.status === 'running') ?? null;
    }, 30_000);
    let output = '';
    daemon.onData((id, data) => {
      if (id === session.id) output += Buffer.from(data).toString('utf8');
    });
    await daemon.request('attach', { id: session.id });
    daemon.write(session.id, 'echo release-$((40+2))\r');
    await until(() => Promise.resolve(output.includes('release-42') ? true : null), 15_000);
    // The daemon runs on the bundled Node runtime, not on the app binary.
    expect(
      execFileSync('/bin/ps', ['-o', 'command=', '-p', String(daemon.daemonPid)], {
        encoding: 'utf8',
      }),
    ).toContain('vtermd');
    expect(
      execFileSync('/usr/sbin/lsof', ['-a', '-p', String(daemon.daemonPid), '-d', 'txt', '-Fn'], {
        encoding: 'utf8',
      }),
    ).toContain(runtime);
    // Not a foreground app: no Dock icon, no menu bar. (Node registers its process title with
    // LaunchServices, so it is listed — as a process without an application type.)
    const asn = execFileSync('/usr/bin/lsappinfo', ['find', `pid=${daemon.daemonPid}`], {
      encoding: 'utf8',
    }).trim();
    const type =
      asn === ''
        ? ''
        : execFileSync('/usr/bin/lsappinfo', ['info', '-only', 'type', asn], { encoding: 'utf8' });
    expect(type).not.toMatch(/Foreground|UIElement/);
    const rssKb = Number(
      execFileSync('/bin/ps', ['-o', 'rss=', '-p', String(daemon.daemonPid)], {
        encoding: 'utf8',
      }).trim(),
    );
    console.log(`release: daemon RSS with one shell ${Math.round(rssKb / 1024)} MB`);
    await daemon.request('detach', { id: session.id });
    expect(stderr).not.toContain('Debugger listening');
    expect(existsSync(openssl.marker), 'the daemon loaded the OpenSSL provider').toBe(false);
  } finally {
    client?.close();
    app.kill('SIGTERM');
    await exited(app);
    await endDaemon(home);
  }
});
