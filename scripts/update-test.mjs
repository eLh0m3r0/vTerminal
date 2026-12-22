// End-to-end test of automatic updates on this Mac, without publishing anything:
//
//   npm run package && node scripts/update-test.mjs [--reuse]
//
// Builds two versions of the app (A = 0.0.1, B = 0.0.2; into dist/update-test, `--reuse` keeps
// earlier ones), both signed with the release
// certificate (~/.vterminal-signing, like `npm run package`), whose app-update.yml names a feed
// on 127.0.0.1 instead of GitHub — only these two test bundles have it, sealed by their
// signature; the app has no runtime switch for its feed. B's zip and latest-mac.yml are served
// from that feed. Then, in a temporary folder and app data folder:
//
//   1. A starts, a terminal runs `sleep 7777`; "Check for Updates" downloads B, Squirrel.Mac
//      verifies its signature against A's designated requirement and stages it; the "ready"
//      notice appears.
//   2. A quits (sessions kept, the default): Squirrel.Mac installs B in A's place.
//   3. B starts from the same place, meets A's session service and asks whether to restart it
//      (reason: another build); until answered, `sleep 7777` still runs. ("Not Now" keeping it is
//      tests/integration/sessionService.test.ts; the question cannot be answered from here.)
//
// "Restart to Update" itself is not driven here: Squirrel.Mac relaunches the app without the
// test's environment, i.e. on the real app data. Its quit-and-relaunch is Squirrel.Mac's own;
// the app's part (prepare the quit, then quitAndInstall) is unit-tested.
/* global window */
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from '@playwright/test';
import { build } from 'electron-builder';
import { designatedRequirement, withSigningIdentity } from './signing/identity.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const base = (await import(join(root, 'electron-builder.config.cjs'))).default;
const A = '0.0.1';
const B = '0.0.2';
const MARKER = 'sleep 7777';
// Fixed, so that `--reuse` builds still name the right feed.
const PORT = 48765;
const builds = join(root, 'dist', 'update-test');
const reuse = process.argv.includes('--reuse');

if (!existsSync(join(root, 'out', 'daemon-runtime', 'vtermd.js')))
  throw new Error('run `npm run package` first (it stages the daemon and its runtime)');

const log = (message) => {
  console.log(`update-test: ${message}`);
};

async function until(what, probe, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await Promise.resolve()
      .then(probe)
      .catch(() => null);
    if (value !== null && value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const bundleVersion = (app) =>
  execFileSync(
    '/usr/libexec/PlistBuddy',
    ['-c', 'Print :CFBundleShortVersionString', join(app, 'Contents', 'Info.plist')],
    {
      encoding: 'utf8',
    },
  ).trim();

function pids(pattern) {
  try {
    return execFileSync('/usr/bin/pgrep', ['-f', pattern], { encoding: 'utf8' })
      .split('\n')
      .filter((line) => line !== '')
      .map(Number);
  } catch {
    return [];
  }
}

/** The session service: the `node` process holding the app data folder's socket (it titles itself vtermd). */
function socketOwner(socket) {
  try {
    const pid = execFileSync('/usr/sbin/lsof', ['-a', '-c', 'node', '-t', socket], {
      encoding: 'utf8',
    })
      .split('\n')
      .find((line) => line !== '');
    return pid === undefined ? null : Number(pid);
  } catch {
    return null;
  }
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Short paths: the daemon's unix socket lives in the app data folder (104-byte limit).
const work = mkdtempSync('/tmp/vtu-');
const feedDir = join(work, 'feed');
const home = join(work, 'home');
const installed = join(work, 'Applications', 'vTerminal.app');
// Shared with a real vTerminal (same bundle id / updater cache name): cleaned only if we made them.
const caches = [
  join(homedir(), 'Library', 'Caches', 'dev.vterminal.app.ShipIt'),
  join(homedir(), 'Library', 'Caches', 'vterminal-updater'),
  // Squirrel.Mac's download cache (NSURLSession).
  join(homedir(), 'Library', 'Caches', 'dev.vterminal.app'),
].filter((path) => !existsSync(path));

const server = createServer((request, response) => {
  const name = decodeURIComponent((request.url ?? '/').split('?')[0].slice(1));
  log(`feed: GET /${name}`);
  const file = join(feedDir, name);
  if (name.includes('/') || !existsSync(file)) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200).end(readFileSync(file));
});
await new Promise((resolve) => {
  server.listen(PORT, '127.0.0.1', resolve);
});
const feed = `http://127.0.0.1:${PORT}/`;

const env = {
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: homedir(),
  USER: process.env.USER ?? '',
  LOGNAME: process.env.LOGNAME ?? '',
  SHELL: '/bin/zsh',
  TMPDIR: process.env.TMPDIR ?? '/tmp',
  LANG: 'en_US.UTF-8',
  VTERM_HOME: home,
  // Only the check by hand below: no automatic check racing it.
  VTERM_NO_UPDATE_CHECK: '1',
  CLAUDE_CONFIG_DIR: join(work, 'no-claude'),
  CODEX_HOME: join(work, 'no-codex'),
};

let current = null;
let daemon = null;
try {
  await withSigningIdentity(async (identity) => {
    if (identity === null) throw new Error('needs the signing certificate (~/.vterminal-signing)');
    process.env.VTERM_SIGNING_IDENTITY = identity;
    process.env.VTERM_SIGNING_REQUIREMENT = designatedRequirement();
    // The zip target is what writes Resources/app-update.yml (and B's feed files).
    for (const version of [A, B]) {
      if (reuse && existsSync(join(builds, `build-${version}`, 'mac-arm64', 'vTerminal.app')))
        continue;
      const config = {
        ...structuredClone(base),
        extraMetadata: { version },
        publish: { provider: 'generic', url: feed },
        directories: { ...base.directories, output: join(builds, `build-${version}`) },
        // Playwright's Electron driver attaches through the inspector.
        electronFuses: { ...base.electronFuses, enableNodeCliInspectArguments: true },
      };
      log(`building ${version}`);
      await build({ config, mac: ['zip'], arm64: true, publish: 'never', projectDir: root });
    }
  });
  const builtA = join(builds, `build-${A}`, 'mac-arm64', 'vTerminal.app');
  execFileSync('codesign', [
    '--verify',
    '--deep',
    '--strict',
    `-R=${designatedRequirement()}`,
    builtA,
  ]);
  // B's zip, its .blockmap and latest-mac.yml (not the unpacked app folder).
  mkdirSync(feedDir);
  for (const entry of readdirSync(join(builds, `build-${B}`), { withFileTypes: true }))
    if (entry.isFile() && !entry.name.endsWith('builder-debug.yml'))
      cpSync(join(builds, `build-${B}`, entry.name), join(feedDir, entry.name));
  log(`feed: ${readdirSync(feedDir).join(', ')}`);
  execFileSync('/usr/bin/ditto', [builtA, installed]);
  if (bundleVersion(installed) !== A) throw new Error(`installed ${bundleVersion(installed)}`);

  // The DOM renderer, so that the terminal's text can be read (as in the E2E suite).
  mkdirSync(home);
  writeFileSync(join(home, 'settings.json'), '{ "terminal.gpuAcceleration": "off" }\n');

  // 1. A finds, downloads and stages B.
  const executable = join(installed, 'Contents', 'MacOS', 'vTerminal');
  current = await electron.launch({ executablePath: executable, env, timeout: 60_000 });
  const page = await current.firstWindow();
  // The app shell is up (it listens for menu commands from then on).
  await page.locator('section.toasts').waitFor({ state: 'attached', timeout: 30_000 });
  await current.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById('terminal.newLoose')?.click();
  });
  await until('a terminal', () => page.locator('.xterm-rows').first().isVisible(), 30_000);
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type(`${MARKER}\n`);
  const sleeper = await until('the sleep process', () => pids(`^${MARKER}$`)[0] ?? null, 15_000);
  daemon = await until('the daemon', () => socketOwner(join(home, 'run', 'vtermd.sock')), 15_000);
  log(`A ${A} runs; daemon ${daemon}, ${MARKER} ${sleeper}`);
  await page.evaluate(() => window.vterm.updates.check());
  const ready = await until(
    'the update to be staged',
    async () => {
      const { value: result } = await page.evaluate(() => window.vterm.updates.status());
      if (result.state.kind === 'failed') throw new Error(`update failed: ${result.state.message}`);
      return result.state.kind === 'ready' ? result.state.version : null;
    },
    180_000,
  );
  if (ready !== B) throw new Error(`staged ${ready}`);
  await until(
    'the ready notice',
    () => page.locator('[data-toast-key="notices.updateReady"]').isVisible(),
    10_000,
  );
  log(`A staged ${B}; the "ready" notice is shown`);

  // 2. Quit: Squirrel.Mac installs B in place.
  await current.close();
  current = null;
  await until(`${B} installed`, () => bundleVersion(installed) === B, 120_000);
  execFileSync('codesign', [
    '--verify',
    '--deep',
    '--strict',
    `-R=${designatedRequirement()}`,
    installed,
  ]);
  if (!alive(daemon) || !alive(sleeper))
    throw new Error('the session service or its program ended');
  log(`${B} installed in place; the session service and ${MARKER} still run`);

  // 3. B starts in A's place and meets A's session service. It asks at once (a native question,
  // before any test code can answer it): restart the service, or keep it with "Not Now" — the
  // latter is covered by tests/integration/sessionService.test.ts. Here: B asks for the right
  // reason, and nothing was ended before an answer.
  current = await electron.launch({ executablePath: executable, env, timeout: 60_000 });
  const version = await current.evaluate(({ app }) => app.getVersion());
  if (version !== B) throw new Error(`running ${version}`);
  const mainLog = join(home, 'logs', 'main.log');
  await until(
    'the session service question',
    () =>
      readFileSync(mainLog, 'utf8')
        .split('\n')
        .some(
          (line) =>
            line.includes('the running session service is not this build') &&
            line.includes('"reason":"build"'),
        ),
    30_000,
  );
  if (!alive(daemon) || !alive(sleeper))
    throw new Error('the session service or its program ended');
  log(
    `B ${B} asks to restart A's session service; meanwhile ${MARKER} (${sleeper}) and the ` +
      `daemon (${daemon}) still run`,
  );
  // The question stays open: end B without answering it (the daemon is not B's child).
  current.process().kill('SIGKILL');
  current = null;
  log('PASSED');
} catch (error) {
  // What the app logged, for the failure report.
  for (const name of ['main.log', 'vtermd.log']) {
    const file = join(home, 'logs', name);
    if (existsSync(file)) console.error(`--- ${name}\n${readFileSync(file, 'utf8').slice(-4000)}`);
  }
  throw error;
} finally {
  if (current) {
    const app = current;
    // A pending native question can keep the app from quitting.
    await Promise.race([
      app.close().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 10_000)),
    ]);
    app.process().kill('SIGKILL');
  }
  // A's daemon, and whichever daemon holds the socket now (one started by B).
  for (const pid of [daemon, socketOwner(join(home, 'run', 'vtermd.sock'))])
    if (pid !== null && alive(pid)) process.kill(pid, 'SIGTERM');
  for (const pid of pids(`^${MARKER}$`)) process.kill(pid, 'SIGTERM');
  server.close();
  rmSync(work, { recursive: true, force: true });
  for (const path of caches) rmSync(path, { recursive: true, force: true });
  // Squirrel.Mac's installer job (it has nothing left to install).
  try {
    execFileSync('/bin/launchctl', ['remove', 'dev.vterminal.app.ShipIt'], { stdio: 'ignore' });
  } catch {
    // Not loaded.
  }
}
