/**
 * Performance measurements of the packaged app (SPEC §10). Run with `npm run perf` after
 * `npm run package`. Prints the numbers and writes test-results/perf.json; budgets are asserted
 * with a margin where the measurement includes Playwright's own launch overhead.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { homeLayout } from '@shared/protocol/paths';
import { DaemonClient, DaemonConnectionError } from '../../src/daemon/client';
import {
  createHome,
  endDaemon,
  launchApp,
  repoRoot,
  runInTerminal,
  terminalText,
  waitForPrompt,
} from '../e2e/helpers/app';

// The inspectable test build (Playwright attaches through the inspector; see package.mjs).
const executablePath = join(
  repoRoot,
  'dist',
  'inspectable',
  'mac-arm64',
  'vTerminal.app',
  'Contents',
  'MacOS',
  'vTerminal',
);
const results: Record<string, number> = {};

function record(name: string, value: number): void {
  results[name] = Math.round(value * 10) / 10;
  console.log(`perf: ${name} = ${results[name]}`);
  writeFileSync(
    join(repoRoot, 'test-results', 'perf.json'),
    `${JSON.stringify(results, null, 2)}\n`,
  );
}

async function daemonPid(home: string): Promise<number> {
  const client = await DaemonClient.connect(homeLayout(home).socket);
  const pid = client.daemonPid;
  const sessions = await client.request('list', {});
  client.close();
  shellPids.set(
    home,
    sessions.flatMap((s) => (s.pid ? [s.pid] : [])),
  );
  return pid;
}
const shellPids = new Map<string, number[]>();

const psNumber = (pid: number, field: string): number =>
  Number(
    execFileSync('/bin/ps', ['-o', `${field}=`, '-p', String(pid)], { encoding: 'utf8' })
      .trim()
      .split(':')
      .reduce((acc, part) => acc * 60 + Number(part), 0),
  );

/** CPU seconds used by a process so far (ps "time" is [[hh:]mm:]ss.ss). */
const cpuSeconds = (pid: number): number => psNumber(pid, 'time');

/** Physical footprint (what Activity Monitor shows) in MB; working-set sizes count shared pages. */
function footprintMb(pid: number): number {
  const out = execFileSync('/usr/bin/footprint', ['-p', String(pid)], { encoding: 'utf8' });
  const match = /Footprint: ([\d.]+) (KB|MB|GB)/.exec(out);
  if (!match?.[1]) throw new Error(`cannot read footprint of ${pid}`);
  const value = Number(match[1]);
  return match[2] === 'KB' ? value / 1024 : match[2] === 'GB' ? value * 1024 : value;
}

async function appPids(app: ElectronApplication): Promise<number[]> {
  return app.evaluate(({ app: electronApp }) =>
    electronApp.getAppMetrics().map((metric) => metric.pid),
  );
}

/** Sum of Chromium's per-process CPU % since the previous call (first call primes the counters). */
async function appCpuPercent(app: ElectronApplication): Promise<number> {
  return app.evaluate(({ app: electronApp }) =>
    electronApp.getAppMetrics().reduce((sum, metric) => sum + metric.cpu.percentCPUUsage, 0),
  );
}

test.beforeAll(() => {
  mkdirSync(join(repoRoot, 'test-results'), { recursive: true });
});

/** Both packaged builds; the release one cannot be driven by Playwright (inspector fuse off). */
const variants = {
  release: join(repoRoot, 'dist', 'mac-arm64', 'vTerminal.app', 'Contents', 'MacOS', 'vTerminal'),
  inspectable: executablePath,
} as const;

/** The environment a test launch gets (temp app data, the controlled zsh configuration). */
function startupEnv(home: string): Record<string, string> {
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
    // The release build updates itself: no update check against GitHub from a measurement.
    VTERM_NO_UPDATE_CHECK: '1',
    ZDOTDIR: join(home, 'zdotdir'),
    CLAUDE_CONFIG_DIR: join(home, 'no-claude'),
    CODEX_HOME: join(home, 'no-codex'),
  };
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Launches the app binary the way a user does (a folder argument, a fresh app data folder, so
 * also a fresh session service), and measures until the workspace's shell prompt reached its
 * terminal session — what the window shows one frame later. Observed from outside through the
 * daemon socket, so it works for the release build too and has no driver overhead.
 */
async function startupToPrompt(executable: string): Promise<number> {
  const home = createHome();
  const project = join(home, 'project');
  mkdirSync(project);
  const socket = homeLayout(home).socket;
  let app: ChildProcess | null = null;
  let client: DaemonClient | null = null;
  try {
    const started = performance.now();
    app = spawn(executable, [project], { env: startupEnv(home), stdio: 'ignore' });
    const deadline = started + 60_000;
    while (!existsSync(socket)) {
      if (performance.now() > deadline) throw new Error('no session service');
      await pause(2);
    }
    // The socket file appears when the daemon binds, a moment before it listens (the bundled
    // Node daemon starts fast enough to be caught in between): retry a refused connection.
    for (;;) {
      try {
        client = await DaemonClient.connect(socket, { timeoutMs: 10_000 });
        break;
      } catch (error) {
        const refused = error instanceof DaemonConnectionError && error.errno === 'ECONNREFUSED';
        if (!refused || performance.now() > deadline) throw error;
        await pause(2);
      }
    }
    const daemon = client;
    let output = '';
    let sessionId: string | null = null;
    daemon.onData((id, data) => {
      if (id === sessionId) output += Buffer.from(data).toString('utf8');
    });
    for (;;) {
      if (performance.now() > deadline) throw new Error('no prompt');
      if (sessionId === null) {
        sessionId =
          (await daemon.request('list', {})).find((s) => s.status === 'running')?.id ?? null;
        if (sessionId !== null)
          output += (await daemon.request('attach', { id: sessionId })).snapshot;
      }
      if (/project % /.test(output)) return performance.now() - started;
      await pause(2);
    }
  } finally {
    client?.close();
    if (app && app.exitCode === null) {
      const exited = new Promise((resolve) => app?.once('exit', resolve));
      app.kill('SIGTERM');
      await exited;
    }
    await endDaemon(home);
  }
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
};

test('startup: first launch of a fresh build, then cold starts of the verified bundle (both builds)', async () => {
  // The first launch after `npm run package` (or after installing) includes macOS verifying the
  // newly signed bundle once; it is reported, not held to the budget. Every launch after it is a
  // cold start of the app (new app data, new session service, new login shell).
  for (const [name, executable] of Object.entries(variants)) {
    expect(existsSync(executable), 'run `npm run package` first').toBe(true);
    record(`${name}FirstLaunchToPromptMs`, await startupToPrompt(executable));
    const runs: number[] = [];
    for (let i = 0; i < 5; i += 1) runs.push(await startupToPrompt(executable));
    console.log(`perf: ${name} cold starts ${runs.map((ms) => Math.round(ms)).join(', ')} ms`);
    record(`${name}ColdStartToPromptMsMedian`, median(runs));
    expect(results[`${name}ColdStartToPromptMsMedian`]).toBeLessThanOrEqual(800);
  }
});

test('cold start, warm start and reattach of 10 sessions', async () => {
  const home = createHome();
  const project = join(home, 'project');
  mkdirSync(project);
  try {
    const coldStarted = Date.now();
    const first = await launchApp({ home, executablePath, args: [project] });
    await waitForPrompt(first.page);
    record('coldStartToPromptMs', Date.now() - coldStarted);
    for (let i = 1; i < 10; i += 1) {
      await first.page.keyboard.press('Meta+T');
      await waitForPrompt(first.page);
    }
    for (let i = 0; i < 10; i += 1) {
      await first.page.locator('.tab').nth(i).click();
      await waitForPrompt(first.page);
      await runInTerminal(first.page, `echo tab-$((${i}+100))`);
      await expect.poll(() => terminalText(first.page)).toContain(`\ntab-${i + 100}`);
    }
    await first.page.locator('.tab').nth(0).click();
    await first.quit();

    const warmStarted = Date.now();
    const second = await launchApp({ home, executablePath });
    const shown = Date.now();
    await expect.poll(() => terminalText(second.page), { timeout: 15_000 }).toContain('tab-100');
    record('warmStartToReattachedMs', Date.now() - warmStarted);
    record('windowShownToVisibleReattachMs', Date.now() - shown);
    const allStarted = Date.now();
    for (let i = 1; i < 10; i += 1) {
      await second.page.locator('.tab').nth(i).click();
      await expect
        .poll(() => terminalText(second.page), { intervals: [10] })
        .toContain(`tab-${i + 100}`);
    }
    record(
      'reattachAllTenSessionsMs',
      Date.now() - allStarted + (results.windowShownToVisibleReattachMs ?? 0),
    );
    expect(results.windowShownToVisibleReattachMs).toBeLessThan(500);
    // SPEC §10: reattach to 10 existing sessions ≤ 500 ms after the window is shown.
    expect(results.reattachAllTenSessionsMs).toBeLessThanOrEqual(500);

    // One keystroke → PTY → shell echo → xterm DOM row, timed inside the page.
    const latencies: number[] = [];
    const page = second.page;
    await page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
    for (let i = 0; i < 15; i += 1) {
      const word = `probe${i}q`;
      await page.keyboard.type(word.slice(0, -1));
      await expect.poll(() => terminalText(page), { intervals: [5] }).toContain(word.slice(0, -1));
      const timing = page.evaluate(
        (expected) =>
          new Promise<number>((resolve) => {
            const rows = document.querySelector('[data-terminal] .xterm-rows');
            const started = performance.now();
            const observer = new MutationObserver(() => {
              if (rows?.textContent.includes(expected)) {
                observer.disconnect();
                resolve(performance.now() - started);
              }
            });
            if (rows)
              observer.observe(rows, { childList: true, subtree: true, characterData: true });
          }),
        word,
      );
      await page.keyboard.type('q');
      latencies.push(await timing);
      await page.keyboard.press('Control+U');
    }
    record('keystrokeToEchoMsMedian', [...latencies].sort((a, b) => a - b)[7] ?? 0);

    // First ⇧⌘P of the session: keydown → palette in the DOM (its chunk is preloaded when idle;
    // a Suspense reveal used to add ≈ 300 ms here).
    const paletteTiming = page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let started = 0;
          window.addEventListener(
            'keydown',
            () => {
              started = performance.now();
            },
            { capture: true, once: true },
          );
          const observer = new MutationObserver(() => {
            if (started > 0 && document.querySelector('.palette')) {
              observer.disconnect();
              resolve(performance.now() - started);
            }
          });
          observer.observe(document.body, { childList: true, subtree: true });
        }),
    );
    await page.keyboard.press('Shift+Meta+P');
    record('firstCommandPaletteOpenMs', await paletteTiming);
    expect(results.firstCommandPaletteOpenMs).toBeLessThan(100);
    await page.keyboard.press('Escape');
    await second.quit();
  } finally {
    await endDaemon(home);
  }
});

test('idle CPU, memory of all processes and per background terminal', async () => {
  const home = createHome();
  const project = join(home, 'project');
  mkdirSync(project);
  // VT_PERF_GPU=off measures the DOM renderer instead of WebGL.
  const gpu = process.env.VT_PERF_GPU === 'off' ? 'off' : 'auto';
  const vt = await launchApp({
    home,
    executablePath,
    args: [project],
    settings: { 'terminal.gpuAcceleration': gpu },
  });
  try {
    const { page, app } = vt;
    await page
      .locator(`[data-terminal][data-renderer="${gpu === 'off' ? 'dom' : 'webgl'}"]`)
      .waitFor();
    await page.waitForTimeout(2000);
    const daemon = await daemonPid(home);
    const total = async (): Promise<number> =>
      [...(await appPids(app)), daemon].reduce((sum, pid) => sum + footprintMb(pid), 0);
    const breakdown = async (): Promise<string> =>
      (
        await app.evaluate(({ app: electronApp }) =>
          electronApp.getAppMetrics().map((m) => `${m.type}:${m.pid}`),
        )
      )
        .map(
          (entry) =>
            `${entry.split(':')[0]}=${footprintMb(Number(entry.split(':')[1])).toFixed(0)}`,
        )
        .join(' ') + ` daemon=${footprintMb(daemon).toFixed(0)}`;
    // Chromium's GPU process keeps tiles and released WebGL contexts for several seconds after a
    // change and then purges them (measured: ≈ 5–10 s). Budgets are about the steady state, so both
    // points are measured after the same idle time; the number 3 s after the switch is recorded too.
    const settled = async (): Promise<number> => {
      await page.waitForTimeout(12_000);
      return total();
    };
    const memory1 = await settled();
    console.log(`perf: footprint per process (1 terminal, ${gpu}): ${await breakdown()}`);
    record(
      'memoryOneTerminalAllProcessesMb',
      memory1 + footprintMb(shellPids.get(home)?.[0] ?? daemon),
    );
    record('memoryOneTerminalAppAndDaemonMb', memory1);

    for (let i = 0; i < 5; i += 1) await page.keyboard.press('Meta+T');
    await page.waitForTimeout(1500);
    await page.locator('.tab').nth(0).click();
    await page.waitForTimeout(3000);
    await daemonPid(home);
    // Shortly after the tab switches, for reference (GPU caches not yet released).
    record('memoryPerBackgroundTerminalAfter3sMb', ((await total()) - memory1) / 5);
    const perBackground = ((await settled()) - memory1) / 5;
    console.log(`perf: footprint per process (6 terminals, ${gpu}): ${await breakdown()}`);
    record('memoryPerBackgroundTerminalMb', perBackground);
    // SPEC §10: ≤ 8 MB per background terminal. Hidden terminals must give their WebGL context
    // back (an unmounted view that kept it cost ≈ 25 MB each in the GPU process).
    expect(perBackground).toBeLessThan(8);

    // Idle: 6 terminals (1 visible with WebGL, 5 in background tabs), measured over 10 s.
    await appCpuPercent(app);
    const daemonBefore = cpuSeconds(daemon);
    await page.waitForTimeout(10_000);
    const appCpu = await appCpuPercent(app);
    const daemonCpu = ((cpuSeconds(daemon) - daemonBefore) / 10) * 100;
    record('idleCpuAppPercent', appCpu);
    record('idleCpuDaemonPercent', daemonCpu);
    expect(appCpu + daemonCpu).toBeLessThan(0.5);
    expect(memory1).toBeLessThan(350);
  } finally {
    // Quit first: with the app still running it would restart the daemon we end below.
    await vt.quit();
    await endDaemon(home);
  }
});

test('memory with a terminal, an editor and Settings (Privacy) open', async () => {
  // UX review 2, B14 / review 5, Q7: the Privacy panel used to sum working sets (shared libraries
  // counted in every process, ~2.5× too much). It now shows the physical footprint, as Activity
  // Monitor and the other budgets here do; the same scene in the packaged app checks both agree.
  const home = createHome();
  const project = join(home, 'project');
  mkdirSync(project);
  writeFileSync(join(project, 'notes.ts'), 'export const notes = 1;\n'.repeat(200));
  const vt = await launchApp({ home, executablePath, args: [project] });
  try {
    const { page, app } = vt;
    await waitForPrompt(page);
    await page.keyboard.press('Meta+P');
    await page.keyboard.type('notes.ts');
    await expect(page.locator('.palette__option').first()).toContainText('notes.ts');
    await page.keyboard.press('Enter');
    await expect(page.locator('.cm-content').first()).toContainText('export const notes');
    await page.keyboard.press('Meta+,');
    await page.locator('.settings__section[data-section="privacy"]').click();
    await expect(page.locator('.memory-table')).toBeVisible();
    await page.waitForTimeout(12_000);
    const daemon = await daemonPid(home);
    const footprint = [...(await appPids(app)), daemon].reduce(
      (sum, pid) => sum + footprintMb(pid),
      0,
    );
    record('memoryTerminalEditorSettingsMb', footprint);
    const panel = await page.locator('.memory-table').innerText();
    console.log(`perf: privacy panel (physical footprint):\n${panel}`);
    expect(footprint).toBeLessThan(350);
    // Review 5, Q7: the panel counts the same way (physical footprint), so its total matches
    // footprint(1)'s within the drift of the 2 s refresh.
    const totalText = await page.locator('.memory-table tfoot td').innerText();
    // English figures: "," only groups thousands.
    const panelTotal = Number(totalText.replace(/[^\d.]/g, ''));
    record('memoryPanelTotalMb', panelTotal);
    expect(Math.abs(panelTotal - footprint)).toBeLessThan(Math.max(25, footprint * 0.1));
  } finally {
    await vt.quit();
    await endDaemon(home);
  }
});
