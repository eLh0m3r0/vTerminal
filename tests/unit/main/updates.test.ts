import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Notice } from '@shared/ipc/services/app';
import type { UpdateStatus } from '@shared/ipc/services/updates';
import {
  CHECK_INTERVAL_MS,
  STARTUP_DELAY_MS,
  UpdateController,
  type BackendEvents,
  type UpdateBackend,
  type UpdateControllerOptions,
} from '../../../src/main/services/updates/controller';

vi.mock('electron', () => ({ autoUpdater: {}, session: {} }));
const { isAllowedUpdateRequest, updateAvailability } =
  await import('../../../src/main/services/updates/electronUpdater');

const quietLogger = { info: () => undefined, warn: () => undefined, error: () => undefined };

/** A controller with a fake clock, fake timers and a scripted backend. */
function harness(overrides: Partial<UpdateControllerOptions> = {}) {
  let now = 1_000_000;
  const timers: { run: () => void; at: number; id: number }[] = [];
  let nextId = 1;
  const notices: Omit<Notice, 'id'>[] = [];
  const statuses: UpdateStatus[] = [];
  let automatic = true;
  let events: BackendEvents | null = null;
  /** What the next `check()` answers: a version (download starts) or null; or it throws. */
  let answer: string | null | Error = null;
  const backend = {
    checks: 0,
    installs: 0,
    check: vi.fn(() => {
      backend.checks++;
      if (answer instanceof Error) return Promise.reject(answer);
      if (answer !== null) events?.downloading(answer);
      return Promise.resolve(answer);
    }),
    quitAndInstall: vi.fn(() => {
      backend.installs++;
    }),
  };
  const beforeRestart = vi.fn(() => Promise.resolve(true));
  const loadBackend = vi.fn((e: BackendEvents): Promise<UpdateBackend> => {
    events = e;
    return Promise.resolve(backend);
  });
  const controller = new UpdateController({
    version: '0.2.0',
    unavailable: null,
    automatic: () => automatic,
    loadBackend,
    changed: (status) => statuses.push(status),
    notify: (notice) => notices.push(notice),
    beforeRestart,
    logger: quietLogger,
    now: () => now,
    setTimer: (run, ms) => {
      const timer = { run, at: now + ms, id: nextId++ };
      timers.push(timer);
      return timer.id;
    },
    clearTimer: (id) => {
      const index = timers.findIndex((timer) => timer.id === id);
      if (index >= 0) timers.splice(index, 1);
    },
    ...overrides,
  });
  /** Advances the clock, firing due timers, and lets their promises settle. */
  const advance = async (ms: number) => {
    const until = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > until) break;
      timers.shift();
      now = next.at;
      next.run();
      await flush();
    }
    now = until;
    await flush();
  };
  return {
    controller,
    backend,
    beforeRestart,
    loadBackend,
    notices,
    statuses,
    timers,
    advance,
    events: () => events,
    setAnswer: (value: string | null | Error) => {
      answer = value;
    },
    setAutomatic: (value: boolean) => {
      automatic = value;
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('update controller: schedule', () => {
  it('checks a while after start, then every four hours, never at once', async () => {
    const h = harness();
    h.controller.start();
    await h.advance(STARTUP_DELAY_MS - 1);
    expect(h.backend.checks).toBe(0);
    expect(h.loadBackend).not.toHaveBeenCalled();
    await h.advance(1);
    expect(h.backend.checks).toBe(1);
    expect(h.controller.status.state).toEqual({ kind: 'upToDate' });
    expect(h.controller.status.lastCheck).not.toBeNull();
    await h.advance(CHECK_INTERVAL_MS);
    expect(h.backend.checks).toBe(2);
    // Background checks tell nobody that nothing was found.
    expect(h.notices).toEqual([]);
  });

  it('does nothing while the setting is off; turning it on checks when due', async () => {
    const h = harness();
    h.setAutomatic(false);
    h.controller.start();
    await h.advance(CHECK_INTERVAL_MS * 3);
    expect(h.backend.checks).toBe(0);
    h.setAutomatic(true);
    h.controller.settingChanged();
    await h.advance(0);
    expect(h.backend.checks).toBe(1);
    h.setAutomatic(false);
    h.controller.settingChanged();
    await h.advance(CHECK_INTERVAL_MS * 2);
    expect(h.backend.checks).toBe(1);
  });

  it('after waking up, checks only when the last check is older than the interval', async () => {
    const h = harness();
    h.controller.start();
    await h.advance(STARTUP_DELAY_MS);
    expect(h.backend.checks).toBe(1);
    h.controller.resumed();
    await h.advance(0);
    expect(h.backend.checks).toBe(1);
    // Slept through a scheduled check (timers do not run while the Mac sleeps).
    h.timers.length = 0;
    await h.advance(CHECK_INTERVAL_MS + 1);
    h.controller.resumed();
    await h.advance(0);
    expect(h.backend.checks).toBe(2);
  });

  it('a build that cannot update itself never loads the updater', async () => {
    for (const reason of ['development', 'unsigned'] as const) {
      const h = harness({ unavailable: reason });
      h.controller.start();
      await h.advance(CHECK_INTERVAL_MS * 2);
      expect(h.loadBackend).not.toHaveBeenCalled();
      expect(h.controller.status.state).toEqual({ kind: 'unavailable', reason });
      h.controller.checkNow();
      await h.advance(0);
      expect(h.loadBackend).not.toHaveBeenCalled();
      expect(h.notices.map((n) => n.key)).toEqual([
        reason === 'development' ? 'notices.updateDevelopment' : 'notices.updateUnsigned',
      ]);
    }
  });
});

describe('update controller: download and restart', () => {
  it('a found version downloads; once staged one sticky notice offers the restart', async () => {
    const h = harness();
    h.setAnswer('0.3.0');
    h.controller.start();
    await h.advance(STARTUP_DELAY_MS);
    expect(h.controller.status.state).toEqual({
      kind: 'downloading',
      version: '0.3.0',
      percent: null,
    });
    h.events()?.progress(42.5);
    expect(h.controller.status.state).toMatchObject({ percent: 42.5 });
    expect(h.notices).toEqual([]);
    h.events()?.ready('0.3.0');
    expect(h.controller.status.state).toEqual({ kind: 'ready', version: '0.3.0' });
    expect(h.notices).toEqual([
      {
        level: 'info',
        key: 'notices.updateReady',
        params: { version: '0.3.0' },
        sticky: true,
        action: { key: 'notices.updateRestart', command: 'app.restartToUpdate' },
      },
    ]);
    // Staged: later checks do not run, the notice is not repeated by itself.
    await h.advance(CHECK_INTERVAL_MS * 2);
    expect(h.backend.checks).toBe(1);
    expect(h.notices).toHaveLength(1);
    // Asked again (menu), it is shown again.
    h.controller.checkNow();
    expect(h.notices).toHaveLength(2);
  });

  it('restart prepares the quit and installs only when an update is staged', async () => {
    const h = harness();
    await h.controller.restart();
    await h.advance(0);
    expect(h.backend.quitAndInstall).not.toHaveBeenCalled();
    expect(h.beforeRestart).not.toHaveBeenCalled();
    // Not ready: "Restart to Update" is a check by hand.
    expect(h.backend.checks).toBe(1);
    h.setAnswer('0.3.0');
    h.controller.checkNow();
    await h.advance(0);
    h.events()?.ready('0.3.0');
    await h.controller.restart();
    expect(h.beforeRestart).toHaveBeenCalledTimes(1);
    expect(h.backend.quitAndInstall).toHaveBeenCalledTimes(1);
    expect(h.beforeRestart.mock.invocationCallOrder[0]).toBeLessThan(
      h.backend.quitAndInstall.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('a restart the user decides against installs nothing and can be asked for again', async () => {
    const h = harness();
    h.setAnswer('0.3.0');
    h.controller.checkNow();
    await h.advance(0);
    h.events()?.ready('0.3.0');
    h.beforeRestart.mockResolvedValueOnce(false);
    await h.controller.restart();
    expect(h.backend.quitAndInstall).not.toHaveBeenCalled();
    await h.controller.restart();
    expect(h.backend.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it('a check by hand reports every outcome', async () => {
    const h = harness();
    h.controller.checkNow();
    await h.advance(0);
    expect(h.notices.at(-1)).toEqual({
      level: 'info',
      key: 'notices.updateNone',
      params: { version: '0.2.0' },
    });
    h.setAnswer(new Error('net::ERR_INTERNET_DISCONNECTED'));
    h.controller.checkNow();
    await h.advance(0);
    expect(h.notices.at(-1)).toEqual({
      level: 'warning',
      key: 'notices.updateFailed',
      error: { message: 'net::ERR_INTERNET_DISCONNECTED' },
    });
    expect(h.controller.status.state).toEqual({
      kind: 'failed',
      message: 'net::ERR_INTERNET_DISCONNECTED',
    });
    h.setAnswer('0.3.0');
    h.controller.checkNow();
    await h.advance(0);
    expect(h.notices.at(-1)).toEqual({
      level: 'info',
      key: 'notices.updateDownloading',
      params: { version: '0.3.0' },
    });
  });

  it('background failures are only logged; a failed download is retried later', async () => {
    const h = harness();
    h.setAnswer(new Error('HttpError: 503'));
    h.controller.start();
    await h.advance(STARTUP_DELAY_MS);
    expect(h.controller.status.state.kind).toBe('failed');
    expect(h.notices).toEqual([]);
    h.setAnswer('0.3.0');
    await h.advance(CHECK_INTERVAL_MS);
    expect(h.controller.status.state.kind).toBe('downloading');
    // Squirrel.Mac refused the download (e.g. a different signature).
    h.events()?.error(new Error('Code signature did not pass validation'));
    expect(h.controller.status.state.kind).toBe('failed');
    expect(h.notices).toEqual([]);
  });

  it('one check at a time: a check by hand joins the running one', async () => {
    const h = harness();
    let release: (value: string | null) => void = () => undefined;
    h.backend.check.mockImplementationOnce(() => {
      h.backend.checks++;
      return new Promise<string | null>((resolve) => {
        release = resolve;
      });
    });
    h.controller.checkNow();
    await h.advance(0);
    h.controller.checkNow();
    await h.advance(0);
    expect(h.backend.checks).toBe(1);
    release(null);
    await h.advance(0);
    expect(h.notices.map((n) => n.key)).toEqual(['notices.updateNone']);
  });

  it('every state change reaches the window', async () => {
    const h = harness();
    h.controller.checkNow();
    await h.advance(0);
    expect(h.statuses.map((s) => s.state.kind)).toEqual(['checking', 'upToDate']);
    expect(h.statuses.every((s) => s.version === '0.2.0')).toBe(true);
  });
});

describe('updater environment', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('only a packaged build with app-update.yml updates itself', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vterm-updates-'));
    dirs.push(dir);
    expect(updateAvailability(false, dir)).toBe('development');
    expect(updateAvailability(true, dir)).toBe('unsigned');
    writeFileSync(join(dir, 'app-update.yml'), 'provider: github\n');
    expect(updateAvailability(true, dir)).toBeNull();
    expect(updateAvailability(false, dir)).toBe('development');
  });

  it('the updater may use HTTPS, and plain HTTP to loopback only', () => {
    for (const url of [
      'https://github.com/eLh0m3r0/vTerminal/releases.atom',
      'https://release-assets.githubusercontent.com/x/vTerminal-0.3.0-mac-arm64.zip',
      'http://127.0.0.1:53111/latest-mac.yml',
      'http://localhost:8080/x.zip',
    ])
      expect(isAllowedUpdateRequest(url), url).toBe(true);
    for (const url of [
      'http://github.com/eLh0m3r0/vTerminal/releases.atom',
      'http://example.com/x.zip',
      'file:///etc/passwd',
      'ftp://github.com/x',
      'not a url',
    ])
      expect(isAllowedUpdateRequest(url), url).toBe(false);
  });
});
