/**
 * SPEC §4/§10: `cat` of a 100 MB text file keeps the UI responsive and memory bounded, and ⌃C
 * stops it quickly — end to end through the daemon, main and the renderer's flow control.
 */
import { closeSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { FLOW_HIGH_WATERMARK } from '@shared/protocol/messages';
import { launchWithWorkspace, runInTerminal, waitForPrompt } from './helpers/app';
import { daemonRss, terminalRows } from './helpers/terminal';

const LINE_BYTES = 100;
const LINES = 1024 * 1024; // 100 MiB

/** `NNNNNNN text…\n`, 100 bytes per line, numbered so the screen tells how far `cat` got. */
function writeBigFile(path: string): void {
  const filler = 'the quick brown fox jumps over the lazy dog 0123456789 '.repeat(3);
  const fd = openSync(path, 'w');
  try {
    const perChunk = 16_384;
    for (let start = 0; start < LINES; start += perChunk) {
      let chunk = '';
      for (let i = start; i < start + perChunk; i += 1) {
        chunk += `${String(i).padStart(7, '0')} ${filler.slice(0, LINE_BYTES - 9)}\n`;
      }
      writeSync(fd, chunk);
    }
  } finally {
    closeSync(fd);
  }
}

/** Number of the last file line on screen, or -1. */
async function lastLine(page: Page, index = 0): Promise<number> {
  const rows = await terminalRows(page, index);
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const match = /^(\d{7}) the quick/.exec(rows[i] ?? '');
    if (match) return Number(match[1]);
  }
  return -1;
}

interface Memory {
  readonly renderer: number;
  readonly main: number;
  readonly daemon: number;
}

/** Resident memory in MB of the renderer, the main process and the daemon. */
async function memory(app: ElectronApplication, home: string): Promise<Memory> {
  const metrics = await app.evaluate(({ app: electronApp }) =>
    electronApp
      .getAppMetrics()
      .map((metric) => ({ type: metric.type, kb: metric.memory.workingSetSize })),
  );
  const sum = (type: string): number =>
    metrics.filter((metric) => metric.type === type).reduce((n, metric) => n + metric.kb, 0) / 1024;
  return { renderer: sum('Tab'), main: sum('Browser'), daemon: (await daemonRss(home)) / 2 ** 20 };
}

/** Starts recording the gaps between animation frames of the renderer. */
async function startHeartbeat(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = { gaps: [] as number[], running: true };
    (globalThis as { vtHeartbeat?: typeof state }).vtHeartbeat = state;
    let last = performance.now();
    const tick = (now: number): void => {
      state.gaps.push(now - last);
      last = now;
      if (state.running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function stopHeartbeat(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const state = (globalThis as { vtHeartbeat?: { gaps: number[]; running: boolean } })
      .vtHeartbeat;
    if (!state) return [];
    state.running = false;
    return state.gaps;
  });
}

const percentile = (values: readonly number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] ?? 0;
};

/**
 * Types one `q` into the terminal of pane `index` and resolves with the time from the keydown to
 * the DOM row showing it (the prompt then reads `… % ` plus `count` q's). The observer is in place
 * before the key is pressed.
 */
async function echoLatency(page: Page, index: number, count: number): Promise<number> {
  await page.evaluate(
    ({ index: pane, expected }) => {
      const rows = document.querySelectorAll('[data-terminal] .xterm-rows')[pane];
      if (!rows) throw new Error(`no pane ${pane}`);
      (globalThis as { vtEcho?: Promise<number> }).vtEcho = new Promise<number>(
        (resolve, reject) => {
          let pressed = 0;
          window.addEventListener(
            'keydown',
            (event) => {
              pressed = event.timeStamp;
            },
            { capture: true, once: true },
          );
          const observer = new MutationObserver(() => {
            // xterm's DOM renderer draws spaces as no-break spaces.
            const text = rows.textContent.replaceAll(String.fromCharCode(0xa0), ' ');
            if (pressed > 0 && text.includes(expected)) {
              observer.disconnect();
              clearTimeout(liveness);
              resolve(performance.now() - pressed);
            }
          });
          observer.observe(rows, { childList: true, subtree: true, characterData: true });
          const liveness = setTimeout(() => {
            observer.disconnect();
            reject(new Error(`no echo of ${expected}`));
          }, 30_000);
        },
      );
    },
    { index, expected: `% ${'q'.repeat(count)}` },
  );
  await page.keyboard.type('q');
  return page.evaluate(() => (globalThis as { vtEcho?: Promise<number> }).vtEcho ?? -1);
}

test('cat of a 100 MB file: the UI stays responsive and memory stays bounded', async () => {
  test.setTimeout(240_000);
  const vt = await launchWithWorkspace();
  try {
    const { page, app, home, project } = vt;
    writeBigFile(join(project, 'big.txt'));
    await page.keyboard.press('Meta+D');
    await expect(page.locator('[data-terminal]')).toHaveCount(2);
    await waitForPrompt(page, 1);
    const baseline = await memory(app, home);
    await startHeartbeat(page);
    await runInTerminal(page, 'cat big.txt; echo cat-done-$((6*7))');
    await expect.poll(() => lastLine(page)).toBeGreaterThan(10_000);

    // While it streams: keystrokes in the other pane echo, memory is sampled (the peak of the
    // first half of the file is kept apart to see whether the second half adds to it).
    await page.locator('[data-terminal] .xterm-helper-textarea').nth(1).focus();
    const echoes: number[] = [];
    const peak = { ...baseline };
    let halfway: Memory | null = null;
    const started = Date.now();
    let progress = 0;
    while (!(await terminalRows(page)).includes('cat-done-42')) {
      if (echoes.length < 40) echoes.push(await echoLatency(page, 1, echoes.length + 1));
      const now = await memory(app, home);
      progress = Math.max(progress, await lastLine(page));
      if (progress >= LINES / 2) halfway ??= { ...peak };
      peak.renderer = Math.max(peak.renderer, now.renderer);
      peak.main = Math.max(peak.main, now.main);
      peak.daemon = Math.max(peak.daemon, now.daemon);
      // Liveness only: on an idle machine the whole file takes a few seconds.
      expect(Date.now() - started, `cat reached line ${progress}`).toBeLessThan(200_000);
    }
    const seconds = (Date.now() - started) / 1000;
    const gaps = await stopHeartbeat(page);
    await waitForPrompt(page);
    const mb = (value: number): string => value.toFixed(0);
    console.log(
      `flood: 100 MiB in ${seconds.toFixed(1)} s; frame gaps p50 ${mb(percentile(gaps, 0.5))} p95 ${mb(percentile(gaps, 0.95))} max ${mb(Math.max(...gaps))} ms (${gaps.length} frames); echo in the other pane p50 ${mb(percentile(echoes, 0.5))} max ${mb(Math.max(...echoes))} ms (${echoes.length}); MB baseline/halfway/peak: renderer ${mb(baseline.renderer)}/${mb(halfway?.renderer ?? 0)}/${mb(peak.renderer)} main ${mb(baseline.main)}/${mb(halfway?.main ?? 0)}/${mb(peak.main)} daemon ${mb(baseline.daemon)}/${mb(halfway?.daemon ?? 0)}/${mb(peak.daemon)}`,
    );

    // Responsive: the renderer kept drawing frames (measured: p95 ≈ 10 ms, max < 20 ms) and the
    // other pane echoed every keystroke (measured: max < 30 ms). Bounds are generous for a loaded
    // machine but far below a stall.
    expect(gaps.length).toBeGreaterThan(seconds * 10);
    expect(percentile(gaps, 0.95)).toBeLessThan(100);
    expect(Math.max(...gaps)).toBeLessThan(500);
    expect(echoes.length).toBeGreaterThan(0);
    expect(percentile(echoes, 0.5)).toBeLessThan(100);
    expect(Math.max(...echoes)).toBeLessThan(1000);

    // Bounded: measured growth is renderer ≈ +150–200 MB (two xterm buffers with a 10 000-line
    // scrollback, the DOM rows and IPC chunks awaiting GC), main ≈ +30 MB, daemon ≈ +60 MB (its
    // headless terminal). Keeping the stream would cost at least its 100 MiB, half of it in the
    // second half of the file — which adds ≤ 30 MB to the halfway peaks (GC timing).
    expect(halfway).not.toBeNull();
    expect(peak.renderer - baseline.renderer).toBeLessThan(350);
    expect(peak.main - baseline.main).toBeLessThan(150);
    expect(peak.daemon - baseline.daemon).toBeLessThan(150);
    expect(peak.renderer - (halfway?.renderer ?? 0)).toBeLessThan(80);
    expect(peak.main - (halfway?.main ?? 0)).toBeLessThan(80);
    expect(peak.daemon - (halfway?.daemon ?? 0)).toBeLessThan(80);
  } finally {
    await vt.dispose();
  }
});

interface Interrupt {
  /** Keydown → the last change of the file lines on screen (the output stopped). */
  readonly stopMs: number;
  /** Keydown → the prompt is on screen. */
  readonly promptMs: number;
  /** File lines that still arrived after the keydown. */
  readonly linesAfter: number;
}

/**
 * Presses ⌃C in the terminal of pane 0 and times, inside the renderer, from the keydown event to
 * the last DOM change that showed new file lines and to the DOM showing the prompt.
 */
async function interrupt(page: Page): Promise<Interrupt> {
  await page.evaluate(() => {
    const rows = document.querySelector('[data-terminal] .xterm-rows');
    if (!rows) throw new Error('no terminal');
    const lastNumber = (): number => {
      for (let i = rows.children.length - 1; i >= 0; i -= 1) {
        const match = /^(\d{7}) the quick/.exec(rows.children[i]?.textContent ?? '');
        if (match) return Number(match[1]);
      }
      return -1;
    };
    const lastRow = (): string => {
      for (let i = rows.children.length - 1; i >= 0; i -= 1) {
        const text = (rows.children[i]?.textContent ?? '')
          .replaceAll(String.fromCharCode(0xa0), ' ')
          .trimEnd();
        if (text !== '') return text;
      }
      return '';
    };
    (globalThis as { vtInterrupt?: Promise<Interrupt> }).vtInterrupt = new Promise(
      (resolve, reject) => {
        let pressed = 0;
        let atPress = -1;
        let seen = -1;
        let stoppedAt = 0;
        const onKey = (event: KeyboardEvent): void => {
          if (!event.ctrlKey || event.key.toLowerCase() !== 'c') return;
          window.removeEventListener('keydown', onKey, true);
          pressed = event.timeStamp;
          stoppedAt = pressed;
          atPress = lastNumber();
          seen = atPress;
        };
        window.addEventListener('keydown', onKey, true);
        const observer = new MutationObserver(() => {
          if (pressed === 0) return;
          const now = performance.now();
          const number = lastNumber();
          if (number !== seen) {
            seen = number;
            stoppedAt = now;
          }
          if (/%$/.test(lastRow())) {
            observer.disconnect();
            clearTimeout(liveness);
            resolve({
              stopMs: stoppedAt - pressed,
              promptMs: now - pressed,
              linesAfter: seen - atPress,
            });
          }
        });
        observer.observe(rows, { childList: true, subtree: true, characterData: true });
        const liveness = setTimeout(() => {
          observer.disconnect();
          reject(new Error('no prompt after ⌃C'));
        }, 30_000);
      },
    );
  });
  await page.keyboard.press('Control+C');
  return page.evaluate(
    () =>
      (globalThis as { vtInterrupt?: Promise<Interrupt> }).vtInterrupt ??
      Promise.reject(new Error('not armed')),
  );
}

/**
 * Enter on an empty command line → the next prompt on screen, timed inside the renderer: the
 * same way through main, the session service, the PTY, the shell and back as ⌃C's, without the
 * flood — what this machine manages right now.
 */
async function emptyLineRoundTrip(page: Page): Promise<number> {
  await page.evaluate(() => {
    const rows = document.querySelector('[data-terminal] .xterm-rows');
    if (!rows) throw new Error('no terminal');
    const lastPromptRow = (): number => {
      for (let i = rows.children.length - 1; i >= 0; i -= 1) {
        const text = (rows.children[i]?.textContent ?? '')
          .replaceAll(String.fromCharCode(0xa0), ' ')
          .trimEnd();
        if (text !== '') return /%$/.test(text) ? i : -1;
      }
      return -1;
    };
    const before = lastPromptRow();
    (globalThis as { vtRoundTrip?: Promise<number> }).vtRoundTrip = new Promise(
      (resolve, reject) => {
        let pressed = 0;
        const onKey = (event: KeyboardEvent): void => {
          if (event.key !== 'Enter') return;
          window.removeEventListener('keydown', onKey, true);
          pressed = event.timeStamp;
        };
        window.addEventListener('keydown', onKey, true);
        const observer = new MutationObserver(() => {
          if (pressed === 0 || lastPromptRow() <= before) return;
          observer.disconnect();
          clearTimeout(liveness);
          resolve(performance.now() - pressed);
        });
        observer.observe(rows, { childList: true, subtree: true, characterData: true });
        const liveness = setTimeout(() => {
          observer.disconnect();
          reject(new Error('no new prompt'));
        }, 30_000);
      },
    );
  });
  await page.keyboard.press('Enter');
  return page.evaluate(
    () =>
      (globalThis as { vtRoundTrip?: Promise<number> }).vtRoundTrip ??
      Promise.reject(new Error('not armed')),
  );
}

test('⌃C stops cat of a 100 MB file and the prompt is back within 200 ms', async () => {
  test.setTimeout(180_000);
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    writeBigFile(join(project, 'big.txt'));
    await runInTerminal(page, 'clear');
    await waitForPrompt(page);
    const idle: number[] = [];
    for (let i = 0; i < 7; i += 1) idle.push(await emptyLineRoundTrip(page));
    const trials: Interrupt[] = [];
    for (let i = 0; i < 7; i += 1) {
      await runInTerminal(page, 'clear; cat big.txt');
      // Well into the stream: flow control is in its steady state (≈ 2 MB through).
      await expect.poll(() => lastLine(page), { timeout: 30_000 }).toBeGreaterThan(20_000);
      trials.push(await interrupt(page));
    }
    const prompt = trials.map((trial) => trial.promptMs);
    const stop = trials.map((trial) => trial.stopMs);
    console.log(
      `flood: ⌃C → output stops ${stop.map((ms) => ms.toFixed(0)).join(', ')} ms; → prompt ${prompt.map((ms) => ms.toFixed(0)).join(', ')} ms; file lines after the key ${trials.map((trial) => trial.linesAfter).join(', ')}; Enter → prompt without flood ${idle.map((ms) => ms.toFixed(0)).join(', ')} ms`,
    );
    // SPEC §10: ⌃C reacts within 200 ms (measured ≈ 10–20 ms per trial, Enter → prompt without
    // the flood ≈ 5–15 ms). The median of seven trials carries the budget; single trials only
    // have to stay live. The shell and `cat` must be scheduled by the OS, which on a machine
    // busy with other work our code does not control: there the budget grows with what the same
    // way takes without the flood (`idle`), so it still catches ⌃C waiting behind the flood.
    // What our code does control is how much output is still in flight when the key arrives:
    // flow control bounds it to the unacknowledged window plus the PTY's and sockets' buffers
    // (measured: 30–180 KB), whatever the load.
    const budget = Math.max(200, 4 * percentile(idle, 0.5));
    expect(percentile(prompt, 0.5)).toBeLessThanOrEqual(budget);
    expect(percentile(stop, 0.5)).toBeLessThanOrEqual(budget);
    expect(Math.max(...prompt)).toBeLessThan(Math.max(2000, 10 * Math.max(...idle)));
    for (const trial of trials) {
      expect(trial.linesAfter * LINE_BYTES).toBeLessThan(FLOW_HIGH_WATERMARK + 1024 * 1024);
    }
  } finally {
    await vt.dispose();
  }
});
