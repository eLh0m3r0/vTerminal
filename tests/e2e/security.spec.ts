import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import { homeLayout } from '@shared/protocol/paths';
import { DaemonClient } from '../../src/daemon/client';
import {
  createHome,
  endDaemon,
  launchWithWorkspace,
  runInTerminal,
  terminalText,
  waitForPrompt,
} from './helpers/app';

test('renderers are sandboxed, have no Node and see only the narrow bridge', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { app, page } = vt;
    const main = await app.evaluate(({ app: electronApp }) => ({
      argv: process.argv,
      noSandbox:
        electronApp.commandLine.hasSwitch('no-sandbox') ||
        electronApp.commandLine.hasSwitch('disable-setuid-sandbox'),
      renderers: electronApp
        .getAppMetrics()
        .filter((metric) => metric.type === 'Tab')
        .map((metric) => metric.sandboxed),
    }));
    expect(main.noSandbox).toBe(false);
    expect(main.argv.join(' ')).not.toMatch(/no-sandbox|disable-setuid-sandbox/);
    expect(main.renderers.length).toBeGreaterThan(0);
    expect(main.renderers.every((sandboxed) => sandboxed === true)).toBe(true);

    const renderer = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown> & { vterm: Record<string, unknown> };
      return {
        require: typeof w.require,
        process: typeof w.process,
        ipcRenderer: typeof w.ipcRenderer,
        electron: typeof w.electron,
        bridges: Object.keys(window)
          .filter((key) => key.startsWith('vterm'))
          .sort(),
        services: Object.keys(w.vterm).sort(),
      };
    });
    expect(renderer).toEqual({
      require: 'undefined',
      process: 'undefined',
      ipcRenderer: 'undefined',
      electron: 'undefined',
      bridges: ['vterm', 'vtermFiles'],
      services: [
        'agents',
        'app',
        'appearance',
        'dialogs',
        'documents',
        'explorer',
        'menus',
        'search',
        'sessions',
        'settings',
        'ssh',
        'state',
        'system',
        'updates',
        'usage',
        'workspaces',
      ],
    });

    // Every IPC call is validated in main.
    const invalid = await page.evaluate(async () => {
      const bridge = (
        window as unknown as {
          vterm: {
            sessions: { kill: (id: unknown) => Promise<unknown> };
            system: { openExternal: (url: string) => Promise<unknown> };
          };
        }
      ).vterm;
      return [
        await bridge.sessions.kill(42),
        await bridge.sessions.kill('../../etc'),
        await bridge.system.openExternal('file:///etc/passwd'),
      ];
    });
    expect(invalid).toEqual([
      { ok: false, error: { code: 'invalid-arguments', message: expect.any(String) as unknown } },
      { ok: false, error: { code: 'invalid-arguments', message: expect.any(String) as unknown } },
      { ok: false, error: { code: 'invalid-arguments', message: expect.any(String) as unknown } },
    ]);
    const unknownEvent = await page.evaluate(() => {
      try {
        (
          window as unknown as { vterm: { app: { on: (event: string, cb: () => void) => void } } }
        ).vterm.app.on('nope', () => undefined);
        return 'accepted';
      } catch {
        return 'rejected';
      }
    });
    expect(unknownEvent).toBe('rejected');
  } finally {
    await vt.dispose();
  }
});

test('CSP, navigation, window.open, permissions and the request filter block everything external', async () => {
  let hits = 0;
  const server = createServer((_request, response) => {
    hits += 1;
    response.end('hello');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const vt = await launchWithWorkspace();
  try {
    const { app, page } = vt;
    const results = await page.evaluate(async (target) => {
      const outcome = async (fn: () => Promise<unknown>): Promise<string> => {
        try {
          await fn();
          return 'allowed';
        } catch (error) {
          return error instanceof Error ? error.name : 'blocked';
        }
      };
      // An injected inline script must not run (script-src 'self'). Note: eval() cannot be
      // tested here because DevTools-protocol evaluation is exempt from CSP.
      const script = document.createElement('script');
      script.textContent = 'window.__inlineRan = true';
      document.body.append(script);
      const geolocation = await new Promise<string>((resolve) => {
        navigator.geolocation.getCurrentPosition(
          () => {
            resolve('allowed');
          },
          (error) => {
            resolve(error.code === error.PERMISSION_DENIED ? 'denied' : `error ${error.code}`);
          },
        );
      });
      return {
        fetch: await outcome(() => fetch(target)),
        inlineScript:
          (window as unknown as { __inlineRan?: boolean }).__inlineRan === true ? 'ran' : 'blocked',
        open: window.open(target) === null ? 'blocked' : 'allowed',
        clipboardRead: await outcome(() => navigator.clipboard.readText()),
        camera: (await navigator.permissions.query({ name: 'camera' })).state,
        geolocation,
        notification: await Notification.requestPermission(),
      };
    }, url);
    expect(results).toEqual({
      fetch: 'TypeError',
      inlineScript: 'blocked',
      open: 'blocked',
      clipboardRead: 'NotAllowedError',
      camera: 'denied',
      geolocation: 'denied',
      notification: 'denied',
    });
    const csp = await page
      .locator('meta[http-equiv="Content-Security-Policy"]')
      .getAttribute('content');
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self';");

    await page.evaluate((target) => {
      window.location.href = target;
    }, url);
    // Main logs the refusal: by then the navigation had its chance and was cancelled.
    await expect
      .poll(() => readFileSync(homeLayout(vt.home).mainLog, 'utf8'))
      .toContain('blocked navigation');
    expect(page.url()).toBe('app://vterminal/index.html');

    // The main-process request filter cancels anything that is not the app's own protocol.
    const mainFetch = await app.evaluate(async ({ session }, target) => {
      try {
        await session.defaultSession.fetch(target);
        return 'allowed';
      } catch (error) {
        return String(error);
      }
    }, url);
    expect(mainFetch).toContain('ERR_BLOCKED_BY_CLIENT');
    expect(hits).toBe(0);
  } finally {
    await vt.dispose();
    server.close();
  }
});

test('a full session makes zero outbound network requests or connections', async () => {
  const home = createHome();
  const netlog = join(home, 'netlog.json');
  try {
    const vt = await launchWithWorkspace({ home, args: [`--log-net-log=${netlog}`] });
    const { app, page } = vt;
    await runInTerminal(page, 'echo net-$((5*5))');
    await expect.poll(() => terminalText(page)).toContain('net-25');
    await page.keyboard.press('Meta+D');
    await waitForPrompt(page, 1);
    await page.keyboard.press('Meta+T');
    await page.keyboard.press('Meta+,');
    // Settings with fonts, themes and live memory figures, and the palette: still no network.
    await page.locator('.settings__section[data-section="terminal"]').click();
    await expect(page.locator('[data-setting="terminal.fontFamily"] select')).toBeVisible();
    await page.locator('.settings__section[data-section="appearance"]').click();
    await page.locator('.settings__section[data-section="privacy"]').click();
    await expect(page.locator('.memory-table')).toBeVisible();
    await page.keyboard.press('Shift+Meta+P');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Meta+F');
    await page.keyboard.press('Escape');

    const pids: number[] = await app.evaluate(({ app: electronApp }) =>
      electronApp.getAppMetrics().map((metric) => metric.pid),
    );
    const client = await DaemonClient.connect(homeLayout(home).socket);
    pids.push(client.daemonPid);
    client.close();
    let sockets = '';
    try {
      sockets = execFileSync('/usr/sbin/lsof', ['-a', '-i', '-n', '-P', '-p', pids.join(',')], {
        encoding: 'utf8',
      });
    } catch (error) {
      // lsof exits 1 when it finds nothing, which is the expected outcome.
      sockets = (error as { stdout?: string }).stdout ?? '';
    }
    // Playwright drives the app through loopback debugging ports on the main process; that is
    // the test harness itself. Nothing else may have a socket, and nothing may leave loopback.
    const mainPid = await app.evaluate(() => process.pid);
    const lines = sockets.trim().split('\n').slice(1).filter(Boolean);
    const unexpected = lines.filter((line) => {
      const [, pid] = line.split(/\s+/);
      const loopbackOnly =
        !/->(?!127\.0\.0\.1|\[::1\])/.test(line) && /127\.0\.0\.1|\[::1\]/.test(line);
      return Number(pid) !== mainPid || !loopbackOnly;
    });
    expect(unexpected).toEqual([]);
    // Control probe through a separate, unfiltered session to a local server: proves the net-log
    // records requests and connections. It must be the only traffic in the log.
    const probeServer = createServer((_request, response) => response.end('probe'));
    await new Promise<void>((resolve) => probeServer.listen(0, '127.0.0.1', resolve));
    const probe = `http://127.0.0.1:${(probeServer.address() as AddressInfo).port}/vterm-netlog-probe`;
    const probeBody = await app.evaluate(async ({ session }, target) => {
      const response = await session.fromPartition('netlog-probe').fetch(target);
      return response.text();
    }, probe);
    probeServer.close();
    expect(probeBody).toBe('probe');
    await vt.quit();

    const text = readFileSync(netlog, 'utf8').trim();
    const parse = (): unknown => {
      try {
        return JSON.parse(text);
      } catch {
        // A log cut short (process killed) lacks its closing brackets.
        return JSON.parse(`${text.replace(/,\s*$/, '')}]}`);
      }
    };
    const log = parse() as {
      constants: { logEventTypes: Record<string, number> };
      events: { type: number; time: string; params?: { url?: string; address?: string } }[];
    };
    const types = Object.fromEntries(
      Object.entries(log.constants.logEventTypes).map(([name, id]) => [id, name]),
    );
    const urls = log.events.flatMap((event) => (event.params?.url ? [event.params.url] : []));
    // app:// loads are served in-process and never reach the network stack; the only URL the
    // log may contain is the control probe.
    expect(Object.values(types)).toEqual(
      expect.arrayContaining(['TCP_CONNECT', 'HOST_RESOLVER_MANAGER_JOB']),
    );
    expect(urls).toContain(probe);
    const external = urls.filter(
      (value) =>
        value !== probe &&
        !value.startsWith('app://') &&
        !value.startsWith('data:') &&
        !value.startsWith('blob:app://'),
    );
    expect(external).toEqual([]);
    // Everything the app did happened before the probe started; the probe (and Chromium's IPv6
    // reachability check it triggers) come after. So: no network activity before the probe.
    const probeStart = Math.min(
      ...log.events
        .filter((event) => event.params?.url === probe)
        .map((event) => Number(event.time)),
    );
    const network =
      /^(TCP_CONNECT|UDP_CONNECT|SSL_CONNECT|QUIC_SESSION|HOST_RESOLVER_MANAGER_JOB|URL_REQUEST_START_JOB)$/;
    const before = log.events.filter(
      (event) => network.test(types[event.type] ?? '') && Number(event.time) < probeStart,
    );
    expect(before.map((event) => [types[event.type], event.params])).toEqual([]);
    expect(
      log.events.some(
        (event) => types[event.type] === 'TCP_CONNECT' && Number(event.time) >= probeStart,
      ),
    ).toBe(true);
  } finally {
    await endDaemon(home);
  }
});
