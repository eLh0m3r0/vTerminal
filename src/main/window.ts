import { BrowserWindow, screen, type Rectangle } from 'electron';
import type { WindowState } from '@shared/state/schema';
import { MIN_WINDOW, visibleBounds } from './windowBounds';

const DEFAULT_SIZE = { width: 1320, height: 840 } as const;

export interface MainWindowOptions {
  readonly preload: string;
  readonly saved: WindowState;
  readonly backgroundColor: string;
  readonly allowDevTools: boolean;
  /** Test seam `VTERM_E2E_HIDDEN`: the page renders and runs as if visible without being shown. */
  readonly hidden: boolean;
  readonly onWindowState: (state: WindowState) => void;
}

export function createMainWindow(options: MainWindowOptions): BrowserWindow {
  const displays = screen.getAllDisplays().map((display) => display.workArea);
  const bounds = visibleBounds(options.saved.bounds, displays);
  const window = new BrowserWindow({
    ...(bounds ?? DEFAULT_SIZE),
    minWidth: MIN_WINDOW.width,
    minHeight: MIN_WINDOW.height,
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 15 },
    backgroundColor: options.backgroundColor,
    webPreferences: {
      preload: options.preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      spellcheck: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
      devTools: options.allowDevTools,
      v8CacheOptions: 'code',
      ...(options.hidden ? { backgroundThrottling: false } : {}),
    },
  });
  // macOS may cascade a new window away from the requested origin when another window already
  // sits there; an explicit setBounds puts a restored window back exactly where it was.
  if (bounds) window.setBounds(bounds);
  if (options.saved.maximized) window.maximize();

  let lastNormal: Rectangle | null = bounds;
  const report = (): void => {
    if (window.isDestroyed()) return;
    const normal = !window.isMaximized() && !window.isFullScreen() && !window.isMinimized();
    if (normal) lastNormal = window.getBounds();
    options.onWindowState({
      bounds: lastNormal,
      maximized: window.isMaximized(),
      fullscreen: window.isFullScreen(),
    });
  };
  for (const event of [
    'resized',
    'moved',
    'maximize',
    'unmaximize',
    'enter-full-screen',
    'leave-full-screen',
  ] as const) {
    window.on(event as 'resized', report);
  }
  window.on('close', report);
  return window;
}
