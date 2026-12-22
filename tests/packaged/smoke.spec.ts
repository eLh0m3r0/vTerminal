/**
 * Smoke test of the packaged app (npm run package first): real bundle, real asar, real unpacked
 * native binaries, the daemon running on the bundled Node runtime. Driven by Playwright, so
 * it runs the inspectable test build (identical to the release but for the inspector fuse);
 * release.spec.ts covers the release build itself.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { homeLayout } from '@shared/protocol/paths';
import { DaemonClient } from '../../src/daemon/client';
import {
  createHome,
  endDaemon,
  launchApp,
  repoRoot,
  runInTerminal,
  terminalText,
  waitForPrompt,
} from '../e2e/helpers/app';

const bundle = join(repoRoot, 'dist', 'inspectable', 'mac-arm64', 'vTerminal.app');
const executablePath = join(bundle, 'Contents', 'MacOS', 'vTerminal');
const unpacked = join(bundle, 'Contents', 'Resources', 'app.asar.unpacked');
const runtime = join(bundle, 'Contents', 'Resources', 'runtime', 'node');

test('the packaged app starts a shell, keeps it across a relaunch and ships working native parts', async () => {
  expect(existsSync(executablePath), 'run `npm run package` first').toBe(true);
  const home = createHome();
  const project = join(home, 'project');
  mkdirSync(project);
  try {
    const started = Date.now();
    const first = await launchApp({ home, executablePath, args: [project] });
    await waitForPrompt(first.page);
    const coldStartMs = Date.now() - started;
    console.log(`packaged: cold start (fresh daemon) → prompt ${coldStartMs} ms`);
    await runInTerminal(first.page, 'echo packaged-$((20+22))');
    await expect.poll(() => terminalText(first.page)).toContain('\npackaged-42');

    const client = await DaemonClient.connect(homeLayout(home).socket);
    const daemonPid = client.daemonPid;
    client.close();
    const executables = execFileSync(
      '/usr/sbin/lsof',
      ['-a', '-p', String(daemonPid), '-d', 'txt', '-Fn'],
      { encoding: 'utf8' },
    );
    // The daemon runs on the bundled Node (the app binary's RunAsNode fuse is off).
    expect(executables).toContain(runtime);
    expect(executables).not.toContain(executablePath);
    expect(
      execFileSync('/bin/ps', ['-o', 'command=', '-p', String(daemonPid)], { encoding: 'utf8' }),
    ).toContain('vtermd');
    await first.quit();

    const relaunched = Date.now();
    const second = await launchApp({ home, executablePath });
    await expect
      .poll(() => terminalText(second.page), { timeout: 15_000 })
      .toContain('packaged-42');
    console.log(`packaged: relaunch → scrollback re-attached ${Date.now() - relaunched} ms`);
    await runInTerminal(second.page, 'echo again-$((1+2))');
    await expect.poll(() => terminalText(second.page)).toContain('\nagain-3');

    // Workspace search spawns ripgrep from app.asar.unpacked (a binary inside the asar cannot run).
    writeFileSync(join(project, 'notes.txt'), 'first line\npackaged-needle here\n');
    await second.page.keyboard.press('Shift+Meta+F');
    await second.page.getByRole('textbox', { name: 'Search', exact: true }).fill('packaged-needle');
    await expect(second.page.locator('[data-search-counts]')).toHaveText('1 result in 1 file');
    await expect(second.page.locator('[data-search-line]')).toHaveAttribute(
      'data-search-line',
      `${join(project, 'notes.txt')}:2`,
    );
    const mainLog = readFileSync(homeLayout(home).mainLog, 'utf8');
    expect(mainLog).toContain(
      join(unpacked, 'node_modules', '@vscode', 'ripgrep-darwin-arm64', 'bin', 'rg'),
    );
    const info = await second.app.evaluate(({ app }) => ({
      packaged: app.isPackaged,
      path: app.getAppPath(),
    }));
    expect(info).toEqual({
      packaged: true,
      path: join(bundle, 'Contents', 'Resources', 'app.asar'),
    });
    await second.quit();
  } finally {
    await endDaemon(home);
  }
});

test('ripgrep, the daemon runtime, node-pty helpers and vtnative are shipped and executable', () => {
  const rg = join(unpacked, 'node_modules', '@vscode', 'ripgrep-darwin-arm64', 'bin', 'rg');
  expect(execFileSync(rg, ['--version'], { encoding: 'utf8' })).toMatch(/^ripgrep \d+/);
  const helper = join(
    bundle,
    'Contents',
    'Resources',
    'daemon',
    'pty',
    'prebuilds',
    'darwin-arm64',
    'spawn-helper',
  );
  expect(execFileSync(runtime, ['--version'], { encoding: 'utf8', env: {} }).trim()).toMatch(
    /^v24\./,
  );
  const runtimeSignature = spawnSync('codesign', ['-dv', runtime], { encoding: 'utf8' }).stderr;
  expect(runtimeSignature).toMatch(/flags=0x[0-9a-f]+\([^)]*runtime[^)]*\)/);
  expect(() => {
    execFileSync('/bin/test', ['-x', helper]);
  }).not.toThrow();
  expect(existsSync(join(bundle, 'Contents', 'Resources', 'native', 'vtnative.node'))).toBe(true);
  // Ad-hoc signed and the signature is intact (throws otherwise).
  execFileSync('codesign', ['--verify', '--deep', '--strict', bundle]);
  const details = spawnSync('codesign', ['-dv', '--verbose=2', bundle], {
    encoding: 'utf8',
  }).stderr;
  // The release certificate when it was there at packaging (scripts/signing), else ad-hoc.
  expect(details).toMatch(/^(Signature=adhoc|Authority=vTerminal)$/m);
  expect(details).toContain('Identifier=dev.vterminal.app');
});
