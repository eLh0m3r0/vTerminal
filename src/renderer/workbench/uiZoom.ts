/**
 * View › Zoom In / Out / Actual Interface Size: the whole window's interface size (Settings ›
 * Appearance › Interface size). Terminal text has its own zoom (⌘+ / ⌘− / ⌘0).
 */
import { registerCommandHandlers } from '../commands/registry';
import { bridge, call } from '../ipc';
import { useSettings } from '../store/settings';
import { DEFAULT_UI_SIZE } from '../theme/appearance-values';
import { userMessage } from './errors';
import { reportError } from './report';

const MIN = 11;
const MAX = 20;

function setSize(size: number): void {
  const next = Math.max(MIN, Math.min(MAX, size));
  if (next === useSettings.getState().values['appearance.uiFontSize']) return;
  call(bridge.settings.set('appearance.uiFontSize', next)).catch((error: unknown) => {
    reportError(
      'notices.saveFailed',
      { file: 'settings.json', message: userMessage(error) },
      error,
    );
  });
}

export function installUiZoom(): void {
  const current = (): number => useSettings.getState().values['appearance.uiFontSize'];
  registerCommandHandlers({
    'view.uiZoomIn': () => {
      setSize(current() + 1);
    },
    'view.uiZoomOut': () => {
      setSize(current() - 1);
    },
    'view.uiZoomReset': () => {
      setSize(DEFAULT_UI_SIZE);
    },
  });
}
