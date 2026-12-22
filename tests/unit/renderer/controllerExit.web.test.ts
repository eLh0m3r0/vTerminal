/**
 * A program that ends while its terminal is being attached (features/terminal/controller.ts):
 * the exit is newer than the information the attach returned and must not be lost.
 */
import { beforeAll, expect, it, vi } from 'vitest';
import type * as Controller from '../../../src/renderer/features/terminal/controller';

/** Finishes the replay of the attach snapshot. */
const replay: { finish: (() => void) | null } = { finish: null };

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    unicode = { activeVersion: '6' };
    parser = { registerOscHandler: () => ({ dispose: () => undefined }) };
    loadAddon = (): void => undefined;
    onData = (): object => ({ dispose: () => undefined });
    onBinary = this.onData;
    registerLinkProvider = this.onData;
    reset = (): void => undefined;
    resize = (): void => undefined;
    write = (_data: unknown, done: () => void): void => {
      replay.finish = done;
    };
  },
}));
for (const name of ['fit', 'unicode11', 'web-links'])
  vi.doMock(`@xterm/addon-${name}`, () => ({
    FitAddon: vi.fn(),
    Unicode11Addon: vi.fn(),
    WebLinksAddon: vi.fn(),
  }));

const info = { id: 's', pid: 7, createdAt: 1, status: 'running', exitCode: null, exitSignal: null };
const opened = (): Promise<unknown> =>
  Promise.resolve({
    ok: true,
    value: { origin: 'existing', attach: { info, cols: 80, rows: 24, snapshot: 'screen' } },
  });

vi.stubGlobal('document', {
  createElement: () => ({ dataset: {}, addEventListener: () => undefined }),
});
vi.stubGlobal('window', {
  setTimeout,
  clearTimeout,
  requestAnimationFrame: () => 1,
  sessionStorage: { getItem: () => null, setItem: () => undefined },
  localStorage: { getItem: () => null, setItem: () => undefined },
  addEventListener: () => undefined,
  vterm: { sessions: { open: opened, restart: opened }, app: { log: () => undefined } },
  vtermFiles: {},
});
vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => undefined });

let controllers: typeof Controller;
beforeAll(async () => {
  controllers = await import('../../../src/renderer/features/terminal/controller');
});

function terminal(): Controller.TerminalController {
  return new controllers.TerminalController(
    { sessionId: 's', workspaceId: 'w', cwd: '/w', restartable: true },
    {},
    'off',
    {
      openPath: () => undefined,
      closeOnCleanExit: () => undefined,
      home: () => '/',
      cwd: () => '/w',
      filesExist: () => Promise.resolve([]),
      paste: () => undefined,
      clipboardWrite: () => Promise.resolve('ignored'),
      run: () => Promise.resolve(null),
      attached: () => undefined,
    },
  );
}

const finishReplay = (): void => replay.finish?.();

async function attachWith(
  controller: Controller.TerminalController,
  mode: 'open' | 'restart',
  during: () => void,
): Promise<void> {
  replay.finish = null;
  const attached = controller.attach(mode);
  await vi.waitFor(() => {
    expect(replay.finish).not.toBeNull();
  });
  during();
  finishReplay();
  await attached;
}

it('keeps an exit that arrives during the replay', async () => {
  const controller = terminal();
  await attachWith(controller, 'open', () => {
    controller.exited(3, null);
  });
  expect(controller.getView()).toMatchObject({ phase: 'live', exit: { code: 3, signal: null } });

  // A restart starts clean; the new process may end early just the same.
  await attachWith(controller, 'restart', () => undefined);
  expect(controller.getView()).toMatchObject({ phase: 'live', exit: null });
  await attachWith(controller, 'restart', () => {
    controller.exited(null, 9);
  });
  expect(controller.getView().exit).toEqual({ code: null, signal: 9 });
});

it('does not take the end of the old process for that of the restarted one', async () => {
  const controller = terminal();
  await attachWith(controller, 'open', () => undefined);
  const restarted = attachWith(controller, 'restart', () => undefined);
  controller.exited(null, 1);
  await restarted;
  expect(controller.getView()).toMatchObject({ phase: 'live', exit: null });
});
